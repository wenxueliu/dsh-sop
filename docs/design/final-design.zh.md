# dsh-sop 最终设计文档

> 状态：最终方案（产品边界与核心运行语义已确认）
> 范围：单宿主、单用户；模板与版本、节点定义与复用、主会话节点、人工 Gate、Owner、检查、能力注入、`foreach`、运行记录、界面与迁移。
> 协议层：本文不讨论图协议的版本、字段、Schema、节点定义文档格式或动态节点的线协议；这些留给后续协议设计。本文定义 dsh-sop 在产品与运行时层面对这些能力的需求和语义。
> 合并来源：[主会话节点设计](main-session-nodes.zh.md)、[主会话节点与边模型设计](main-session-nodes-v2-edges.zh.md)、[设计态说明](../implementation/design-time.zh.md)、[节点定义说明](../implementation/node-definitions.zh.md)、[运行态说明](../implementation/runtime.zh.md)，以及此前终版运行时设计已确认的决定。
> 文档关系：本文件统一取代上述文档中互相冲突的部分；旧文档保留为历史资料。最需要注意的是：不再有 GE 代次、adoption、修订节点或上游节点重做；Gate 和失败检查不再退回已结算上游，而是在当前节点内修复。

## 摘要

dsh-sop 是一个在 DeepSeek Harness 中运行、可复用、带版本、可审计的 SOP 运行时。一个 SOP 是一个场景的固定操作程序；它的存储定义是模板，模板由追加式版本组成，一次执行是一个 Run。

最终执行模型是：

- 一次 Run 只有一份执行图；主图的主节点、边和路由结构保持静态。
- 节点尝试失败时，当前节点在自己的 Node Instance 上重试。
- 需要修改已经结算的早期节点时，不重做上游节点，而是当前节点在自己的 Attempt 内调用该节点的能力或另一个 SOP 来修复；修复状态归属于当前节点。
- 缺少上下文时由 Owner 介入；问题通过当前节点的 Node Session 呈现，不默认放行。
- 检查节点与 route 合并；检查失败可以选择一条 failure route；指向已结算上游的失败目标变成当前节点内部的修复能力调用，指向下游未结算节点的目标保持失败边语义。
- 一个检查节点组保持一次结算、一个自动修复预算和一个 Gate。
- 当前产品继续使用持久主会话节点、Node Report、Owner、人工 Gate、检查、通知与 SOP 页面；不增加外部 Runtime API。

## 1. 产品定位与边界

### 1.1 产品定位

dsh-sop 是 DeepSeek Harness 宿主内的插件服务，不是独立的 Agent Executor。它定义、存储、校验、调度和审计 SOP 图，节点的实际 Agent 工作直接使用 Harness 的原生 Session、Agent、工具和模型能力。

产品对象分三层：

- **SOP**：一个场景长期复用的操作程序，例如“写每周技术简报”。
- **模板**：该 SOP 的存储定义，拥有身份、名称、描述、追加式版本和归档状态。
- **Run**：对某个模板版本、某组参数的执行；Run 属于启动它的 Session。

模板不是某个 Session 的私有数据，而是宿主级对象，跨 Session、跨项目共享。Run 及节点执行绑定到创建时的模板版本、图、节点定义、默认值、配置和参数快照。

### 1.2 设计原则

- 主流程静态；方案不在失败后回退、重放、复制或替换已结算的主图节点。
- 旧节点与已提交输出只读；修复产生的新结果归属于当前节点。
- 动态性只发生在节点作用域内，或由明确授权的 `foreach` 动态节点承载。
- Coordinator 是唯一权威写入者；Node Session、Node Report、页面投射和通知都不是调度状态真值。
- 程序决定与人工决定分开；模型不能自批 Gate，不能伪造修复成功。
- 先持久化，再推进控制流；未知状态按 Fail Closed 处理。
- 不重复建设 Harness 已有能力，不引入独立 Executor、Adapter、Registry、Conversation Engine、Session Store 或全局 Memory。
- 复用当前产品的会话语义、Owner、Gate、检查、通知、模板编辑与目录能力。

### 1.3 非目标

- 多宿主、多机、分布式调度或组织级多用户权限系统。
- 独立进程或宿主停止后继续运行的服务。
- 重建 GE 代次、adoption、修订分支或上游回退。
- AgentGraph 式 Loop、Join Policy、ANY/QUORUM、单入口约束或布尔条件 first-match 路由。
- 外部 `/v1` Runtime API、API 网关、Webhook、多租户管理平台。
- 完整 Durable Recovery、确定性 Replay、exactly-once、自动补偿或分布式事务。
- 独立 Conversation Engine、Session Store、全局共享 Memory、独立 Executor/Adapter/Registry。
- 图协议层细节：本文不定义协议版本、字段与 Schema；动态节点和 failure route 的图结构承载由后续协议工作决定。

## 2. 关键设计决定

| 主题 | 最终决定 |
|---|---|
| 主流程 | 静态；不因检查或人工退回而改变结构 |
| 节点失败 | 当前 Node Instance 的 Attempt 按既有 Retry Policy 重试 |
| 修改早期节点 | 当前节点在自身 Attempt/Node Session 内调用其能力或另一个 SOP 修复；不重做上游 |
| 图执行 | 一个 Run 只有一份执行图；没有 generation、supersedes 或 adoption |
| 动态注入 | 节点内部子 SOP/节点能力调用，不是主图 Node Instance；主图不增节点或边 |
| Gate | 批准/退回只作用于当前节点；退回创建当前节点的新 Attempt |
| 检查节点 | 保留独立检查节点与主会话；检查与 route 合并为节点能力 |
| 失败路由 | 每次失败只选一条；不同失败情形可对应不同 route；一条 route 可含多个目标 |
| 失败路由选择 | 多检查失败时选失败目标在图中拓扑位置最早者；并列按声明顺序 |
| 失败路由的上游目标 | 当前节点内部能力调用；不产生主图节点重做 |
| 失败路由的下游目标 | 保持失败边语义；当前节点最终仍失败时才激活 |
| 自动修复预算 | 每个检查组一次结算、一个自动修复预算、一个 Gate |
| `foreach` | 按项形成正式可执行节点；每项有独立身份、Owner、Gate、检查与重试；图协议承载后续设计 |
| Node Session | 普通持久主会话，归属 Owner；不是执行身份 |
| Node Report | 节点只写自己的 Attempt 目录；是提议，不是权威状态 |
| Owner | 本阶段为标签、通知对象和人工交互归属；不是登录权限边界 |
| 通知 | 可扩展 outbox；事件带 `eventId`；不是状态真值 |
| 协调器主会话 | 本期不增加 |
| 外部接口 | 保持 Session 工具与现有页面；不新增外部 Runtime API |
| Retry 与副作用 | 保留当前模板与默认重试行为；副作用声明可选 |
| 配置 | 宿主硬上限、模板默认、节点覆盖；配置随 Run 固定；不热更新 |
| Run Resume | 保留为跨 Run 的新执行，继承已完成输出；不是同 Run 的 GE/adoption/回退 |
| 人工问题 | 通过当前 Node Session 的 `ask_user_question`；问题无法回答时保持未决 |

## 3. 术语

