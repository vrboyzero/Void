import type { Context } from '@deepseek-ai/cordis'
import {
  MODEL_PREFERENCES_PATH, MODEL_PREFERENCES_READ_PATH,
  parseModelPreferencesResponse, parseSaveModelPreferenceInput, parseSavedModelPreferenceResponse,
  type SaveModelPreferenceInput,
} from './client/model-preference-protocol.js'

interface PreferenceService {
  listModelPreferences(): Promise<unknown>
  saveModelPreference(input: SaveModelPreferenceInput): Promise<unknown>
}

interface ConnectionFetch {
  register(route: {
    readonly path: string
    readonly methods: readonly ('GET' | 'POST')[]
    readonly requestBody: 'buffered' | 'streaming'
    fetch(request: Request): Promise<Response>
  }): () => void | Promise<void>
}

const MAX_BODY_BYTES = 8192
const STATUS = { invalid: 400, 'not-found': 404, conflict: 409, unreadable: 422, locked: 423 } as const
const JSON_CONTENT_TYPE = /^application\/json(?:[ \t]*;[ \t]*charset[ \t]*=[ \t]*(?:utf-8|"utf-8"))?$/i

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function reply(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
}

function unavailable(): Response {
  return reply({ error: 'unavailable' }, 503)
}

function failure(error: unknown): Response {
  const code = record(error) ? error.code : undefined
  if (typeof code === 'string' && Object.hasOwn(STATUS, code)) {
    return reply({ error: code }, STATUS[code as keyof typeof STATUS])
  }
  return reply({ error: 'internal' }, 500)
}

async function list(request: Request, service: PreferenceService, lifetime: AbortSignal): Promise<Response> {
  const signal = AbortSignal.any([request.signal, lifetime])
  if (signal.aborted) return unavailable()
  try {
    const preferences = await service.listModelPreferences()
    if (signal.aborted) return unavailable()
    const checked = parseModelPreferencesResponse({ preferences })
    return checked === undefined ? reply({ error: 'internal' }, 500) : reply({ preferences: checked })
  } catch (error) {
    return signal.aborted ? unavailable() : failure(error)
  }
}

async function save(request: Request, service: PreferenceService, lifetime: AbortSignal): Promise<Response> {
  const signal = AbortSignal.any([request.signal, lifetime])
  if (signal.aborted) return unavailable()
  if (!JSON_CONTENT_TYPE.test(request.headers.get('content-type') ?? '')) {
    return reply({ error: 'unsupported-media-type' }, 415)
  }
  let body: Uint8Array | undefined
  try {
    body = await readBounded(request, signal)
  } catch {
    return signal.aborted ? unavailable() : reply({ error: 'invalid' }, 400)
  }
  if (signal.aborted) return unavailable()
  if (body === undefined) return reply({ error: 'too-large' }, 413)
  let input: SaveModelPreferenceInput | undefined
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body)
    input = parseSaveModelPreferenceInput(JSON.parse(text))
  } catch { return reply({ error: 'invalid' }, 400) }
  if (input === undefined) return reply({ error: 'invalid' }, 400)
  if (signal.aborted) return unavailable()
  // Once admitted, finish the atomic save and report its outcome even if the caller disconnects.
  try {
    const result = await service.saveModelPreference(input)
    const checked = parseSavedModelPreferenceResponse({ result })
    return checked === undefined || checked.agentId !== input.agentId
      ? reply({ error: 'internal' }, 500)
      : reply({ result: checked })
  } catch (error) { return failure(error) }
}

async function readBounded(request: Request, signal: AbortSignal): Promise<Uint8Array | undefined> {
  if (request.body === null) return new Uint8Array()
  const reader = request.body.getReader()
  const buffer = new Uint8Array(MAX_BODY_BYTES)
  let length = 0
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    if (signal.aborted) return new Uint8Array()
    while (true) {
      const chunk = await reader.read()
      if (signal.aborted) return new Uint8Array()
      if (chunk.done) return buffer.subarray(0, length)
      if (chunk.value.byteLength > MAX_BODY_BYTES - length) return undefined
      buffer.set(chunk.value, length)
      length += chunk.value.byteLength
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    // The carrier closes the remaining upload after receiving the error response.
    reader.releaseLock()
  }
}

/** Connection exact Fetch performs owner admission before invoking these callbacks. */
export function bindModelPreferenceRoute(ctx: Context): void {
  ctx.inject(['connection', 'voidSoul'], scope => {
    const connection = scope.get('connection') as { readonly fetch?: Partial<ConnectionFetch> } | undefined
    const service = scope.get('voidSoul') as Partial<PreferenceService> | undefined
    if (typeof connection?.fetch?.register !== 'function'
      || typeof service?.listModelPreferences !== 'function' || typeof service.saveModelPreference !== 'function') {
      console.warn('[void-entry] 档案模型偏好不可用，宿主缺少已认证 Fetch 或档案服务能力')
      return
    }
    const carrier = connection.fetch as ConnectionFetch
    const preferences = service as PreferenceService
    scope.effect(function* () {
      const lifetime = new AbortController()
      const inFlight = new Set<Promise<Response>>()
      yield async () => {
        lifetime.abort()
        await Promise.allSettled(inFlight)
      }
      yield carrier.register({
        path: MODEL_PREFERENCES_READ_PATH,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: request => list(request, preferences, lifetime.signal),
      })
      yield carrier.register({
        path: MODEL_PREFERENCES_PATH,
        methods: ['POST'],
        requestBody: 'streaming',
        fetch(request) {
          const operation = save(request, preferences, lifetime.signal)
          inFlight.add(operation)
          const remove = () => { inFlight.delete(operation) }
          void operation.then(remove, remove)
          return operation
        },
      })
      yield () => { lifetime.abort() }
    }, 'void-entry: model preferences')
  })
}
