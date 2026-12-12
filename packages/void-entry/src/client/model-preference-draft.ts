import { modelEfforts, type CatalogState, type ModelCatalog, type ModelCatalogModel } from './model-catalog.js'
import type { ModelPreference, ModelPreferenceRow, ModelSelection, SaveModelPreferenceInput } from './model-preference-protocol.js'
import { sameModelSelection, type ModelPreferenceRemote, type ReadPreferenceCode, type SavePreferenceCode } from './remote.js'

type ModelGroup = ModelCatalog['groups'][number]

export function groupedModels(catalog: ModelCatalog | undefined, query: string): readonly ModelGroup[] {
  if (catalog === undefined) return []
  const terms = query.trim().toLowerCase().split(/\s+/u).filter(Boolean)
  return catalog.groups.filter(group => catalog.routableProviders.includes(group.id)).flatMap(group => {
    const models = group.models.filter(model => {
      if (terms.length === 0) return true
      const text = [group.id, group.name, model.id, model.name, model.description ?? ''].join(' ').toLowerCase()
      return terms.every(term => text.includes(term))
    })
    return models.length === 0 ? [] : [{ ...group, models }]
  })
}

export function catalogModel(catalog: ModelCatalog | undefined, selection: ModelSelection): ModelCatalogModel | undefined {
  if (!catalog?.routableProviders.includes(selection.provider)) return undefined
  return catalog.groups.find(group => group.id === selection.provider)?.models.find(model => model.id === selection.model)
}

/**
 * 一条已存选择在当前目录里为什么不可用。三种原因要分开说，否则用户只会看到一句
 * 「当前不可用」，分不清是模型下架、等级不再提供，还是本界面按提供方规则不展示。
 */
export type SavedSelectionIssue = 'model-missing' | 'effort-not-offered' | 'effort-hidden'

/** @returns 不可用的原因；`undefined` 表示这条选择现在可以直接派发。 */
export function savedSelectionIssue(
  catalog: ModelCatalog | undefined,
  selection: ModelSelection,
): SavedSelectionIssue | undefined {
  const model = catalogModel(catalog, selection)
  if (model === undefined) return 'model-missing'
  const effort = selection.reasoningEffort
  if (effort === undefined) return undefined
  if (model.reasoning?.efforts.some(level => level.id === effort) !== true) return 'effort-not-offered'
  // 模型提供了这个等级，只是本界面按提供方规则不列（目前只有 DeepSeek 自营的 off）。
  return modelEfforts(selection.provider, model).some(level => level.id === effort) ? undefined : 'effort-hidden'
}

type EditDraft = Readonly<Pick<SaveModelPreferenceInput, 'expectedModelRevision' | 'selection'>>
type ReviewingEdit = {
  readonly status: 'conflict' | 'unknown'
  readonly draft: EditDraft
  readonly checked: boolean
  readonly awaitingPost?: true
}
export type PreferenceEdit =
  | { readonly status: 'editing' | 'saving'; readonly draft: EditDraft }
  | ReviewingEdit
  | { readonly status: 'error'; readonly draft: EditDraft; readonly code: SavePreferenceCode }
  | { readonly status: 'saved' | 'verified'; readonly draft?: never }

export interface PreferenceSnapshot {
  readonly read: { readonly status: 'idle' | 'loading' | 'ready' } | { readonly status: 'error'; readonly code: ReadPreferenceCode }
  readonly rows: ReadonlyMap<string, ModelPreferenceRow>
  readonly edits: ReadonlyMap<string, PreferenceEdit>
}

export function readablePreference(snapshot: PreferenceSnapshot, agentId: string): ModelPreference | undefined {
  const row = snapshot.rows.get(agentId)
  return snapshot.read.status === 'error' || row === undefined || 'error' in row ? undefined : row.preference
}

function reviewing(edit: PreferenceEdit | undefined): edit is ReviewingEdit {
  return edit?.status === 'conflict' || edit?.status === 'unknown'
}

export function canEditPreference(snapshot: PreferenceSnapshot, agentId: string): boolean {
  const edit = snapshot.edits.get(agentId)
  return readablePreference(snapshot, agentId) !== undefined && edit?.status !== 'saving' && !reviewing(edit)
}