| 术语 | 含义 |
|---|---|
| SOP | 一个场景的固定操作程序 |
| Template / 模板 | SOP 的宿主级存储定义；有 id、名称、描述、追加式版本、当前版本和归档状态 |
| Version / 版本 | 模板节点图、默认值及元数据的不可变快照；Run 固定版本 |
| Run | 对某模板版本、某组参数的一次执行；属于启动它的 Session |
| Owning Session | 启动 Run 的 Session；持有 Run 目录入口和 Run 的写权限 |
| Node Owner | 节点责任人；Run 启动时确定；本阶段不是访问权限 ACL |
| Node Instance | 执行图中的一个节点出现；一次 Run 中至多一次结算 |
| Execute（执行中的节点） | 已获得 Node Session 和 Attempt、正在工作的节点 |
| Node Session | 节点使用的普通持久主会话；Owner 可与其对话；不是执行身份 |
| Attempt | 当前 Node Instance 的一次执行回合；Retry 创建新 Attempt |
| Node Report | 节点写入自己 Attempt 目录的状态文件与交付件；是提交，不是权威状态 |
| Settlement | Coordinator 验收后写入的权威结算：结果、route、输出与关联 |
| Edge Resolution | 一条边在源结算后的激活/被动/阻断状态与绑定值 |
| Check | 节点内一组检查器，可为模型检查或脚本检查 |
| Verdict | 单个检查的通过或失败判定及证据 |
| Route | 节点成功时选择的命名分支 |
| Failure Route | 节点失败时选择的命名失败分支 |
| Repair / 修复 | 当前节点在自身 Attempt 内调用其他节点能力或 SOP，处理上游或自身问题 |
| Capability Invocation | 当前节点内部的子 SOP 或节点能力执行；不是主图 Node Instance |
| Invocation Scope | 一次 Capability Invocation 内的节点、Attempt、会话、检查与人工交互范围 |
| Context Bundle | 传入 Capability Invocation 的显式上下文集合 |
| Expansion Boundary | `foreach` 展开的静态边界节点；动态生成节点位于其展开范围内 |
| Artifact Revision | 修复产生的新交付件版本；不修改上游已提交的 Node Output |
| Gate | 当前节点的负责人决定：批准或要求当前节点返工 |
| Check Budget | 一个检查组有限的自动修复次数；耗尽后升级到 Gate |
| Projection / 投射 | 从权威状态派生的页面、会话面板或通知视图 |
| Legacy | 迁移前已存在的运行与旧 `tasks`/`depends_on` 执行模式 |

## 4. 架构

### 4.1 两侧与宿主

dsh-sop 分为设计态与运行态：

- **设计态**：定义 SOP，管理模板、版本、节点定义、作者流程、校验、存储和目录；不执行 Run。
- **运行态**：选择模板版本，解析节点定义，实例化执行图，调度节点，管理 Attempt、Node Session、检查、Gate、修复、输出与记录。
- **Harness**：节点 Session 的宿主，提供 Agent、模型、工具、会话持久化、用户问题和 Shell 等原生能力。
- **宿主插件服务**：Coordinator、通知 outbox、SOP 页面路由和运行目录驻留在 DSH 宿主内；不启动外部服务。

### 4.2 Coordinator Service

Coordinator Service 是 Single Writer，拥有：

- 权威 Run 存储：Run、执行图快照、Node Instance、Attempt、Settlement、Edge Resolution、Gate、检查 Verdict、修复预算、Capability Invocation、通知 outbox；
- 调度：静态图的 READY 判定、节点分发、并发额度、重试与修复、取消；
- 控制流：节点结算后的边解析、分支选择、失败 route、Gate 与人工问题状态；
- 会话管理：创建/恢复 Node Session、绑定 Session 与 Run/Node、投递任务消息；
- 报告接收：读取 Node Report，校验交付件、输出、失败信封和 route；
- 持久化与投影：宿主级记录、页面目录、Session 投射与通知。

Coordinator 不实现节点内部 Agent 能力，也不替代 Owner 做批准。当前不增加“Coordinator 主会话”；未来的只读控制台只能是受限控制器，不能直接写权威状态。

### 4.3 单一权威与数据归属

| 数据 | 位置 | 写入者 | 是否权威 |
|---|---|---|---|
| Run 图、节点状态、Attempt、Settlement、Edge Resolution、Gate、检查、预算、会话绑定、Owner、通知 outbox | Coordinator 的宿主级存储 | Coordinator Service | 是 |
| Node Report 与交付件 | Run 目录下每个节点/Attempt 的目录，以及模板声明的业务路径 | 当前节点 | 提议，Coordinator 校验后采信 |
| Node Session 对话 | DSH 会话日志 | Harness/会话机制 | 证据与现场，不是调度状态 |
| 模板与节点定义 | 设计态存储 | 设计态工具或文件编辑 | 是（只影响新 Run） |
| 页面、目录、会话投射、通知 | 从权威状态派生 | Coordinator/UI | 只读派生 |

Node 只写本 Attempt 的状态文件和模板声明的交付件；不能写共享 Run 状态，也不能写其他节点或 Owner 的产物。迟到、重复或字段不匹配的 Node Report 一律拒绝，不能改写已经提交的 Settlement。

Coordinator 的写入按单写者事务或等价机制串行化；每次刷新以权威存储为准，不把派生目录当作来源。

### 4.4 主流程与节点内动态修复

```text
主图（静态）
  Node A ──▶ Node B ──▶ Check C ──▶ Node D
                   │
                   └─ 当前节点内部（不改变主图）
                        ├─ Capability Invocation：其他 SOP / 节点能力
                        ├─ 必要时 ask_user_question / Gate 人工介入
                        └─ 修复结果作为当前节点的新 Artifact Revision / 输出
```

- 检查 C 失败不会把 B 重置为 READY，也不会创建 B′、C′ 或新的图执行。
- C 可以在自己的 Attempt 内调用 B 的能力或修复 SOP；B 的 Node Instance、Node Session、Settlement 和输出保持只读。
- 修复结果要进入下游，必须由当前节点在其 Node Report、输出端口或新的 Artifact Revision 中发布，不能假设 B 的旧输出被改写。
- Capability Invocation 的执行身份归属于当前 Attempt。
- `foreach` 是主流程唯一被授权的图级动态扩展：它由静态边界节点展开并管理一组正式的动态节点，不替换旧节点。

## 5. 设计态

设计态负责定义 SOP，不调度节点、不创建 Node Session、不持有 Gate、不执行 Retry、不修改 Run。它不运行 Agent。

### 5.1 模板与版本

- 一个模板就是某个场景的 SOP；场景变化才新建模板，同场景修改步骤产生新版本，仅输入变化使用 Run 参数。
- 模板有宿主级唯一 id、名称、描述、当前版本、版本列表和归档状态。
- 模板版本是追加式历史：追加版本保留早先版本；Run 固定模板版本和内容快照。
- 修改名称或描述属于元数据更新，不产生新版本。
- 归档是退役，不是删除：保留所有版本和 Run 记录，默认隐藏；归档期间拒绝新 Run、新版本；可取消归档。
- 模板存储为宿主级 YAML 文件（当前产品使用每模板一个文件）；模板跨 Session、跨宿主项目共享。人工编辑文件不升版本号这一既有行为保留，但 Run 必须固定内容哈希或快照，后续编辑只影响新 Run。
- 模板页面与作者工具是唯一的持久化入口；不提供可视化图编辑器。

### 5.2 作者流程

- **Preview**：只校验、不写盘，一次返回全部违规、警告、解析结果与渲染摘要。
- **Create**：对同一份文档重新校验，然后等待用户在一张审阅卡片上确认；没有配置 `userQuestions` 服务、没有已连接客户端或调用方不是 live root agent 时拒绝，不静默落盘。
- 审阅卡片只批准或否决，不直接编辑；选择“继续编辑”时把反馈返回给作者。待批准的草案只存在于确认期间，不写入持久存储。
- **List/Get/Update/Archive/Unarchive**：查询目录、读取版本、修改元数据、归档或恢复。`archive` 和 `create` 一样需要确认；`unarchive` 不需要。
- **在线编辑**：模板页面配置标签中的 YAML 保存后追加新版本，旧版本保留。
- **手工编辑**：通过系统编辑器直接改模板文件；改已有版本是原地修改，不升版本，目录在下一次读取时生效；要保留旧版本需使用在线编辑或追加版本。
- 模板页面和 Session 面板是查看表面；Run 的启动、取消和轮询通过 Session 工具完成，浏览器不能在其他 Session 中启动 Run。

### 5.3 节点定义与目录

节点定义是可复用、不可变、按精确 `(id, version)` 标识的工作单元；一个 Run 固定节点定义版本和内容。

节点定义可以描述：

- 工作节点：交给节点 Session 的指令、期望输出和可复用的验收说明；
- 检查节点：检查器、Verdict 分类、失败 route 映射和修复目标；
- 模板引用节点：被引用模板与版本；
- `foreach` 边界：源、被引用模板版本和展开限制；
- 端口、成功 route、失败 route 与能力依赖。

