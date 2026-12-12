import { createElement as h, useEffect, useState, type CSSProperties, type ReactElement } from 'react'
import { modelEfforts, routeKey, type CatalogState, type ModelCatalog, type ModelCatalogSource } from './model-catalog.js'
import { canEditPreference, catalogModel, groupedModels, preferenceSaveBlocker, readablePreference, savedSelectionIssue, type ModelPreferenceSource, type PreferenceEdit, type PreferenceSnapshot } from './model-preference-draft.js'
import type { ModelSelection } from './model-preference-protocol.js'
import { BORDER, BORDER_SOFT, BUTTON_FILL, DANGER, SURFACE_PANEL, TEXT_PRIMARY, TEXT_SECONDARY } from './theme.js'

export interface PreferenceEditorProps {
  readonly agentId: string
  readonly agentName: string
  readonly preferences: PreferenceSnapshot
  readonly actions: ModelPreferenceSource
  readonly catalog: CatalogState
  readonly catalogSource: ModelCatalogSource
}

const inputStyle: CSSProperties = {
  font: 'inherit', width: '100%', minWidth: 0, boxSizing: 'border-box', padding: '5px 7px',
  border: `1px solid ${BORDER_SOFT}`, borderRadius: 6, background: SURFACE_PANEL, color: TEXT_PRIMARY,
}
const wrap: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }
const selectStyle: CSSProperties = { background: SURFACE_PANEL, color: TEXT_PRIMARY }

function option(value: string, label: string, disabled = false): ReactElement {
  return h('option', { key: value, value, disabled, style: selectStyle }, label)
}

function button(label: string, onClick: () => void, disabled = false, primary = false): ReactElement {
  return h('button', {
    type: 'button', onClick, disabled,
    style: {
      font: 'inherit', padding: '4px 8px', border: `1px solid ${BORDER_SOFT}`, borderRadius: 6,
      background: primary && !disabled ? BUTTON_FILL : 'transparent', color: disabled ? TEXT_SECONDARY : TEXT_PRIMARY,
      cursor: disabled ? 'not-allowed' : 'pointer',
    },
  }, label)
}

function preferenceLabel(selection: ModelSelection | null, catalog: ModelCatalog | undefined): string {
  if (selection === null) return '跟随 DSH（不指定）'
  const model = catalogModel(catalog, selection)
  const provider = catalog?.groups.find(group => group.id === selection.provider)
  const effort = model?.reasoning?.efforts.find(level => level.id === selection.reasoningEffort)
  return `${provider?.name ?? selection.provider} · ${model?.name ?? selection.model} · ${effort?.name ?? selection.reasoningEffort ?? '模型默认'}`
}

/**
 * 已存偏好为什么现在不可用。三种原因分开说：派发会不会被拒、用户该改什么，
 * 三种情况各不相同。目录没读到时不下结论（返回 undefined）。
 */
export function savedSelectionNotice(selection: ModelSelection | null, catalog: ModelCatalog | undefined): string | undefined {
  if (selection === null || catalog === undefined) return undefined
  const effort = selection.reasoningEffort ?? ''
  switch (savedSelectionIssue(catalog, selection)) {
    case 'model-missing':
      return `已保存的模型 ${selection.provider} · ${selection.model} 当前不在目录里：军团派发会被拒绝，档案仍保留原值。`
    case 'effort-not-offered':
      return `已保存的推理等级 ${effort} 不在该模型当前提供的等级里：军团派发会被拒绝，改选「模型默认」再保存即可。`
    case 'effort-hidden':
      return `已保存的推理等级 ${effort} 只保留在档案里：该提供方的选择器不列出它（除非它是模型默认），派发仍按存档值。`
    default:
      return undefined
  }
}

function field(label: string, control: ReactElement): ReactElement {
  return h('label', { style: { display: 'grid', gap: 4, minWidth: 0 } }, h('span', null, label), control)
}