export function preferenceSaveBlocker(snapshot: PreferenceSnapshot, agentId: string, catalog: CatalogState): string | undefined {
  const edit = snapshot.edits.get(agentId)
  if (edit?.status === 'saving') return '正在保存'
  if (reviewing(edit)) return '请先核对已保存的偏好'
  const current = readablePreference(snapshot, agentId)
  if (current === undefined) return '档案偏好不可读取'
  const draft = edit?.draft
  if (draft === undefined || sameModelSelection(current.selection, draft.selection)) return '没有待保存的更改'
  if (draft.expectedModelRevision !== current.modelRevision) return '档案偏好已更新，请先核对'
  if (draft.selection === null) return undefined
  if (catalog.status !== 'ready') return '请先读取模型目录'
  const model = catalogModel(catalog.catalog, draft.selection)
  if (model === undefined) return '所选模型当前不可用；可保留草稿，或另选模型'
  const effort = draft.selection.reasoningEffort
  return effort !== undefined && !modelEfforts(draft.selection.provider, model).some(level => level.id === effort)
    ? '所选推理等级当前不可用；请重新选择等级或使用模型默认'
    : undefined
}

function mergeSaveRow(rows: Map<string, ModelPreferenceRow>, id: string, updated: ModelPreferenceRow | undefined): void {
  if (updated === undefined) {
    rows.delete(id)
    return
  }
  const previous = rows.get(id)
  if ('error' in updated || previous === undefined || 'error' in previous
    || previous.preference.modelRevision <= updated.preference.modelRevision) rows.set(id, updated)
}

