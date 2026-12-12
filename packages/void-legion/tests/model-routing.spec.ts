import type { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import type { ModelSelection } from "@void/void-soul";
import { describe, expect, it } from "vitest";
import {
  assertTaskModelAuthorized,
  freezeTaskModelRoutes,
  validateTaskModelRoute,
  type TaskModelRoute,
} from "../src/model-routing.js";
import type { TaskPlan } from "../src/planner.js";
import type { DelegationTeamMember } from "../src/team.js";

/**
 * 这一支的每个分支都在这里单独钉一次：优先级顺序、单段名与斜杠 ID 的匹配规则、
 * 名单缺失/损坏、父会话改选后的复查、显式 `off` 与模型默认的区别。
 * 端到端的回执与实收在 `legion-tool.spec.ts` / `subagent-provider.spec.ts`。
 */

const A = { provider: "mock-a", model: "common/shared" };
const B = { provider: "mock-b", model: "common/shared" };

type Route = { provider: string; model: string };

function parentAgent(route?: ModelSelection): Agent {
  return {
    id: "parent-session-1",
    session: {},
    options: {},
    ...(route === undefined ? {} : { model: { current: () => route } }),
  } as unknown as Agent;
}

function fakeContext(services: Record<string, unknown>): Context {
  return { get: (name: string) => services[name] } as unknown as Context;
}

function preferences(rows: Array<[string, ModelSelection | null]>): unknown {
  return {
    listModelPreferences: async () =>
      rows.map(([agentId, selection]) => ({ agentId, preference: { modelRevision: 1, selection } })),
  };
}

/** 宿主的两条读取口；`allowed` 为 undefined 即「模型选择关闭」。 */
function settings(allowed: readonly Route[] | undefined, fallback?: Route): unknown {
  return { allowedRoutes: () => allowed, defaultRoute: () => fallback };
}

/** 默认什么都在目录里；`unlisted` 用来演「模型下架」。 */
function llm(input: { unlisted?: readonly string[]; reject?: string } = {}) {
  return {
    listModels: async () => [],
    isModelInCatalog: async (_provider: string, model: string) => !(input.unlisted ?? []).includes(model),
    resolveCallConfig: async (value: { reasoningEffort?: string }) => {
      if (input.reject !== undefined && value.reasoningEffort === input.reject) {
        throw new Error("unsupported reasoning effort");
      }
      return value;
    },
  };
}

/** 单段名测试用的斜杠自由路由：带斜杠的模型名按约定必须写完整 `provider/model`。 */
const PLAIN_A = { provider: "mock-a", model: "plain" };
const PLAIN_B = { provider: "mock-b", model: "plain" };

describe("freezeTaskModelRoutes", () => {
  it("按 任务 > lane > 档案偏好 > 宿主默认 取第一条，并如实标注来源", async () => {
    const plan: TaskPlan = {
      goal: "五条 lane",
      tasks: [{ laneId: "lane_task", title: "计划", modelRef: "mock-a/common/shared" }],
    };
    const roster: DelegationTeamMember[] = [
      { laneId: "lane_task", agentId: "task-agent", modelRef: "mock-a/common/shared" },
      { laneId: "lane_team", agentId: "team-agent", modelRef: "mock-b/common/shared" },
      { laneId: "lane_profile", agentId: "profile-agent" },
      { laneId: "lane_default", agentId: "default-agent" },
    ];
    const ctx = fakeContext({
      voidSoul: preferences([["profile-agent", B], ["default-agent", null]]),
      subagentModelSelection: settings([A, B], B),
      llm: llm(),
    });

    const routes = await freezeTaskModelRoutes(ctx, parentAgent(A), roster, plan);

    expect(routes.get("lane_task")).toStrictEqual({ ...A, source: "task" });
    expect(routes.get("lane_team")).toStrictEqual({ ...B, source: "lane" });
    expect(routes.get("lane_profile")).toStrictEqual({ ...B, source: "profile" });
    expect(routes.get("lane_default")).toStrictEqual({ ...B, source: "host-default" });
  });

  it("没有宿主默认时落到父会话当前选择", async () => {
    const ctx = fakeContext({
      voidSoul: preferences([]),
      subagentModelSelection: settings([A]),
      llm: llm(),
    });
    const parent = parentAgent({ ...A, reasoningEffort: "high" });

    const routes = await freezeTaskModelRoutes(ctx, parent, [{ laneId: "lane_parent" }]);

    expect(routes.get("lane_parent")).toStrictEqual({ ...A, reasoningEffort: "high", source: "parent" });
  });

  it("单段模型名只在父会话自己的提供方里匹配", async () => {
    const ctx = fakeContext({
      voidSoul: preferences([]),
      subagentModelSelection: settings([PLAIN_A, PLAIN_B]),
      llm: llm(),
    });
    const roster: DelegationTeamMember[] = [{ laneId: "lane_a", agentId: "x", modelRef: "plain" }];

    expect((await freezeTaskModelRoutes(ctx, parentAgent(PLAIN_B), roster)).get("lane_a"))
      .toStrictEqual({ ...PLAIN_B, source: "lane" });
    await expect(freezeTaskModelRoutes(ctx, parentAgent({ provider: "mock-c", model: "other" }), roster))
      .rejects.toThrow(/无法唯一匹配已授权路由/);
  });

  it("带斜杠的值按完整路由逐项匹配，有歧义就拒而不是猜", async () => {
    const flat = { provider: "vendor", model: "one/shared" };
    const nested = { provider: "vendor/one", model: "shared" };
    const roster: DelegationTeamMember[] = [{ laneId: "lane_a", agentId: "x", modelRef: "vendor/one/shared" }];
    const ambiguous = fakeContext({
      voidSoul: preferences([]),
      subagentModelSelection: settings([flat, nested]),
      llm: llm(),
    });
    await expect(freezeTaskModelRoutes(ambiguous, parentAgent(A), roster)).rejects.toThrow(/无法唯一匹配/);

    const unique = fakeContext({
      voidSoul: preferences([]),
      subagentModelSelection: settings([nested]),
      llm: llm(),
    });
    expect((await freezeTaskModelRoutes(unique, parentAgent(A), roster)).get("lane_a"))
      .toStrictEqual({ ...nested, source: "lane" });
  });

  it("档案里的结构化 ID 原样传递，跨提供方同名不会串", async () => {
    const slashy = { provider: "vendor/one", model: "shared/leaf" };
    const ctx = fakeContext({
      voidSoul: preferences([["slash-agent", slashy], ["same-agent", A]]),
      subagentModelSelection: settings([A, B, slashy]),
      llm: llm(),
    });
    const routes = await freezeTaskModelRoutes(ctx, parentAgent(B), [
      { laneId: "lane_slash", agentId: "slash-agent" },
      { laneId: "lane_same", agentId: "same-agent" },
    ]);
    expect(routes.get("lane_slash")).toStrictEqual({ ...slashy, source: "profile" });
    expect(routes.get("lane_same")).toStrictEqual({ ...A, source: "profile" });
  });

  it("宿主没有显式名单时，显式路由只允许父会话当前那条", async () => {
    const ctx = fakeContext({
      voidSoul: preferences([]),
      subagentModelSelection: settings(undefined),
      llm: llm(),
    });
    const parent = parentAgent(PLAIN_A);
    expect((await freezeTaskModelRoutes(ctx, parent, [{ laneId: "lane_a", agentId: "x", modelRef: "plain" }]))
      .get("lane_a")).toStrictEqual({ ...PLAIN_A, source: "lane" });
    await expect(freezeTaskModelRoutes(ctx, parent, [
      { laneId: "lane_a", agentId: "x", modelRef: "mock-b/plain" },
    ])).rejects.toThrow(/无法唯一匹配已授权路由/);
  });

  it("模型选择关闭时残留的宿主默认不参与回退", async () => {
    const ctx = fakeContext({
      voidSoul: preferences([["x", null]]),
      subagentModelSelection: settings(undefined, B),
      llm: llm(),
    });
    expect((await freezeTaskModelRoutes(ctx, parentAgent(A), [{ laneId: "lane_a", agentId: "x" }]))
      .get("lane_a")).toStrictEqual({ ...A, source: "parent" });
  });

  it("rc.5 从父会话投影读授权；投影为 null 收窄、损坏则拒派", async () => {
    const roster: DelegationTeamMember[] = [{ laneId: "lane_a", agentId: "x", modelRef: "mock-b/common/shared" }];
    const projection = (state: unknown) => ({ stateOf: () => state });

    const allowed = fakeContext({ voidSoul: preferences([]), sessionProjections: projection([A, B]), llm: llm() });
    expect((await freezeTaskModelRoutes(allowed, parentAgent(A), roster)).get("lane_a"))
      .toStrictEqual({ ...B, source: "lane" });

    const restricted = fakeContext({ voidSoul: preferences([]), sessionProjections: projection(null), llm: llm() });
    await expect(freezeTaskModelRoutes(restricted, parentAgent(A), roster)).rejects.toThrow(/无法唯一匹配/);

    const corrupt = fakeContext({
      voidSoul: preferences([]),
      sessionProjections: projection([{ provider: "x" }]),
      llm: llm(),
    });
    await expect(freezeTaskModelRoutes(corrupt, parentAgent(A), roster)).rejects.toThrow(/授权投影损坏/);
  });

  it("显式 off 原样保留，模型默认不带 reasoningEffort 字段", async () => {
    const ctx = fakeContext({
      voidSoul: preferences([
        ["off-agent", { ...B, reasoningEffort: "off" }],
        ["default-agent", A],
      ]),
      subagentModelSelection: settings([A, B]),
      llm: llm(),
    });
    const routes = await freezeTaskModelRoutes(ctx, parentAgent({ ...A, reasoningEffort: "high" }), [
      { laneId: "lane_off", agentId: "off-agent" },
      { laneId: "lane_default", agentId: "default-agent" },
    ]);
    expect(routes.get("lane_off")).toStrictEqual({ ...B, reasoningEffort: "off", source: "profile" });
    const fallback = routes.get("lane_default")!;
    expect(fallback).toStrictEqual({ ...A, source: "profile" });
    expect(Object.hasOwn(fallback, "reasoningEffort")).toBe(false);
  });

  it("档案里的等级不被宿主接受时拒派，点出 lane 与等级", async () => {
    const ctx = fakeContext({
      voidSoul: preferences([["x", { ...A, reasoningEffort: "bogus" }]]),
      subagentModelSelection: settings([A]),
      llm: llm({ reject: "bogus" }),
    });
    await expect(freezeTaskModelRoutes(ctx, parentAgent(A), [{ laneId: "lane_a", agentId: "x" }]))
      .rejects.toThrow(/推理等级 bogus 不可用/);
  });

  it("目录里没有的模型在建 run 前拒派", async () => {
    const ctx = fakeContext({
      voidSoul: preferences([["x", null]]),
      subagentModelSelection: settings([A, B], B),
      llm: llm({ unlisted: [B.model] }),
    });
    await expect(freezeTaskModelRoutes(ctx, parentAgent(A), [{ laneId: "lane_a", agentId: "x" }]))
      .rejects.toThrow(/不在 DSH 模型目录/);
  });
});

describe("父会话改选后的复查", () => {
  const roster: DelegationTeamMember[] = [{ laneId: "lane_parent" }];

  it("冻结时继承父路由；父会话改选到名单外的路线后拒派", async () => {
    const ctx = fakeContext({ voidSoul: preferences([]), subagentModelSelection: settings(undefined), llm: llm() });
    const frozen = (await freezeTaskModelRoutes(ctx, parentAgent(A), roster)).get("lane_parent");
    expect(frozen).toStrictEqual({ ...A, source: "parent" });

    await expect(validateTaskModelRoute(ctx, parentAgent(B), "lane_parent", frozen!))
      .rejects.toThrow(/未获宿主委派授权/);
    expect(() => assertTaskModelAuthorized(ctx, parentAgent(B), "lane_parent", frozen!))
      .toThrow(/未获宿主委派授权/);
  });

  it("父会话改选后，旧路由仍在名单里就放行", async () => {
    const ctx = fakeContext({ voidSoul: preferences([]), subagentModelSelection: settings([A]), llm: llm() });
    const frozen: TaskModelRoute = { ...A, source: "parent" };
    await expect(validateTaskModelRoute(ctx, parentAgent(B), "lane_parent", frozen)).resolves.toBeUndefined();
  });
});
