import { Context, Service } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import {
  createModelCatalogSource,
  modelEfforts,
  routeKey,
  type ModelCatalog,
} from '../src/client/model-catalog.js'

const model = {
  id: 'org/model',
  name: '同名模型',
  reasoning: {
    defaultEffort: 'max',
    efforts: [{ id: 'off', name: 'Off' }, { id: 'max', name: 'Max', description: 'Maximum' }],
  },
}
const catalog: ModelCatalog = {
  default: { provider: 'deepseek-official', model: model.id },
  routableProviders: ['deepseek-official', 'external'],
  groups: [
    { id: 'deepseek-official', name: 'DeepSeek', models: [model] },
    { id: 'external', name: 'External', models: [{ id: model.id, name: model.name }] },
  ],
  failures: [{ id: 'broken', name: 'Broken', message: 'provider unavailable' }],
}
const emptyCatalog: ModelCatalog = { ...catalog, routableProviders: [], groups: [], failures: [] }
const success = (value: ModelCatalog = catalog) => ({ ok: true, value })

function deferred() {
  let settle!: (value: unknown) => void
  const promise = new Promise<unknown>(resolve => { settle = resolve })
  return { promise, settle }
}

function eventBus() {
  const listeners = new Map<string, () => void>()
  return {
    on(event: string, listener: () => void) {
      listeners.set(event, listener)
      return () => { listeners.delete(event) }
    },
    emit(event: string) { listeners.get(event)?.() },
    events: () => [...listeners.keys()],
  }
}

function fixture(remote?: object) {
  const local = eventBus()
  const forwarded = eventBus()
  const face = remote === undefined ? undefined : { ...remote, $on: forwarded.on }
  const ctx = { get: (key: string) => key === 'remote' ? face : undefined, on: local.on }
  return { source: createModelCatalogSource(ctx as Context), local, forwarded }
}

const HOST_EVENTS = [
  'llm/adapters-updated', 'llm/models-updated', 'settings/document-updated',
  'credentials/record-updated', 'credentials/reference-updated',
]

