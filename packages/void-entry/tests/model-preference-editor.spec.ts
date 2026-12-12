import { isValidElement, type ReactElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { registerVoidAgents, VOID_AGENTS_PANEL_ID } from '../src/client/agents-panel.js'
import type { Context, VoidSlotRegisterOptions } from '../src/client/context-types.js'
import { routeKey, type CatalogState } from '../src/client/model-catalog.js'
import { createModelPreferenceSource } from '../src/client/model-preference-draft.js'
import { PreferenceFields, savedSelectionNotice } from '../src/client/model-preference-editor.js'
import type { ModelSelection } from '../src/client/model-preference-protocol.js'

const first = { provider: 'deepseek-account', model: 'org/same', reasoningEffort: 'off' }
const second = { provider: 'other/provider', model: 'org/same' }
const baseline: CatalogState = { status: 'ready', catalog: {
  default: second, routableProviders: [first.provider, second.provider],
  groups: [
    { id: first.provider, name: 'Account', models: [{ id: first.model, name: 'Same', reasoning: {
      defaultEffort: 'high', efforts: [{ id: 'high', name: '高' }, { id: 'off', name: '关闭' }],
    } }] },
    { id: second.provider, name: 'Other', models: [{ id: second.model, name: 'Same' }] },
  ],
  failures: [{ id: 'gone', name: '不可用提供方', message: 'raw upstream detail' }],
} }

interface ElementProps {
  children?: unknown
  disabled?: boolean
  value?: string
  label?: string
  onChange?(event: { currentTarget: { value: string } }): void
  onClick?(): void
}

function elements(tree: unknown): ReactElement<ElementProps>[] {
  if (Array.isArray(tree)) return tree.flatMap(elements)
  if (!isValidElement<ElementProps>(tree)) return []
  return [tree, ...elements(tree.props.children)]
}

async function fixture(selection: ModelSelection | null = first, catalog: CatalogState = baseline) {
  const save = vi.fn(async () => ({ ok: false as const, code: 'conflict' as const }))
  const actions = createModelPreferenceSource(() => catalog, {
    read: async () => ({ ok: true, value: [{ agentId: 'dagon', preference: { modelRevision: 1, selection } }] }),
    save,
  })
  await actions.refresh()
  const view = (query = '') => elements(PreferenceFields({
    agentId: 'dagon', agentName: '达贡', actions, preferences: actions.getSnapshot(), catalog, query, setQuery: vi.fn(),
    catalogSource: { snapshot: () => catalog, subscribe: () => () => {}, load: async () => {}, invalidate: () => {}, dispose: () => {} },
  }))
  return { view, actions, save }
}

describe('指派任务模型控件', () => {
  it('提供方分组与路由标识分离，同名模型换路由时清除显式等级', async () => {
    const { view, actions, save } = await fixture()
    const tree = view()
    expect(tree.filter(item => item.type === 'optgroup').map(item => item.props.label)).toEqual(['Account · deepseek-account', 'Other · other/provider'])
    const [models, effort] = tree.filter(item => item.type === 'select')
    expect(effort?.props.value).toBe('off')
    const retained = elements(effort).find(item => item.type === 'option' && item.props.value === 'off')
    expect(retained?.props.disabled).toBe(true)
    // 不是「模型不提供」，是本界面按提供方规则不列：两种原因文案要分开。
    expect(retained?.props.children).toBe('off（该提供方不展示）')
    models?.props.onChange?.({ currentTarget: { value: routeKey(second) } })
    expect(actions.getSnapshot().edits.get('dagon')?.draft?.selection).toEqual(second)
    expect(view().filter(item => item.type === 'select')).toHaveLength(1)
    expect(save).not.toHaveBeenCalled()
  })

  it('搜索不改变当前值或凭空选中另一组同名模型', async () => {
    const { view, actions } = await fixture()
    const tree = view('other/provider org/same')
    const models = tree.find(item => item.type === 'select')
    expect(models?.props.value).toBe(routeKey(first))
    // 被搜索筛掉 ≠ 模型下架：占位行不挂「当前不可用」。
    const placeholder = elements(models).find(item => item.type === 'option' && item.props.value === routeKey(first))
    expect(placeholder?.props.children).toBe('deepseek-account · org/same')
    expect(tree.filter(item => item.type === 'optgroup').map(item => item.props.label)).toEqual(['Other · other/provider'])
    expect(actions.getSnapshot().edits.size).toBe(0)
  })

  it('目录失败仍可将清除暂存，未点保存不发写请求', async () => {
    const { view, actions, save } = await fixture(first, { status: 'error', error: 'raw upstream detail' })
    const tree = view()
    const clear = tree.find(item => item.type === 'button' && item.props.children === '设为不指定')
    expect(clear?.props.disabled).toBe(false)
    clear?.props.onClick?.()
    expect(actions.getSnapshot().edits.get('dagon')?.draft?.selection).toBeNull()
    expect(save).not.toHaveBeenCalled()
  })

  it('已存偏好的三种不可用原因各有各的说法', () => {
    const catalog = baseline.catalog
    expect(savedSelectionNotice({ provider: 'gone', model: 'x' }, catalog)).toMatch(/不在目录里/)
    expect(savedSelectionNotice({ ...first, reasoningEffort: 'max' }, catalog)).toMatch(/不在该模型当前提供的等级里/)
    expect(savedSelectionNotice(first, catalog)).toMatch(/该提供方的选择器不列出它/)
    expect(savedSelectionNotice(second, catalog)).toBeUndefined()
    expect(savedSelectionNotice(null, catalog)).toBeUndefined()
    expect(savedSelectionNotice(first, undefined)).toBeUndefined()
  })

  it('注册的只读 Hook 按传入会话取投影，注销时回收目录、偏好和插槽', () => {
    const face = { getSnapshot: () => ({ next: first, lastUsed: null }), subscribe: () => () => {} }
    const resolveProjection = vi.fn(() => face)
    const binding = vi.fn((id: string) => id === 'known' ? { session: { projections: { faceOf: resolveProjection } } } : undefined)
    const onDispose = vi.fn()
    const unregister = vi.fn()
    const entries = new Map<string, VoidSlotRegisterOptions>()
    const disposers: (() => void)[] = []
    const ctx = {
      get: (name: string) => name === 'sessions' ? { binding } : undefined,
      on: () => onDispose,
      slots: {
        inject: (_key: string, apply: () => () => void) => { const dispose = apply(); disposers.push(dispose); return dispose },
        register: (options: VoidSlotRegisterOptions) => { entries.set(options.name, options); return unregister },
      },
    } as Context
    registerVoidAgents(ctx)
    const main = entries.get('main')
    expect(main?.key).toBe(VOID_AGENTS_PANEL_ID)
    expect(entries.get('sidebar.panellist')?.id).toBe(VOID_AGENTS_PANEL_ID)
    const injected = main?.inject?.()
    expect(injected?.modelPreferences).toBeDefined()
    expect(injected?.modelCatalog).toBeDefined()
    const resolve = (injected?.keyedHooks as { sessionModelSelection(id: string): unknown }).sessionModelSelection
    expect(resolve('missing')).toBeUndefined()
    expect(resolve('known')).toBe(face)
    expect(resolveProjection).toHaveBeenCalledOnce()
    expect(resolveProjection).toHaveBeenCalledWith('modelSelection')
    for (const dispose of disposers) dispose()
    expect(unregister).toHaveBeenCalledTimes(2)
    expect(onDispose).toHaveBeenCalledTimes(7)
  })
})