function editNotice(edit: PreferenceEdit | undefined): string | undefined {
  switch (edit?.status) {
    case 'saving': return '正在保存档案偏好…'
    case 'saved': return '已保存到档案。'
    case 'verified': return '已回读：档案当前偏好与本次提交一致。'
    case 'editing': return '有未保存的更改。'
    case 'conflict': return edit.checked ? '档案偏好已更新。请核对当前偏好，再决定是否保留草稿。' : '档案偏好有冲突，需要先重新读取。'
    case 'unknown': return edit.checked ? '结果待确认：当前档案尚不能证实本次修改。请核对后再决定是否保留草稿。' : '结果待确认：未收到可验证的保存回包，需回读档案。'
    case 'error':
      switch (edit.code) {
        case 'forbidden': return '未保存：仅 Host owner 可修改档案偏好。'
        case 'locked': return '未保存：这份档案正在被修改。请稍后再保存。'
        case 'unreadable': return '未保存：档案偏好已损坏或无法读取。'
        case 'not-found': return '未保存：档案或宿主偏好接口不存在。'
        default: return '未保存：宿主拒绝了本次修改。'
      }
    default: return undefined
  }
}

export function PreferenceFields({ agentId, preferences, actions, catalog, catalogSource, query, setQuery }: PreferenceEditorProps & {
  readonly query: string
  readonly setQuery: (value: string) => void
}): ReactElement {
  const edit = preferences.edits.get(agentId)
  const saved = readablePreference(preferences, agentId)
  const selection = edit?.draft !== undefined ? edit.draft.selection : saved?.selection
  const enabled = canEditPreference(preferences, agentId)
  const directory = catalog.catalog
  const groups = groupedModels(directory, query)
  const hasModels = directory?.groups.some(group => directory.routableProviders.includes(group.id) && group.models.length > 0) === true
  const model = selection == null ? undefined : catalogModel(directory, selection)
  const effort = selection?.reasoningEffort ?? ''
  const efforts = selection == null ? [] : modelEfforts(selection.provider, model)
  const selectedIssue = selection == null ? undefined : savedSelectionIssue(directory, selection)
  const route = selection == null ? '' : routeKey(selection)
  const visible = selection != null && groups.some(g => g.id === selection.provider && g.models.some(m => m.id === selection.model))
  // 搜索把当前值筛掉了 ≠ 模型没了：占位行的「当前不可用」只给真的不在目录里的值。
  const known = selection != null && directory?.groups.some(g =>
    g.id === selection.provider && g.models.some(m => m.id === selection.model)) === true
  const blocked = preferenceSaveBlocker(preferences, agentId, catalog)
  const review = edit?.status === 'conflict' || edit?.status === 'unknown' ? edit : undefined
  const failures = directory?.failures ?? []
  const changeModel = (value: string): void => {
    if (value === route) return
    for (const group of groups) {
      for (const listed of group.models) {
        const choice = { provider: group.id, model: listed.id }
        if (routeKey(choice) === value) { actions.edit(agentId, choice); return }
      }
    }
  }

  return h('div', { style: { display: 'grid', gap: 8, minWidth: 0 } },
    catalog.status === 'loading' || catalog.status === 'idle'
      ? h('span', { role: 'status' }, '正在读取模型目录…')
      : catalog.status === 'error'
        ? h('div', { style: wrap }, h('span', { role: 'status' }, '模型目录读取失败，档案偏好不会改变。'), button('重读模型目录', () => { void catalogSource.load() }))
        : !hasModels
          ? h('span', { role: 'status' }, failures.length > 0 ? '模型目录未返回可用模型，且有提供方读取失败。' : '模型目录没有可用模型。')
          : null,
    failures.length > 0 ? h('div', { role: 'status', style: wrap },
      h('span', null, `目录读取失败的提供方：${failures.map(failure => failure.name).join('、')}`),
      button('重读模型目录', () => { catalogSource.invalidate(); void catalogSource.load() })) : null,
    hasModels ? field('搜索提供方或模型', h('input', {
      type: 'search', value: query, onChange: (event: { currentTarget: { value: string } }) => setQuery(event.currentTarget.value), style: inputStyle,
    })) : null,
    hasModels && groups.length === 0 ? h('span', { role: 'status' }, '没有匹配的模型。') : null,
    field('模型', h('select', {
      style: inputStyle, value: route, disabled: !enabled || groups.length === 0,
      onChange: (event: { currentTarget: { value: string } }) => changeModel(event.currentTarget.value),
    }, option('', selection === undefined ? '偏好不可读取' : '跟随 DSH（不指定）', true),
      selection != null && !visible ? option(route, `${selection.provider} · ${selection.model}${known ? '' : '（当前不可用）'}`, true) : null,
      ...groups.map(group => h('optgroup', { key: group.id, label: group.name === group.id ? group.name : `${group.name} · ${group.id}`, style: selectStyle },
        ...group.models.map(entry => option(routeKey({ provider: group.id, model: entry.id }), entry.name === entry.id ? entry.name : `${entry.name} · ${entry.id}`)))))),
    model?.reasoning !== undefined ? field('推理等级', h('select', {
      style: inputStyle, value: effort, disabled: !enabled,
      onChange: (event: { currentTarget: { value: string } }) => {
        if (selection == null) return
        const { provider, model } = selection
        const value = event.currentTarget.value
        if (value === '') actions.edit(agentId, { provider, model })
        else if (efforts.some(level => level.id === value)) actions.edit(agentId, { provider, model, reasoningEffort: value })
      },
    }, option('', '模型默认'),
      effort !== '' && !efforts.some(level => level.id === effort)
        ? option(effort, `${effort}（${selectedIssue === 'effort-hidden'
          ? '该提供方不展示' : '当前不可用'}）`, true) : null,
      ...efforts.map(level => option(level.id, level.name))))
      : effort !== '' ? h('div', null, `保留的推理等级：${effort}`) : null,
    review !== undefined ? h('div', { style: wrap },
      button('回读档案', () => { void actions.refresh() }, preferences.read.status === 'loading'),
      button('保留草稿，以当前修订继续', () => actions.rebase(agentId), !review.checked || saved === undefined || preferences.read.status !== 'ready')) : null,
    h('div', { style: wrap },
      button(edit?.status === 'saving' ? '保存中…' : '保存到档案', () => { void actions.save(agentId) }, blocked !== undefined, true),
      button('设为不指定', () => actions.edit(agentId, null), !enabled || selection == null),
      edit?.draft !== undefined
        ? button('放弃草稿', () => actions.discard(agentId), edit.status === 'saving' || (review !== undefined && !review.checked))
        : null),
    edit?.draft !== undefined && blocked !== undefined && review === undefined && edit.status !== 'saving'
      ? h('span', null, blocked) : null,
  )
}

