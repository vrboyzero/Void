import { describe, expect, it } from 'vitest'
import {
  MODEL_PREFERENCES_PATH, MODEL_PREFERENCES_READ_PATH,
  parseModelPreferencesResponse, parseSaveModelPreferenceInput, parseSavedModelPreferenceResponse,
} from '../src/client/model-preference-protocol.js'

const agentId = 'a/1'
const selection = { provider: ' Provider/A ', model: 'Route:model' }
const save = { agentId, expectedModelRevision: 0, selection }
const row = { agentId, preference: { modelRevision: 0, selection } }
const unreadable = { agentId: 'b', error: 'unreadable' }

describe('model preference wire protocol', () => {
  it('uses distinct exact paths for buffered reads and streaming saves', () => {
    expect(MODEL_PREFERENCES_PATH).toBe('/api/void/model-preferences')
    expect(MODEL_PREFERENCES_READ_PATH).toBe('/api/void/model-preferences/read')
  })

  it('preserves opaque ids, omitted effort, explicit off, and clearing', () => {
    expect(parseSaveModelPreferenceInput(save)).toStrictEqual(save)
    for (const next of [{ ...selection, reasoningEffort: 'off' }, null]) {
      const input = { ...save, selection: next }
      expect(parseSaveModelPreferenceInput(input)).toStrictEqual(input)
    }
    const max = { ...save, agentId: 'a'.repeat(1024), expectedModelRevision: Number.MAX_SAFE_INTEGER }
    expect(parseSaveModelPreferenceInput(max)).toStrictEqual(max)
  })

  it.each([
    { ...save, sessionId: 's' }, { agentId, expectedModelRevision: 0 },
    { ...save, agentId: ' ' }, { ...save, agentId: 'a'.repeat(1025) },
    { ...save, agentId: 'a\u0000b' }, { ...save, agentId: 'a\u0085b' },
    { ...save, expectedModelRevision: -1 }, { ...save, expectedModelRevision: 1.5 },
    { ...save, expectedModelRevision: Number.MAX_SAFE_INTEGER + 1 }, { ...save, expectedModelRevision: '0' },
    { ...save, selection: { ...selection, route: 'extra' } },
    { ...save, selection: { ...selection, reasoningEffort: null } },
    { ...save, selection: { ...selection, reasoningEffort: undefined } },
  ])('rejects malformed saves %#', value => {
    expect(parseSaveModelPreferenceInput(value)).toBeUndefined()
  })

  it('decodes empty and mixed lists', () => {
    expect(parseModelPreferencesResponse({ preferences: [] })).toStrictEqual([])
    expect(parseModelPreferencesResponse({ preferences: [row, unreadable] })).toStrictEqual([row, unreadable])
  })

  it.each([
    { preferences: [row, { agentId, error: 'unreadable' }] }, { preferences: [row, row] },
    { preferences: [{ ...unreadable, reason: 'private' }] }, { preferences: [{ ...unreadable, error: 'missing' }] },
    { preferences: [{ ...row, preference: { modelRevision: 0 } }] }, { preferences: [row], count: 1 }, { preferences: {} },
  ])('rejects malformed list envelopes or rows %#', value => {
    expect(parseModelPreferencesResponse(value)).toBeUndefined()
  })

  it('only accepts a strict saved-result envelope', () => {
    expect(parseSavedModelPreferenceResponse({ result: row })).toStrictEqual(row)
    expect(parseSavedModelPreferenceResponse(row)).toBeUndefined()
    expect(parseSavedModelPreferenceResponse({ result: unreadable })).toBeUndefined()
    expect(parseSavedModelPreferenceResponse({ result: row, extra: true })).toBeUndefined()
    expect(parseSavedModelPreferenceResponse({ result: { ...row, preference: { ...row.preference, modelRevision: -1 } } })).toBeUndefined()
    expect(parseSavedModelPreferenceResponse({ result: { ...row, preference: { ...row.preference, schemaVersion: 1 } } })).toBeUndefined()
  })
})