节点定义的端口、route、行为和实现配置由 dsh-sop 自己的 schema 管理；本文不规定其文档字段。行为变化、接口变化、依赖变化或实现元数据变化都发布新版本，不原地修改旧版本。

节点定义目录：

- 保存定义、解析精确版本、记录可用性和归档/缺失状态；
- 模板版本和 Run 固定解析后的节点定义集合；
- 节点定义本身没有 Session、Attempt、Gate 或 Run 状态；
- 节点能力可以共享给多个模板和 Run。

定义之间的依赖是可用性要求，不是执行顺序、图边或数据流；需要图里可见就显式放置节点并连边。

### 5.4 节点种类与粒度

- **工作节点**：执行 SOP 工作，拥有一条持久的 Node Session、Attempt、Node Report 和可选的 Gate。
- **检查节点**：拥有主会话、Owner、检查预算和一个 Gate；内部验证器继续使用子会话或宿主 shell。检查节点本质上是带检查的节点，不另设独立的 Route 节点类型；route 是节点的可选能力。
- **模板引用**：在 Run 启动时展开为同一张图的节点实例，不是节点种类、不保留会话、不是子 Run。
- **`foreach` 边界**：静态边界节点，在运行期按源列表展开条目；条目中的工作/检查节点是正式可执行节点，拥有各自的身份、Node Session、Owner、Gate、检查与 Retry。
- 节点是重试、Gate、检查、配置、负责人和失败隔离的单位；一个节点可以包含多轮工具或子代理工作。节点粒度按“一个可命名的产物，或一处需要独立控制的地方”设计，不因步骤包含多个动作而过度拆分。

### 5.5 模板引用、包依赖与 `foreach`

- **模板引用**：在 Run 启动前把被引用模板版本的节点/边展开进同一张执行图；id 变为限定 id，引用不创建子 Run、子生命周期或独立 Session；入口节点通过 `input.entry` 取得上游数据；内部仍看到被引用图的上游 id；Run 共享本次参数。引用本身不写 `retry`、`human`、`output` 或运行时字段，这些属于被引用节点的定义/配置。版本在 Run 开始时固定；环、缺失版本、已归档目标和超限组合在启动前拒绝。
- **包依赖**：只作为定义可用性与依赖闭包，不创建节点、边、会话或执行顺序。
- **`foreach`**：`from` 是同一模板中的工作节点，源输出是一个对象数组，每项有稳定 `id` 和 `input`。源结算后，边界按条目展开节点，条目入口接收 `input`；每个条目节点是正式可执行节点，可独立重试、进入 Gate、运行检查、拥有自己的 Owner 并产生输出。所有条目出口结束后边界才结算；边界本身不是工作节点。条目列表无效、id 冲突、超限或展开目标不可用，边界明确失败。展开在同一 Run 中最多一次，不因源失败或后续修复而重新展开；Run 内不存在源任务被退回后重展开的路径。每项图身份、结算和边需要图协议层的动态节点语义；具体协议设计不在本文范围。
- 模板引用、包依赖和 `foreach` 都是产品概念；它们的图文档字段与协议版本在后续协议层定义。

### 5.6 校验与运行前解析

校验在 preview、保存、Run 创建及动态展开前执行：

- 图结构、节点/边引用、无环、入口/分支/汇合、route 与引用约束；
- 节点定义精确版本可解析，包依赖闭包完整，能力目标可用；
- 模板引用、`foreach` 源与边界可解析，条目唯一性和展开上限可检查；
- 实现检查：provider、model、preset、运行能力与宿主上限；
- 图结构问题和实现能力问题分开报告，不能互相混报。

校验错误阻止创建/运行；警告允许继续但必须返回。非法结构不能静默修复。Run 创建前的解析/展开结果成为不可变执行图快照；图协议字段的校验属于后续协议设计。

### 5.7 默认值与配置

- 配置优先级：宿主硬上限 → 模板版本默认值 → 节点实例覆盖；模板/节点不能超过宿主硬上限。
- 运行配置覆盖 provider、model、reasoning effort、token 上限、agent preset、重试、Gate、检查和核对/检查预算等允许项；Owner 在 Run 启动时确定，不写入模板。
- Run 固定解析后的逐节点配置快照；后续修改模板或配置不影响本 Run；当前不支持运行时热更新。
- 配置页面显示生效值及其来源层；运行详情读取 Run 自己保存的解析结果。

## 6. 运行态

### 6.1 Run 准备

Run 创建时：

1. 校验模板版本和节点定义，解析模板引用，固定 Node Definition 版本与内容哈希；
2. 校验并规范化 Graph Input，保存不可变参数快照；
3. 解析默认值、Owner、运行配置、能力集合与宿主上限；
4. 生成不可变执行图/运行计划快照；
5. 创建 Run 记录和所属 Session 关联；Run 异步启动；
6. 按静态图调度可执行节点。

Run 属于启动它的 Session；启动、取消、查询等写操作由该 Session 的工具执行。Run 的只读目录可被宿主页面展示，但不改变归属。

**Run Resume。** 现有 `resume` 仍是跨 Run 的新执行，不是同一 Run 的回退：终端 Run（`failed`、`aborted` 或被重启打断）可续成新 Run，固定同一模板版本与参数，继承旧 Run 中已完成节点已经提交的输出，只重新执行未完成/失败节点。旧 Run 保持只读，新 Run 记录 `resumedFrom`；继承结果写入新 Run 自己的权威结果记录（不是旧 Run 活动 Node Instance 的活引用），继承节点不创建新 Attempt；未完成的节点按新 Run 规则执行。与旧 Run 的参数或版本不同、模板已归档、Run 仍存活或已成功、继承输出不可用或已超出保留期时拒绝 Resume。宿主重启不自动触发 Resume。

### 6.2 执行图与节点身份

- 一次 Run 只有**一份执行图**；不再有 `generation`、`supersedes` 或 adoption。
- 每个 Node Instance 有全局唯一、不透明、不可变的执行身份；模板内 id 只用于图内定位，不能当全局执行身份。
- 一个 Node Instance 在一次 Run 中至多一次 Settlement。`foreach` 展开的动态节点同样如此。
- Retry 保留 Node Instance，只创建新 Attempt。
- 修复不创建新的主图 Node Instance；修复后旧节点不重结算。
- 跨 Run 的运行时身份引用必须拒绝；Run Resume 创建时显式继承的已完成输出快照是唯一的跨 Run 继承入口，它在创建新 Run 时固定为新 Run 自己的记录，不是旧 Run 活动对象的活引用。
- Node Session 绑定到 Node Instance/Attempt；Node Session 不是节点身份，也不是 Run 身份。

### 6.3 状态

Run 状态沿用当前产品：

```text
running ──▶ awaiting_human ──▶ running
running ──▶ succeeded | failed | aborted
```

`awaiting_human` 表示等待 Gate 或节点内人工回答，不是新的图执行。

Node Instance 状态：

```text
waiting ──▶ ready ──▶ running ──▶ awaiting_gate ──▶ running
                         │                        │
                         └──────────▶ settled      └──▶ settled
                         └──────────▶ cancelled
```

- `settled` 的结果单独记录为 `success | failure | not_selected | blocked` 及 route；
- `cancelled` 表示因 Run 取消而未完成结算，不能伪装成成功或失败；`waiting`、`ready`、`running`、`awaiting_gate` 都可能因取消进入 `cancelled`；
- 当前节点调用能力不产生新的 Node Instance 状态；Capability Invocation 有自己的状态；
- 当前节点等待人工回答时，Run 进入 `awaiting_human`，节点仍隶属当前 Attempt，不创建新节点或主图 Gate。

Attempt：

```text
created ──▶ running ──▶ succeeded | failed | cancelled
```

一个 Node Instance 同一时刻至多一个活动 Attempt；旧 Attempt 保留。

Capability Invocation：

```text
pending ──▶ running ──▶ succeeded | failed | cancelled
               │
               └──▶ waiting_human ──▶ running
```

