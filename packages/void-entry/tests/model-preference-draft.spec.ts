import { describe, expect, it, vi } from 'vitest'
import { canEditPreference, createModelPreferenceSource, groupedModels, preferenceSaveBlocker } from '../src/client/model-preference-draft.js'
import type { CatalogState } from '../src/client/model-catalog.js'
import type { ModelPreferenceRow, ModelSelection } from '../src/client/model-preference-protocol.js'
import type { ModelPreferenceRemote } from '../src/client/remote.js'

const first = { provider: 'account/one', model: 'org/same', reasoningEffort: 'off' }
const second = { provider: 'account/two', model: 'org/same' }
const available: CatalogState = {
  status: 'ready', catalog: {
    default: second, routableProviders: [first.provider, second.provider], failures: [],
    groups: [
      { id: first.provider, name: 'One', models: [{ id: first.model, name: 'Same', reasoning: { efforts: [{ id: 'off', name: '关闭' }] } }] },
      { id: second.provider, name: 'Two', models: [{ id: second.model, name: 'Same' }] },
    ],
  },
}
const saved = (agentId: string, modelRevision: number, selection: ModelSelection | null) => ({
  agentId, preference: { modelRevision, selection },
})
const ok = <T>(value: T) => ({ ok: true as const, value })
const fixture = () => {
  let rows: ModelPreferenceRow[] = [saved('a', 0, null), saved('b', 2, null)]
  let catalog: CatalogState = available
  const read = vi.fn<ModelPreferenceRemote['read']>().mockImplementation(async () => ok(rows))
  const save = vi.fn<ModelPreferenceRemote['save']>().mockImplementation(async ({ agentId, expectedModelRevision, selection }) =>
    ok({ agentId, preference: { modelRevision: expectedModelRevision + 1, selection } }))
  const source = createModelPreferenceSource(() => catalog, { read, save })
  return { source, read, save, setRows: (next: ModelPreferenceRow[]) => { rows = next }, setCatalog: (next: CatalogState) => { catalog = next } }
}

