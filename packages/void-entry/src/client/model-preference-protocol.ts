export const MODEL_PREFERENCES_PATH = '/api/void/model-preferences'
export const MODEL_PREFERENCES_READ_PATH = `${MODEL_PREFERENCES_PATH}/read`

export interface ModelSelection {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

export interface ModelPreference {
  readonly modelRevision: number
  readonly selection: ModelSelection | null
}

export interface SavedModelPreference {
  readonly agentId: string
  readonly preference: ModelPreference
}

export type ModelPreferenceRow = SavedModelPreference | { readonly agentId: string; readonly error: 'unreadable' }

export interface SaveModelPreferenceInput {
  readonly agentId: string
  readonly expectedModelRevision: number
  readonly selection: ModelSelection | null
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function keys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value)
  return actual.length === expected.length && actual.every(key => expected.includes(key))
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 1024 && value.trim() !== '' && !/\p{Cc}/u.test(value)
}

function revision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function parseModelSelection(value: unknown): ModelSelection | null | undefined {
  if (value === null) return null
  if (!record(value) || !identifier(value.provider) || !identifier(value.model)) return undefined
  const hasEffort = Object.hasOwn(value, 'reasoningEffort')
  if (!keys(value, hasEffort ? ['provider', 'model', 'reasoningEffort'] : ['provider', 'model'])) return undefined
  if (!hasEffort) return { provider: value.provider, model: value.model }
  if (!identifier(value.reasoningEffort)) return undefined
  return { provider: value.provider, model: value.model, reasoningEffort: value.reasoningEffort }
}

export function parseSaveModelPreferenceInput(value: unknown): SaveModelPreferenceInput | undefined {
  if (!record(value) || !keys(value, ['agentId', 'expectedModelRevision', 'selection'])) return undefined
  const selection = parseModelSelection(value.selection)
  if (!identifier(value.agentId) || !revision(value.expectedModelRevision) || selection === undefined) return undefined
  return { agentId: value.agentId, expectedModelRevision: value.expectedModelRevision, selection }
}

function savedRow(value: unknown): SavedModelPreference | undefined {
  if (!record(value) || !keys(value, ['agentId', 'preference']) || !identifier(value.agentId)) return undefined
  if (!record(value.preference) || !keys(value.preference, ['modelRevision', 'selection'])) return undefined
  const { modelRevision } = value.preference
  const selection = parseModelSelection(value.preference.selection)
  if (!revision(modelRevision) || selection === undefined) return undefined
  return { agentId: value.agentId, preference: { modelRevision, selection } }
}

export function parseModelPreferencesResponse(value: unknown): ModelPreferenceRow[] | undefined {
  if (!record(value) || !keys(value, ['preferences']) || !Array.isArray(value.preferences)) return undefined
  const rows: ModelPreferenceRow[] = []
  const ids = new Set<string>()
  for (const item of value.preferences) {
    const saved = savedRow(item)
    if (saved !== undefined) rows.push(saved)
    else if (record(item) && keys(item, ['agentId', 'error']) && identifier(item.agentId) && item.error === 'unreadable') {
      rows.push({ agentId: item.agentId, error: 'unreadable' })
    } else return undefined
    const id = rows[rows.length - 1]!.agentId
    if (ids.has(id)) return undefined
    ids.add(id)
  }
  return rows
}

export function parseSavedModelPreferenceResponse(value: unknown): SavedModelPreference | undefined {
  return record(value) && keys(value, ['result']) ? savedRow(value.result) : undefined
}