describe('共享模型目录', () => {
  it('首次 load 才请求；并发、订阅重入与后续已命中读共享同一份目录', async () => {
    const pending = deferred()
    const rpc = vi.fn(() => pending.promise)
    const { source } = fixture({ models: { catalog: rpc } })
    const listener = vi.fn(() => {
      if (source.snapshot().status === 'loading') void source.load()
    })
    const stop = source.subscribe(listener)
    expect(source.snapshot()).toEqual({ status: 'idle' })
    expect(rpc).not.toHaveBeenCalled()
    const first = source.load()
    expect(source.load()).toBe(first)
    expect(source.snapshot()).toEqual({ status: 'loading' })
    pending.settle(success())
    await first
    const ready = source.snapshot()
    await source.load()
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledWith()
    expect(source.snapshot()).toBe(ready)
    expect(ready).toEqual({ status: 'ready', catalog })
    expect(listener).toHaveBeenCalledTimes(2)
    stop()
    source.invalidate()
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('仅缺少新版方法时选用无参旧方法，保留 receiver', async () => {
    const session = { marker: 'session', modelCatalog: vi.fn(function (this: { marker: string }) {
      expect(this.marker).toBe('session')
      return Promise.resolve(success(emptyCatalog))
    }) }
    const { source } = fixture({ models: {}, session })
    await source.load()
    expect(session.modelCatalog).toHaveBeenCalledWith()
    expect(source.snapshot()).toEqual({ status: 'ready', catalog: emptyCatalog })
  })

  it('可从实际 Cordis 关联服务读取，不要求调用插件 inject 该 namespace', async () => {
    class Remote extends Service {
      constructor(ctx: Context) { super(ctx, 'remote') }
    }
    const ctx = new Context()
    const rpc = vi.fn(async () => success())
    try {
      new Remote(ctx)
      ctx.provide('remote.models', { catalog: rpc })
      await ctx.plugin({ name: 'reader', apply: async scope => {
        const source = createModelCatalogSource(scope)
        try {
          await source.load()
          expect(source.snapshot()).toEqual({ status: 'ready', catalog })
          expect(rpc).toHaveBeenCalledTimes(1)
        } finally {
          source.dispose()
        }
      } })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('新版业务拒绝和传输失败都不回落；下一次显式 load 可重试', async () => {
    const modern = vi.fn<() => Promise<unknown>>()
      .mockResolvedValueOnce({ ok: false, error: { code: 'gateway/forbidden', message: '只读目录未授权' } })
      .mockRejectedValueOnce(new Error('网络断开'))
      .mockResolvedValueOnce(success())
    const legacy = vi.fn(async () => success())
    const { source } = fixture({ models: { catalog: modern }, session: { modelCatalog: legacy } })
    await source.load()
    expect(source.snapshot()).toEqual({ status: 'error', error: 'gateway/forbidden: 只读目录未授权' })
    await source.load()
    expect(source.snapshot()).toEqual({ status: 'error', error: '网络断开' })
    await source.load()
    expect(source.snapshot()).toEqual({ status: 'ready', catalog })
    expect(modern).toHaveBeenCalledTimes(3)
    expect(legacy).not.toHaveBeenCalled()
  })

  it('宿主未提供目录能力时明确失败', async () => {
    const { source } = fixture()
    await source.load()
    expect(source.snapshot()).toMatchObject({ status: 'error', error: expect.any(String) })
  })

  it.each([
    ['没有 Remote 结果包络', catalog],
    ['缺少目录字段', { ok: true, value: { groups: [] } }],
    ['坏路由', { ok: true, value: { ...catalog, default: { provider: null, model: 'a' } } }],
    ['坏路由提供方 ID', { ok: true, value: { ...catalog, routableProviders: [false] } }],
    ['坏等级', { ok: true, value: { ...catalog, groups: [{ id: 'p', name: 'P', models: [
      { id: 'm', name: 'M', reasoning: { efforts: [{ id: 'max', name: 42 }] } },
    ] }] } }],
    ['坏提供方失败诊断', { ok: true, value: { ...catalog, failures: [{ id: 'broken', name: 'Broken', message: 1 }] } }],
  ])('非法目录不能显示为空列表：%s', async (_label, payload) => {
    const { source } = fixture({ models: { catalog: async () => payload } })
    await source.load()
    expect(source.snapshot()).toMatchObject({ status: 'error', error: expect.any(String) })
    expect(source.snapshot().catalog).toBeUndefined()
  })

  it('未消费的宿主默认配置可以填空字符串，健康目录仍可用', async () => {
    const listed = { ...catalog, default: { provider: '', model: '', reasoningEffort: '' } }
    const { source } = fixture({ models: { catalog: async () => success(listed) } })
    await source.load()
    expect(source.snapshot()).toEqual({ status: 'ready', catalog: listed })
  })

  it('保留全部提供方失败与真实空目录的区别', async () => {
    const allFailed = { ...emptyCatalog, failures: catalog.failures }
    const { source } = fixture({ models: { catalog: async () => success(allFailed) } })
    await source.load()
    expect(source.snapshot()).toEqual({ status: 'ready', catalog: allFailed })
  })

  it('重连丢弃在途旧回包，不清掉替代请求的在途锁', async () => {
    const previous = deferred()
    const current = deferred()
    const rpc = vi.fn<() => Promise<unknown>>()
      .mockImplementationOnce(() => previous.promise)
      .mockImplementationOnce(() => current.promise)
    const { local, source } = fixture({ models: { catalog: rpc } })
    const obsolete = source.load()
    await Promise.resolve()
    expect(rpc).toHaveBeenCalledTimes(1)
    local.emit('connection/reset')
    expect(source.snapshot()).toEqual({ status: 'idle' })
    expect(rpc).toHaveBeenCalledTimes(1)
    const next = source.load()
    expect(next).not.toBe(obsolete)
    previous.settle(success())
    await obsolete
    expect(source.snapshot()).toEqual({ status: 'loading' })
    expect(source.load()).toBe(next)
    current.settle(success(emptyCatalog))
    await next
    expect(source.snapshot()).toEqual({ status: 'ready', catalog: emptyCatalog })
    expect(rpc).toHaveBeenCalledTimes(2)
  })

  it('显式失效后，旧失败也不能覆盖新结果', async () => {
    const old = deferred()
    const rpc = vi.fn<() => Promise<unknown>>()
      .mockImplementationOnce(() => old.promise)
      .mockResolvedValueOnce(success())
    const { source } = fixture({ models: { catalog: rpc } })
    const obsolete = source.load()
    await Promise.resolve()
    source.invalidate()
    await source.load()
    old.settle({ ok: false, error: { code: 'gateway/forbidden', message: '旧连接' } })
    await obsolete
    expect(source.snapshot()).toEqual({ status: 'ready', catalog })
  })

  it('所有本地与真实转发事件使目录惰性失效；卸载清除两通道和订阅者', async () => {
    const rpc = vi.fn(async () => success())
    const { local, forwarded, source } = fixture({ models: { catalog: rpc } })
    const localEvents = ['connection/reset', ...HOST_EVENTS]
    expect(local.events().sort()).toEqual([...localEvents].sort())
    for (const event of localEvents) {
      await source.load()
      const count = rpc.mock.calls.length
      local.emit(event)
      expect(source.snapshot()).toEqual({ status: 'idle' })
      expect(rpc).toHaveBeenCalledTimes(count)
    }
    for (const event of HOST_EVENTS) {
      await source.load()
      expect(forwarded.events()).toContain(event)
      forwarded.emit(event)
      expect(source.snapshot()).toEqual({ status: 'idle' })
    }
    const listener = vi.fn()
    source.subscribe(listener)
    source.dispose()
    source.dispose()
    expect(local.events()).toEqual([])
    expect(forwarded.events()).toEqual([])
    const before = rpc.mock.calls.length
    await source.load()
    expect(rpc).toHaveBeenCalledTimes(before)
    expect(listener).not.toHaveBeenCalled()
  })

  it('转发事件注册失败会清理已注册部分，并允许下次 load 完整重试', async () => {
    const local = eventBus()
    const forwarded = eventBus()
    const rpc = vi.fn(async () => success())
    let rejectRegistration = true
    const remote = {
      models: { catalog: rpc },
      $on(event: string, listener: () => void) {
        if (event === 'settings/document-updated' && rejectRegistration) {
          rejectRegistration = false
          throw new Error('事件订阅失败')
        }
        return forwarded.on(event, listener)
      },
    }
    const ctx = { get: (key: string) => key === 'remote' ? remote : undefined, on: local.on }
    const source = createModelCatalogSource(ctx as Context)
    await source.load()
    expect(source.snapshot()).toEqual({ status: 'error', error: '事件订阅失败' })
    expect(forwarded.events()).toEqual([])
    expect(rpc).not.toHaveBeenCalled()
    await source.load()
    expect(source.snapshot()).toEqual({ status: 'ready', catalog })
    expect(forwarded.events()).toEqual(HOST_EVENTS)
    expect(rpc).toHaveBeenCalledTimes(1)
    source.dispose()
    expect(forwarded.events()).toEqual([])
  })

  it('卸载也阻止已经发出的请求晚到发布', async () => {
    const pending = deferred()
    const rpc = vi.fn(() => pending.promise)
    const { source } = fixture({ models: { catalog: rpc } })
    const loading = source.load()
    await Promise.resolve()
    expect(rpc).toHaveBeenCalledTimes(1)
    source.dispose()
    pending.settle(success())
    await loading
    expect(source.snapshot()).toEqual({ status: 'idle' })
  })
})

describe('模型路由与推理等级', () => {
  it('路由键保留带斜杠的两个原值，不会混淆同名模型和斜杠边界', () => {
    const left = { provider: 'route/a', model: 'org/model' }
    expect(routeKey(left)).toBe(JSON.stringify(['route/a', 'org/model']))
    expect(routeKey(left)).not.toBe(routeKey({ provider: 'route', model: 'a/org/model' }))
    expect(routeKey(left)).not.toBe(routeKey({ provider: 'other', model: 'org/model' }))
  })

  it('仅隐藏 DeepSeek 自营两个提供方非默认的 off，不改写显式 off', () => {
    const levels = model.reasoning.efforts
    const defaultOff = { ...model, reasoning: { ...model.reasoning, defaultEffort: 'off' } }
    for (const provider of ['deepseek-account', 'deepseek-official']) {
      expect(modelEfforts(provider, model)).toEqual([levels[1]])
      expect(modelEfforts(provider, defaultOff)).toEqual(levels)
    }
    expect(modelEfforts('external', model)).toEqual(levels)
    expect(modelEfforts('external', { id: 'm', name: 'M' })).toEqual([])
    expect(defaultOff.reasoning.defaultEffort).toBe('off')
  })
})
