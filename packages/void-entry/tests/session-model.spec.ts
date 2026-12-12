import { isValidElement, type ReactElement } from 'react'
import { describe, expect, it } from 'vitest'
import { parseModelProjection, SessionModel, type SessionModelProps } from '../src/client/session-model.js'
import { TEXT_SECONDARY } from '../src/client/theme.js'

const next = { provider: 'provider/account', model: 'org/model', reasoningEffort: 'off' }
const lastUsed = { provider: 'another/account', model: 'org/model' }

function rows(element: ReactElement) {
  expect(element.type).toBe('dl')
  expect(element.props['data-void-session-model']).toBe('')
  expect(element.props.style.color).toBe(TEXT_SECONDARY)
  return (element.props.children as unknown[]).map(child => {
    if (!isValidElement<{ children: string }>(child)) throw new Error('缺少展示行')
    return [child.type, child.props.children]
  })
}

// Only evaluate a framework-hook stub, not an actual React hook.
function view(props: SessionModelProps): ReactElement {
  const element = SessionModel(props)
  if (typeof element.type !== 'function') return element
  const read = element.type as (props: Required<SessionModelProps>) => ReactElement
  return read(element.props)
}

describe('会话模型只读展示', () => {
  it('完整保留投影中带斜杠的 ID、显式 off 与省略的等级', () => {
    expect(parseModelProjection({ next, lastUsed })).toEqual({ next, lastUsed })
    expect(rows(view({ sessionId: 'one', useSessionModelSelection: () => ({ next, lastUsed }) }))).toEqual([
      ['dt', '当前会话下次使用'],
      ['dd', 'provider/account · org/model · 推理等级：off'],
      ['dt', '上次请求使用'],
      ['dd', 'another/account · org/model'],
    ])
  })

  it('原生 null 只表示没有已记录选择，不推断宿主全局默认', () => {
    expect(rows(view({ sessionId: 'blank', useSessionModelSelection: () => ({ next: null, lastUsed: null }) }))).toEqual([
      ['dt', '当前会话下次使用'], ['dd', '尚无已记录选择（由 DSH 会话决定）'],
      ['dt', '上次请求使用'], ['dd', '尚无请求记录'],
    ])
  })

  it.each([
    undefined, null, {}, { next: null }, { lastUsed: null },
    { next: { model: 'only-model' }, lastUsed: null },
    { next: null, lastUsed: { ...lastUsed, reasoningEffort: null } },
  ])('不把不完整或畸形投影解释成默认：%o', (projection) => {
    expect(parseModelProjection(projection)).toBeUndefined()
    expect(rows(view({ sessionId: 'one', useSessionModelSelection: () => projection }))).toEqual([
      ['dt', '当前会话下次使用'], ['dd', '不可读取'],
      ['dt', '上次请求使用'], ['dd', '不可读取'],
    ])
  })

  it('缺少会话或宿主 hook 时不会读取，显示不可读取', () => {
    const withoutId = SessionModel({ useSessionModelSelection: () => { throw new Error('不应调用') } })
    expect(rows(withoutId)).toEqual(rows(SessionModel({ sessionId: 'one' })))
    expect(rows(withoutId).filter(([type]) => type === 'dd')).toEqual([['dd', '不可读取'], ['dd', '不可读取']])
  })

  it('切换会话时重挂读取组件，未就绪的目标不沿用前一个会话的模型', () => {
    const useSessionModelSelection = (sessionId: string) => sessionId === 'old' ? { next, lastUsed } : undefined
    const oldRead = SessionModel({ sessionId: 'old', useSessionModelSelection })
    const newRead = SessionModel({ sessionId: 'new', useSessionModelSelection })
    expect(oldRead.key).toBe('old')
    expect(newRead.key).toBe('new')
    expect(rows(view({ sessionId: 'new', useSessionModelSelection })).filter(([type]) => type === 'dd'))
      .toEqual([['dd', '不可读取'], ['dd', '不可读取']])
  })
})
