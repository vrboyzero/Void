import { afterEach, describe, expect, it, vi } from 'vitest'
import { createModelPreferenceRemote } from '../src/client/remote.js'

const selection = { provider: 'provider/route', model: 'org/model', reasoningEffort: 'off' }
const input = { agentId: 'a', expectedModelRevision: 4, selection }
const saved = { agentId: 'a', preference: { modelRevision: 5, selection } }
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })

afterEach(() => vi.unstubAllGlobals())

describe('档案模型偏好的认证请求', () => {
  it('从文档 baseURI 取得子路径，走同源认证且不跟重定向', async () => {
    vi.stubGlobal('document', { baseURI: 'https://dsh.example/workbench/' })
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(json({ preferences: [saved] }))
    vi.stubGlobal('fetch', fetch)
    expect(await createModelPreferenceRemote().read()).toEqual({ ok: true, value: [saved] })
    expect(fetch).toHaveBeenCalledWith('https://dsh.example/workbench/api/void/model-preferences/read', expect.objectContaining({
      method: 'GET', credentials: 'same-origin', cache: 'no-store', mode: 'same-origin', redirect: 'error',
      headers: { accept: 'application/json' },
    }))
  })

  it('Desktop 仍同源；写入保留不透明 ID、off 与修订，且只发送一次', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(json({ result: saved }))
    vi.stubGlobal('fetch', fetch)
    expect(await createModelPreferenceRemote('dsh-app://app/').save(input)).toEqual({ ok: true, value: saved })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledWith('dsh-app://app/api/void/model-preferences', expect.objectContaining({
      method: 'POST', body: JSON.stringify(input),
      headers: { accept: 'application/json', 'content-type': 'application/json' },
    }))
  })

  it.each([
    [409, 'conflict'], [423, 'locked'], [404, 'not-found'], [422, 'unreadable'], [403, 'forbidden'],
  ] as const)('保留可行动的拒绝状态：%s %s', async (status, code) => {
    vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>().mockResolvedValue(json({ error: code }, status)))
    expect(await createModelPreferenceRemote('https://dsh.example/').save(input)).toEqual({ ok: false, code })
  })

  it.each([
    () => json({ result: { ...saved, agentId: 'b' } }),
    () => json({ result: { ...saved, preference: { ...saved.preference, modelRevision: 4 } } }),
    () => json({ result: { ...saved, preference: { ...saved.preference, selection: { provider: selection.provider, model: selection.model } } } }),
    () => new Response('unreadable reply', { headers: { 'content-type': 'application/json' } }),
    () => json({ error: 'internal' }, 500),
  ])('不能把不匹配的回包或 500 当作成功或确定未写：%#', async (response) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response())
    vi.stubGlobal('fetch', fetch)
    expect(await createModelPreferenceRemote('https://dsh.example/').save(input)).toEqual({ ok: false, code: 'unknown' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('掉线不盲重发，批量读坏包也不是空列表', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValueOnce(new TypeError('disconnect')).mockResolvedValue(json({ preferences: [{ agentId: 'a' }] }))
    vi.stubGlobal('fetch', fetch)
    const remote = createModelPreferenceRemote('https://dsh.example/')
    expect(await remote.save(input)).toEqual({ ok: false, code: 'unknown' })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(await remote.read()).toEqual({ ok: false, code: 'invalid-response' })
  })
})
