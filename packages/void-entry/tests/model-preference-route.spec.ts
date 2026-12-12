import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MODEL_PREFERENCES_PATH, MODEL_PREFERENCES_READ_PATH, type ModelPreferenceRow,
  type SaveModelPreferenceInput, type SavedModelPreference,
} from '../src/client/model-preference-protocol.js'
import { bindModelPreferenceRoute } from '../src/model-preference-route.js'
import * as VoidEntry from '../src/index.js'

interface ExactRoute {
  path: string
  methods: readonly string[]
  requestBody: 'buffered' | 'streaming'
  fetch(request: Request): Promise<Response>
}

const rows: ModelPreferenceRow[] = [
  { agentId: 'soul-1', preference: { modelRevision: 0, selection: null } },
  { agentId: 'soul-2', error: 'unreadable' },
]
const input: SaveModelPreferenceInput = { agentId: 'soul-1', expectedModelRevision: 0, selection: null }
const readUrl = `http://void.local${MODEL_PREFERENCES_READ_PATH}`
const saveUrl = `http://void.local${MODEL_PREFERENCES_PATH}`

let context: Context | undefined
afterEach(async () => { await context?.fiber.dispose(); context = undefined })

function registry() {
  const routes = new Map<string, ExactRoute>()
  const connection = { fetch: { register: vi.fn((route: ExactRoute) => {
    if (routes.has(route.path)) throw new Error('duplicate exact route')
    routes.set(route.path, route)
    return async () => { routes.delete(route.path) }
  }) } }
  return { routes, connection }
}

async function boot(carrier: unknown, list = async (): Promise<unknown> => rows, entryModule: object = { apply: bindModelPreferenceRoute }) {
  const ctx = context = new Context()
  const save = vi.fn(async ({ agentId, expectedModelRevision, selection }: SaveModelPreferenceInput): Promise<SavedModelPreference> => ({
    agentId, preference: { modelRevision: expectedModelRevision + 1, selection },
  }))
  const rawRegister = vi.fn(() => () => {})
  await ctx.plugin(Loader)
  const modules = new Map<string, object>([
    ['entry', entryModule],
    ['carrier', { apply(scope: Context) { scope.provide('connection', carrier) } }],
    ['soul', { apply(scope: Context) { scope.provide('voidSoul', { listModelPreferences: list, saveModelPreference: save }) } }],
    ['raw-web', { apply(scope: Context) { scope.provide('webServer', { register: rawRegister }) } }],
  ])
  ctx.loader.internal = {
    version: 'v2',
    async import(name: string) {
      const plugin = modules.get(name)
      if (plugin === undefined) throw new Error(`unexpected Loader import: ${name}`)
      return plugin
    },
  } as NonNullable<typeof ctx.loader.internal>
  const entry = await ctx.loader.create({ name: 'entry' })
  return { ctx, entry, save, rawRegister }
}

async function mount(list?: () => Promise<unknown>) {
  const { routes, connection } = registry()
  const { ctx, entry, save } = await boot(connection, list)
  await ctx.loader.create({ name: 'carrier' })
  await ctx.loader.create({ name: 'soul' })
  await expect.poll(() => routes.size).toBe(2)
  return { ctx, entry, routes, save, read: routes.get(MODEL_PREFERENCES_READ_PATH)!, write: routes.get(MODEL_PREFERENCES_PATH)! }
}

