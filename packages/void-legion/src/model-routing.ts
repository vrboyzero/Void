import type { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import type { ModelSelection, SoulLibrary } from "@void/void-soul";
import type { TaskPlan } from "./planner.js";
import { SubagentDispatchError } from "./subagent-compat.js";
import type { DelegationTeamMember } from "./team.js";

const SOURCES = ["task", "lane", "profile", "host-default", "parent"] as const;

/** 建 run 时冻结的选择，模型默认保持无 reasoningEffort 字段。 */
export interface TaskModelRoute extends ModelSelection {
  readonly source: (typeof SOURCES)[number];
}

export const TASK_MODEL_ROUTE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    provider: { type: "string", required: true },
    model: { type: "string", required: true },
    reasoningEffort: { type: "string" },
    source: { type: "string", required: true, enum: SOURCES },
  },
} as const;

type Route = Pick<ModelSelection, "provider" | "model">;
type ParentWithModel = Agent & { model?: { current(): ModelSelection | undefined } };

interface HostLlm {
  isModelInCatalog?(provider: string, model: string): Promise<boolean>;
  listModels(provider: string): Promise<readonly { id: string }[]>;
  resolveCallConfig(selection: ModelSelection, signal?: AbortSignal): Promise<unknown>;
}

interface HostSelectionSettings {
  allowedRoutes(): readonly Route[] | undefined;
  defaultRoute(): Route | undefined;
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isRoute(value: unknown): value is Route {
  return typeof value === "object" && value !== null
    && "provider" in value && isIdentifier(value.provider)
    && "model" in value && isIdentifier(value.model);
}

export function isTaskModelRoute(value: unknown): value is TaskModelRoute {
  return isRoute(value) && "source" in value && SOURCES.some((source) => source === value.source)
    && (!("reasoningEffort" in value) || isIdentifier(value.reasoningEffort));
}

function parentSelection(parent: ParentWithModel): ModelSelection | undefined {
  const choice = parent.model === undefined ? parent.options : parent.model.current();
  if (!isRoute(choice)) return undefined;
  const { provider, model, reasoningEffort } = choice;
  return { provider, model, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) };
}

function hostSettings(ctx: Context): HostSelectionSettings | undefined {
  const service = ctx.get("subagentModelSelection") as Partial<HostSelectionSettings> | undefined;
  return typeof service?.allowedRoutes === "function" && typeof service.defaultRoute === "function"
    ? service as HostSelectionSettings
    : undefined;
}

/**
 * 宿主默认子路由。**关闭模型选择时不算数**：宿主的 `defaultRoute()` 自己不看 `enabled`
 * （`defaultModel` 可以留着），但只在启用时才采用它；这里照同一条判定，否则关掉的配置
 * 仍会把 lane 从「继承父会话」改成宿主默认，而且拿同一个值自证授权。
 */
function hostDefault(ctx: Context): Route | undefined {
  const settings = hostSettings(ctx);
  if (settings === undefined) return undefined;
  return settings.allowedRoutes() === undefined ? undefined : settings.defaultRoute();
}

function allowedRoutes(ctx: Context, parent: Agent): readonly Route[] | undefined {
  const settings = hostSettings(ctx);
  if (settings !== undefined) return settings.allowedRoutes();

  // rc.5 的委派授权属于父会话的持久投影。
  const projections = ctx.get("sessionProjections") as {
    stateOf?(session: Agent["session"], key: string): unknown;
  } | undefined;
  const routes = projections?.stateOf?.(parent.session, "subagentModelSelectionPolicy");
  if (routes === undefined || routes === null) return undefined;
  if (!Array.isArray(routes) || !routes.every(isRoute)) {
    throw new SubagentDispatchError("父会话的子代理模型授权投影损坏");
  }
  return routes;
}

function sameRoute(left: Route, right: Route | undefined): boolean {
  return right !== undefined && left.provider === right.provider && left.model === right.model;
}

function resolveModelRef(laneId: string, ref: string, parent: Route | undefined, eligible: readonly Route[]): Route {
  const value = ref.trim();
  const qualified = value.includes("/");
  const matches = eligible.filter(({ provider, model }) => qualified
    ? value === `${provider}/${model}`
    : provider === parent?.provider && value === model);
  if (matches.length !== 1) {
    throw new SubagentDispatchError(`lane "${laneId}" 的 modelRef "${ref}" 无法唯一匹配已授权路由`);
  }
  const { provider, model } = matches[0]!;
  return { provider, model };
}