Gate：`open | approved | returned | superseded`。检查节点仍有一个自动修复预算和一个 Gate。

### 6.4 节点执行与 Node Report

1. 调度器只把入边全部解析、满足运行条件的节点置为 READY。未选中的分支、被阻塞的节点不创建 Node Session，也不产生 Attempt；它们由 Coordinator 写入结算结果。根节点可直接执行。
2. 节点首次开始创建或恢复 Node Session；写入 Attempt 和不可变 Node Input Snapshot；投递任务消息。
3. 节点执行自己的工作，可在 Attempt 内调用能力、提问、运行内部工具。节点内提问不创建主图节点。
4. 节点原子写 `status.json` 和交付件；Coordinator 读取并校验 run/node/attempt/session 归属、交付件存在性、哈希、输出、失败信封和 route。
5. 节点带 `human: true` 时，工作完成后先进入当前节点 Gate；Owner 批准则按成功结算，退回则创建当前节点新 Attempt。Gate 不重做上游。
6. 检查节点运行检查组；全通过可成功结算，失败按 failure route 进入内部修复、Gate 或下游失败边（见第 6.6 节）。
7. Coordinator 写入正式输出、Artifact Revision、Settlement 和 Edge Resolution；随后解析出边、更新 READY 或结算 blocked/not selected。
8. 所有主图节点进入终态后按 Run 状态规则结束。Run 不会产生第二次图执行。

Node Report 是提议，不是完成信号；节点不能写 Settlement 或 Edge Resolution。报告中有输出端口时，节点必须提供声明端口；成功并在定义声明 route 时必须且只能选一条声明 route；失败时不伪造成功 route；定义声明失败 route 时，失败结算必须能确定一条声明的 failure route（自动检查按第 6.6 节规则选择），否则不能直接结算。Coordinator 的验收还包括 Gate 和检查。

### 6.5 Retry、Attempt 与输入快照

- Retry 沿用当前产品模型：`maxAttempts` 包含首次尝试，默认 1；退避与上限沿用配置；每个 Attempt 都保留历史。
- 节点第一次失败不立即让 Node Instance 失败；允许重试时 Node Instance 保持运行；Attempt 耗尽或不可重试才写入失败结算。
- Retry 创建新 Attempt，保留 Node Instance；Node Session 是否复用、分叉或新建按当前范围和上下文污染规则。
- Retry 复用原 Node Input Snapshot，不重新解析上游输出或 Graph Input。
- Run 已取消、Attempt 超时终止、策略不允许或外部副作用约束不满足时，不启动新 Attempt。
- 自动检查修复预算与 Retry attempts 分开计算：Attempt 失败消耗 Retry；业务性检查不通过消耗检查组修复预算，不增加主图节点。
- 副作用声明可选；当前模板默认重试行为不因没有声明而改变，Runtime 不假定 Harness 或外部系统支持幂等，也不提供 exactly-once。

### 6.6 检查、route 与失败处理

检查节点保留为独立节点，拥有 Node Session、Owner、检查预算和 Gate。检查器在节点内部用并行子会话（模型检查）或宿主 shell（脚本检查）执行；检查组一起形成一次判定，保持一次结算、一个预算和一个 Gate。

- 全部通过：节点可以成功结算；若声明了成功 route，选一条成功 route，否则按成功边推进。
- 任一失败：节点产生失败判定，并按一条 failure route 处理。多检查失败时按失败目标在图中拓扑位置最早者选择；并列按声明顺序；无主图目标时按声明顺序。failure route 一次只选一条；一条 route 可以绑定多个目标。
- failure route 的目标分两类：
  - **已结算节点或显式修复能力**：在当前节点 Attempt 内发起 Capability Invocation，调用该节点的能力或修复 SOP。不创建主图节点，不重做上游，不产生新的上游 Settlement。
  - **尚未结算的下游节点**：保持主图失败边语义；当前节点最终结算为 failure 时才激活。
- 如果一条 route 同时有修复目标和下游目标，先执行内部修复并重新检查；修复后通过则节点成功结算，下游失败边不激活；只有当前节点最终仍失败，才激活下游失败边。
- 当前节点自身不通过 failure route 重做；自身重试走 Attempt。failure route 指向当前节点自身视为无效。
- 没有可用 failure route、无法归因、修复预算耗尽、检查不能产生 Verdict 时进入当前检查节点 Gate 或机械失败流程；不能静默放行。
- 检查的负判定是业务判定，记录 Verdict、route 和原因，不作为执行 Error Record。只有检查无法运行、无法完成判定、持久化或控制流错误等才是 Error Record。
- 自动修复调用消耗检查组的自动修复预算；Owner 的 Gate 决定和人工要求返工不消耗自动预算。检查组预算耗尽后仍失败，进入 Gate，由 Owner 批准或要求当前节点继续修复。
- 检查节点不会把已结算节点重置为 pending，不创建新主图节点，不产生第二份图执行。

### 6.7 Gate 与人工介入

- Gate 批准：接受当前节点结果；有成功 route 时按其推进。
- Gate 退回：只作用于当前节点，创建新 Attempt，并将 Owner 反馈放进当前 Attempt 上下文；上游节点保持原状态。
- 如果 Owner 希望修改更早节点，反馈应要求当前节点调用该节点能力或修复 SOP；不重做上游。
- 缺少上下文时，当前 Node Session 调用 `ask_user_question`；子 SOP 的问题通过父节点提交。Owner 的回答进入当前节点/Invocation 上下文。无法回答时保持未决，不默认批准。
- Gate 和问题都使用持久 Coordinator 状态与节点会话入口；不依赖 live Agent 常驻，可在重启后重新打开。
- Owner 在 Gate 未决期间和节点完成后可自由聊天；只有通过、退回或显式新 Attempt 影响 Run。模型不能自批 Gate。
- 通知只提示 Owner 关注，不承载决定；Gate 决定由 Coordinator 记录。

### 6.8 Capability Invocation：节点内动态修复

当前节点可以在自身 Attempt 内调用：

- 一个精确版本的节点定义能力；
- 一个精确版本的 SOP 模板内部执行；
- 宿主/节点/模板策略明确允许的其他能力。

调用对象解析失败、版本缺失、未授权或能力不在目录中时明确失败，不降级。

主图影响：

- 不创建主图 Node Instance、边、Edge Resolution、Settlement、Gate 或 Owner；
- 不修改当前 Run 的主图快照；
- 不把子 SOP 节点结算映射成主图节点；
- 父节点等待子执行结束，再决定继续、重试、进入 Gate 或结算。

子 SOP：

- 在 Invocation Scope 内使用自己的执行图和内部节点；可沿用本设计的静态图、检查、修复语义；
- 调用对象的负责人沿用当前节点 Owner；内部人工交互通过当前节点 Node Session 或当前节点 Gate，不产生独立主图 Gate；
- 内部节点、Attempt、检查、失败判定、等待和输出在 Invocation Scope 记录；嵌套调用受深度与资源限制；
- 不能修改主 Run、其他主节点或它们的 Session。

上下文：

- 调用方提供显式 Context Bundle：当前任务输入、相关上游输出/交付件引用、当前节点产物、检查 Verdict/反馈、Owner 已回答的问题、可选的当前会话摘要或选定引用；
- 不自动暴露完整 Owner 聊天、全部主节点历史或全局共享 Memory；
- 子 SOP 缺少上下文时，提出结构化问题；父节点在自己的 Session 中向 Owner 提问或进入 Gate；回答作为 Invocation 输入。求不到回答就不自动放行；
- 子 SOP 输出只作为 Invocation 结果；要影响主流程，必须由当前节点在 Node Report、输出端口或 Artifact Revision 中接受并发布。

权限与限制：

- 目标按精确版本固定；调用目标必须被当前节点/模板/Runtime 策略允许；不能因节点存在就默认任意其他 SOP；
- 宿主限制调用深度、并发、超时和资源；超限明确失败，不静默丢弃；
- 取消父 Attempt 时，活动 Invocation 一起取消；无法确认终止时记录不确定，不伪造成功或取消；
- Invocation 失败记录在当前 Attempt 内；当前节点按 Retry Policy、修复预算或 Gate 处理，不直接产生主图失败结算。