/** Keep drafts above the card instances; only an explicit user action can write a draft. */
export function createModelPreferenceSource(catalog: () => CatalogState, remote: ModelPreferenceRemote) {
  const listeners = new Set<() => void>()
  let state: PreferenceSnapshot = { read: { status: 'idle' }, rows: new Map(), edits: new Map() }
  let activeRead: { promise: Promise<void>; changes: Map<string, ModelPreferenceRow | undefined> } | undefined
  let disposed = false

  function publish(next: PreferenceSnapshot): void {
    state = next
    for (const listener of listeners) listener()
  }

  function publishEdit(id: string, edit: PreferenceEdit | undefined, rows = state.rows, read = state.read): void {
    const edits = new Map(state.edits)
    if (edit === undefined) edits.delete(id)
    else edits.set(id, edit)
    publish({ read, rows, edits })
  }

  async function refreshAfter(prior: Promise<void> | undefined, stillCurrent: () => boolean): Promise<void> {
    if (prior !== undefined) await prior
    if (!disposed && stillCurrent()) await refresh()
  }

  function refresh(): Promise<void> {
    if (disposed) return Promise.resolve()
    if (activeRead !== undefined) return activeRead.promise
    const editsAtStart = state.edits
    const readAtStart = state.read
    const changes = new Map<string, ModelPreferenceRow | undefined>()
    const promise = Promise.resolve().then(async () => {
      if (activeRead?.promise !== promise) return
      const result = await remote.read()
      if (activeRead?.promise !== promise) return
      activeRead = undefined
      const read = state.read
      const denied = read.status === 'error' && read.code === 'forbidden'
      if (denied && read !== readAtStart) return
      if (!result.ok) {
        publish({ ...state, read: denied ? read : { status: 'error', code: result.code }, rows: new Map() })
        return
      }
      const rows = new Map(result.value.map(row => [row.agentId, row]))
      // Preserve newer save outcomes across a GET that started before their replies.
      for (const [id, change] of changes) mergeSaveRow(rows, id, change)
      const edits = new Map(state.edits)
      for (const [id, edit] of edits) {
        const draft = edit.draft
        if (draft === undefined || edit.status === 'saving') continue
        const row = rows.get(id)
        const preference = row === undefined || 'error' in row ? undefined : row.preference
        if (reviewing(edit)) {
          if (edit.awaitingPost || edit !== editsAtStart.get(id)) continue
          if (edit.status === 'unknown' && preference !== undefined && preference.modelRevision > draft.expectedModelRevision
            && sameModelSelection(preference.selection, draft.selection)) {
            edits.set(id, { status: 'verified' })
          } else {
            edits.set(id, { ...edit, checked: true })
          }
        } else if (preference !== undefined && preference.modelRevision !== draft.expectedModelRevision) {
          edits.set(id, { status: 'conflict', draft, checked: true })
        }
      }
      publish({ read: { status: 'ready' }, rows, edits })
    })
    activeRead = { promise, changes }
    // Keep a known denial visible until this new read confirms access.
    if (state.read.status !== 'error' || state.read.code !== 'forbidden') {
      publish({ ...state, read: { status: 'loading' } })
    }
    return promise
  }

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    refresh,
    reset() {
      if (disposed || state.read.status === 'idle') return Promise.resolve()
      activeRead = undefined
      const edits = new Map(state.edits)
      for (const [id, edit] of edits) {
        if (edit.status === 'saving') {
          edits.set(id, { status: 'unknown', checked: false, awaitingPost: true, draft: edit.draft })
        } else if (reviewing(edit)) {
          edits.set(id, { ...edit, checked: false })
        } else if (edit.draft === undefined) edits.delete(id)
      }
      publish({ read: { status: 'idle' }, rows: new Map(), edits })
      return refresh()
    },
    dispose() {
      disposed = true
      activeRead = undefined
      listeners.clear()
    },
    edit(id: string, selection: ModelSelection | null) {
      if (disposed || !canEditPreference(state, id)) return
      const current = readablePreference(state, id)!
      const expectedModelRevision = state.edits.get(id)?.draft?.expectedModelRevision ?? current.modelRevision
      if (expectedModelRevision !== current.modelRevision) return
      publishEdit(id, sameModelSelection(selection, current.selection)
        ? undefined
        : { status: 'editing', draft: { expectedModelRevision, selection } })
    },
    discard(id: string) {
      const edit = state.edits.get(id)
      if (!disposed && edit?.status !== 'saving' && (!reviewing(edit) || edit.checked)) publishEdit(id, undefined)
    },
    rebase(id: string) {
      const edit = state.edits.get(id)
      const current = readablePreference(state, id)
      if (disposed || state.read.status !== 'ready' || !reviewing(edit) || !edit.checked || current === undefined) return
      const { selection } = edit.draft
      publishEdit(id, sameModelSelection(selection, current.selection) ? undefined : {
        status: 'editing', draft: { selection, expectedModelRevision: current.modelRevision },
      })
    },
    async save(id: string) {
      if (disposed || preferenceSaveBlocker(state, id, catalog()) !== undefined) return
      const draft = state.edits.get(id)!.draft!
      const pending: PreferenceEdit = { status: 'saving', draft }
      publishEdit(id, pending)
      const result = await remote.save({ agentId: id, ...draft })
      if (disposed) return
      const current = state.edits.get(id)
      const priorRead = activeRead
      if (current !== pending) {
        if (reviewing(current) && current.awaitingPost && current.draft === draft) {
          // Settle the old request without adopting its payload. Only a new GET may confirm it.
          const review: ReviewingEdit = { status: 'unknown', checked: false, draft }
          publishEdit(id, review)
          await refreshAfter(priorRead?.promise, () => state.edits.get(id) === review)
        }
        return
      }
      if (result.ok) {
        const rows = new Map(state.rows)
        if (state.read.status !== 'error') {
          mergeSaveRow(rows, id, result.value)
          priorRead?.changes.set(id, result.value)
        }
        publishEdit(id, { status: 'saved' }, rows)
      } else if (result.code === 'conflict' || result.code === 'unknown') {
        const review: ReviewingEdit = { status: result.code, checked: false, draft }
        publishEdit(id, review)
        await refreshAfter(priorRead?.promise, () => state.edits.get(id) === review)
      } else {
        const failure: PreferenceEdit = { status: 'error', code: result.code, draft }
        if (result.code === 'forbidden') {
          const denied = { status: 'error', code: 'forbidden' } as const
          publishEdit(id, failure, new Map(), denied)
          await refreshAfter(priorRead?.promise, () => state.read === denied)
        } else if (result.code === 'not-found' || result.code === 'unreadable') {
          const rows = new Map(state.rows)
          const change = result.code === 'not-found' ? undefined : { agentId: id, error: 'unreadable' } as const
          mergeSaveRow(rows, id, change)
          priorRead?.changes.set(id, change)
          publishEdit(id, failure, rows)
          await refreshAfter(priorRead?.promise, () => state.edits.get(id) === failure)
        } else publishEdit(id, failure)
      }
    },
  }
}

export type ModelPreferenceSource = ReturnType<typeof createModelPreferenceSource>