export function ModelPreferenceEditor(props: PreferenceEditorProps): ReactElement {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  useEffect(() => {
    if (open && props.catalog.status === 'idle') void props.catalogSource.load()
  }, [open, props.catalog.status, props.catalogSource])

  const { agentId, agentName, preferences } = props
  const saved = readablePreference(preferences, agentId)
  const row = preferences.rows.get(agentId)
  const edit = preferences.edits.get(agentId)
  const label = saved !== undefined ? preferenceLabel(saved.selection, props.catalog.catalog)
    : row !== undefined && 'error' in row ? '档案偏好损坏或无法读取'
      : preferences.read.status === 'loading' || preferences.read.status === 'idle' ? '正在读取…'
        : '不可读取'
  const notice = editNotice(edit)
  const savedNotice = props.catalog.status === 'ready'
    ? savedSelectionNotice(saved?.selection ?? null, props.catalog.catalog)
    : undefined

  return h('div', {
    'data-void-agent-model-preference': agentId,
    style: { borderTop: `1px solid ${BORDER}`, display: 'grid', gap: 6, padding: '10px 14px', minWidth: 0, fontSize: 12, color: TEXT_SECONDARY, overflowWrap: 'anywhere' },
  },
    h('div', { style: wrap },
      h('span', { style: { fontWeight: 600, color: TEXT_PRIMARY } }, '指派任务模型'),
      h('button', {
        type: 'button', 'aria-expanded': open, 'aria-label': `${open ? '收起' : '编辑'} ${agentName} 的指派任务模型`,
        'data-void-agent-model-toggle': agentId, onClick: () => setOpen(value => !value),
        style: { font: 'inherit', color: TEXT_PRIMARY, background: 'transparent', border: `1px solid ${BORDER_SOFT}`, borderRadius: 6, padding: '4px 8px', cursor: 'pointer' },
      }, open ? '收起' : '编辑')),
    h('div', null, `档案偏好：${label}`),
    savedNotice === undefined ? null : h('div', { role: 'status' }, savedNotice),
    h('div', { role: 'status', style: notice === undefined ? { height: 0 } : edit?.status === 'error' ? { color: DANGER } : undefined }, notice),
    open ? h(PreferenceFields, { ...props, query, setQuery }) : null,
  )
}