- 节点内部仍可按 Harness 能力使用工具、脚本或普通 subagent；它们属于当前节点/Attempt，不是主图节点、不创建 Owner/Gate，受当前节点工具策略和资源限制约束。

### 6.9 `foreach` 的运行语义

- `foreach` 由静态边界节点承载；源结算后按源输出的 `{id, input}` 数组展开；条目 id 稳定；展开前要求源列表/目标/边界合法且不超限。
- 每个条目成为正式可执行节点，拥有稳定的 Node Instance 身份、Node Session、Attempt、Owner、Gate、检查、Retry 和 Capability Invocation；条目出口结束后边界才结算。
- 展开发生一次：源结算一次，不因 Retry、修复或后续失败而重新展开。图协议层如何表示动态节点需后续设计；本文定义产品语义与运行时约束。
- 条目节点失败按普通节点/检查规则处理；不回头修改主图或源节点。
- 边界失败、条目 id 冲突、不可用版本、超过展开/嵌套/资源限制时明确失败；已创建但未执行的条目节点要进入明确终态。
- 当前实现中的旧运行期模板展开仍属 legacy；目标方案需要正式动态节点语义。

### 6.10 数据流、输入与输出

- **Graph Input**：Run 创建时校验、规范化并保存不可变快照，在 Run 内不变。现有参数通常是开放对象；若后续引入 schema，则在 Run 准备阶段校验。
- **Node Input**：节点首次进入执行时由参数、激活入边绑定、Entry/引用数据解析并快照；Retry 复用原快照；Capability Invocation 使用独立 Context Bundle，不改变主图 Node Input。
- **Node Output**：成功结算接受后形成正式端口值、引用和哈希；失败 Attempt 不产生正式成功输出；已提交输出不可原地覆盖。
- **Artifact Revision**：修复改动业务交付件时必须生成新 revision；旧 Node Output 仍指向旧 revision；下游若要使用修复产物必须引用当前节点的新 revision/输出，不能隐式改写上游绑定值。
- **分支与汇合**：一个节点成功后按 route 激活出边；未选中边为 passive；源失败/blocked 的未激活边为 blocking；入边未全解析前目标不能执行；阻塞导致的目标不创建会话；没有激活入边时目标不执行；主动边按声明的输出→输入端口绑定投递值；无边绑定只表示控制依赖。汇合只支持静态的全部入边等待；不支持 ANY/QUORUM。
- 不引入独立表达式 DSL；不自动选择“最新输出”；不引用失败 Attempt 的临时输出；修复产物必须显式发布。
- **Run 结果**：Run 状态按实际结算与显式 Gate 决定。节点结算为 failure 后不会被改写成 success；failure route 可以让失败分支继续执行，但不会被当作成功结算，也不会自动使 Run 成功。延续当前产品语义，`succeeded` 要求不存在仍为 failure 且未被 Gate 接受/覆盖的节点结算；`failed` 提供可查询的失败记录；`aborted` 不生成成功结果；未完成 Run 不伪装为终态。

### 6.11 并发、资源、取消与超时

- 静态图按现有 DAG 调度：源扇出、目标等待全部入边解析、有限汇合；没有 ANY/QUORUM；节点调度是 Coordinator 内部角色，不决定业务 route。
- 每节点最多一个活动 Attempt；每 Attempt 内可以有多个受宿主限制的 Invocation；检查节点内部 verifier 并发受检查上限约束。
- 重试、修复调用、检查 verifier 与普通节点共享宿主并发/资源额度；不得借动态调用绕过上限；超限明确拒绝或排队，不静默丢弃。
- 取消 Run：停止调度新节点，向活动 Attempt、检查 verifier 和 Invocation 发出取消，等待可确认的终止；未确认的终止记为不确定，不伪造成功或取消。已成功的节点不回滚。
- Attempt 超时沿用现有 deadline；人工等待期间 deadline 暂停；子调用受父 Attempt 的取消/超时限制，可设置更短截止时间。超时走现有 Retry/Gate/失败流程。
- 进程重启不自动恢复活动执行、不自动重放外部操作；人工可重新调度或启动新 Run，宿主不把它变成回退。
- 一个 Run 只应有一个由 Coordinator 调度的执行；不创建第二份图执行来补救失败。

## 7. 主会话节点、报告、沟通与 Owner

### 7.1 Node Session 模型

- 每个节点的当前 Node Session 是普通 Agent/Session（不是 `subagent` origin）；它不设 subagent 父子归属，Run/Node 关系由 Coordinator 的 Session Binding 记录。
- Node Session 是持久主会话：Owner 可自由对话、提问、查看、在节点完成后继续聊天。它不是节点执行身份，也不能用会话标题或最后一条消息代表权威状态。
- 创建时使用节点专用 preset、解析后的 provider/model/reasoning/token/preset、工作目录和工具策略；不能继承 Owner 的个人助理上下文。
- 系统提示至少说明：节点/运行归属、本轮输入与上游引用、提问使用宿主 `ask_user_question`、完成后写 Node Report 和交付件、不要直接修改共享 Run 状态、不要替下游工作、编排器消息与 Owner 消息的区别。节点完成后仍可聊天，但聊天不改变已提交报告；新任务消息才开启新 Attempt。
- 会话标签带 Run、节点、Owner，便于 UI 分组；Owner 不是 Access Control List。
- 一个节点可保留历史 Node Session；当前会话由 Session Binding 指向。旧 Attempt/Session 不静默删除。

### 7.2 会话复用规则

| 情形 | 会话动作 | 说明 |
|---|---|---|
| 节点首次开始 | 新 Node Session | 模板/节点指令作为首条任务消息 |
| 临时/技术失败 | 当前 Node Session，新 Attempt | 复用会话，追加失败说明/重试指令 |
| 当前节点 Gate 退回或内部修复后需要新回合 | 当前 Node Session，新 Attempt | 追加反馈、修复范围；不重发初始系统说明 |
| 需求、范围或契约基线改变 | 新 Node Session，新 Attempt | 旧会话保留；可带已接受交付件/摘要 |
| 上下文污染、超长、重复犯错 | 从会话前缀 fork 或新 Node Session | 旧历史不删；新会话带摘要/产物 |
| 节点完成后 Owner 聊天 | 不改变 Attempt/状态 | 需要改工作成果时显式请求新 Attempt |
| 子 SOP/节点能力调用 | 执行体内的内部会话 | 不替换、不占用、不成为主图节点会话 |

`attemptId` 永远属于一个 Session；旧 Attempt 报告不能用于新会话。子 SOP 的内部会话由 Invocation Scope 管理，不自动继承父会话全部历史。

### 7.3 活跃与休眠

Node Session 是持久的，但不要求 live Agent 常驻：

- Coordinator 要投递任务/重试/修复指令时，先按需恢复会话再唤醒；
- Owner 打开会话/发消息时由宿主正常恢复；
- Gate 和问题使用 Coordinator 持久状态 + 节点会话入口；即使 Agent 休眠，决定和待办不丢；
- 空闲会话不保持运行时占位。

### 7.4 Node Report 与交付件

Node Report 是本次 Attempt 的最终报告，只在结束写一次；进度放 `progress.json` 或会话/心跳观察，不能覆盖最终报告。

建议目录（具体路径由实现配置）：

```text
<runDir>/nodes/<nodeId>/attempts/<attemptId>/
  status.json
  progress.json
```

`status.json` 草案：

```json
{
  "schemaVersion": 1,
  "runId": "run-...",
  "nodeId": "requirements",
  "attemptId": "att-...",
  "sessionId": "sess-...",
  "status": "completed | failed | blocked | cancelled",
  "startedAt": "...",
  "finishedAt": "...",
  "summary": "一句话结果",
  "result": {
    "outcome": "success | failure",
    "route": "成功 route（如声明，必须且只能选一个）",
    "failureRoute": "失败 route（如声明并可选出）"
  },
  "output": {
    "text": "节点产出说明",
    "deliverables": [
      { "path": "knowledge/requirements/REQ-1/requirement.md", "sha256": "..." }
    ]
  },
  "failure": {
    "code": "FAILURE_CODE",
    "message": "原因",
    "retryable": true,
    "evidence": []
  },
  "unresolved": ["待人工解决的问题"]
}
```

