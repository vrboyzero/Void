import { createElement as h, type ReactElement } from 'react'
import { parseModelSelection, type ModelSelection } from './model-preference-protocol.js'
import { TEXT_SECONDARY } from './theme.js'

export interface SessionModelProps {
  readonly sessionId?: string
  readonly useSessionModelSelection?: (sessionId: string) => unknown
}

export interface ModelProjection {
  readonly next: ModelSelection | null
  readonly lastUsed: ModelSelection | null
}

/** `undefined` means unreadable; only a complete projection can express either null state. */
export function parseModelProjection(value: unknown): ModelProjection | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value) || !('next' in value) || !('lastUsed' in value)) return undefined
  const next = parseModelSelection(value.next)
  const lastUsed = parseModelSelection(value.lastUsed)
  return next === undefined || lastUsed === undefined ? undefined : { next, lastUsed }
}

export function sessionModelLabel(selection: ModelSelection | null | undefined, kind: keyof ModelProjection): string {
  if (selection === undefined) return '不可读取'
  if (selection === null) return kind === 'next' ? '尚无已记录选择（由 DSH 会话决定）' : '尚无请求记录'
  const { provider, model, reasoningEffort } = selection
  return reasoningEffort === undefined ? `${provider} · ${model}` : `${provider} · ${model} · 推理等级：${reasoningEffort}`
}

function modelRows(projection?: ModelProjection): ReactElement {
  return h('dl', {
    'data-void-session-model': '',
    style: {
      margin: 0, display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)',
      columnGap: 8, rowGap: 4, color: TEXT_SECONDARY, fontSize: 12, overflowWrap: 'anywhere',
    },
  },
    h('dt', null, '当前会话下次使用'),
    h('dd', { style: { margin: 0 } }, sessionModelLabel(projection?.next, 'next')),
    h('dt', null, '上次请求使用'),
    h('dd', { style: { margin: 0 } }, sessionModelLabel(projection?.lastUsed, 'lastUsed')),
  )
}

function ReadSessionModel({ sessionId, useSessionModelSelection }: Required<SessionModelProps>): ReactElement {
  const value = useSessionModelSelection(sessionId)
  return modelRows(parseModelProjection(value))
}

export function SessionModel({ sessionId, useSessionModelSelection }: SessionModelProps): ReactElement {
  if (sessionId === undefined || useSessionModelSelection === undefined) return modelRows()
  // Scope the host reader to one session; no previous projection survives a switch.
  return h(ReadSessionModel, { key: sessionId, sessionId, useSessionModelSelection })
}
