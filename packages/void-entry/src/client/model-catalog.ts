import type { Context } from './context-types.js'
import type { ModelSelection } from './model-preference-protocol.js'

export interface ModelReasoningEffort {
  readonly id: string
  readonly name: string
  readonly description?: string
}

export interface ModelCatalogModel {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly reasoning?: {
    readonly efforts: readonly ModelReasoningEffort[]
    readonly defaultEffort?: string
  }
}

export interface ModelCatalog {
  readonly default: ModelSelection
  readonly routableProviders: readonly string[]
  readonly groups: readonly {
    readonly id: string
    readonly name: string
    readonly models: readonly ModelCatalogModel[]
  }[]
  readonly failures: readonly {
    readonly id: string
    readonly name: string
    readonly message: string
  }[]
}

export type CatalogState =
  | { readonly status: 'idle' | 'loading'; readonly catalog?: never; readonly error?: never }
  | { readonly status: 'ready'; readonly catalog: ModelCatalog; readonly error?: never }
  | { readonly status: 'error'; readonly catalog?: never; readonly error: string }

export interface ModelCatalogSource {
  snapshot(): CatalogState
  subscribe(listener: () => void): () => void
  /** Share the current load; read failures are published in the snapshot. */
  load(): Promise<void>
  /** Discard the current catalog and any outstanding replies; do not request again yet. */
  invalidate(): void
  dispose(): void
}

const HOST_EVENTS = [
  'llm/adapters-updated', 'llm/models-updated', 'settings/document-updated',
  'credentials/record-updated', 'credentials/reference-updated',
] as const
const RESET = 'connection/reset'
type HostEvent = typeof HOST_EVENTS[number]
type CatalogEvent = typeof RESET | HostEvent

type CatalogMethod = () => Promise<unknown>
interface CatalogRemote {
  readonly models?: { readonly catalog?: CatalogMethod }
  readonly session?: { readonly modelCatalog?: CatalogMethod }
  $on?(event: HostEvent, listener: () => void): () => void
}