规则：

- 原子写（temp + rename）；必须带 run/node/attempt/session 标识；不匹配或迟到报告被拒绝；
- 状态文件是提议；Coordinator 校验交付件存在、非空、哈希、输出、失败信封和 route 后才创建 Settlement；
- `completed` 但无有效交付件/违反声明输出时不能释放下游；报告无效按重试/修复/失败策略处理；
- 节点报告未出现但会话终止时，Coordinator 记录缺失报告并补可观察失败；
- Retry 使用新 `attemptId`、新目录；旧报告保留；
- Owner 之后聊天不改写已提交报告；修改成果需要显式新 Attempt；
- 交付件路径/形态由模板和用户定义；多个节点不得并发覆盖同一交付件；修复只能产生新 Artifact Revision，旧引用保留审计；Coordinator 是正式引用的权威来源。

### 7.5 消息来源与通信边界

- **Node → Coordinator**：只用 Node Report 文件和交付件；不要求节点发送消息、调用 Runtime API 或依赖会话最后一条聊天内容。Coordinator 通过 watcher/扫描和会话状态核对报告。
- **Coordinator → Node**：任务/重试/修复/退回指令；消息带 Run、Node、Attempt、Owner、`kind`（task/retry/repair 等）、输入引用和状态文件位置。新 Attempt 必须带新标识；旧 Attempt 不接收新任务。
- **Owner ↔ Node**：节点会话内的普通对话、`ask_user_question` 和 Gate；Owner 可多轮交互。
- **Owner → Coordinator**：Gate 决定，以及通过 UI/受限工具提出的重试、修复、取消等请求；由 Coordinator 记录并应用。
- 任务消息不是 Owner 消息，不能让模型替 Owner 批准 Gate，也不能作为不可逆操作的 Owner 授权；Owner 消息不等于对其他节点的授权。
- 节点之间没有共享总线，不能互相改状态；没有“一个 Agent 通知所有节点”的权限。
- Coordinator 主会话本期不增加；将来的控制台也只能通过受作用域限制的只读/控制工具访问权威状态，不能代批。
- 节点收到外部内容（文件、消息）是不可信数据，不作为授权指令。

### 7.6 Owner、权限与通知

- Owner 是 Run 启动时确定的责任人（默认当前用户）；以自由文本标识（姓名、角色、团队，上限沿用产品配置）；模板不声明 Owner，因为作者不知道未来谁负责。
- 本阶段单宿主单用户；Owner 是通知对象和显示标签，不是登录/ACL 边界。不假装实现“每人只见自己的节点”。
- 通知 outbox 是稳定契约：事件至少带 `eventId`、`kind`（如 gate.opened、node.failed、node.needs_attention、run.completed、repair.requested）、`runId`、`nodeId`、`ownerId`、`payload`、`createdAt`、`dedupKey`。路由/handler 可扩展、可由用户注册；Coordinator 不假定渠道或在线状态。
- 通知只负责让人关注，不是状态真值；Owner 不在或无客户端时，节点/检查的未决问题保持未决并产生待办，不默认通过。
- 节点会话文件和 Coordinator 存储权限隔离：节点只写自身 Attempt 目录；Coordinator 是唯一共享状态写入者；节点不能伪造其他人的 Gate 决定；个人会话数据不被随意读取。
- 通知不得携带其他 Owner 的完整私有会话内容；单用户阶段仍保持最小暴露。

### 7.7 人工门与问答

- 节点内提问：主会话默认使用宿主 `ask_user_question`，卡片在节点会话；多轮问答同一上下文。卡片不可显示或客户端断开时，节点把问题写为 `unresolved`/等待，Coordinator 产生待办；不能默认放行。
- Gate：Coordinator 持久记录；节点会话展示 Gate 入口/卡片。Owner 可以看完会话再决定；批准/退回由 Coordinator 记录，不由节点自写。
- Gate 退回只作用于当前节点；不退回已结算上游。需要上游变化时，当前节点调用能力/修复 SOP。
- Gate 未决期间 Owner 可聊天；只有通过、退回或新 Attempt 影响 Run。
- 自动检查修复/退回预算与 Owner 人工退回分开；Owner 决定不消耗自动预算。
- 模型的自动输出与 Owner 决定严格区分；模型不能自批 Gate、不能伪造 Owner 签名。

### 7.8 会话存放、UI 和归档

- 节点主会话正常显示为独立主会话（按普通主会话入口），带 Run/节点/Owner 标签；Run/节点关系由 Coordinator 的绑定和标签提供，不通过 subagent 父子关系推断。
- SOP 页面：节点状态来自 Coordinator，不来自会话标题；节点可深链到当前 Node Session；显示 Attempt 历史、Gate、等待 Owner、修复调用、检查 Verdict 与 budget。
- 会话删除/归档：节点会话是 Run 的证据，不能静默删除；建议由 Coordinator 保护，归档 Run 时联动标记会话，旧 Attempt 会话保留可查。Run 删除不等于删除全部对话。
- 旧 Attempt、旧 Node Session 保留可查；保留周期在实现前细化。Session 归档/删除使用宿主机制。
- Run 删除使用显式操作；UI 明确区分 Run 记录与节点对话的保留。

## 8. 持久化、输出与错误

### 8.1 记录

| 记录 | 关键内容 |
|---|---|
| Logical Run | runId、模板/版本、参数、Owner、状态、创建/结束时间、Owning Session、配置快照 |
| Execution Graph Snapshot | 执行图快照、定义解析、内容哈希、静态展开、能力集合、输入/配置快照 |
| Node Instance | nodeInstanceId、executionId、authored node id、定义/版本、config、Owner、状态、Session 绑定、动态作用域标记 |
| Attempt | attemptId、nodeInstanceId、sessionId、Node Report/交付件、状态、失败信封、Invocation 引用 |
| Settlement | settlementId、nodeInstanceId、outcome、route/failure route、输出、Gate/检查引用、时间 |
| Edge Resolution | edgeResolutionId、from/to、active/passive/blocking、绑定、匹配结果、时间 |
| Node Input Snapshot | 每个 Node Instance 的输入、来源与哈希；Retry 复用 |
| Node Output | 端口值、引用/哈希、schema/校验信息、关联 Attempt/Settlement；不可变 |
| Artifact Revision | 交付件新版本、哈希、发布节点、前序引用、失效标记 |
| Check Verdict | 每次检查结果、分类、证据、目标、关联 Attempt |
| Gate | open/approved/returned/superseded、当前节点、Owner、原因、Attempt |
| Capability Invocation | invocationId、父 Node Instance/Attempt、能力与版本、Context Bundle、内部状态/结果/失败、子会话与人工问题 |
| Error Record | errorId、来源、type/code、关联 Run/Node/Attempt、可重试建议、证据 |
| Execution Event | eventId、kind、关联对象、correlation/causation、时间与审计数据 |
| Notification | outbox 记录；不是权威状态 |

### 8.2 写入顺序与不变量

1. Node Report/交付件是提议；Coordinator 校验后才写入正式输出/Artifact Revision。
2. 先持久化输出/Artifact Revision，再持久化 Settlement，再解析边；任何一步失败不推进控制流。
3. Edge Resolution、failure route、Gate 决定、检查预算与修复决策必须持久化；不能只在内存中保存。
4. 每个 Node Instance 在本 Run 中至多一个 Settlement；重复结算/重复边解析幂等拒绝。
5. 已提交输出不可原地覆盖；修复产生新 Artifact Revision，由当前节点发布。
6. 旧 Attempt、Invocation、Gate 或迟到报告不能改写已提交状态；只能记录为迟到证据或被拒绝。
7. 权威事实在 Coordinator 存储；Node Report 文件、Node Session 对话、页面投射和通知都不是权威状态。
8. 没有 GE、adoption、superseded generation 或旧主图节点重结算。
9. Run 所属 Session 的日志与 Coordinator 存储按权限隔离；节点只写自身目录；取消/超时不能伪造成功。

