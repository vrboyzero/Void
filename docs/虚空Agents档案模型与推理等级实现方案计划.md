# 虚空（Void）Agents：档案模型与推理等级实现方案计划

截至 **2026-12-11，P1 与 P3 已通过本地和隔离宿主验收**。全仓类型检查、1,298 项测试、原语声明门禁和构建通过。DSH `0.2.2-rc.5` 与 `0.2.3-alpha.4` 分别验证了档案偏好管理、原生会话投影和军团子代理的实际请求。详细证据见 §8。

**2026-12-12 第二轮代码审查**：复核重跑全仓类型检查、1,298 项测试、原语声明门禁与构建，均退出 0；同时发现 4 项 `fix_now`（宿主默认路由未跟随 `enabled`、早期 activation 形状判据多一个无据条件、`maxDepth` 未纳入能力预检、偏好文件按键数判格式）、2 项 `defer`、3 项 `record_only` 与 1 项测试缺口。逐条证据见 §7「2026-12-12」，未完成事项的对照与后续批次见 §9。**同日按 §9 落地了 W1–W8、W9④ 与 W10**（三处 `fix_now` 先验 RED 再修），落地后全仓 **1,324** 项测试通过、四道门禁退出 0。**随后补完 W9：真实提供方双 lane 首请求已用官方 API 跑通（两条 lane 的冻结路由与 `request/header` 逐字一致），Linux 一轮在 WSL2 Ubuntu-22.04 上全仓 1,324 项通过；W9② 按用户决定关闭，macOS 无机器未跑。** 证据见 §7「W9 真机验收」与 §8。

**用户已决定取消 P2，普通 DSH 会话继续使用 DSH 当前所选模型。** Void 保留 P1 的档案偏好编辑和原生会话模型只读展示。P3 已接入军团子任务派发。

## 1. 用户如何使用

保留每张卡片现有的身份、绑定、角色和「加载模组」。角色行下方增加「指派任务模型」，展开后可搜索提供方与模型、选择推理等级、保存到档案或设为不指定。

以达贡为例，在卡片中选择 `gpt-6.2-sol` 和 `Max`，点击「保存到档案」后记录达贡的指派任务偏好。模型名和等级均取自宿主目录，示例值仅用于说明。军团建 run 前读取最终成员的偏好。派活回执和 `legion_run` 的 `modelRoute` 展示该 lane 冻结的模型、等级和来源。

| 操作 | 改动范围 |
|---|---|
| 编辑下拉 | 更新本卡草稿。换提供方或模型后，推理等级回到「模型默认」。 |
| 保存到档案 | 保存这一份档案，无活动会话时也可保存。 |
| 设为不指定 | 先把草稿设为 `null`，点击保存后清除档案偏好并递增修订。 |
| 原生会话模型选择 | 由 DSH 管理当前会话选择，Void 读取同一投影展示。 |

卡片显示「档案偏好」，面板另列「当前会话下次使用」和「上次请求使用」。草稿、保存中及错误按 `agentId` 隔离。双标签页冲突保留草稿并要求回读，保存回包丢失时显示「结果待确认」并回查。

依据见[卡片接线](../packages/void-entry/src/client/agents-panel.tsx)、[偏好编辑](../packages/void-entry/src/client/model-preference-editor.tsx)和[原生会话投影](../packages/void-entry/src/client/session-model.tsx)。

## 2. 模型目录：复用 DSH，不复制提供方设置