/** 只冻结最终名单的路由。旧宿主没有完整父路由时仍可原样继承。 */
export async function freezeTaskModelRoutes(
  ctx: Context,
  parent: ParentWithModel,
  roster: readonly DelegationTeamMember[],
  plan?: TaskPlan,
  signal?: AbortSignal,
): Promise<ReadonlyMap<string, TaskModelRoute>> {
  signal?.throwIfAborted();
  const soul = ctx.get("voidSoul") as Pick<SoulLibrary, "listModelPreferences"> | undefined;
  const needsPreferences = roster.some((member) => member.modelRef === undefined && member.agentId !== undefined);
  const rows = needsPreferences ? await soul?.listModelPreferences?.() : undefined;
  const preferences = new Map(rows?.map((row) => [row.agentId, row]));
  const taskOverrides = new Set(plan?.tasks.filter((task) => task.modelRef !== undefined).map((task) => task.laneId));
  const parentChoice = parentSelection(parent);
  const routes = new Map<string, TaskModelRoute>();

  for (const { laneId, agentId, modelRef } of roster) {
    if (modelRef !== undefined) {
      const eligible = allowedRoutes(ctx, parent) ?? (parentChoice === undefined ? [] : [parentChoice]);
      const selection = resolveModelRef(laneId, modelRef, parentChoice, eligible);
      routes.set(laneId, { ...selection, source: taskOverrides.has(laneId) ? "task" : "lane" });
      continue;
    }

    if (agentId !== undefined && (rows !== undefined || parent.model !== undefined)) {
      const row = preferences.get(agentId);
      if (row === undefined || !("preference" in row)) {
        throw new SubagentDispatchError(`lane "${laneId}" 无法读取档案 "${agentId}" 的模型偏好`);
      }
      if (row.preference.selection !== null) {
        routes.set(laneId, { ...row.preference.selection, source: "profile" });
        continue;
      }
    }

    const fallback = hostDefault(ctx);
    if (fallback !== undefined) {
      routes.set(laneId, { ...fallback, source: "host-default" });
    } else if (parentChoice !== undefined) {
      routes.set(laneId, { ...parentChoice, source: "parent" });
    } else if (parent.model !== undefined) {
      throw new SubagentDispatchError(`lane "${laneId}" 缺少可继承的父会话模型`);
    }
  }

  for (const [laneId, route] of routes) {
    await validateTaskModelRoute(ctx, parent, laneId, route, signal);
  }
  signal?.throwIfAborted();
  return routes;
}

export function assertTaskModelAuthorized(ctx: Context, parent: Agent, laneId: string, route: TaskModelRoute): void {
  const current = parentSelection(parent);
  const eligible = () => allowedRoutes(ctx, parent) ?? (current === undefined ? [] : [current]);
  const authorized = route.source === "host-default" ? sameRoute(route, hostDefault(ctx))
    : (route.source === "parent" && sameRoute(route, current)) || eligible().some((candidate) => sameRoute(route, candidate));
  if (!authorized) {
    throw new SubagentDispatchError(`lane "${laneId}" 的模型 ${route.provider}/${route.model} 未获宿主委派授权`);
  }
}

/** 启动前复查冻结值。异步目录和 adapter 返回后再确认授权，防止等待期间撤权。 */
export async function validateTaskModelRoute(
  ctx: Context,
  parent: Agent,
  laneId: string,
  route: TaskModelRoute,
  signal?: AbortSignal,
): Promise<void> {
  const { provider, model, reasoningEffort, source } = route;
  const label = `lane "${laneId}" 的模型 ${provider}/${model}`;

  signal?.throwIfAborted();
  assertTaskModelAuthorized(ctx, parent, laneId, route);
  const llm = ctx.get("llm") as HostLlm | undefined;
  if (llm === undefined) throw new SubagentDispatchError(`${label} 无法校验，宿主缺少 llm 服务`);
  if (source !== "parent") {
    let listed: boolean;
    try {
      listed = llm.isModelInCatalog === undefined
        ? (await llm.listModels(provider)).some((item) => item.id === model)
        : await llm.isModelInCatalog(provider, model);
    } catch {
      signal?.throwIfAborted();
      throw new SubagentDispatchError(`${label} 无法读取 DSH 模型目录`);
    }
    if (!listed) throw new SubagentDispatchError(`${label} 不在 DSH 模型目录`);
  }
  try {
    await llm.resolveCallConfig({ provider, model, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) }, signal);
  } catch {
    signal?.throwIfAborted();
    throw new SubagentDispatchError(`${label} 或推理等级 ${reasoningEffort ?? "模型默认"} 不可用`);
  }
  signal?.throwIfAborted();
  assertTaskModelAuthorized(ctx, parent, laneId, route);
}