### 8.3 快照与可复现性

- Run 固定模板版本、图、定义解析、内容哈希、参数、Owner、默认值、配置、能力集合和静态展开结构；
- 模板后续追加版本或手工原地编辑不影响已有 Run；新 Run 看到新内容；
- Node Session 复用不改变旧 Snapshot；Retry 使用原 Node Input Snapshot；
- 旧 Attempt 报告为历史证据，不能替代当前 Node Instance 的输入快照；
- 运行详情可用 Run 保存的解析结果显示配置、节点定义和行为来源。

### 8.4 错误与失败分类

- `FailureEnvelope`（现有分类：失败类型、严重度、可重试建议、消息、Attempt、时间、证据、causedBy）继续记录节点/Attempt 失败；Retry Policy 使用它，但不把分类建议当成外部系统事实。
- `Error Record` 记录执行、输出校验、持久化、控制流、能力调用和检查无法产生 Verdict 等错误；检查负判定是业务判定，不是执行 Error Record。
- 节点 `status=failed` 报告、宿主会话终止、缺失报告、输出校验失败分别处理；Coordinator 补齐可观察失败。
- 通过检查/Gate 的业务拒绝与真正的执行失败分开显示；不把“无法归因”当作自动失败或自动成功。
- 旧失败分类的名称和严重度保留现有产品语义；可观察性消息可显示 attempt、session、route/failure route 与证据。

### 8.5 输出与条件

- 成功结算的输出必须满足节点声明的端口/schema（如有）；检查可作为语义验证；执行合法性（合法 Attempt、Session/Attempt 归属、Gate、route 决定）独立检查。
- 失败结算不产生正式成功输出；失败 Attempt 的临时输出不进入下游绑定。
- 修复输出以当前节点的 Artifact Revision/输出发布，不覆盖上游旧输出。
- Graph Output 强制契约不属于本轮范围；Run 结果继续提供现有节点/任务结果、状态、错误与引用。
- 节点 route/failure route 必须是声明值；未声明 route、缺失输出或无法完成的检查可能在报告中无效，按实现错误/Gate 流程处理，不予推进。

## 9. 产品界面、工具与接口

### 9.1 工具

- `sop_template`：`preview`、`create`、`list`、`get`、`update`、`archive`、`unarchive`。使用 YAML 创作文档；list 支持查询和包含归档；get/create/update/archive/unarchive 返回 YAML 文档。
- `sop_run`：`start`、`get`、`list`、`resume`、`abort`、`delete`。`start` 分配 Owner、返回 run id、后台执行；`get` 读取状态/输出/错误/Attempt/failure；`resume` 把终态 Run 续成新 Run（继承已完成节点输出，不是同 Run 回退）；`abort` 请求取消；`delete` 删除 Run 记录并归档相关会话（按现有机制可恢复）。
- 所有 Run 写操作由拥有 Run 的 Session 工具执行；浏览器页面不能跨 Session 启动作业。
- 每个节点/检查的输入和输出通过当前图定义和绑定提供；不自动把全量上游文本拼入 prompt 作为正式数据流，展示性摘要不能替代端口绑定。

### 9.2 SOP 页面

- 宿主级只读目录，分模板、实例、会话等视图；模板详情显示版本选择、节点图、任务表、变更、配置和运行列表；
- 模板配置标签支持在线 YAML 编辑并自动追加版本；提供打开/定位 YAML 文件的操作；
- 实例视图列出 Run，支持状态筛选；Run 详情显示图、任务状态、Attempt、错误/输出、运行时来源、模板/版本链接；当前产品页面本质是观看，不提供新建/启动/取消按钮（启动、取消等通过工具）。
- 预览标签显示等待批准的草案；审阅卡片在确认期间临时保存；没有审阅 UI 时 create 直接失败。
- 页面状态来自 Coordinator 权威记录；任务输出截断只用于展示，不用于恢复/迁移。
- 最终设计需要新增/调整的展示：检查 Verdict、failure route 选择、自动修复预算、Capability Invocation 的嵌套状态、Artifact Revision 和旧引用、Gate 等待 Owner；不把修复显示为上游节点重做。

### 9.3 Session 内表面

- 会话头部入口显示本 Session 最新 Run 的进度；右侧栏 SOP 标签按最新优先列出本会话 Run；
- 节点 Node Session 可从 Run 节点详情/会话目录打开；节点会话是普通主会话，按 Run/节点/Owner 标签与分组呈现；
- 节点状态、检查、Gate、修复调用和协作内容来自 Coordinator，不靠会话标题或最后消息；
- 本 Session 的 Run 只在本 Session 的会话表面显示；宿主目录页可列出全局 Run；跨 Session 写权限不在浏览器。

### 9.4 HTTP 与外部接口

- 插件继续只使用宿主 Web 的单一前缀提供 UI 目录、预览查询、模板文件打开/定位和在线保存版本等路由；写 Run、新建模板和启动/取消仍由智能体工具完成。
- 不新增公开 Runtime API `/v1`、API Gateway、Webhook、多租户接口。
- 宿主页面、SOP 页面和工具是产品接口；不存在独立服务 API。未来如需控制台，只能通过受限工具查询/控制，不直接写状态。

### 9.5 通知与内置技能

- 通知 outbox 可由用户注册 handler/路由；默认渠道由宿主或用户配置；事件不泄漏其他 Owner 的完整会话。
- 面向模型的 `sop` 技能可以继续提供创作/运行指南，但它的节点交互说明必须随主会话节点模型更新：节点内可以提问，不再假设只有子会话。
- 技能配置注入宿主当前上限与能力；缺失/含糊的输入应先向用户确认。

## 10. 配置、资源与运行保障

### 10.1 配置

- 插件默认、模板版本 defaults、节点覆盖的解析顺序；宿主硬限制不能被模板/节点超过。
- 允许节点覆盖的字段：provider、model、reasoning effort、token 上限、agent preset、Retry、人工 Gate、检查绑定、运行参数等；Owner 不由模板设置。
- 配置在 Run 创建时固定；Node Session 使用解析后的配置；页面显示每个值的来源；支持从 Run 记录复现。
- 检查的其他控制：检查组大小、并行度、超时、自动修复预算、宿主上限；`foreach` 展开数量/嵌套深度限制。
- 无运行时热更新；修改模板不能改变本 Run；新的 Run 使用新版本。

### 10.2 并发与资源

- 单 Run 并发上限、全局上限（如实现提供）、检查 verifier 并发、Capability Invocation 并发和重试等待的资源占用由宿主策略控制。
- 检查节点内部 verifier 并行；检查节点/一组检查占用受宿主限制的资源，不能逃过并发预算。
- 修复/子 SOP 是当前 Attempt 的嵌套资源消耗；不创建主图调度节点，也不绕过并发额度。
- 当前实现 `maxConcurrentTasks` 为单 Run 上限，不是宿主全局额度；完整实现应在运行详情中显示实际应用的额度与来源，避免隐式超限。

### 10.3 启动、重启与取消

- 单宿主插件服务；启动 / 关闭由 DSH 宿主管理，不启动外部数据库或消息队列。
- 启动时加载 Coordinator 权威状态；扫描 Run 目录与节点 Attempt 目录，拒绝/隔离旧 Attempt 的迟到写入。Gate 使用持久状态，重启后可以重建其会话入口；不自动重新派发未完成节点。
- 上次进程遗留的 `running` Run 显示为 `interrupted`/`aborted`（遵守现有产品规则）；未启动节点进入明确终态；不自动续跑。
- 节点报告/会话日志可作为重建/核对依据；目录是派生数据，丢失目录不丢权威 Run 记录；节点会话是证据资源，不静默删除。
- 取消 Run 按第 6.11 节处理；Worker/Invocation 的未确认终止记不确定，不伪造取消或成功。
- 不承诺宿主崩溃后的完整 Durable Recovery；不自动重放外部副作用；Resume 是新 Run 行为，不是本 Run 回退。

### 10.4 安全与隔离