function post(body: BodyInit, headers: Record<string, string> = {}, signal?: AbortSignal): Request {
  return new Request(saveUrl, { method: 'POST', body, signal, duplex: 'half', headers: { 'content-type': 'application/json', ...headers } })
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

describe('Connection model preferences', () => {
  it('registers and removes routes through the real VoidEntry service', async () => {
    const { routes, connection } = registry()
    const { ctx, entry } = await boot(connection, undefined, VoidEntry)
    await ctx.loader.create({ name: 'carrier' })
    await ctx.loader.create({ name: 'soul' })
    await expect.poll(() => routes.size).toBe(2)
    expect(ctx.get('voidSuite')).toBeInstanceOf(VoidEntry.VoidSuite)
    expect((await routes.get(MODEL_PREFERENCES_READ_PATH)!.fetch(new Request(readUrl))).status).toBe(200)
    await ctx.loader.remove(entry)
    expect(routes.size).toBe(0)
  })

  it('rolls back the read route when the save route is already registered', async () => {
    const { routes, connection } = registry()
    const existing: ExactRoute = {
      path: MODEL_PREFERENCES_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      async fetch() { return new Response('existing') },
    }
    routes.set(existing.path, existing)
    const { ctx } = await boot(connection)
    await ctx.loader.create({ name: 'carrier' })
    await ctx.loader.create({ name: 'soul' })
    await expect.poll(() => connection.fetch.register.mock.calls.length).toBe(2)
    await expect.poll(() => routes.has(MODEL_PREFERENCES_READ_PATH)).toBe(false)
    expect(routes.get(MODEL_PREFERENCES_PATH)).toBe(existing)
  })

  it('follows late Loader services and removes routes on service or entry unload', async () => {
    const { routes, connection } = registry()
    const { ctx, entry, rawRegister } = await boot(connection)
    await ctx.loader.create({ name: 'raw-web' })
    const carrier = await ctx.loader.create({ name: 'carrier' })
    expect(routes.size).toBe(0)
    const soul = await ctx.loader.create({ name: 'soul' })
    await expect.poll(() => routes.size).toBe(2)
    const read = routes.get(MODEL_PREFERENCES_READ_PATH)!
    expect(read).toMatchObject({ methods: ['GET'], requestBody: 'buffered' })
    expect(routes.get(MODEL_PREFERENCES_PATH)).toMatchObject({ methods: ['POST'], requestBody: 'streaming' })
    expect(rawRegister).not.toHaveBeenCalled()
    const response = await read.fetch(new Request(readUrl))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ preferences: rows })
    await ctx.loader.remove(soul)
    await expect.poll(() => routes.size).toBe(0)
    expect((await read.fetch(new Request(readUrl))).status).toBe(503)
    await ctx.loader.create({ name: 'soul' })
    await expect.poll(() => routes.size).toBe(2)
    await ctx.loader.remove(carrier)
    await expect.poll(() => routes.size).toBe(0)
    await ctx.loader.create({ name: 'carrier' })
    await expect.poll(() => routes.size).toBe(2)
    await ctx.loader.remove(entry)
    expect(routes.size).toBe(0)
  })

  it('reports unavailable capability and never falls back to raw web registration', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { ctx, rawRegister } = await boot({})
      await ctx.loader.create({ name: 'raw-web' })
      await ctx.loader.create({ name: 'carrier' })
      await ctx.loader.create({ name: 'soul' })
      await ctx.loader.await()
      expect(rawRegister).not.toHaveBeenCalled()
      expect(warn).toHaveBeenCalled()
    } finally { warn.mockRestore() }
  })

  it('rejects invalid list output without serializing extra fields', async () => {
    const { read } = await mount(async () => [{ ...rows[0], path: 'private path' }])
    const response = await read.fetch(new Request(readUrl))
    expect(response.status).toBe(500)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ error: 'internal' })
  })

  it('preserves exact ids and split multibyte UTF-8 at exactly 8 KiB', async () => {
    const { save, write } = await mount()
    const selection = { provider: ' Route/p ', model: '模型', reasoningEffort: 'off' }
    const payload = { ...input, selection }
    const padded = new Uint8Array(8192).fill(32)
    padded.set(new TextEncoder().encode(JSON.stringify(payload)))
    const split = padded.indexOf(0xe6) + 1
    const stream = new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(padded.subarray(0, split))
      controller.enqueue(padded.subarray(split))
      controller.close()
    } })
    const response = await write.fetch(post(stream, { 'content-type': 'Application/JSON; charset="UTF-8"' }))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ result: { agentId: input.agentId, preference: { modelRevision: 1, selection } } })
    expect(save).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledWith(payload)
  })

  it('rejects an actual cumulative size above 8 KiB independently of Content-Length', async () => {
    const { save, write } = await mount()
    const cancel = vi.fn()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(4096)); controller.enqueue(new Uint8Array(4097)) }, cancel,
    })
    const response = await write.fetch(post(stream, { 'content-length': '1' }))
    expect(response.status).toBe(413)
    expect(await response.json()).toEqual({ error: 'too-large' })
    expect(cancel).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })

  it.each(['text/plain', 'application/jsonp', 'application/json, application/json', 'application/json; charset=latin1'])(
    'rejects %s before saving', async contentType => {
      const { save, write } = await mount()
      const response = await write.fetch(post(JSON.stringify(input), { 'content-type': contentType }))
      expect(response.status).toBe(415)
      expect(await response.json()).toEqual({ error: 'unsupported-media-type' })
      expect(save).not.toHaveBeenCalled()
    },
  )

  it('rejects invalid UTF-8, JSON, and unknown fields before saving', async () => {
    const { save, write } = await mount()
    const invalidUtf8 = new TextEncoder().encode(JSON.stringify(input))
    invalidUtf8[invalidUtf8.indexOf(0x73)] = 0xff
    for (const body of [invalidUtf8, '{', JSON.stringify({ ...input, sessionId: 'session-1' })]) {
      const response = await write.fetch(post(body))
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ error: 'invalid' })
    }
    expect(save).not.toHaveBeenCalled()
  })

  it.each([
    ['invalid', 400], ['not-found', 404], ['conflict', 409], ['unreadable', 422], ['locked', 423], ['EIO', 500],
  ] as const)('sanitizes service error %s', async (code, status) => {
    const { save, write } = await mount()
    save.mockRejectedValueOnce(Object.assign(new Error('private server path'), { code }))
    const response = await write.fetch(post(JSON.stringify(input)))
    expect(response.status).toBe(status)
    expect(await response.json()).toEqual({ error: status === 500 ? 'internal' : code })
  })

  it('rejects a wrong id or extra fields in a save response', async () => {
    const { save, write } = await mount()
    const preference = { modelRevision: 1, selection: null }
    for (const result of [{ agentId: 'different-id', preference }, { agentId: input.agentId, preference, path: 'private path' }]) {
      save.mockResolvedValueOnce(result)
      const response = await write.fetch(post(JSON.stringify(input)))
      expect(response.status).toBe(500)
      expect(await response.json()).toEqual({ error: 'internal' })
    }
  })

  it('cancels a pending read during unload before admitting any write', async () => {
    const { ctx, entry, save, write } = await mount()
    const reading = deferred()
    const cancel = vi.fn()
    const body = new ReadableStream<Uint8Array>({ pull: reading.resolve, cancel }, { highWaterMark: 0 })
    const waiting = write.fetch(post(body))
    await reading.promise
    await ctx.loader.remove(entry)
    expect((await waiting).status).toBe(503)
    expect(cancel).toHaveBeenCalledOnce()
    expect(save).not.toHaveBeenCalled()
  })

  it('lets an admitted save settle despite caller cancellation', async () => {
    const { save, write } = await mount()
    const started = deferred()
    const committed = deferred()
    save.mockImplementationOnce(async () => {
      started.resolve()
      await committed.promise
      return { agentId: input.agentId, preference: { modelRevision: 1, selection: null } }
    })
    const abort = new AbortController()
    const onReply = vi.fn()
    const reply = write.fetch(post(JSON.stringify(input), {}, abort.signal)).then(response => {
      onReply(response.status)
      return response
    })
    await started.promise
    abort.abort()
    try {
      await Promise.resolve()
      expect(onReply).not.toHaveBeenCalled()
    } finally { committed.resolve() }
    expect((await reply).status).toBe(200)
    expect(save).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledWith(input)
  })

  it('drains admitted saves before entry disposal resolves', async () => {
    const { ctx, entry, save, write } = await mount()
    const started = deferred()
    const committed = deferred()
    save.mockImplementationOnce(async () => {
      started.resolve()
      await committed.promise
      return { agentId: input.agentId, preference: { modelRevision: 1, selection: null } }
    })
    const reply = write.fetch(post(JSON.stringify(input)))
    await started.promise
    const disposed = vi.fn()
    const disposing = ctx.loader.remove(entry).then(disposed)
    try {
      await new Promise(resolve => setImmediate(resolve))
      expect(disposed).not.toHaveBeenCalled()
    } finally { committed.resolve() }
    await disposing
    expect((await reply).status).toBe(200)
    expect(disposed).toHaveBeenCalledOnce()
  })
})