function readCatalog(ctx: Context, remote: CatalogRemote | undefined): Promise<unknown> {
  // Newer Gateways expose Cordis child services; reading their associated properties would require inject.
  const models = (ctx.get('remote.models') as CatalogRemote['models'])
    ?? (remote !== undefined && 'models' in remote ? remote.models : undefined)
  const catalog = models?.catalog
  if (typeof catalog === 'function') return catalog.call(models)
  const session = (ctx.get('remote.session') as CatalogRemote['session'])
    ?? (remote !== undefined && 'session' in remote ? remote.session : undefined)
  const modelCatalog = session?.modelCatalog
  if (typeof modelCatalog === 'function') return modelCatalog.call(session)
  throw new Error('宿主未提供模型目录读取能力')
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function id(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function optionalText(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string'
}

function arrayOf(value: unknown, check: (item: unknown) => boolean): boolean {
  if (!Array.isArray(value)) return false
  for (const item of value) if (!check(item)) return false
  return true
}

function named(value: unknown): value is Record<string, unknown> & { id: string; name: string } {
  return record(value) && id(value.id) && typeof value.name === 'string'
}

function modelRow(value: unknown): boolean {
  if (!named(value) || !optionalText(value.description)) return false
  const { reasoning } = value
  return reasoning === undefined || (record(reasoning)
    && (reasoning.defaultEffort === undefined || id(reasoning.defaultEffort))
    && arrayOf(reasoning.efforts, effort => named(effort) && optionalText(effort.description)))
}

function modelCatalog(value: unknown): value is ModelCatalog {
  return record(value) && record(value.default)
    && typeof value.default.provider === 'string' && typeof value.default.model === 'string'
    && optionalText(value.default.reasoningEffort)
    && arrayOf(value.routableProviders, id)
    && arrayOf(value.groups, group => named(group) && arrayOf(group.models, modelRow))
    && arrayOf(value.failures, failure => named(failure) && typeof failure.message === 'string')
}

function parseReply(reply: unknown): ModelCatalog {
  if (record(reply)) {
    if (reply.ok === true && modelCatalog(reply.value)) return reply.value
    if (reply.ok === false && record(reply.error) && id(reply.error.code) && typeof reply.error.message === 'string') {
      throw new Error(`${reply.error.code}: ${reply.error.message}`)
    }
  }
  throw new Error('宿主返回的模型目录格式无效')
}

/** One lazy catalog per registration, shared by all of its cards. */
export function createModelCatalogSource(ctx: Context): ModelCatalogSource {
  const idle = { status: 'idle' } as const
  const listeners = new Set<() => void>()
  let state: CatalogState = idle
  let inflight: Promise<void> | undefined
  let generation = 0
  let disposed = false
  const forwarded: (() => void)[] = []

  function publish(next: CatalogState): void {
    if (state === next) return
    state = next
    for (const listener of [...listeners]) {
      try { listener() } catch (error) { console.error('[void-entry] 模型目录订阅方异常', error) }
    }
  }

  function invalidate(): void {
    if (disposed) return
    generation += 1
    inflight = undefined
    publish(idle)
  }

  function stopForwarded(): void {
    for (const stop of forwarded.splice(0)) stop()
  }

  // The local bus carries connection resets; stock Web hosts forward model input changes through Remote Events.
  const events = ctx as Context & { on(event: CatalogEvent, listener: () => void): () => void }
  const stopLocal = [
    events.on(RESET, () => { stopForwarded(); invalidate() }),
    ...HOST_EVENTS.map(event => events.on(event, invalidate)),
  ]

  function watchForwarded(remote: CatalogRemote | undefined): void {
    if (forwarded.length > 0 || typeof remote?.$on !== 'function') return
    const connection = ctx.get('connection') as { readonly interactions?: string } | undefined
    if (connection?.interactions === 'none') return
    try {
      for (const event of HOST_EVENTS) forwarded.push(remote.$on(event, invalidate))
    } catch (error) {
      stopForwarded()
      throw error
    }
  }

  function load(): Promise<void> {
    if (disposed || state.status === 'ready') return Promise.resolve()
    if (inflight !== undefined) return inflight
    const started = generation
    // Reserve before publishing loading so a subscriber can reenter load without starting another RPC.
    const operation = Promise.resolve().then(async () => {
      if (started !== generation) return
      let next: CatalogState
      try {
        const remote = ctx.get('remote') as CatalogRemote | undefined
        watchForwarded(remote)
        const reply = await readCatalog(ctx, remote)
        if (started !== generation) return
        next = { status: 'ready', catalog: parseReply(reply) }
      } catch (error) {
        const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
        next = { status: 'error', error: message || '模型目录读取失败' }
      }
      if (started !== generation) return
      inflight = undefined
      publish(next)
    })
    inflight = operation
    publish({ status: 'loading' })
    return operation
  }

  return {
    snapshot: () => state,
    subscribe(listener) {
      if (!disposed) listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    load,
    invalidate,
    dispose() {
      if (disposed) return
      listeners.clear()
      invalidate()
      disposed = true
      stopForwarded()
      for (const stop of stopLocal) stop()
    },
  }
}

/** Provider/model is one route; both opaque IDs may contain slashes. */
export function routeKey(selection: Pick<ModelSelection, 'provider' | 'model'>): string {
  return JSON.stringify([selection.provider, selection.model])
}

/** Offer the native picker's levels without changing any selected or default effort. */
export function modelEfforts(provider: string, model: ModelCatalogModel | undefined): readonly ModelReasoningEffort[] {
  const reasoning = model?.reasoning
  if (reasoning === undefined) return []
  return (provider === 'deepseek-account' || provider === 'deepseek-official') && reasoning.defaultEffort !== 'off'
    ? reasoning.efforts.filter(effort => effort.id !== 'off')
    : reasoning.efforts
}