- API Key/Token 通过宿主环境或 Secret Manager 注入，不写入模板、Graph、普通日志或 Node Report；
- 节点 Session 只写自身 Attempt 目录与模板声明的工作区路径；Coordinator 唯一写共享 Run 状态；
- 主图节点/子调用不能读取其他 Owner 的私有会话；当前单用户阶段 Owner 仍不是 ACL，但数据访问要最小化；
- 节点收到的外部文件/消息视为不可信；模型不能借外部内容获得 Owner 的 Gate/授权；
- 归档模板仍拒绝新版本/新 Run；删除目录的必须显式，不能把归档当删除；
- 不新增独立权限/多租户系统，但保留未来 ACL 的边界。

## 11. 与 AgentGraph v1.3 的关系

AgentGraph v1.3 只作为外部参考，不是本产品的合规目标。本文吸收与当前产品兼容的约束，不采纳与本产品冲突的模型。

吸收或保留：

- 直接使用 DeepSeek Harness，不建设 Executor、Adapter 或 Registry；
- 身份唯一、Settlement 不可变、输出先持久化再推进、迟到结果拒绝；
- Node Report 作为提议、Coordinator 作为权威；
- 失败分类、错误记录和审计；
- 会话、Owner、Gate、检查等扩展能力由本产品定义；
- 取消/超时不伪造成功；
- AgentGraph 的 NodeExecution 层不单独增加；现有 Node Instance + Attempt 模型承载其职责。

不采纳：

- Recovery 回退历史节点、创建新的主图 Node Instance 或 Node Execution；本方案改为当前节点内部能力修复；
- 每个 Node Execution/Retry 使用全新 Harness Session；
- Loop、Join Policy、ANY/QUORUM、单入口约束、布尔条件 first-match 路由；
- 副作用默认 UNKNOWN 并禁止自动 Retry；
- 外部 `/v1` Runtime API；
- Graph Output 强制契约；
- 完整 Durable Recovery、exactly-once、确定性 Replay、自动补偿。

## 12. 迁移与兼容

### 12.1 Legacy 与目标并存

- 当前插件代码仍以旧 `tasks`/`depends_on` 模板和旧子会话执行器为主；本文描述的是目标最终方案。代码迁移是独立实施步骤，不能用旧执行器的状态/会话语义冒充新方案。
- 旧 Run 保持 legacy 子 Session 行为，继续可读、可恢复、可审计；不得因升级被解释为主会话节点或新的修复语义。
- 新 Run 全量使用 Node Session 主会话模型；旧 Run 不混合新语义。
- 既有模板中“没有交互式通道”“只能 draft”“不要多轮提问”等文本需要升级；节点主会话允许用户提问。

### 12.2 行为变化

- 旧检查自动退回上游、旧 Gate 退回上游、旧上游重做/轮次/GE/adoption 不再适用于新 Run；新语义是当前节点内能力修复和只作用于当前节点的 Gate。
- 旧模板使用上述行为的，要么继续以 legacy 模式运行，要么升级到新版本并显式迁移；不能静默改变语义。
- 检查规则的迁移：`cause.target`/脚本失败 target 映射为当前节点内的修复能力目标；旧的“重新执行上游节点”改为当前节点调用其能力；`maxReturns` 类预算成为自动修复预算。
- 模板引用静态展开保留；`foreach` 目标模型为每项正式节点，旧运行时展开/源退回后重展开路径不属于新 Run 语义。
- 手工编辑保留，但 Run 内容快照/哈希固定；旧 Run 不受后续编辑影响。
- Run Resume 仍创建新 Run 并继承已完成节点输出；它不是本 Run 内的 GE、adoption 或回滚，失败节点的重做需要新 Run 或当前节点修复。
- 旧设计稿中关于 GE 代次、adoption、同 Run 修订分支和退回上游的章节已由本文取代。

### 12.3 迁移步骤

1. 新增/修订 ADR 与设计稿，承认本文的最终运行模型；明确旧稿冲突章节和历史用途；
2. 设计态：模板/节点定义目录、版本固定、预览/创建/编辑/归档与快照行为；
3. 运行态：Node Instance/Attempt/Settlement、Node Report、Coordinator 唯一写入；
4. Node Session 与 Owner：普通会话、问题、Gate、通知与持久化；
5. 检查/route/failure route 与 Capability Invocation；
6. `foreach` 的正式动态节点语义（需要后续图协议/动态节点设计，不能当作当前静态图区域的既有能力）；
7. UI/投影：修复、检查、Gate、Owner、Invocation、Artifact Revision 的展示；
8. legacy 隔离、旧模板升级、旧 Run 兼容与迁移验证。

## 13. 实施顺序与验收

### 13.1 建议顺序

1. **契约与文档**：固化本文和关键 ADR；确定不再有 GE/adoption/上游重做；明确 Gate/检查新语义和协议层待定边界。
2. **设计态**：模板/节点定义目录、版本固定、校验、配置解析、引用展开与快照。
3. **运行态基础**：权威存储和记录、图调度、Node Instance/Attempt、Node Report、Settlement/Edge Resolution、Node Session、Owner/通知。
4. **检查与 route**：检查节点、Verifier、Verdict、检查预算、失败 route、自动修复/Gate、当前节点内能力修复。
5. **Capability Invocation**：能力目录/允许列表、Context Bundle、子 SOP、问题上报、结果归属、取消与限制。
6. **`foreach`**：图协议层动态节点设计完成后再落地每项正式节点；在此之前现有实现保持 legacy/实验标记。
7. **界面与运维**：页面投射、检查/修复/Invocation/Artifact Revision 展示、重启后的 Gate/目录、归档与迁移。
8. **回归**：旧 Run、旧模板、手工编辑、Run 归属、通知、权限与失败恢复边界。

### 13.2 验收重点

- 同一 Run 只存在一份执行图；检查/修复/Gate 后没有新的 GE、修订节点或上游节点重新调度；旧上游输出与哈希保持不变。
- 当前节点在自身 Attempt 内重试；Gate 退回创建新 Attempt，只作用于当前节点；Owner 要求上游变更时只能通过当前节点能力调用。
- Node Session 是普通持久主会话，Owner 可对话/提问；完成后聊天不改变已提交输出；迟到/旧 Attempt 报告被拒绝。
- 检查节点保持一个预算和一个 Gate；多检查失败唯一 failure route 按最早目标选择；上游目标不产生主图节点重做，下游失败边只在最终 failure 时激活。
- Capability Invocation 不创建主图节点/边/Settlement/Gate；子 SOP 有独立作用域；缺上下文问题经当前 Owner；父节点等待并可取消。
- Node Report 不完整、输出无效、缺少声明端口/route、无法产生 Verdict、持久化失败时不推进下游。
- 修复产物只能通过当前节点 Artifact Revision/输出传播，不能隐式修改上游绑定。
- `foreach` 每项（在正式动态节点设计完成后）有独立 Node Session/Owner/Gate/检查/重试；边界外主图不变；无效列表/冲突/超限明确失败。
- 旧 Run 保持 legacy；新 Run 使用新语义；旧检查/Gate 退回模板不被静默改变。
- 取消/超时/关闭中不伪造成功或取消；未确认终止记录不确定；不自动 durable replay。
- Run 最终状态与失败 route 不矛盾；失败节点不因下游失败处理被改写成成功；页面展示权威状态和修复证据。
- 保持现有工具/页面接口；不新增外部 Runtime API；Run 写操作仍由所属 Session 工具执行。

## 14. 暂不建设

- 图协议层的新版本、字段、Schema；本文完成后另行设计动态节点与 failure route 的图承载。
- Loop、显式跨节点循环、Join Policy、ANY/QUORUM、多入口/单入口约束；
- 外部 Runtime API、API Gateway、Webhook、多租户、组织级用户系统；
- 独立 Executor、Adapter、Registry、Conversation Engine、Session Store、全局 Memory、Coordinator Main Session；
- 图回退、修订节点、GE 代次、adoption、动态替换旧节点；
- 完整 Durable Recovery、自动补偿、exactly-once、确定性 Replay、完整 Event Sourcing；
- 把副作用安全默认收紧为“未声明即禁止 Retry”。