describe('档案模型的编辑与回读', () => {
  it('共享读取、独立草稿、原样提交提供方/模型/等级，不依赖会话', async () => {
    const { source, save } = fixture()
    await source.refresh()
    source.edit('a', first)
    source.edit('b', second)
    await source.refresh()
    await source.save('a')
    expect(save).toHaveBeenCalledTimes(1)
    expect(save.mock.calls[0]?.[0]).toEqual({ agentId: 'a', expectedModelRevision: 0, selection: first })
    expect(source.getSnapshot().rows.get('a')).toEqual(saved('a', 1, first))
    expect(source.getSnapshot().edits.get('b')?.draft?.selection).toEqual(second)
    expect(source.getSnapshot().rows.get('b')).toEqual(saved('b', 2, null))
  })

  it('409 只回读而不重发；保留草稿，必须明确以新修订继续', async () => {
    const { source, save, setRows } = fixture()
    await source.refresh()
    source.edit('a', first)
    setRows([saved('a', 1, second)])
    save.mockResolvedValueOnce({ ok: false, code: 'conflict' })
    await source.save('a')
    expect(source.getSnapshot().edits.get('a')).toMatchObject({ status: 'conflict', checked: true, draft: { expectedModelRevision: 0, selection: first } })
    await source.save('a')
    expect(save).toHaveBeenCalledTimes(1)
    source.rebase('a')
    expect(save).toHaveBeenCalledTimes(1)
    await source.save('a')
    expect(save.mock.calls[1]?.[0]).toEqual({ agentId: 'a', expectedModelRevision: 1, selection: first })
  })

  it('丢回包后相同修订不能宣称未写；只接受更新后的恰好匹配偏好', async () => {
    const { source, save, setRows } = fixture()
    await source.refresh()
    source.edit('a', first)
    save.mockResolvedValueOnce({ ok: false, code: 'unknown' })
    await source.save('a')
    expect(source.getSnapshot().edits.get('a')).toMatchObject({ status: 'unknown', checked: true })
    await source.save('a')
    expect(save).toHaveBeenCalledTimes(1)
    setRows([saved('a', 1, first)])
    await source.refresh()
    expect(source.getSnapshot().edits.get('a')).toMatchObject({ status: 'verified' })
    expect(source.getSnapshot().edits.get('a')?.draft).toBeUndefined()
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('回读必须晚于未知 POST 回包，不能使用先前在途 GET 核对', async () => {
    const { source, read, save, setRows } = fixture()
    await source.refresh()
    source.edit('a', first)
    let settleRead: (() => void) | undefined
    read.mockImplementationOnce(() => new Promise(resolve => {
      settleRead = () => resolve(ok([saved('a', 9, first)]))
    }))
    const old = source.refresh()
    save.mockResolvedValueOnce({ ok: false, code: 'unknown' })
    const pending = source.save('a')
    await Promise.resolve()
    expect(source.getSnapshot().edits.get('a')?.status).toBe('unknown')
    setRows([saved('a', 10, second)])
    settleRead?.()
    await old
    await pending
    expect(read).toHaveBeenCalledTimes(3)
    expect(source.getSnapshot().rows.get('a')).toEqual(saved('a', 10, second))
    expect(source.getSnapshot().edits.get('a')).toMatchObject({ status: 'unknown', checked: true })
  })

  it.each(['not-found', 'unreadable', 'forbidden'] as const)('%s 拒绝立即禁用；旧 GET 不能恢复编辑权限', async code => {
    const { source, read, save, setRows } = fixture()
    const staleRows = [saved('a', 1, null), saved('b', 2, null)]
    setRows(staleRows)
    await source.refresh()
    source.edit('a', first)
    source.edit('b', second)

    let releaseOld!: () => void
    let releaseFresh: (() => void) | undefined
    read.mockImplementationOnce(() => new Promise(resolve => { releaseOld = () => resolve(ok(staleRows)) }))
    read.mockImplementationOnce(() => new Promise(resolve => {
      releaseFresh = () => resolve(code === 'forbidden' ? { ok: false, code } : ok([
        ...(code === 'unreadable' ? [{ agentId: 'a', error: 'unreadable' as const }] : []),
        saved('b', 2, null),
      ]))
    }))
    const old = source.refresh()
    await Promise.resolve()
    expect(read).toHaveBeenCalledTimes(2)
    save.mockResolvedValueOnce({ ok: false, code })
    const rejected = source.save('a')
    await Promise.resolve()
    const immediate = source.getSnapshot()
    releaseOld()
    await old
    const afterOld = source.getSnapshot()
    await Promise.resolve()
    releaseFresh?.()
    await rejected

    expect(read).toHaveBeenCalledTimes(3)
    expect(save).toHaveBeenCalledTimes(1)
    for (const snapshot of [immediate, afterOld, source.getSnapshot()]) {
      expect(canEditPreference(snapshot, 'a')).toBe(false)
      expect(preferenceSaveBlocker(snapshot, 'a', available)).toBeDefined()
      expect(canEditPreference(snapshot, 'b')).toBe(code !== 'forbidden')
      expect(snapshot.edits.get('a')).toMatchObject({ status: 'error', code, draft: { selection: first } })
      expect(snapshot.edits.get('b')?.draft?.selection).toEqual(second)
    }
  })

  it('403 后读取失败时，另一张卡更早发出的 200 回包也不能解锁偏好', async () => {
    const { source, read, save } = fixture()
    await source.refresh()
    source.edit('a', first)
    source.edit('b', second)

    let settleOldWrite!: () => void
    save.mockImplementationOnce(() => new Promise(resolve => { settleOldWrite = () => resolve(ok(saved('b', 3, second))) }))
    const oldWrite = source.save('b')
    save.mockResolvedValueOnce({ ok: false, code: 'forbidden' })
    read.mockResolvedValueOnce({ ok: false, code: 'transport' })
    await source.save('a')

    let authorize!: () => void
    read.mockImplementationOnce(() => new Promise(resolve => {
      authorize = () => resolve(ok([saved('a', 0, null), saved('b', 3, second)]))
    }))
    const retry = source.refresh()
    await Promise.resolve()
    settleOldWrite()
    await oldWrite
    const beforeAuthorization = source.getSnapshot()
    authorize()
    await retry

    expect(beforeAuthorization.read).toEqual({ status: 'error', code: 'forbidden' })
    expect(canEditPreference(beforeAuthorization, 'b')).toBe(false)
    expect(canEditPreference(source.getSnapshot(), 'b')).toBe(true)
  })

  it('列表刷新看到新修订即要求核对，损坏的其他档案不能写入', async () => {
    const { source, save, setRows } = fixture()
    await source.refresh()
    source.edit('a', first)
    setRows([saved('a', 1, second), { agentId: 'b', error: 'unreadable' }])
    await source.refresh()
    source.edit('b', second)
    await source.save('a')
    await source.save('b')
    expect(save).not.toHaveBeenCalled()
    expect(source.getSnapshot().edits.get('a')).toMatchObject({ status: 'conflict', checked: true })
    expect(source.getSnapshot().edits.has('b')).toBe(false)
  })

  it('一次迟到的列表读取不能撤销该卡已确认的写入', async () => {
    const { source, read } = fixture()
    await source.refresh()
    source.edit('a', first)
    let done: ((rows: ModelPreferenceRow[]) => void) | undefined
    read.mockImplementationOnce(() => new Promise(resolve => { done = rows => resolve(ok(rows)) }))
    const pending = source.refresh()
    await source.save('a')
    done?.([saved('a', 0, null), saved('b', 3, second)])
    await pending
    expect(source.getSnapshot().rows.get('a')).toEqual(saved('a', 1, first))
    expect(source.getSnapshot().rows.get('b')).toEqual(saved('b', 3, second))
  })

  it('重连后只在旧 POST 结算后回读核对，不采纳旧代回包', async () => {
    const { source, read, save } = fixture()
    await source.refresh()
    source.edit('a', first)
    source.edit('b', second)
    let done!: () => void
    save.mockImplementationOnce(() => new Promise(resolve => { done = () => resolve(ok(saved('a', 1, first))) }))
    const pending = source.save('a')
    await source.reset()
    const beforeSettlement = source.getSnapshot()
    source.rebase('a')
    source.discard('a')

    let atFreshRead: ReturnType<typeof source.getSnapshot> | undefined
    read.mockImplementationOnce(async () => {
      atFreshRead = source.getSnapshot()
      return ok([saved('a', 2, second), saved('b', 2, null)])
    })
    done()
    await pending

    expect(beforeSettlement.edits.get('a')).toMatchObject({ status: 'unknown', checked: false })
    expect(atFreshRead?.rows.get('a')).toEqual(saved('a', 0, null))
    expect(atFreshRead?.edits.get('a')).toMatchObject({ status: 'unknown', checked: false })
    expect(source.getSnapshot().rows.get('a')).toEqual(saved('a', 2, second))
    expect(source.getSnapshot().edits.get('a')).toMatchObject({ status: 'unknown', checked: true, draft: { selection: first } })
    expect(source.getSnapshot().edits.get('b')?.draft?.selection).toEqual(second)
    expect(read).toHaveBeenCalledTimes(3)
    expect(save).toHaveBeenCalledOnce()
  })

  it('下架或目录出错保留原值，拦截非空草稿而仍能显式清空', async () => {
    const { source, save, setRows, setCatalog } = fixture()
    setRows([saved('a', 4, second)])
    await source.refresh()
    source.edit('a', first)
    setCatalog({ status: 'error', error: 'timeout' })
    await source.save('a')
    expect(save).not.toHaveBeenCalled()
    expect(source.getSnapshot().rows.get('a')).toEqual(saved('a', 4, second))
    source.edit('a', null)
    await source.save('a')
    expect(save.mock.calls[0]?.[0]).toEqual({ agentId: 'a', expectedModelRevision: 4, selection: null })
  })

  it('分提供方查名称和不拆斜杠的 ID，不合并同名条目', () => {
    expect(groupedModels(available.catalog, 'same').map(group => group.id)).toEqual([first.provider, second.provider])
    expect(groupedModels(available.catalog, 'two org/same').map(group => group.id)).toEqual([second.provider])
  })
})