- alpha.4 客户端使用 `ctx.remote.models.catalog()`；Host 使用 `ctx.modelController.catalog()`。目录包含 `default`、`routableProviders`、`groups`、`failures`。按提供方分组搜索，用 `(providerId, modelId)` 标识路由，不能只按显示名或用斜杠拆分 ID。DeepSeek 账号与 API 两组即使同名，也不能合并。
- 推理等级只来自所选模型的 `reasoning.efforts`。显示 `name`，提交 `id`。选择「模型默认」时省略 `reasoningEffort`，而不是写入 `defaultEffort`；显式 `off` 与省略不同。无推理元数据时隐藏等级输入。对 `deepseek-account` / `deepseek-official` 不列出非默认的 `off`，这是 `0.2.3-alpha.4` 原生选择器的规则（`OFF_HIDDEN_PROVIDERS`，见 [ModelSelect](../参考项目/deepseek-harness-dsh-v0.2.3-alpha.4/packages/client/ui-model-selection/src/client/ModelSelect.tsx#L66)）；本机部署的 `0.2.2-rc.5` 选包没有这条规则，Void 有意跟随较新的一版并在两版上一致生效，差异与已存 `off` 的提示问题见 §7 的 R7。
- 面板第一次展开才读目录，所有卡共享在途请求。提供方、模型、设置或凭据变化时失效；重连丢弃旧代响应。单个提供方失败不影响健康分组。全部失败、没有可用模型、已保存模型下架要分别提示；保留原偏好，不静默换模型。支持键盘操作及窄屏折行。
- 本机 Desktop 安装副本为 0.2.2-rc.5，其原生目录入口仍是 `ctx.remote.session.modelCatalog()`，不带 sessionId。Void 构建依赖 0.1.0-rc.6 不是部署契约。目标版先验收；支持旧版时按明确能力单独适配，不在权限或网络失败后盲换 API。

依据：[目录构造与分组失败](../参考项目/deepseek-harness-dsh-v0.2.3-alpha.4/packages/api/settings-controller/src/models.ts#L20-L71)、[官方版本迁移](../参考项目/deepseek-harness-dsh-v0.2.3-alpha.4/docs/upgrade-guide/v0.2.3-alpha.3/models-remote/guide.zh.md#L10-L18)、[原生选择器](../参考项目/deepseek-harness-dsh-v0.2.3-alpha.4/packages/client/ui-model-selection/README.zh.md#L29-L46)。

## 3. 插件分工与档案存储

| 所有者 | 职责 |
|---|---|
| void-entry | 卡片、草稿、目录读取与授权操作入口。通过 slot props 注入数据和回调，不导入原生 picker 私有组件。 |
| void-soul | 按稳定 agentId 解析实际目录、管理档案偏好和修订、核实会话绑定。 |
| DSH Session Controller | 管理普通会话的模型选择、请求和投影，沿用 DSH 原生行为。 |
| void-legion | P3 解析最终成员的指派任务路由，冻结到运行记录并传给子代理。 |

偏好保存在 `agents/<record.directoryName>/model-preference.json`，实际目录由注册表中的 agentId 定位。例如

`{"schemaVersion":1,"modelRevision":3,"selection":{"provider":"provider-id","model":"model-id"}}`

旧档案缺文件读为 `selection:null, modelRevision:0`，不在读取时建文件。显式清除保留递增修订；格式损坏或未知时不自动覆盖。保存使用开始编辑时的 `expectedModelRevision`，在同一档案写锁内重读、比较、原子替换；单独 rename 不能防止两个调用同时通过旧修订检查。多 Host 共用数据根需要单写者或跨进程协调。新文件纳入回收预览、归档、恢复与路径保护；不搬记忆，不改 SOUL、FACET 或角色修订。

P1 通过 `voidSoul.listModelPreferences()` 批量读取偏好，通过 `voidSoul.saveModelPreference({ agentId, expectedModelRevision, selection })` 保存偏好。P3 复用批量只读接口，以本次派发最终名单的 `agentId` 取值。

首期仅开放给已认证 Host owner。优先使用 typed Gateway Remote，并核对目标会话资源权限和真实绑定。alpha.4 的指定 HTTP 处理器可取得已认证 Peer；rc.5 的旧处理器不能假设有相同契约。Origin、自定义请求头和客户端自报身份不能充当授权；Remote 上下文外的 `remoteAccess.allows()` 也不能用于放行裸 HTTP 写入。

依据：[档案 ID 与目录映射](../packages/void-soul/src/registry.ts#L55-L83)、[档案归档清单](../packages/void-soul/src/soul-library.ts#L175-L181)、[已认证管理路由示例](../参考项目/deepseek-harness-dsh-v0.2.3-alpha.4/packages/host/open-in-app/src/index.ts#L170-L184)。

## 4. P2 已取消

普通会话沿用 DSH 原生模型选择器。Void 卡片保存的偏好只用于指派任务，面板从同一原生会话投影读取「当前会话下次使用」与「上次请求使用」。保存档案、切卡或绑定身份都不会应用模型。P2 无后续开发或宿主依赖。

## 5. P3 军团派发

在既有派活名单、档案身份与队伍 `mayDirect` 检查通过后，按最终名单逐 lane 解析一次模型。按以下顺序取第一项，校验失败即拒绝本次派发。

| 优先级 | 选择与来源 |
|---|---|
| 1 | 手动任务计划的 `modelRef`，来源 `task`。 |
| 2 | 队伍 lane 的 `modelRef`，来源 `lane`。 |
| 3 | 最终成员 `agentId` 的档案偏好，来源 `profile`。旧档案缺文件或明确不指定时继续。实际需要读取的档案损坏或无法读取时拒派，并指出成员和 lane。 |
| 4 | DSH 提供的子代理默认路由，来源 `host-default`。仅在宿主公开此能力且确实配置了默认时采用。 |
| 5 | 父会话当前选择，来源 `parent`。取 `parent.model.current()` 并保留父会话显式推理等级；早期宿主用其创建选项。 |

任务和队伍沿用现有 `modelRef`。单段模型名限定在父会话的提供方，带斜杠的旧值与已授权的完整路由逐项匹配，要求唯一结果。档案的结构化 ID 原样传递，因此含斜杠的 ID 和跨提供方同名模型仍可区分。模型默认在存储中省略 `reasoningEffort`，创建子代理时显式传入 `undefined`，使同路由也能清除父等级。显式 `off` 始终保留。

| 宿主契约 | 授权与预检 |
|---|---|
| `0.2.2-rc.5` | 读父会话的 `sessionProjections.stateOf(session, 'subagentModelSelectionPolicy')` 授权投影。宿主仅在新会话建立时快照设置，正在使用的父会话继续按自己的投影判断。显式路由和宿主默认的目录校验使用 `llm.listModels(provider)`。 |
| `0.2.3-alpha.4` | 读 `subagentModelSelection.allowedRoutes()` 和 `defaultRoute()`。在排队任务启动前读取实时设置；显式路由和宿主默认用 `llm.isModelInCatalog(provider, model)` 验证目录。 |
| 两版共同规则 | 无显式委派名单时，显式选择仅允许父会话当前 provider/model。宿主默认以当前默认配置为授权，移除或改配后拒绝旧默认；父路由在父会话改选后须仍获委派授权。都调用 `llm.resolveCallConfig` 验证路由和等级，保留原选值。父会话继承允许 DSH 已选的未公开列出模型。 |

实施顺序：

1. 按宿主能力选择 activation 参数形状。rc.5 与 alpha.4 使用扁平参数；**未提供 `rootOf` 的早期版本保留嵌套参数**（`interruptByParent` 不是这个服务的成员，不作判据——2026-12-12 复审 R2 改的），仍有 `start` 的宿主沿用该入口。所有路径保留原样 live 父 Agent、取消与释放。activation 沿用宿主深度设置与 `delivery: "caller"`，本地后端用预留子会话 ID 限定绑定门。宿主声明 `maxDepth` 需要 provider 的 `depthLimit` 能力，所以那一项在派活前预检（W3）。失败后不换调用形状重发。
2. `RunCoordinator.dispatch` 在授权后的最终名单上调用 DSH worker 的路由预检，再创建 run。把 `modelRoute: { provider, model, reasoningEffort?, source }` 写入任务记录，传给调度器、`launch_legion` 回执和 `legion_run`。已有 `modelRef` 的历史记录和可信自带 worker 继续按原契约读取或运行。
3. worker 在启动前以冻结值复查授权、后端能力与模型可用性。排队期间档案和队伍编辑只影响新 run。撤权、下架或等级失效时，相应 lane 失败且不创建子代理，其依赖 lane 沿用调度器阻塞语义。
4. `launch_legion` 的 observe 复用模型预检并返回拟用路由，仍只写来源账、零 run、零启动。GitHub 与飞书 live 经同一 worker 执行，外部来源 observe 继续只记录入站事件。Agent 卡片说明更新为军团使用偏好的时机。

依据见[官方 activation 迁移](../参考项目/deepseek-harness-dsh-v0.2.3-alpha.4/docs/upgrade-guide/v0.2.1-rc.2/subagent-activation-options/guide.zh.md#L10-L18)、[alpha.4 原生委派工具](../参考项目/deepseek-harness-dsh-v0.2.3-alpha.4/packages/subagent/tool-subagent/src/index.ts#L295-L354)和[子代理合并选择](../参考项目/deepseek-harness-dsh-v0.2.3-alpha.4/packages/subagent/subagent/src/child-agent.ts#L64-L111)。Void 实现见[模型解析与授权](../packages/void-legion/src/model-routing.ts)、[建 run 前冻结](../packages/void-legion/src/run-coordinator.ts)和[实际启动](../packages/void-legion/src/subagent-provider.ts)。

## 6. 里程碑、验收与回滚

| 阶段 | 退出条件 |
|---|---|
| P0：核对宿主能力 | 在隔离 DSH_HOME 核实际加载版本、目录、可信主体与会话投影。 |
| P1：卡片与档案 | 三张卡共享目录但草稿独立；无会话可保存；刷新、重启保留偏好；角色修订不受影响。 |
| P2：已取消 | 普通会话继续使用 DSH 当前所选模型，Void 显示原生投影。 |
| P3：军团独立交付 | 两个 lane 在真实宿主中的首个请求命中各自冻结路由与等级。父会话、普通会话及部署默认保持原选择。 |

P1 已用真实 Session Controller、Agent loop 和两个公布同名模型的 recording adapter 验收。P3 继续使用隔离宿主和本地 recording adapter，逐项对齐运行记录、原生子会话请求头和适配器实收。

- 公开工具回归覆盖任务／队伍／档案／默认／继承的优先级、最终 `agentId`、斜杠 ID、同名路由、显式 `off`、同路由模型默认和旧账本。
- 验证坏档案、无授权、不可用模型、无效推理等级的拒派，排队后撤权的 lane 零子请求，以及 observe 零启动、零 run。复查子会话身份、取消和释放。
- 运行受影响包及全仓类型检查、测试、原语声明门禁和构建。分别在 rc.5 与 alpha.4 的隔离 `DSH_HOME` 验收首请求、授权来源、父会话与部署默认；真实提供方烟测于 2026-12-12 用官方 API 完成（见 §7「W9 真机验收」）。

P3 回滚恢复上一版 `void-legion` 和卡片说明，保留 P1 的档案偏好、原生会话选择和历史数据。新增账本字段为可选，旧 run 无需迁移；回滚前让活动 run 正常结算或通过原入口取消。

## 7. 实施记录

### 2026-12-11 · P0 源码与已装契约核对

- 本机 CLI 与其 `dsh-api-session-controller`、`dsh-api-settings-controller`、`dsh-client-connection`、`dsh-host-webserver` 实际包版本均为 `0.2.2-rc.5`。独立安装的目标宿主及其 `dsh-app-boot`、`dsh-llm`、`dsh-web-frontend`、`dsh-subagent` 均为 `0.2.3-alpha.4`。目录按宿主能力选用对应版本的接口，业务拒绝与传输故障沿原接口报告。[官方迁移说明](https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/docs/upgrade-guide/v0.2.3-alpha.3/models-remote/guide.zh.md)
- 两版的 Connection exact Fetch 都会在调用业务前拒绝非 owner；alpha.4 依据 [Fetch 路由声明](../参考项目/deepseek-harness-dsh-v0.2.3-alpha.4/packages/client/connection/src/rpc.ts#L142-L173)。rc.5 的裸 WebServer 不传 Peer，不给它挂新读写路由。新路径仅使用宿主认证的 `/api` carrier。
- P0 核对时确认普通 `selectModel` 还会安排全局默认保存，图片准入由 Session Controller 管理。用户随后取消 P2，详见 §4。相关证据见[原生命令](../参考项目/deepseek-harness-dsh-v0.2.3-alpha.4/packages/api/session-controller/src/commands.ts#L165-L194)。
- 实施顺序为档案文件与冲突/回收检查 → 已认证批量读与保存 → 卡片独立草稿、共享惰性目录、原生会话模型只读 → 受影响包回归、构建和隔离运行证据。

### 2026-12-11 · P1 本地实现与第一轮回归

| 环节 | 进度与证据 |
|---|---|
| 档案存储 | 已实现独立偏好文件、缺文件只读为修订 0、按 Agent 修订保存与清除、显式 `off`、异常文件逐 Agent 隔离、原始字节回收、同进程队列和跨进程排他目录锁。保存前校验序列化 UTF-8 字节数，文件上限 16 KiB。 |
| 服务与认证路由 | `voidSoul` 提供读取与保存，`void-entry` 注册 Connection 精确路径 GET `/api/void/model-preferences/read` 和 POST `/api/void/model-preferences`。GET 使用 buffered，POST 使用 streaming，累计请求体上限 8192 字节。卸载中止未受理请求，并等待已受理保存结算。 |
| 卡片与目录 | 已实现共享惰性目录、提供方/模型搜索、推理等级与模型默认、保存与清除、损坏及下架模型提示、逐 Agent 草稿和修订冲突、未知保存结果回查。客户端使用同源认证 Fetch。 |
| 原生会话显示 | 已通过当前 `sessionId` 的 keyed hook 读取 `modelSelection`，显示下次选择和上次请求模型。 |
| 包级回归 | 首轮 `pnpm --filter @void/void-entry test` 通过 23 文件、307 项测试。`pnpm --filter @void/void-soul test` 通过 22 文件、286 项测试。两包类型检查通过。 |
| 全仓回归 | 首轮 `pnpm run typecheck` 与 `pnpm run test` 均退出 0。该轮对应独立审查修复前的实现，修复后需重跑。 |
| 原语声明门禁 | 首轮 `pnpm run check:primitives` 退出 1。脚本未定位到当前安装副本的声明，回退 `0.1.7-rc.1` 后报告声明不一致。已按实际类型入口修复，双方构建结果见 §8。 |

实现入口见[存储](../packages/void-soul/src/model-preference.ts)、[归档生命周期](../packages/void-soul/src/soul-library.ts)、[认证传输](../packages/void-entry/src/model-preference-route.ts)、[客户端状态](../packages/void-entry/src/client/model-preference-draft.ts)与[目录来源](../packages/void-entry/src/client/model-catalog.ts)。

### 2026-12-11 · 独立审查处置

| 决策 | 项目与状态 |
|---|---|
| `fix_now` 已完成 | 合法字段 JSON 序列化超过文件读上限，已补写前字节限制。回收偏好搬移失败导致 SOUL 提前移走，已补逆序回滚。两项均先验证 RED，再定向通过。 |
| `fix_now` 已完成 | 扩大回收留痕失败的回滚边界。确定性保存拒绝后排除旧 GET，重连等待在途 POST 结算后回查。允许目录 default 的空字符串，修正无记录会话选择的说明。 |
| `fix_now` 已完成 | 补齐真实入口接线、第二条路由注册碰撞回滚、路由注销后等待在途保存的回归。 |
| `split_task` | 相同 ID 删除后重建时的档案代际保护。现有 `modelRevision` 保护连续档案生命周期，重建后修订相同的 ABA 场景另议 generation 或旧值比较。 |
| P3 已立项 | 军团派发消费与账本留痕，验收覆盖最终成员、冻结路由、创建参数和实际请求记录。 |
| P1 隔离验收已完成 | rc.5 和 alpha.4 的插件加载、owner 读写、双标签页冲突、刷新及重启、原生模型投影和 mock 实收均已验证。alpha.4 另验证了原页面重连及保存回包丢失。 |
| 待故障注入 | 归档回滚本身再次 rename 失败的 OS 二次故障与跨操作系统执行。 |

### 2026-12-12 · 第二轮实现审查（模型偏好与军团路由）

审查范围：工作区里本功能的全部改动——23 个已跟踪文件 + 18 个新增文件（`void-soul` 偏好存储与回收、`void-entry` 认证路由/目录/草稿/卡片/原生投影、`void-legion` 模型解析与 activation 兼容层、primitives 生成器）。复核命令与结果：

- `pnpm run typecheck` 退出 0（10 个 workspace，含 `void-entry` 的 `tsconfig.client.strict.json` 第三层）。
- `pnpm run test` 退出 0：`void-core` 4、`void-memory` 132、`void-soul` 287、`void-entry` 316（24 文件）、`void-legion` 414（29 文件）、`void` 47、`pstack` 62、`void-channel-feishu` 6、`void-seam-demo` 5、`void-tools` 25，合计 **1,298**，与 §8 记录一致。
- `pnpm run check:primitives` 退出 0。本机没有独立的 `dsh-client-ui-primitives` 包，脚本按已装 `dsh-web-frontend@0.2.2-rc.5` 声明的精确版本 `npm pack` 后比对（见 R8）。
- `pnpm run build` 退出 0，`void-entry` 产出 `lib/client.js`（225.62 kB / gzip 70.83 kB）；仍只有 tsdown 的 `external` 弃用提示，维持 `record_only`。

已核对成立的承重假设（逐条对着宿主/客户端产物看，不是看文档转述）：

| 假设 | 核对结果 |
|---|---|
| 精确 Fetch 路由在回调前做 owner 准入 | rc.5 `dsh-client-connection` 的 `createSharedFetchHandler`：命中 exact 路由后 `if (peer.principal.kind !== "owner") return new Response("forbidden", { status: 403 })`，再调 `route.fetch(request)`；未命中才落到 `/api` 通道或 404。 |
| rc.5 的委派授权来自会话投影 | `dsh-tool-subagent/lib/types/model-selection-state.d.ts`：投影键 `subagentModelSelectionPolicy`，状态是 `AllowedModelRoute[]` 或 `null`；`null`/`undefined` 表示「只允许父路由」，与 `allowedRoutes()` 的回退写法一致。 |
| alpha.4 的 `allowedRoutes()` / `defaultRoute()` | `model-selection-settings.ts`：`enabled` 默认 `false`；`allowedRoutes()` 关闭时返回 `undefined`；`defaultRoute()` 注释写明「independently of `enabled`」——**宿主消费时另有开关**，见 R1。 |
| 「显式 `undefined` 清除父等级」 | 宿主 `resolveChildAgentOptions` 的合并是 `{...父, ...requested}`；同路由时 `routeChanged === false`，`requested.reasoningEffort` 的 own-`undefined` 会保留并覆盖父值，跨路由才 `delete`。Void 传 `reasoningEffort: modelRoute.reasoningEffort` 正好落在这一支。 |
| 卡片读到的投影确实是 `{next,lastUsed}` | 宿主 `model-selection.ts` 的 `wire.view` 返回 `{lastUsed, next: pending ?? lastUsed}`，原生选择器同样按 `projected?.next` 读；`faceOf()` 返回「identity-stable face」（`projection-store.ts`），每次渲染重取不会重订阅。 |
| `keyedHooks` 会变成 `use<Name>` prop | `ui-slots/src/client/index.ts` 的 `InjectFace`：`keyedHooks` 经 `PropsKeyedHooks` 合成 `use<Capitalize<name>>`，类型即 `KeyedSnapshotSelectorHook`。注册处的写法是受支持形态，不是自造。 |
| 目录形状与 Remote 信封 | rc.5 `ModelCatalog` = `{default, routableProviders, groups, failures}`，模型行另有 `badge`（Void 校验忽略未知键）；`RemoteResult<T>` 是 `{ok:true,value}` 或 `{ok:false,error:{code,message,…}}` 两分支。alpha.4 的 `models.catalog()` 与 rc.5 的 `session.modelCatalog()` 都在已装产物里确认。 |
| 转发事件名 | `llm/adapters-updated`、`llm/models-updated`、`settings/document-updated`、`credentials/record-updated`、`credentials/reference-updated` 在 rc.5 的 `dsh-llm` / `dsh-settings` / `dsh-credentials` 声明里逐字存在。 |

发现的问题（级别按 `~/.dsh/AGENTS.md` §9 定，处置见 §9）：

| # | 级别 | 位置 | 发现与证据 | 处置 |
|---|---|---|---|---|
| R1 | `fix_now` | [model-routing.ts](../packages/void-legion/src/model-routing.ts#L69-L71) | `hostDefault()` 直接返回 `defaultRoute()`，没跟随宿主的启用开关。alpha.4 宿主只在 `modelSelectionEnabled`（即 `allowedRoutes() !== undefined`）时才采用默认路由（`tool-subagent/src/index.ts:206-210`），而 `defaultRoute()` 自身不看 `enabled`（`model-selection-settings.ts:66-70`，`enabled` 默认 `false`）。后果：`enabled=false` 但 `defaultModel` 仍留着的部署，军团 lane 会走宿主默认（优先级 4）而不是继承父会话；`assertTaskModelAuthorized` 又拿同一个 `defaultRoute()` 自证，不会拦住。 | 先判 `allowedRoutes() === undefined → undefined`，与宿主一致。 |
| R2 | `fix_now` | [subagent-compat.ts](../packages/void-legion/src/subagent-compat.ts#L182-L183) | 嵌套形状判据是 `typeof runtime.interruptByParent === "function" && typeof runtime.rootOf !== "function"`。rc.5 与 alpha.4 的 `dsh-subagent` 全包都没有 `interruptByParent` 这个服务成员（grep 0 命中）；文档自己把 `rootOf` 记为扁平/嵌套的分界（§5 实施顺序 1、§8「早期 activation 边界」）。多出来的条件只会把本该走嵌套的宿主判成扁平，而单测替身正是照这个假设写的（`{ interruptByParent() {} }`）——「测试替身跟着实现一起错」的原型。 | 判据收敛成 `typeof runtime.rootOf !== "function"`，同步改替身与 §5 表格；早期宿主仍无整机证据（W9）。 |
| R3 | `fix_now` | [subagent-compat.ts](../packages/void-legion/src/subagent-compat.ts#L173-L181)、[subagent-provider.ts](../packages/void-legion/src/subagent-provider.ts#L194-L216) | activation 无条件带 `maxDepth: runtime.resolveMaxDepth?.()`，而宿主声明 `SubagentStartRequest.maxDepth`「Requires `SubagentCapabilities.depthLimit`; rejected at start otherwise」，缺能力时抛 `UNSUPPORTED_CAPABILITY`（[子代理子系统文档](https://github.com/deepseek-ai/deepseek-harness/blob/d347e703908d0406b7a7ef80e3a0e594d86b2215/docs/subsystems/subagent.md)）。`spawn` / `fork` 都声明 `depthLimit: true`，当前默认路径不受影响；但 `provider` 名可配，`assertProviderSupports` 没有这条能力，配一个不支持的 provider 会在 `startActivation` 才炸。 | 把 `depthLimit` 纳入派活前预检，或只在声明支持时传 `maxDepth`。 |
| R4 | `fix_now`（轻） | [model-preference.ts](../packages/void-soul/src/model-preference.ts#L173-L188) | 读取要求 `Object.keys(data).length === 3`。§7 自己留了「同 ID 重建的代际保护 … 另议 generation」，而一旦加 `generation` 字段，所有现存 v1 文件都会判 `unreadable`：GET 出 error 行、POST 回 422 且拒绝覆盖，用户只能手工删文件。`schemaVersion` 才是向前兼容的判据。 | 用 `schemaVersion !== 1` 拒绝、忽略未知键；或加字段时同步升 v2 并保留 v1 读取。 |
| R5 | `defer` | [model-preference.ts](../packages/void-soul/src/model-preference.ts#L65-L77) | 跨进程锁是 `runtime/model-preference-locks/<sha256(agentId)>` 的独占目录，命中即 423：不超时、不写持有者、不告诉路径。测试「独立 Node 进程留下的锁同时阻止保存与回收，人工清理后可继续」说明作者知道要人工清理，但 UI 文案只有「这份档案正在被修改。请稍后再保存。」，用户无从知道删哪个目录。 | 锁目录写 `owner.json`（pid/时间/主机）并允许超时接管，或至少让 423 带相对路径；文档补人工恢复步骤。 |
| R6 | `record_only` | [model-preference.ts](../packages/void-soul/src/model-preference.ts#L103-L126) | 保存只校验形状、标识符与 16 KiB 上限，不查目录：任意 provider/model/等级都能写进去，合法性只在军团派发时校验（`validateTaskModelRoute`）。与 §1「保留原偏好，不静默换模型」的取舍一致，但卡片只提示「模型当前不可用」，看不出「等级非法」。 | 保留设计；要提示就做 W7。 |
| R7 | 文档 + `defer` | [model-catalog.ts](../packages/void-entry/src/client/model-catalog.ts#L226-L233) | `modelEfforts()` 复刻的是 **alpha.4** 的 `OFF_HIDDEN_PROVIDERS` 规则（alpha.4 `ModelSelect.tsx:66,161-166`）；本机部署的 rc.5 选包没有这条规则（`lib/client.js` 里既无 `'off'` 字面量也无 `efforts.filter`，其 README 也短一截）。于是 rc.5 上 Void 比原生选择器更严；档案里若已有 DeepSeek 自营提供方的 `off`（别处写入或在 alpha.4 保存），卡片会显示「当前不可用」，换模型时 `preferenceSaveBlocker` 会拦保存直到用户改等级。 | §2 已改写成「跟随 alpha.4 的规则」；已存 `off` 的措辞与拦截进 W7。 |
| R8 | `record_only` | [gen-primitives-types.mjs](../scripts/gen-primitives-types.mjs) | 本机没有独立 `dsh-client-ui-primitives` 包时，脚本按已装 web frontend 声明的精确版本 `npm pack`（实测 920.9 kB / 538 files）再比对。`check:primitives` 是 `pack-all.ps1` 第 1 步，于是**离线打包会失败**。 | 要离线可打包就做 W8。 |
| R9 | 计划项 | [model-routing.ts](../packages/void-legion/src/model-routing.ts) | 没有专属 spec：优先级 1–5、斜杠 ID、跨提供方同名、`host-default` 撤权、父会话改选后的复查，目前只有 `legion-tool.spec.ts` 的一条聚合用例（「所需档案不可读、未获授权、模型下架和等级无效均在建 run 前拒绝」）和一条回执用例覆盖。§8 的「6 份定向测试共 150 项」读不出模型解析的独立覆盖面。 | W6 补专项用例。 |
| R10 | `record_only` | [model-preference-route.ts](../packages/void-entry/src/model-preference-route.ts#L99-L111) | 请求体超限时只 `releaseLock()`、不 `cancel()` 读取端，依赖宿主在返回 413 后关闭上传（注释如此声明）。已有 8 KiB 精确边界与多字节切分用例，暂不构成缺陷。 | 保持；宿主行为变化时再看。 |

### 2026-12-12 · 后续工作：W1–W8、W9④、W10 落地

按 §9 逐项实现（W9 的①②③需授权或另一台机器，未做；W9④ 用确定性故障注入补上）。修 `fix_now` 的三项先验 RED 再修。

| 项 | 改动 | 证据 |
|---|---|---|
| W1 宿主默认跟随启用开关 | `hostDefault()` 先看 `allowedRoutes()`：模型选择关闭时即使 `defaultModel` 还留着也不采用，回落父会话。 | 先还原旧实现跑新用例：1 failed / 34 passed（RED）；修复后 `tests/legion-tool.spec.ts` 35 passed。 |
| W2 activation 形状判据 | `nested` 只按 `typeof runtime.rootOf !== "function"`；删掉 `ActivationSubagentRuntime.interruptByParent`；替身全部改成真实服务形状（新宿主带 `rootOf`，嵌套用例不带）。 | 先还原旧判据：嵌套用例 1 failed / 10 passed（RED）；修复后 `subagent-compat.spec.ts` 11 passed。`legion-tool` / `subagent-provider` 的假 `subagents` 同步补 `rootOf`。 |
| W3 `depthLimit` 预检 | 新增 `activationMaxDepth(runtime, requested?)`；`assertProviderSupports` 在会传 `maxDepth` 时要求 `capabilities.depthLimit === true`；worker 与 `prepareModelRoutes` 都把同一个值喂给预检与 `startActivation`。`prepareModelRoutes` 的深度检查**与有没有路由无关**（provider 不支持时每个 lane 都会在 start 失败）。 | 去掉检查后 3 项失败（RED）；修复后 35 passed。新增用例覆盖：宿主会带深度而 provider 不支持 → 派活前拒、零子代理；`prepareModelRoutes` 在建 run 前拒；声明 `depthLimit` 的 provider 照常派活且 `maxDepth` 落在 activation 上。 |
| W4 偏好文件向前兼容 | 读判据从「键数必须等于 3」改成只看 `schemaVersion`，未知键忽略；保存按当前结构重写。 | 新用例：`schemaVersion:1` + `profileGeneration` 的旧文件可读、可保存（保存后按 v1 结构落盘）；`schemaVersion:2` 仍判 `unreadable` 且拒绝覆盖。ABA 定案见 §9.2。 |
| W5 锁可运维 | 锁目录写 `owner.json`（pid/主机/开始时间/agentId）；收尾改成 `rm(recursive)`；冲突时报文带相对锁路径与持有者，并在宿主端 `console.warn` 同一句（423 响应体保持只读形状不变）。 | 新用例：写锁期间 `owner.json` 内容正确、收尾锁目录清空；手工放一份「别的进程留下的锁 + owner.json」后保存报 `locked` 且文案含 `pid 4242 @ other-box`、告警含 `runtime/model-preference-locks/`，删掉锁目录后继续。 |
| W6 模型解析专项测试 | 新增 `packages/void-legion/tests/model-routing.spec.ts`（13 项）：优先级 1–5 与来源、单段名限父提供方、带斜杠值的唯一匹配与歧义拒绝、结构化 ID（provider/model 自带斜杠）原样传递、名单关闭时只允许父路由、`enabled=false` 残留默认、rc.5 投影（`null` 收窄 / 损坏拒派）、显式 `off` 与模型默认、等级非法、模型下架。 | 13 passed；`void-legion` 由 29 文件 414 项增至 30 文件 433 项。写用例时确认一个既有事实：`modelRef` 只要含 `/` 就按 `provider/model` 解析，所以「模型 ID 自带斜杠」必须写完整路由（裸名歧义会拒），与 §5 的规则一致。 |
| W7 卡片提示对齐 | 新增 `savedSelectionIssue` / `savedSelectionNotice`，把「已保存但不可用」分成模型下架、等级不再提供、被 `off` 隐藏规则过滤三种，文案分别说明派发会不会被拒、该改什么；搜索把当前值筛掉时占位行不再误报「当前不可用」。 | `model-preference-editor.spec.ts` 4→5 项；另断言 `off` 的保留项文案是「该提供方不展示」而不是「当前不可用」。 |
| W8 primitives 门禁离线化 | 下载过的类型按版本缓存到 `.cache/primitives-types/<version>/package`，缓存命中就不联网；`.cache/` 进 `.gitignore`。 | 真实仓库连跑两次 `pnpm run check:primitives`：第一次「从 npm 取…」，第二次「用缓存的 …@0.2.2-rc.5 类型」；断网用例（`VOID_TEST_FAIL_PACK=1` 时 `npm pack` 直接失败）仍退出 0。 |
| W9④ 归档回滚二次故障 | 新增 `packages/void-soul/tests/archive-rollback.spec.ts`：确定性注入（`vi.mock` 拦 `node:fs/promises` 的 `rename`/`appendFile`），不是真 OS 故障。 | 两条：① 留痕写失败 + 回滚 rename 全失败 → `AggregateError`（「回收失败且恢复未完成」、两个子错误），档案目录被重建但为空、三个白名单文件都在回收站；② 只有留痕写失败 → 回滚成功、档案原样回来、空回收目录清掉、原错误照抛。 |
| W10 宿主升级清单 | 把本功能依赖的宿主私有契约做成表，见 §10。 | 表里每条都指到本次核对时用过的断言或启动方式。 |

全仓复验（`pnpm run typecheck`、`pnpm run test`、`pnpm run check:primitives`、`pnpm run build` 均退出 0）：全仓 **1,324** 项测试通过，其中 `void-soul` 23 文件 292 项、`void-entry` 24 文件 318 项、`void-legion` 30 文件 433 项。构建产出 `lib/client.js` 227.48 kB（gzip 71.37 kB）。期间 `void-memory` 命中一次 Node 24 原生 `Assertion failed: (env) != nullptr`（`AGENTS.md` §3 记录的已知缺陷）：单跑 132/132 通过，随后全仓重跑也通过，维持 `record_only`。

### 2026-12-12 · W9 真机验收（真实提供方 / Linux）

用户答复了 W9 的三项：旧版本 dsh 已无人使用（W9② 关闭）；本机没有 mac，但有 Ubuntu-22.04（W9③ 只做 Linux 一轮）；`docs/测试用APIkey.txt` 里的官方 key 可用于 W9①。密钥只在进程内使用，未打印、未写进任何文档，该文件已加进 `.gitignore`（`docs/*APIkey*.txt`）。

| 项 | 做法 | 证据 |
|---|---|---|
| W9① 真实提供方双 lane | 新写 `.tmp/w9-live-real-probe.mjs`（照 `p3-legion-model-probe.mjs` 的隔离宿主骨架，但不注册任何 recording adapter）：`DSH_HOME` 用新建的临时目录，profile 只挂 `dsh-base` + `dsh-web-app` + 三个 void 包，关掉 `llm-deepseek-account` / `llm-pi-ai` / 遥测，只留官方 API 路由（provider `deepseek-official`）。父会话 `deepseek-flash/high`，两个 lane 的档案偏好分别是 `deepseek-flash/low`（与父同路由、不同等级）和 `deepseek-v4-pro/max`。 | 探针退出 0，证据 `.tmp/w9-live-real.jsonl`：`providers` 只有 `["deepseek-official"]`（零假适配器）、`skips=0`、`pluginWarnings=0`；run `w9-live-20261212014130-01`。两条 lane 的 `modelRoute` 与首个 `request/header` 逐字一致：A=`deepseek-flash/low`、B=`deepseek-v4-pro/max`，`source` 均为 `profile`。两条 lane 的模型输出都是真实文本（A「第一路完成。」、B 153 字），父会话/旁观会话/部署默认三项基线在跑完后逐字未变。 |
| W9③ Linux 一轮 | 用 WSL2 `Ubuntu-22.04.5 LTS`（Node v22.22.2、pnpm 10.23.0，满足根 `engines` 的 `^22.19.0`），把仓库 rsync 到 `~/void-linux`（排除 `node_modules`/`.git`/`.tmp`/`.cache`/`参考项目`/`美术资源`），`pnpm install --frozen-lockfile` 后跑全仓门禁。 | `pnpm run test` **退出 0、1,324 项、0 个 FAIL**（`void-entry` 318、`void-soul` 292、`void-memory` 132、`void-legion` 433，其余同 Windows）；`pnpm run typecheck` 退出 0。Windows 侧同一份代码重跑：`pnpm run test` 退出 0、1,324 项，`pnpm run typecheck`、`pnpm run check:primitives`（命中缓存）、`pnpm run build` 均退出 0。 |
| W9② 早期宿主 | 用户确认「没人用旧版本 dsh」，**不再做整机验收**。兼容层代码保留（判据已按 `rootOf` 收敛），因为删分支是另一件事、需要先确认没有任何 0.2.2-rc.1 及更早的部署。 | 决策记录在本行；若以后要删嵌套分支，作为独立清理项（W11，`defer`）。 |
| macOS | 本机没有 mac，**未执行**。Linux 一轮已经提供了跨平台信号；macOS 在拿到机器前不算发布阻塞。 | 未验证，见 §9.4。 |

Linux 一轮顺带发现并修掉 3 个跨平台问题（都不是本功能引入的，但挡住「干净机器 / 非 Windows」的可跑性）：

| # | 级别 | 发现 | 处置 |
|---|---|---|---|
| R11 | `fix_now` 已修 | 根 `vitest.config.ts` import 了 `vitest/config`，但根 `package.json` 没有 `vitest`。这台 Windows 机器能跑，是因为**上级目录 `E:\project\star-sanctuary\node_modules\vitest`（另一个项目的 4.1.11）** 被捡到了；干净副本上每个包都报 `ERR_MODULE_NOT_FOUND`。 | 根 `devDependencies` 加 `vitest: ^2.1.9`（与包内一致），`pnpm install` 后锁文件同步。 |
| R12 | `fix_now` 已修 | 五个 spec 文件把 `"E:/isolated"` 写死成 home：`void-entry` 的 `void-entry.spec.ts` / `detail.spec.ts`、`void-soul` 与 `void-memory` 与 `void-legion` 的 `detail-view.spec.ts`。`path.isAbsolute("E:/isolated")` 在 POSIX 为假，于是 `resolveVoidDataRoot` 直接抛「DSH_HOME 必须是绝对路径」，整个 spec 文件加载失败。 | 改成 `path.resolve("isolated-home")`（平台无关的绝对路径）；`void-entry.spec.ts` 另加一条「相对 DSH_HOME 必须被拒」，把 `path.isAbsolute` 这条真实规则钉住。 |
| R13 | `fix_now` 已修 | `void-memory/tests/paths.spec.ts` 的「坏链接放行」只成立在 Windows：`symlink(target, link, "junction")` 在 Linux 会被当成普通 symlink 解析到存在的目标，守卫正确报「经链接后越界」。 | 建好链接后删掉目标，让两边都真的是坏链接；断言不变。 |

Windows / Linux 两侧都重跑过受影响的包，全部通过。

后续每个环节完成后，继续追加实际命令、退出结果和剩余事项。

## 8. 实施计划进度表

| 日期与环节 | 实际结果与证据 | 状态 |
|---|---|---|
| 2026-12-11 · 恢复开发后的回归 | `pnpm --filter @void/void-entry test` 通过 23 文件、312 项，`pnpm --filter @void/void-soul test` 通过 22 文件、287 项。`pnpm run typecheck` 与 `pnpm run test` 均退出 0，全仓测试合计 1,287 项。 | 已完成 |
| 2026-12-11 · 首次原语声明门禁 | `pnpm run check:primitives` 退出 1。脚本未定位到已安装宿主的 primitives 声明，回退 `0.1.7-rc.1` 后报告不一致。已安装 `dsh-web-frontend` 的包版本及 primitives 开发依赖均为 `0.2.2-rc.5`。 | 首次失败，见下方修复 |
| 2026-12-11 · 独立审查修复复核 | 归档留痕失败回滚、保存拒绝后排除旧读取、重连等待在途保存和卸载等待已受理保存，均已有实现及对应测试。 | 已完成 |
| 2026-12-11 · 入口与注册回滚 | `pnpm --filter @void/void-entry exec vitest run tests/model-preference-route.spec.ts` 通过 22 项。新增用例通过真实 `VoidSuite` 注册及卸载两条路由，并验证 POST 路由碰撞时 GET 回滚、原有 POST 保留。 | 已完成 |
| 2026-12-11 · 原语类型来源核实 | 官方 `0.2.2-rc.5` 包的类型入口是 `lib/types/index.d.ts`，官方 `0.2.3-alpha.4` 包改为 `lib/types/client/index.d.ts`。旧脚本固定前者，指定 alpha.4 时出现 `ENOENT`，指定 rc.5 时声明不一致且错误提示误报回退版本。安装的 web frontend 为 rc.5，它的 primitives 开发依赖精确指向 rc.5。 | 根因已确认 |
| 2026-12-11 · 原语声明门禁修复 | 生成器读取包的 `types` 和实际版本，独立包缺失时按已安装 web frontend 声明的精确版本取包，声明版本为范围时明确报错。按 rc.5 重生成后 `pnpm run check:primitives` 及 `pnpm --filter @void/void-entry typecheck` 均退出 0。新增两项目录布局及版本选择回归，连同路由测试共 24 项通过。 | 已完成当前宿主检查 |
| 2026-12-11 · alpha.4 类型对照 | 指定 alpha.4 能完成导出提取，`--check` 对 rc.5 生成物退出 1。对照差异为文档注释及 `Switch` 新增 `autoFocus`、`describedBy` 可选属性。工作区声明对应已安装 rc.5，alpha.4 独立构建见下方。 | 已完成 |
| 2026-12-11 · 本轮全仓复验 | `pnpm run typecheck` 与 `pnpm run test` 均退出 0。全仓 1,291 项测试通过，其中 `void-entry` 24 文件、316 项，`void-soul` 22 文件、287 项。 | 已完成 |
| 2026-12-11 · 构建 | `pnpm run build` 退出 0，`void-entry` 已生成 `lib/client.js`。构建输出提示 tsdown 的 `external` 配置已弃用，当前构建成功；该提示列为 `record_only`。 | 已完成 |
| 2026-12-11 · rc.5 隔离宿主启动 | 新建隔离 `DSH_HOME`，安装源码 Junction 并启动 `0.2.2-rc.5` Web 宿主。禁用真实提供方和遥测，仅注册 `mock-a`、`mock-b` 两条本地路由。三份测试档案可读取，未认证的偏好 GET 与 POST 均返回 401，插件跳过和 Void 警告计数均为 0。 | 已完成 |
| 2026-12-11 · rc.5 卡片真实交互 | 浏览器加载三张档案卡，搜索 `Mock B` 后选择与 `Mock A` 同名的 `common/shared` 模型。分别保存 `mock-a` 的显式 `off` 与 `mock-b` 的模型默认，owner GET 返回 200，两条磁盘记录的修订均为 1，前者包含 `reasoningEffort: off`，后者省略该字段。保存一张卡时另一张卡的未保存草稿保留；原有档案修订显示不变。浏览器未报告错误或警告。 | 保存与草稿隔离通过 |
| 2026-12-11 · rc.5 双标签页冲突 | 两个标签页读取测试二的偏好修订 1。第二页将 `mock-a/common/shared` 的等级改为 `high` 并保存，第一页以旧修订保存「模型默认」收到 HTTP 409。页面展示新的 `high` 偏好，保留「模型默认」草稿并禁用直接保存；回读后选择保留草稿，以当前修订保存成功。浏览器控制台的 409 为这次预期冲突。 | 已完成 |
| 2026-12-11 · rc.5 刷新与重启 | 刷新页面及重启隔离宿主后，owner GET 返回 200，测试一、三、二的偏好修订分别为 0、1、3，选择分别为 `null`、`mock-b/common/shared`、`mock-a/common/shared`。三张卡的 SOUL 摘要及显示的角色修订与操作前一致。重启后已有页面可刷新读取，浏览器重新加载也可读取。 | 已完成 |
| 2026-12-11 · rc.5 原生会话投影 | 在隔离宿主原生选择器选 `mock-b/common/shared` 和显式 `off`，Void 的「当前会话下次使用」同步显示该值，浏览器刷新和宿主重启后仍显示。向本地 mock 发送一条消息后，「上次请求使用」显示相同选择，mock adapter 记录到该路由与 `off`。会话日志记录一次对话模型请求和一次 `session/title-llm-request`，随后产生模型生成的会话标题。 | 已完成本地 mock 验证 |
| 2026-12-11 · alpha.4 无会话与角色修订 | 在隔离 `DSH_HOME` 运行 `0.2.3-alpha.4`，关闭真实提供方和遥测，仅注册 `mock-a`、`mock-b`。浏览器连接前宿主活动会话数为 0，owner 保存和回读均为 HTTP 200，偏好修订由 0 增至 1、显式等级为 `off`，保存后活动会话仍为 0；已有 `selectionRevision: 17` 的 `state.json` 保存前后逐字节相同。未认证 GET、POST 均返回 401，插件跳过和 Void 警告计数均为 0。探针改用 alpha.4 的 `webserver/entry-url` 收集认证入口，凭据只留在进程内。 | 已完成 |
| 2026-12-11 · alpha.4 卡片真实交互 | 隔离浏览器成功加载三张卡片和两组同名 `common/shared` 模型。搜索 `Mock B` 后将测试二保存为 `mock-b/common/shared/high`，测试三的 `mock-a/common/shared` 未保存草稿保留；随后保存测试三，磁盘记录省略 `reasoningEffort`。测试一保留无会话探针保存的 `mock-b/common/shared/off`。三份偏好修订均为 1，浏览器无错误或警告。 | 已完成 |
| 2026-12-11 · alpha.4 双标签页冲突 | 两页均读取测试二修订 1。第二页将等级改为 `off` 并保存，第一页以旧修订保存「模型默认」收到预期 HTTP 409，页面回读并显示 `off`，保留模型默认草稿且阻止直接保存。选择保留草稿后，以当前修订保存成功。 | 已完成 |
| 2026-12-11 · alpha.4 原生会话投影 | 在原生选择器将当前会话设为 `mock-b/common/shared/off`，Void 的下次使用显示相同值。发送一条本地 mock 消息后，上次请求使用也显示相同值，adapter 收到两次相同路由和等级。会话日志另有一次 `session/title-llm-request`，随后产生来源为 `session-title-first-prompt-llm` 的标题，标题与 mock 响应一致。 | 已完成本地 mock 验证 |
| 2026-12-11 · alpha.4 刷新与重启 | 恢复模式跳过首次保存，重启隔离宿主后 owner GET 返回 200。测试一、二、三的偏好修订分别为 1、3、1，选择分别为 `mock-b/common/shared/off`、`mock-b/common/shared`、`mock-a/common/shared`。测试一的角色修订仍为 17，三份偏好文件及测试一的 `state.json` 的 SHA-256 与重启前一致。页面刷新后可读回三份偏好，当前会话的下次和上次模型仍为 `mock-b/common/shared/off`。 | 已完成 |
| 2026-12-11 · alpha.4 声明与构建 | 在隔离副本按 `0.2.3-alpha.4` 的 primitives 包生成声明，生成后的 `--check`、`void-entry` 三层 `typecheck` 和 `build` 均退出 0。隔离副本与工作区的 `lib/client.js` SHA-256 均为 `C49B23A033294324BD71CDC08A9024C1B332F9727B03B4232054FAEC1D7E231D`，对应此前 alpha.4 真机加载的 bundle。工作区 rc.5 声明 SHA-256 未变，重新运行 `pnpm run check:primitives` 退出 0。 | 已完成 |
| 2026-12-11 · alpha.4 重连与丢回包 | 对测试三暂存「不指定」，保持原页面打开并重启隔离宿主。页面显示连接中断后自动恢复，`performance.timeOrigin` 未变，新增一次 HTTP 200 回读，草稿保留、POST 计数为 0。随后仅在测试页丢弃下一次成功的保存回包，经真实按钮提交清除。浏览器记录一次 POST 200 和紧随其后的一次 GET 200，界面确认回读一致，磁盘记录递增到修订 2 且 `selection: null`。会话的下次和上次模型仍为 `mock-b/common/shared/off`。 | 已完成 |
| 2026-12-11 · alpha.4 窄屏与键盘 | 将浏览器视口设为 480 px。展开编辑器后输入 `Mock B`，用 Tab 和方向键选择同名模型及 `Off`。编辑区及控件位于视口内，编辑区无横向溢出，放弃草稿后恢复已保存的「不指定」。 | 已完成 |
| 2026-12-11 · 取消 P2，细化 P3 | 按用户决定取消普通会话应用。核对已装 rc.5 与 alpha.4 的 activation 形状、授权入口与目录校验，确认 rc.5 的 `sessionProjections.stateOf` 可读取会话快照且首次读取会记录弃用提示。P3 顺序、失败策略和双版本验收已写入 §5、§6。 | 方案已回写 |
| 2026-12-11 · P3 activation 兼容层 | 先更新替身，旧实现复现嵌套参数、丢失顶层 cwd 与发布后未取消，兼容测试 5 项失败。改为扁平参数、继承宿主深度设置、发布后通过同一句柄取消后，`subagent-compat`、`subagent-worker`、`subagent-provider` 共 44 项通过，军团类型检查通过。 | 本地检查通过，隔离宿主待验收 |
| 2026-12-11 · P3 模型冻结与回执 | 已接通最终名单的模型优先级、授权和目录校验、运行记录、调度器、派活回执、`legion_run` 和卡片说明。6 份定向测试共 150 项通过，首轮全仓测试共 1,297 项通过。rc.5 的同名设置服务仅提供 `current()`，兼容按 `allowedRoutes/defaultRoute` 能力分流。 | 已实现，隔离验证中 |
| 2026-12-11 · P3 首轮隔离派发 | rc.5 与 alpha.4 均无 bundle 跳过，但两版同样在第一次校验后误报服务替换。核对已装 Cordis 的 `createTraceable` 确认服务读取会创建调用位置的代理。已移除服务代理引用比较，启动点刷新服务并核对已查验的 provider。 | 已修复，重跑原路径 |
| 2026-12-11 · P3 首请求与身份 | `node .tmp/p3-legion-model-probe.mjs rc5` 和 `node .tmp/p3-legion-model-probe.mjs alpha4` 均退出 0。最终 run 分别为 `legion-models-20261211154443-01` 与 `legion-models-20261211154442-01`。两版均在 `launch_legion` 与 `legion_run` 读到两条档案路由。原生 `request/header` 与 adapter 实收均为 lane A 的 `mock-a/common/shared/low` 和 lane B 的 `mock-b/common/shared/off`。A 与父会话同路由，子代理使用模型默认 `low`。adapter 进入时已能按子会话 ID 查到两个成员各自的绑定。证据留在 `.tmp/p3-live-rc5.jsonl` 与 `.tmp/p3-live-alpha4.jsonl`。 | 两版通过 |
| 2026-12-11 · P3 默认、撤权与观察 | 无偏好时 rc.5 继承 `mock-a/common/shared/high`，alpha.4 采用宿主默认 `mock-b/common/shared/low`。更新委派名单后，alpha.4 已排队的 lane B 拒派，新增子代理、首请求头和 adapter 调用均为 0。rc.5 旧父会话仍完成该 lane，新建父会话按更新后名单在建 run 前拒派。两版均验证 `legion_cancel` 中止正在运行的 adapter 并释放子代理。observe 的新增 run、子代理、首请求头、adapter 调用均为 0，父会话、另一普通会话和部署默认保持原值。 | 两版通过 |
| 2026-12-11 · P3 早期 activation 边界 | 取 npm 实发的 `@deepseek-ai/dsh-subagent` 声明和运行产物核对。`0.2.1-alpha.1` 仍有 `start`。`0.2.1-alpha.2` 至实发 `0.2.2-rc.1` 的已查 tag 均为嵌套形状，保留 `interruptByParent`。从实发 `0.2.2-rc.2` 至 rc.5 改为扁平参数，提供 `rootOf`。兼容层按能力选形状，替身核对嵌套路径也只启动一次。 | 契约已核对，早期包未做整宿主验收 |
| 2026-12-11 · P3 最终回归 | `pnpm run typecheck`、`pnpm run test`、`pnpm run check:primitives`、`pnpm run build` 均退出 0。全仓 1,298 项测试通过，其中 `void-legion` 为 29 文件、414 项。人工核对新增导入：工具、账本和执行侧指向模型解析模块，模型解析的运行时依赖止于 `subagent-compat`，对 `void-soul`、计划与名单只有类型引用。未新增循环或包依赖。现有 tsdown 弃用提示维持 `record_only`。 | 已完成 |
| 2026-12-12 · 第二轮实现审查 | 逐文件复审本功能全部改动，并对着已装宿主产物核了 8 条承重契约（owner 准入、投影键、`defaultRoute` 开关、`agentOptions` 合并、投影 wire view、`keyedHooks`、目录形状、转发事件名），全部成立。同时发现 R1–R10（4 项 `fix_now`、2 项 `defer`、3 项 `record_only`、1 项测试缺口，外加 §2 的一处文档修正），逐条列在 §7「2026-12-12」，处置与批次见 §9。 | 审查完成，R1–R4 待修 |
| 2026-12-12 · §9 批次一、二 | W1–W6 全部落地：宿主默认跟随 `enabled`、activation 形状只按 `rootOf`、`depthLimit` 进预检、偏好文件按 `schemaVersion` 读、锁写 `owner.json`、`model-routing` 专项 13 项。W1/W2/W3 先验 RED 再修（分别 1 failed/34、1 failed/10、3 failed/32）。`void-legion` 30 文件 433 项、`void-soul` 23 文件 292 项。 | 已完成 |
| 2026-12-12 · §9 批次三、四 | W7 三种不可用原因分流（含「搜索筛掉 ≠ 模型下架」）；W8 缓存让 `check:primitives` 第二次运行不联网（实测「用缓存的 …@0.2.2-rc.5 类型」，断网用例通过）；W9④ 归档回滚二次故障确定性注入 2 项；W10 宿主升级必查表见 §10。 | 已完成（W9 ①②③ 待授权/换机） |
| 2026-12-12 · 落地后全仓复验 | `pnpm run typecheck`、`pnpm run test`、`pnpm run check:primitives`、`pnpm run build` 均退出 0。全仓 1,324 项测试通过；`void-entry` 318 项、`void-soul` 292 项、`void-legion` 433 项。构建 `lib/client.js` 227.48 kB。`void-memory` 期间命中一次 Node 24 原生断言，单跑与全仓重跑均通过（`record_only`）。tsdown `external` 弃用提示维持 `record_only`。 | 已完成 |
| 2026-12-12 · W9① 真实提供方双 lane | 隔离 `DSH_HOME`，只注册官方 API 路由 `deepseek-official`，零假适配器。run `w9-live-20261212014130-01`：lane A `deepseek-flash/low`、lane B `deepseek-v4-pro/max`，回执/运行记录/首个 `request/header` 三者逐字一致；两条 lane 都有真实模型输出；父会话、旁观会话与部署默认跑完后未变；`skips=0`、`pluginWarnings=0`。证据 `.tmp/w9-live-real.jsonl`。 | 已完成 |
| 2026-12-12 · W9③ Linux 一轮 | WSL2 Ubuntu-22.04.5 / Node v22.22.2 / pnpm 10.23.0，仓库副本 `~/void-linux`。`pnpm run test` 退出 0、1,324 项、0 FAIL；`pnpm run typecheck` 退出 0。顺带修掉 R11–R13 三个跨平台问题（根 vitest 依赖、写死的 `E:/isolated`、只在 Windows 成立的坏链接用例）。 | 已完成 |
| 2026-12-12 · W9② 关闭 | 用户确认旧版 dsh 已无人使用，不再做早期宿主整机验收；兼容层代码保留（判据已按 `rootOf` 收敛）。 | 按决定关闭 |

### 验收范围

P3 已满足 §6 的退出条件。双版本验收只用隔离 `DSH_HOME` 与本地 recording adapter。真实提供方烟测待授权，届时按 §6 重跑双 lane 首请求并对齐原生请求头。早期宿主整机、跨操作系统，以及 P1 归档回滚中的二次 rename 故障注入尚未验证。

## 9. 后续工作计划（2026-12-12 起）

### 9.1 先决判断：这一版能不能发

能发，但 R1–R3 要在发布前修掉，R4 与 W4 同批做（都是偏好文件的向前兼容）：

- **R1** 会让一种真实可配的部署（`enabled=false` 且残留 `defaultModel`）静默走错路由，且不报错——属于「用错了模型还以为是父会话的」。
- **R2** 是唯一一处「判据比文档窄、替身照着实现写」的组合；一旦有人在早期宿主上真机跑军团，错误会出现在 `startActivation` 而不是预检。
- **R3** 只在换了非 `spawn`/`fork` 的 provider 时才炸，但爆炸点在派活半路，违反本方案「能力预检在派出之前」的既有原则。

**2026-12-12 落地后：R1–R4 与 W1–W8、W9④、W10 已完成**（证据见 §7「后续工作」）。**W9 也已收口**：W9① 用官方 API 跑通（§7「W9 真机验收」）、W9③ 在 WSL2 Ubuntu 上跑完全仓、W9② 按用户决定关闭；只剩 macOS 暂时没有机器。

### 9.2 未完成事项对照

文档里已经挂着的未完成项，一条不漏地映射到工作项；「出处」标着本轮 `R*` 的是这次审查新发现的。「状态」一列是 2026-12-12 落地后的结果。

| 未完成项 | 出处 | 归入 | 状态 |
|---|---|---|---|
| 相同 ID 删除后重建的档案代际保护（ABA），`modelRevision` 之外的 generation | §7「独立审查处置」`split_task` | W4 | 定案：本次不引入 `generation`。加字段必须有能区分「重建」的稳定信号；现成候选只有 SOUL.md 的创建时间（`rename` 下稳定、部分文件系统没有）与内容修订（重建后可能逐字相同），两者都不够可靠。**已知限制**：删除后重建、且新档案的偏好修订又走到同一数值时，持有旧修订的写入会被接受；要彻底解决需要一个与档案生命周期绑定的身份，留给下一次档案存储改造。 |
| 偏好文件向前兼容（加字段即全量不可读） | 本轮 R4 | W4 | 已完成（判据换成 `schemaVersion`，未知键忽略）。 |
| 跨进程锁的人工恢复与可运维性 | 本轮 R5 | W5 | 已完成（`owner.json` + 冲突文案带相对锁路径 + 宿主告警；不做自动接管，避免两个 Host 互删）。 |
| 模型解析没有专属测试（优先级矩阵、斜杠 ID、同名路由、撤权复查） | 本轮 R9 | W6 | 已完成（`model-routing.spec.ts` 13 项）。 |
| 卡片对「已存但非法」的等级/模型只有一句「当前不可用」 | 本轮 R6、R7 | W7 | 已完成（三种原因分流；只读预检按钮未做，留在下一轮）。 |
| `check:primitives` 的联网前提 | 本轮 R8 | W8 | 已完成（按版本缓存，第二次运行不联网）。 |
| 真实提供方烟测 | §6、§8 验收范围 | W9① | 已完成：官方 API 双 lane，逐字对齐 `request/header`（§7）。 |
| 早期宿主整机验收（`0.2.1-alpha.2`–`0.2.2-rc.1`） | §8「早期 activation 边界」 | W2 判据 + W9② | 判据已修；整机按用户决定**关闭**（旧版已无人使用），保留兼容层代码。 |
| 跨操作系统执行、归档回滚二次 rename 故障注入 | §7、§8 验收范围 | W9③④ | 故障注入已用确定性注入补上（W9④）；Linux 一轮已完成（W9③，全仓 1,324 项），macOS 无机器未跑。 |
| 宿主升级后的契约回归（本功能依赖 6 处宿主私有契约） | 本轮核对方式的可复用化 | W10 | 已完成，见 §10。 |
| tsdown `external` 弃用提示 | §8 构建行 | 维持 `record_only`，不单列 | 未处理（等 tsdown 升级）。 |

### 9.3 工作项

**落地状态（2026-12-12）：批次一 W1–W3、批次二 W4–W6、批次三 W7–W8、W9④、W10 均已完成并各自带用例；W9 的 ①②③ 未做。**

**批次一（`fix_now`，同一批提交，先修再发）— 已完成**

| 项 | 范围 | 退出条件 |
|---|---|---|
| W1 宿主默认跟随启用开关 | `hostDefault()` 在 `allowedRoutes() === undefined` 时返回 `undefined`；`assertTaskModelAuthorized` 的 `host-default` 分支随之失效。 | 新增 3 条用例（关闭+残留默认→继承父会话；开启+默认→`source: host-default`；默认被移除→旧冻结值拒派）全绿；`void-legion` 与全仓测试退出 0。 |
| W2 activation 形状判据收敛 | `nested` 只按 `typeof runtime.rootOf !== "function"` 判定；删掉 `ActivationSubagentRuntime` 里已无用的 `interruptByParent`；替身改为「无 `rootOf` 即嵌套」。 | 兼容层用例同时覆盖「有 `rootOf` 走扁平」与「无 `rootOf` 走嵌套且只启动一次」；§5 实施顺序 1 与 §8「早期 activation 边界」的措辞改到与代码一致。 |
| W3 `depthLimit` 进能力预检 | `assertProviderSupports` 在要传 `maxDepth` 时要求 `capabilities.depthLimit === true`，失败文案点明 provider 与缺的能力。 | 一条「provider 不带 `depthLimit` → 建 run 前拒派、零子代理」用例；`spawn` / `fork` 路径不受影响（现有 414 项仍绿）。 |

**批次二（`fix_now`/`defer`，与批次一同版本发布）— 已完成**

| 项 | 范围 | 退出条件 |
|---|---|---|
| W4 偏好文件向前兼容 + 代际保护 | 读判据换成 `schemaVersion`；未知键忽略；与 §7 的 ABA `split_task` 一起定案——要么引入 `generation`（v2），要么在文档写明「同 ID 重建后修订相同属已知限制」。 | 「旧文件加未知字段仍可读可写」与「加 `generation` 后旧 v1 文件不被判坏」两条用例；文档记录定案理由。 |
| W5 锁的可运维性 | 锁目录写 `owner.json`（pid、启动时间、主机名）；超过阈值允许接管（或明确「永不接管 + 文档写人工步骤」二选一）；423 响应带相对锁路径。 | 「崩溃留下锁 → 可诊断、可按文档恢复」的集成用例；卡片或文档写明恢复步骤。 |
| W6 `model-routing` 专项测试 | 新增 `packages/void-legion/tests/model-routing.spec.ts`：优先级 1–5 的顺序、单段名限定父提供方、带斜杠按全路由唯一匹配、跨提供方同名、`allowedRoutes()===undefined` 只允许父路由、父会话改选后冻结路由被拒、显式 `off` 保留与模型默认省略、W1 的关闭场景。 | 覆盖率上这条链路的每个分支至少一次；`void-legion` 文件数与项数同步更新到 §8。 |

**批次三（`defer`，可排到下一轮）— 已完成**

| 项 | 范围 | 退出条件 |
|---|---|---|
| W7 卡片提示对齐 | 已存但当前不合法的等级/模型区分三种原因（模型下架、等级不被该模型提供、被 `off` 隐藏规则过滤）；可选加「按当前目录与授权预检一次」的只读按钮（只提示，不改值）。 | 三条提示各有组件用例；不改保存协议、不改 `preferenceSaveBlocker` 的语义。 |
| W8 `check:primitives` 离线化 | 把 tarball（或解包后的类型树）按版本缓存进仓库忽略目录；`--check` 优先用缓存，缺失才联网。 | 断网跑 `pnpm run check:primitives` 退出 0；缓存命中路径有用例。 |

**批次四（需要授权或额外机器，不阻塞发布）— 已完成：W9①③④、W10；W9② 按决定关闭；macOS 无机器**

| 项 | 范围 | 退出条件 |
|---|---|---|
| W9 真机验收补齐 | ① 真实提供方双 lane 首请求（用户授权后按 §6 重跑，对齐原生 `request/header` 与适配器实收）；② 早期宿主整机（`0.2.1-alpha.2` / `0.2.2-rc.1`）；③ 跨操作系统（macOS / Linux 各一轮）；④ P1 归档回滚的二次 rename 故障注入。 | 每项都留命令、退出码与产物路径；失败项回到 §7 记录，不口头结案。 |
| W10 宿主升级回归清单 | 把本功能依赖的 6 处宿主私有契约做成一张「升级必查」表：exact Fetch 的 owner 准入、目录两个入口（`remote.models.catalog` / `session.modelCatalog`）、`modelSelection` 投影的 wire view、`OFF_HIDDEN_PROVIDERS`、`keyedHooks` 注入面、activation spec 形状与 `depthLimit`。每项附「读已装产物的哪条断言」+「隔离宿主最小启动步骤」。 | 表进 §2 或独立小节；下一次宿主升级按表执行并回写结果。 |
| W11 删掉早期 activation 分支（`defer`） | W9② 关闭后，嵌套 `request` 形状与旧 `start` 回退成了没有用户的代码：`ActivationEnvelope & { request }` 联合、`LegacySubagentRuntime`、替身里的嵌套用例都可以删。 | 删之前先确认没有任何 0.2.2-rc.1 及更早的部署在用；删后 `subagent-compat` 只剩扁平一条路径，用例随之收敛。 |

### 9.4 仍未核实（明确标注，不当作已验）

- **真实提供方的等级差异**：W9① 证明了两条 lane 的 provider/model/effort 按冻结值发出，并有真实模型回复；但没有独立核对「DeepSeek 侧确实按 `low` 与 `max` 推理」——那只能从服务端账单/日志看，本轮没有该观测面。
- **早期宿主**：R2 的判据在 `0.2.1-alpha.2`–`0.2.2-rc.1` 上仍未实证；按用户决定整机验收关闭（W9②），兼容层保留。
- **macOS**：没有机器，未跑；Linux（WSL2 Ubuntu-22.04）与 Windows 两处已覆盖，`void-memory` 的原生断言只在 Windows+Node 24 上出现过。
- **rc.5 桌面端 `off` 规则**：R7 的证据仍是对已装 bundle 的静态检索（无 `'off'` 字面量、无 `efforts.filter`），没有在 rc.5 真机上用原生选择器点过 DeepSeek 自营提供方的等级菜单。W7 只改了提示文案，没有改变这个事实。
- **打包链路**：跑了 `pnpm run build` 与 `check:primitives`（含缓存命中），仍没跑 `pack-all.ps1`、没有解包核对 tarball 内容（§3 的孤儿产物检查本轮未重做）。
- **W9④ 的性质**：归档回滚的二次故障是 `vi.mock` 注入的确定性故障，不是真 OS 层面的 rename 失败；真 OS 与跨文件系统的同一场景仍未跑。

### 9.5 提交顺序与验证

一次一件事（`AGENTS.md` §8），每项都带上自己的用例，落到同一个发布版本前跑一遍全仓门禁。

| 建议提交 | 内容 | 提交前验证 |
|---|---|---|
| `fix(legion): 宿主默认路由跟随模型选择开关` | W1 | `pnpm --filter @void/void-legion test`；新用例先 RED 再绿。 |
| `fix(legion): activation 形状只按 rootOf 判定` | W2（含替身与 §5 措辞） | `pnpm --filter @void/void-legion exec vitest run tests/subagent-compat.spec.ts`；`grep -r interruptByParent packages/void-legion` 应为 0。 |
| `fix(legion): 派活前校验 provider 深度上限能力` | W3 | 同上包测试；确认 `spawn` / `fork` 路径的 414 项仍绿。 |
| `fix(soul): 模型偏好按 schemaVersion 读取，并对 generation 留出扩展` | W4 | `pnpm --filter @void/void-soul test`；补「加未知字段仍可读」用例。 |
| `fix(soul): 模型偏好锁留下持有者与恢复入口` | W5 | 同包测试；`tests/model-preference.spec.ts` 的「人工清理后可继续」改成按文档步骤走一遍。 |
| `test(legion): 模型解析的优先级与授权矩阵` | W6 | `pnpm --filter @void/void-legion test`；项数写回 §8。 |
| `docs(agents): 回写第二轮审查与后续计划` | 本次回写 | 本章即产物；`docs/` 下无死链。 |

批次一、二全部落地后，按 §6 重跑：`pnpm run typecheck`、`pnpm run test`、`pnpm run check:primitives`、`pnpm run build`，并把命令与退出码追加到 §8；真实提供方与早期宿主仍按 W9 单独排期。

**2026-12-12 状态**：上述工作项都已在工作区落地并跑过 §6 的四道门禁（见 §8），但**还没有提交**——这次改动与本功能原有的一批未提交文件混在一起。提交时按上表拆开，一条一件事。W9③ 顺带改了两处**仓库级**文件，要和功能提交分开：根 `package.json` / `pnpm-lock.yaml` 增加 `vitest` 开发依赖（R11），以及 5 个 spec 的平台无关路径修复（R12、R13）。另有 `docs/测试用APIkey.txt` 已进 `.gitignore`，不要提交它。

## 10. 宿主升级必查表

本功能有 6 处依赖宿主**私有**契约（不是公开插件 API）。宿主升级后其中任何一处变了，Void 都不会编译失败，只会静默降级或到运行时才炸，所以每次升级照这张表核对一遍。核对方式都是「读已装产物」+「隔离宿主最小启动」，不需要读宿主源码仓库。

| # | 契约点 | 宿主出处（本次核对时） | Void 的用法 | 变了会怎样 |
|---|---|---|---|---|
| 1 | 精确 Fetch 路由在回调前做 owner 准入 | rc.5 `@deepseek-ai/dsh-client-connection/lib/index.js`：`createSharedFetchHandler` 命中 exact 路由后 `peer.principal.kind !== "owner"` → 403 | 两条 `/api/void/model-preferences*` 路由只靠这道准入，自己不再验身份 | 改鉴权模型 → 写接口可能对非 owner 开放；必须重核再发布 |
| 2 | 模型目录的两个入口与信封 | rc.5 `dsh-api-session-controller` 的 `session/modelCatalog`（无参）；alpha.4 `ModelController`（namespace `models`）的 `catalog()`；两者都回 `RemoteResult<T>` = `{ok:true,value}` / `{ok:false,error:{code,message}}` | `model-catalog.ts` 先试 `ctx.get('remote.models')` 再试 `remote.session.modelCatalog`，按信封取 `value` | 入口改名或换信封 → 卡片目录报「宿主未提供目录能力」或格式无效 |
| 3 | `modelSelection` 投影的 wire view | `dsh-agent` 的 `modelSelectionProjectionDefinition`：`wire.view` 返回 `{lastUsed, next}`；客户端的 `sessions.binding(id).session.projections.faceOf('modelSelection')` 是 identity-stable face | `session-model.tsx` 读 `{next,lastUsed}` 显示「下次使用 / 上次请求使用」 | 字段改名或不给 `next` → 两行永远显示「不可读取」 |
| 4 | `off` 隐藏规则 | alpha.4 `ui-model-selection/src/client/ModelSelect.tsx`：`OFF_HIDDEN_PROVIDERS = {deepseek-account, deepseek-official}`，规则 `effort.id !== 'off' || effort.id === defaultEffort`；rc.5 的选包没有这条规则 | `modelEfforts()` 复刻这条规则（跟随较新的一版） | 宿主改提供方 ID 或改规则 → 卡片与原生选择器在 `off` 上再次分叉（可用集合不同） |
| 5 | `keyedHooks` 注入面 | `ui-slots` 的 `InjectFace` / `PropsKeyedHooks`：`inject.keyedHooks[name]` 合成 `use<Name>`，源是 `(key) => HostObservable 或 undefined` | 卡片用 `keyedHooks.sessionModelSelection` 拿 `useSessionModelSelection` | 改成 `hooks` 或别的键名 → prop 变 `undefined`，卡片静默显示「不可读取」（不报错） |
| 6 | activation spec 形状与深度能力 | `dsh-subagent/lib/types/types.d.ts` 的 `SubagentActivationSpec`（扁平：`parent`/`prompt`/`maxDepth`…）；`SubagentStartRequest.maxDepth`「Requires `depthLimit`」；服务有 `rootOf` ⇔ 扁平 | `subagent-compat.ts` 按 `rootOf` 选形状；`activationMaxDepth` 取宿主深度；`assertProviderSupports` 先验 `depthLimit`；`subagent-provider.ts` 检查 `capabilities.agentOptions` | 形状判断错 → `startActivation` 收不到 `parent`；能力表改名 → 派活全部在 start 被拒 |

### 10.1 真实提供方烟测怎么做

需要一条真实 key 时才跑（默认门禁不带密钥）。`docs/测试用APIkey.txt` 里的官方 key 已实测可用（`GET https://api.deepseek.com/models` 返回 200，模型 `deepseek-flash` / `deepseek-v4-pro`，等级 `low/high/max`，默认 `high`）。

1. 用 `.tmp/w9-live-real-probe.mjs`（隔离宿主 + 官方 API 路由 + 两条 lane）。它只读 key 文件里的第一行 `apikey:`，写进子进程的 `DEEPSEEK_API_KEY`，不打印、不落盘。
2. 跑 `node .tmp/w9-live-real-probe.mjs`；证据写 `.tmp/w9-live-real.jsonl`，两个事件的判读方式：
   - `live`：每条 lane 的 `modelRoute`（回执/运行记录）必须与 `header`（子会话首个 `request/header`）**逐字相同**；
   - `baseline`：父会话、旁观会话、部署默认三项与开跑前相同。
3. 换模型或等级时只改探针顶部的 `laneAChoice` / `laneBChoice` / `parentChoice`，其余不动。真实 key 的消耗约每条 lane 一次请求 + 少量标题/续轮请求。

**不要**把 key 写进 `cordis.patch.yml`、脚本常量或任何提交物；`docs/*APIkey*.txt` 已在 `.gitignore` 里。
升级时的最小核对顺序（全部在已装产物上做，不读仓库）：

```powershell
$h = "$env:APPDATA\npm\node_modules\@deepseek-ai\dsh"
(Get-Content "$h\package.json" -Raw | ConvertFrom-Json).version          # 宿主版本，别用 dsh --version
Select-String -Path "$h\node_modules\@deepseek-ai\dsh-client-connection\lib\index.js" -Pattern 'principal.kind !== "owner"'
Select-String -Path "$h\node_modules\@deepseek-ai\dsh-api-session-controller\lib\typert.remote-client.d.ts" -Pattern 'modelCatalog'
Select-String -Path "$h\node_modules\@deepseek-ai\dsh-subagent\lib\types\types.d.ts" -Pattern 'readonly maxDepth|readonly parent'
Select-String -Path "$h\node_modules\@deepseek-ai\dsh-subagent\lib\types\index.d.ts" -Pattern 'rootOf|resolveMaxDepth'
Select-String -Path "$h\node_modules\@deepseek-ai\dsh-client-ui-model-selection\lib\client.js" -Pattern 'deepseek-official'
```
```powershell
# 然后：原语声明按新宿主重生成并核对；卡片与军团各跑一遍隔离宿主
pnpm run gen:primitives; pnpm run check:primitives
$env:DSH_HOME = ".tmp\void-entry-p1"; dsh --profile entry web   # 端口 3699，别用日常 profile
```
