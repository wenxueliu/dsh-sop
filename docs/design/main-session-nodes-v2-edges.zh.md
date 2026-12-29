# 主会话节点 × SOP Graph Protocol v2（含 Edge）方案设计

> 状态：设计评审稿，未实现。
> 配套：[main-session-nodes.zh.md](main-session-nodes.zh.md)（节点主会话、Coordinator、状态文件、owner、Gate）。
> 规范：[sop-graph-v2.md](../protocol/sop-graph-v2.md)、[sop-graph-v2.schema.json](../protocol/sop-graph-v2.schema.json)、[node-definitions.md](../implementation/node-definitions.md)。
> 范围：单宿主单用户；v2 图的静态实例、结算与边语义；节点实现层继续使用 Node Session + Node Report。

## 1. 两层模型：协议执行与用户逻辑 Run

v2 规定一个图一旦执行，**每个节点实例至多结算一次**，结算结果为
`success | failure | not_selected | blocked`；成功时可以选一条声明的
route；边在源结算后按 `activation.outcomes` / `activation.routes` 解析成
active / passive / blocking；节点等待所有入边 resolve 后才决定执行、被阻塞
或未被选择；active 边按 `bindings` 投递端口值。协议没有循环、运行时新增
节点或边，也不在同一个图执行里重新结算一个节点。

因此必须区分：

| 名称 | 含义 | 是否 v2 协议对象 |
|---|---|---|
| Logical Run | 用户/业务看到的一次运行；可包含多次 Graph Execution、人工退回、跨节点重做、Session 复用 | 否，dsh-sop 实现 |
| Graph Execution（GE） | 对一份已解析、已固定版本的 v2 graph 的一次执行；其中每个节点实例至多结算一次 | 是 |
| Node Instance | GE 中的图节点实例，绑定定义 `(id, version)` 与 `config` | 是 |
| Node Session | 节点实现所使用的主会话；一个节点可有当前会话和旧会话 | 否 |
| Attempt | Node Session 内为同一 Node Instance 做的一次任务回合 | 否 |
| Node Report | 节点实现写出的 attempt 状态、输出端口值、route 提议、交付件引用 | 否 |
| Settlement | Coordinator 验收/人工门后写入的协议结算：outcome、route、outputs | 是（实现记录） |
| Edge Resolution | 一条边在源结算后的 active/blocking/passive 记录及绑定值 | 是（实现记录） |

**核心分离：** Node Report 是节点尝试的提交，不等于 Settlement；Coordinator
在 checks、人工门、报告校验之后才写 Settlement。`not_selected`/`blocked`
只由 Coordinator 的边解析产生，节点报告不能声明。

### 1.1 一次 Graph Execution 里的节点只结算一次

- 普通技术重试、节点内多轮问答、节点自己的返回修改，都发生在 Settlement
  之前，协议只看到最终一次结算；
- 结算后的下游节点不能在同一 GE 内把已结算上游重置；
- 已结算节点如果要因人类退回/检查退回/跨节点失败被重做，属于 Logical Run
  的新 GE（见第 9 节），不是同一 GE 内重新结算。

## 2. 协议文档的存储与解析

### 2.1 节点包（node definition）目录

实现自己持有节点包目录，按 `(id, version)` 存不可变的协议
`node-definition` 文档。`spec` 由 dsh-sop 校验和解释，`inputs`、`outputs`、
`routes`、`dependencies` 由协议解释。

- 任何行为、端口、route、依赖或 spec 变化都发布新版本；图固定引用精确版本
  和内容；
- `dependencies` 只用于**定义闭包**解析：依赖包必须存在，但不创建 Node
  Instance、不创建边、不创建 Session、不产生顺序或数据；节点实现可以在
  内部使用依赖包，但图中不可见；
- 预检必须解析所有直接和传递依赖，任何未解析引用导致图不可用，不能降级成
  实现警告。

### 2.2 模板版本与图

模板版本 envelope 包含一份 v2 `graph` 文档（`nodes` 引用定义，`edges` 含
`activation`、`bindings`）以及 dsh-sop 的 defaults/元数据。节点实例的 `config`
保留实现配置：runtime 设置、重试、人工门、check 配置等；`spec` 保留节点
复用行为。实现字段不进入协议成员。

模板引用（template reference）是图构建期的实现机制：把被引用模板版本的图
节点/边展开进本次执行图后再交给 v2 执行器。展开后的图必须仍满足 v2
well-formed 规则（节点 id 唯一、无环、端口/路由/绑定合法）。**运行时
`foreach` 动态展开成新节点/边不是 v2 的静态图语义**，见第 8 节。

### 2.3 图校验顺序

1. v2 JSON Schema / 成员严格校验；
2. `kind`、协议标识、节点实例引用定义解析；
3. 定义闭包（含 package dependencies）完整解析；
4. 图规则：节点 id 唯一、`from/to` 存在且无自环、DAG、边唯一；
5. 边 `routes` 在源定义的 `routes` 中，`bindings.output` 在源 `outputs`、
   `bindings.input` 在目标 `inputs` 中，同一入边内目标 input 不重复；
6. `activation` 与 `routes`/`bindings` 的约束（有 routes 时 outcomes 只能
   success；有 bindings 时有效 outcomes 只能 success）；
7. 图规模/深度/并发/宿主能力等实现限制。

校验在 preview/create/run start 都执行，错误分别标为协议违规、解析问题或
实现能力问题，不能互相混报。

## 3. 运行期数据模型

Coordinator 的权威存储新增/调整以下记录（具体存储引擎不变）：

```text
LogicalRun {
  logicalRunId, templateId, templateVersion, params, owners,
  status, createdAt, ...
}

GraphExecution {
  executionId, logicalRunId, generation, graphHash,
  resolvedDefinitions: [{id, version, specHash}],
  graphDocument frozen snapshot,
  status: running | completed | aborted | ...
}

NodeInstance {
  executionId, nodeId,
  definition: { id, version },
  config,
  ownerId,
  sessionBinding?: { sessionId, generation },
  state: waiting | ready | running | awaiting_gate | settled,
  attempts: [attemptId...],
  settlement?: { outcome, route?, outputs, settledAt, ... }
}

EdgeResolution {
  executionId, from, to,
  active: boolean, blocking: boolean,
  bindings?: { output, value, input }[],
  resolvedAt: number
}

Attempt {
  attemptId, executionId, nodeId, sessionId,
  reportPath, reportHash, state, ...
}

SettlementRecord {
  executionId, nodeId, outcome, route?, outputs,
  reportedByAttemptId, acceptedAt, gateId?, checks...
}
```

- **Settlement 是权威字段**：节点报告里的 `outcome` 只是提议；Coordinator 经
  验收后才写入 settlement；
- **EdgeResolution 必须持久化**：崩溃恢复后不需要重新评估已结算源的边；
  active 边的绑定值也要能重放；
- 同一节点/边在同一个 executionId 内只允许一次 resolve/settle，所有写操作
  带幂等键（`executionId + nodeId`、`executionId + from + to`）；
- Node Session、Attempt 记录引用 `executionId`/`nodeId`，Session 可以跨
  GE 复用，但 Settlement 不能跨 GE 复用；新 GE 产生新 Settlement。

## 4. 节点执行与协议接口

### 4.1 只有可执行节点有 Node Session

一个节点只有在所有入边 resolve 后、满足：无 blocking、至少一条 active、
无重复 input 绑定，才进入执行，才会创建/使用 Node Session 和 Attempt。
`not_selected`、`blocked` 节点：

- 不创建、不唤醒 Node Session；
- 不产生 Attempt/Node Report；
- 仍保留 ownerId 和协议 Settlement（由 Coordinator 写入）；
- 可按实现策略通知 owner，但不产生人工门或节点内提问。

根节点（无入边）在 GE 开始时执行。节点有入边但部分边还在等待时，不能提前
启动，即使已有 active 入边。

### 4.2 任务消息中的协议数据

Coordinator 给节点会话的任务消息（首条或新 attempt）在现有实现输入之外带上
协议字段：

```json
{
  "protocol": {
    "executionId": "exec-...",
    "definition": { "id": "review-invoice", "version": 2 },
    "inputs": { "invoice_text": "..." },
    "routes": ["approve", "reject"],
    "outputs": ["record"]
  },
  "do": "...",
  "attemptId": "att-...",
  "statusFile": "<path>/status.json",
  "rework": null
}
```

- `inputs` 只来自 active 入边的 `bindings`，没有绑定的 input 不出现；
  无边绑定就没有数据传递，edge 只是控制依赖；
- 端口值是不透明 JSON（文件/大对象用用户定义引用或实现约定的引用）；
- 任务消息传给节点的 `routes`/`outputs` 必须与已解析定义一致；节点不能自行
  发明 route 或 output 端口；
- 实现可以在 prompt/preset 中附加 `spec` 的说明，但不能改写协议端口/路由/
  边语义。

### 4.3 Node Report 的协议部分

节点在此前 `status.json` 的基础上增加“协议结果提议”：

```json
{
  "schemaVersion": 1,
  "executionId": "exec-...",
  "runId": "run-...",
  "nodeId": "review-invoice",
  "attemptId": "att-...",
  "sessionId": "sess-...",
  "status": "completed | failed | blocked | cancelled",
  "result": {
    "outcome": "success | failure",
    "route": "approve",
    "outputs": { "record": { "path": "out/invoice-1.json", "sha256": "..." } }
  },
  "failure": { "code": "...", "message": "...", "retryable": true, "evidence": [] },
  "deliverables": [
    { "path": "out/invoice-1.json", "sha256": "..." }
  ]
}
```

规则：

- `result` 只允许是节点执行的两种结算提议：`success` 或 `failure`；
  `not_selected`/`blocked` 永远不由节点写；
- `success` 时必须给出所有已声明的 `outputs` 端口值；若定义声明了 `routes`，
  必须给出且只给出一个声明过的 route；否则 Coordinator 不能把它变成
  success settlement，应按“报告无效”处理（重试/失败，按实现策略）；
- `failure` 不带 route；输出端口值可不提供；失败边的 activation 可以包含
  `failure` 才会被激活；
- `deliverables` 是用户自定义交付件清单，不固定路径/类型；status 文件和
  `result.outputs` 的协议字段由 Coordinator 约定；交付件可以是 outputs 里的
  引用，也可以是模板/用户约定的其他落盘位置，Coordinator 只做存在性/哈希等
  可校验检查；
- 节点完成写报告后，owner 自由聊天不改写报告；新 attempt 写新报告；
- 节点自己不能写 Settlement/EdgeResolution，也不能写其他节点/共享 run 状态。

## 5. Edge 解析算法（Coordinator）

**结算流程**（所有操作在一个持久事务中完成；节点事件循环串行化）：

```text
settle(execution, nodeId, outcome, route, outputs):
  if node already settled in this execution: ignore/reject duplicate
  validate outcome in {success, failure}
  if outcome == success:
    require every declared output port has a JSON value
    if definition.routes: require exactly one declared route
  else:
    require route absent
  record Settlement
  for each outgoing edge e:
    effectiveOutcomes = e.activation?.outcomes ?? ["success"]
    active =
      outcome in effectiveOutcomes
      and (no e.activation?.routes
           or (outcome == success and route in e.activation.routes))
    blocking =
      not active and outcome in {failure, blocked}
    // else passive (including success route mismatch, not_selected, etc.)
    record EdgeResolution(e, active, blocking)
    if active:
      for each binding in e.bindings:
        value = outputs[binding.output]       // missing is settle failure/invalid
        add pending input binding (target, input, value, source)
  for each target t whose every incoming edge is resolved:
    if t has incoming edge with blocking:
      settleByGraph(t, "blocked")            // no Node Session
    else if t has no active incoming edge:
      settleByGraph(t, "not_selected")       // no Node Session
    else if active bindings fill the same target input more than once:
      settleByGraph(t, "blocked")
    else:
      dispatch(t, inputs = merged bindings)
```

- `settleByGraph` 只写协议 settlement（`blocked`/`not_selected`）并继续传播；
  不触发 Node Session、不进入重试预算；
- 根节点在 GE 创建时直接 dispatch；根节点永远不会是 `not_selected`/`blocked`；
- blocking 判定严格按 v2：**只有** inactive 且源 outcome 为 `failure` 或
  `blocked` 才是 blocking；源 success 的未选择 route、源 `not_selected` 的
  inactive 边都是 passive；
- 一条 `activation.outcomes` 含 `failure` 的边会在源 failure 时 active；
  `blocked` 同理；带 `routes` 的边有效 outcomes 只有 `success`；
- `bindings` 只在 active 边且源 `success` 时生效；一条边没有 `bindings` 是
  控制依赖；
- 目标有多个 active 入边且都绑定同一个 input 名时，目标在**执行前**判
  `blocked`，不创建会话；静态图校验只检查同一条边内的重复，跨边的重复是
  运行期语义；
- 节点成功结算后，其所有出边立即 resolve；未选择分支上的目标可能收到
  passive 边并继续等待其他入边，直到全部入边 resolve 后判 `not_selected`；
- 目标 dispatch 时只把 active 入边的 values 作为 inputs 传入，active 边
  没有绑定就不传数据。

**失败传播与恢复**：

- 失败节点在策略耗尽后结算 `failure`；默认 `[success]` 出边阻塞下游，下游
  连锁 `blocked`；
- 模板可用 `activation.outcomes: [failure]` 的边把失败接到恢复节点；
  恢复节点的输出由后续边绑定继续传递；
- 一个节点失败后不能在同一 GE 内被重新执行；重试必须在结算前由节点实现/
  Attempt 策略完成（同一 Node Session 或新会话按主会话文档的复用规则）。

**`not_selected`/`blocked` 的页面状态**：

- 不创建 Node Session，所以 UI 不显示可聊天节点，只显示协议结算和原因；
- 不消耗重试预算、不产生 owner 待办（是否需要通知实现可选，默认不通知）；
- 与旧的 `skipped` 语义分开：`not_selected` 是分支未选中，`blocked` 是
  上游阻塞/绑定冲突。

## 6. Route、端口、绑定与“交付件”边界

| 对象 | 协议定义 | dsh-sop 实现 |
|---|---|---|
| inputs/outputs | 端口名 / JSON 值 | 名称传给节点会话；值只经 active 边 bindings 传入；node report 提供 outputs；不校验类型（实现可做额外校验但不是协议错误） |
| routes | 成功时必须选一条 | 节点报告提议 route；Coordinator 验收后写入 settlement；未声明 routes 不得出现 route；无效 route 使这次尝试不能成功结算 |
| bindings | 源 output port → 目标 input port | active 边解析得到实际 JSON 值；同一目标 input 多个值 → 目标 blocked |
| package dependencies | 精确包引用，仅可用性 | 解析定义闭包；不建节点、边、会话、不传数据 |
| 交付件 | 协议不定义 | 用户自定义路径/形式；可被 output 端口值引用，也可被 status 的 `deliverables` 列表引用；Coordinator 校验存在/哈希等实现约定 |
| 节点 spec/config | 不透明 JSON | dsh-sop 的 `do`/`output`、checks、retry、gate、runtime 等实现字段；不改变协议字段语义 |

数据流方向必须保持：`source settlement.outputs → active edge bindings →
target inputs → target Node Session → target result.outputs`。不能沿用 v1 那样
“把所有上游文本一股脑塞进 prompt”作为协议数据流；那只可作为实现辅助展示，
不能影响端口语义。

## 7. Gate、checks 与 v2 结算

### 7.1 Gate 在结算前

- `human: true` 是节点实现层的验收字段：节点完成 work、写出报告后，先进入
  Gate 等待 owner，不结算；owner 通过 → Coordinator 按报告写 `success`
  Settlement 并解析出边；owner 退回 → 清理本轮 Attempt、让同节点重新尝试
  （不产生 Settlement）；
- Gate 位于节点会话，使用主会话文档中的持久 Gate 状态/卡片；
  `user-questions` 只用于节点内 `ask_user_question` 交互，不作为 Gate 唯一
  展示通道；
- Gate 的退回目标若为当前节点自身，可在结算前作为一个新 Attempt；若为已
  结算的上游节点，不能在同一 GE 内重新结算，必须走新 GE（第 9 节）。

### 7.2 checks 的两种形态

现有“check 节点 + 失败 target 退回上游”语义与 v2“已结算节点不可重结算”
存在直接冲突，必须选一种：

1. **推荐（与 v2 兼容）**：把需要“打回自身重做”的检查放到节点实现的
   验收阶段——在节点结算前运行内部 verifier 子会话，失败就新 Attempt，通过
   才进入 settlement。检查器仍是子会话，不成为协议节点；人类审核可作为 Gate；
2. **独立 check 协议节点**：check 作为普通 v2 节点，执行 verifier、结算
   `success/failure`（可带 routes），边决定下游/恢复路径；它不能把已结算的
   上游打回同一 GE。需要“check 失败退回上游”时触发新 GE，或让模板用
   failure/route 边建模。
3. 若必须保留“check 节点在同一次 Logical Run 内退回任意上游且不升 GE”的
   旧行为，只能作为协议扩展/新协议版本处理，不能在 v2 严格执行的 GE 中
   实现。

**建议 v2 模板优先采用形态 1**：检查是节点验收的一部分；独立 check 节点
保留为显式评审节点，但不再拥有“重置已结算上游”的权限。现有 `checks` 配置
迁移到节点 `spec` 验收或独立 check 节点，需要单列决定。

## 8. 模板引用、包依赖和 fan-out

- **包依赖 (`dependencies`)**：仅定义闭包；不创建 Node Instance、Edge、
  Node Session，不产生 owner 待办；节点内部代码/模型可使用依赖包，但协议图
  不可见；图里需要可见就显式放节点并画边；
- **模板引用（模板版本拼接）**：在 GE 图固定下来之前展开，展开后图仍是静态
  v2 图；被引用版本要固定并记录快照；引用节点本身不保留为图节点/会话；
- **`foreach` 运行时 fan-out（现有 ADR 0015）**：v2 明确禁止运行中增加图
  节点/边；正确处理方式只能是下列之一：
  1. 在 v2 下把 foreach 实现为**单个节点内部行为**（内部子代理/子会话、
     内部结果聚合），不产生协议节点、没有每 item 的协议边/owner/Gate——如果
     业务需要每 item 独立 owner 或人工门，这不满足；
  2. 若确实需要每 item 成为图节点并拥有协议 settlement/edges/owners，需要
     **新的协议版本（v3）**定义动态节点/边/结算；v2 不能声称支持；
  3. 在运行前预计算/展开（设计时已知列表）是静态图构建，不是 v2 运行时
     fan-out；运行期才得到列表无法预展开。
- 这是 v2 实施前必须确认的功能取舍，不是实现细节。

## 9. 退回、重试与多轮：Logical Run 的 Execution Generation

### 9.1 语义冲突

v2 一次 GE 内节点只结算一次。现有 dsh-sop 的：

- 人工 Gate 退回上游（目标已结算）；
- check 自动退回上游并重置下游；
- 跨节点失败后要求上游返工；
- 同一需求重跑并复用会话；
  
都不能简单解释成同一 GE 内重新执行已结算节点。`not_selected`/`blocked`
也不是“跳过/重试”的替代品。

### 9.2 建议方案：GE 代次

- 一个成功完成的普通流程是一个 GE；
- 发生“退回已结算上游/跨节点返工”时，Logical Run 创建 **generation+1** 的
  新 GE，记录 `supersedes`、触发原因、目标节点及影响闭包、Gate 决策；
- 新 GE 对新 Graph Execution 固定同一图文档/参数/定义版本（或由授权用户
  显式改变版本/参数，作为新 logical run/新模板版本），旧 GE 保留不可变审计；
- 目标及其下游在 Logical Run 层标为新代次待重做；上游/无关节点的处理：
  - 允许 **缓存结算（adoption）**：Coordinator 对未受影响的节点在新 GE
    中写入“复用上一代 accepted settlement”的 Settlement，不创建/唤醒
    Node Session。这是实现层的 adoption 策略，需明确记录 `adoptedFrom`；
    v2 的节点在本次 GE 仍只有一次 settlement；是否允许“否决不执行就预置”
    需要协议/实现评审确认（协议没有定义 adoption，属于实现策略边界）；
  - 若不采用缓存，新 GE 会按图重新执行全部节点，成本更高但语义更简单；
- 受影响节点优先复用原 Node Session（同需求）；范围改变/上下文污染时新建
  或 fork 会话（见主设计文档）；
- 旧 GE 的 outputs/边/状态不可被修改；退回后旧下游产物标记 superseded；
- UI 展示 Logical Run → generation 时间线；不能把两个 GE 的节点结算/edge
  resolution 混为一个图的状态。

> 待定：新 GE 缓存 adoption 是否符合 v2“节点在 GE 中执行并结算”的语义。
> 若要求严格不预置，则退回后新 GE 只能全图重新执行（节点实现可用缓存
> 降低实际工作，但仍有结算流程）。或者保持旧 `send back` 为 Logical Run
> 层扩展，协议记录只对每个 GE 负责；需要协议维护方确认。

### 9.3 建议的退回/重试规则

| 触发 | 同一 GE？ | 动作 |
|---|---|---|
| 节点内重试、provider 故障、节点自己要求再试 | 是 | 结算前的新 Attempt；不产生新 Settlement |
| 节点 Gate 退回当前节点 | 是 | 当前节点不结算；新 Attempt；复用会话按规则 |
| 节点 Gate 退回已结算上游 | 否 | Logical Run 新 GE；目标+下游失效；Gate 记录/owner 批准 |
| check 失败打回节点自身 | 是（作为节点内部验收） | 新 Attempt；check 在结算前 |
| check 失败打回已结算上游 | 否 | 新 GE |
| 模板 failure/route 恢复边 | 是（不同节点） | 协议边语义执行恢复节点 |
| 节点失败后重跑该节点 | 结算前重试算同一 GE；结算为 failure 后再试 | 需通过新 GE 或 recovery 节点；不能重结算同一 GE |
| Logical Run resume/adopt 旧 run | 新 GE | 沿用主设计文档的 resume/adoption 规则 |

所有跨 GE 退回需遵循 owner 权限：模板自动退回按模板规则；人工跨 owner 退回
需目标 owner 确认（Q5）；协调器/模型不能代批。

## 10. 检查节点、工作节点与“全量节点主会话”

按主设计文档 Q4 已定方向：

- **工作节点**：可执行 Node Instance → 一个 Node Session；owner 可自由对话；
  节点完成前写报告，Coordinator 验收/ Gate 后 Settlement；
- **检查节点**：也是一个主会话（owner 可进入、Gate/提问/自由对话），但
  verifier 的模型检查/Script 检查仍在节点内部用子会话/宿主 shell 执行；
  检查节点的 Node Report 给出成功/失败和证据，协议结算按 v2 边解析；
  检查节点不再在同一 GE 内重置上游（见第 7 节）；
- **模板引用节点 / foreach 边界**：不是执行节点，不创建 Node Session；
  引用展开为图节点；foreach 的运行期节点问题见第 8 节；
- **`not_selected` / `blocked` 节点**：只有 owner 标签和协议结算，无 Node
  Session、无 Attempt；默认不产生 owner 待办。

## 11. 状态文件 / 报告与协议记录的分界

- 节点只写 `status.json`（含 `result` 提议）、`progress.json`（可选）和
  用户自定义交付件；
- Coordinator 读取报告后，写入 **SettlementRecord** 和 **EdgeResolution**；
  这两个记录是权威值，不由节点写入；
- Coordinator 的任务消息/报告目录按 `executionId`/`attemptId` 隔离；
- 节点报告中的 `outputs` 是端口值；`deliverables` 是用户自定义清单；协议
  只关心 `outputs` 中声明的端口值；
- 重启/恢复时 Coordinator 以权威 Settlement/EdgeResolution 为准，重新核对
  报告文件；旧 attempt 报告迟到则拒绝。

## 12. UI / 数据投影影响

- 图节点显示：协议 outcome（`success/failure/not_selected/blocked`）、
  selected route、输入端口绑定值、输出端口值、Node Session 链接（仅执行
  节点）、Attempt、Gate/owner；
- 边显示：`activation` 规则（outcomes/routes）、binding 映射，以及 `waiting / active / passive / blocking` 解析状态；不能只显示旧“依赖边”；
- 节点 not_selected/blocked 不显示聊天入口，显示原因和 owner 标签；
- Logical Run 展示 generation/GE 时间线；旧 GE 只读；退回后的下游旧产物
  标 superseded；
- 状态视图来源是 Coordinator Settlement/EdgeResolution，不是会话最后消息
  或状态文件未校验内容；
- owner 通知事件按 Node/GE/Gate/失败记录，不把 notified 当状态。

## 13. 迁移与兼容

- 旧模板的 `tasks/depends_on` 需要迁移为 v2 graph：
  - `tasks` → Node Definition 包（`spec.do/...`） + 图节点引用；
  - `depends_on` → 默认 `[success]` activation 边，无 bindings；
  - `human`/retry/check/runtime 字段 → Node Definition spec 或 instance
    config（属于实现字段）；
  - 原有的 `output` 文本描述可作为 spec 字段，不自动等价于协议输出端口；
  - 若模板需要 v2 端口/路由/绑定，需要作者显式声明 inputs/outputs/routes
    和 edge bindings；仅 `do`/`output` 的旧模板没有端口数据流，只能画控制边；
- **旧模板的“没有交互式通道/draft/不要多轮提问”文本必须清理**，节点主
  会话才能使用 `ask_user_question`；
- 现有 `checks` 语义（失败 target 退回上游）和人类退回上游都要按第 7/9 节
  改造；旧 `checks` 可以作为节点内部验收迁移，或成为一个新 GE 的触发器；
- 旧模型/旧 run 保持 legacy 执行，不强行插入 v2；新模板版本选择 v2 后全量
  使用 Node Session；
- 当前 `docs/implementation` 中“每个 attempt fresh child Session”的
  目标描述需要随着主会话节点方案更新；[ADR 0001](../adr/0001-one-session-per-task.md)
  只作为 legacy 子会话模式的记录保留。

## 14. 建议的实施顺序（待批准后）

1. **协议层先行**：Node Definition catalog、v2 graph parser/validator、
   closure resolution、port/route/binding validator；先不依赖 Node Session
   实现，可用假节点报告单测 Edge 解析与 settlement 传播；
2. **Coordinator 图执行器**：Node Instance/Attempt/Settlement/EdgeResolution
   数据模型，单写事务、幂等、重启恢复；调度 dispatch/blocked/not_selected；
3. **Node Session 执行层**：主会话创建、preset/工作目录、任务消息注入、
   Node Report helper、owner 自由对话、按需 resume；
4. **Gate/验收/检查**：持久 Gate、节点内部 checks、owner 决定、报告无效/
   重试；
5. **Logical Run generation**：跨节点退回/rework、缓存 adoption 决定、
   Session 复用/fork、旧代次失效；
6. **模板/旧数据迁移与 UI**：v2 模板、Node Definition 包、边/绑定/路由显示、
   Generation 时间线；
7. **通知 outbox 扩展**：ownerId 路由和可自定义通知 adapter（本期只留标签/
   outbox，通知能力可扩展）。

## 15. 验收用例（至少）

1. Root → A、B（fan-out）→ merge（fan-in）：两侧 success 都 active，merge
   inputs 分别绑定；一侧 failure 默认边 blocking → merge `blocked`；
2. A failure，配置 `activation.outcomes: [failure]` 的 recovery 边至 R：
   R active 并执行；同时默认 success 边不激活；下游按 v2 结算；
3. route 分支：router 选 left，left 边 active、right 边 passive；right 目标
   最终 `not_selected`，right 默认出边 passive，merge 仍可执行；route 未声明
   或缺失 route → 节点不能成功结算；
4. binding：active 边把 output port 值传给 target input；无 binding 的控制
   边不传数据；多 active 入边填同一 input → target `blocked`，无 Node
   Session；
5. 节点报告 success 缺声明 output → 无效报告/节点失败，不能释放下游；
6. Gate 在节点结算前通过才 settles；退回当前节点同 GE 重新 attempt；
   退回已结算上游 → 新 generation，旧 GE 只读；
7. check 退回自身（节点内部验收）同 GE；退回上游不能在同一 GE 重结算；
8. Logical Run 跨 generation 复用/新建 Node Session 按范围规则；旧输出
   标 superseded；缓存 adoption 策略按最终确认的语义验证；
9. 重启后恢复 Settlement/EdgeResolution/Node Report，不重复结算/阻塞/执行；
10. foreach 模板明确采用“内部节点/不支持/v3”中的哪一种，测试对应的
    accepted 行为。

## 16. v2 相关未决问题

| 编号 | 问题 | 建议/状态 |
|---|---|---|
| V1 | 退回已结算上游时是否用新 GE + 缓存 adoption？缓存是否 v2 合规、是否可跳过 Node Session/Gate？ | 推荐新 GE；adoption 需要协议维护方/产品确认 |
| V2 | checks 做成节点内部验收（结算前）还是独立 check 协议节点？如何保留“自动退回上游”？ | 推荐 v2 模板用节点内部验收；上游退回只走新 GE；需确认 |
| V3 | foreach 运行时 fan-out 采用内部节点、禁止在 v2 使用、还是等 v3 动态图？ | v2 不能动态增协议节点；若每 item 要协议节点/owner/gate，需 v3 |
| V4 | 模板引用在运行前展开为静态图；是否接受“每个 GE 固定展开快照”？ | 建议接受；运行时展开清单问题见 V3 |
| V5 | Node Definition 包目录的存储/发布/版本工具是否本期做；旧模板自动编译还是手工迁移？ | 建独立固定版本包目录；迁移可分批，legacy 保持 |
| V6 | 节点报告 success 缺 route/output 时是无效报告重试还是节点失败？ | 建议按无效报告处理并可重试；重试耗尽再 failure |
| V7 | `not_selected/blocked` 节点是否通知 owner、是否为它们分配/展示 owner？ | 建议保留 owner 标签、不建会话、默认不通知；可配置 |
| V8 | Gate 退回已结算上游的 owner 权限/通知如何与其他 owner 协调？ | 按主文档 Q5：人工退回需目标 owner 确认；自动规则除外 |
| V9 | 旧 `checks`/`send back` 的产品能力是否必须保留；如保留是否接受新 GE 成本/行为变化？ | 需产品确认；不能静默改变 |
| V10 | Node Definition spec 的输出端口值格式、route 选择方式（模型输出、工具/脚本）是否进一步标准化？ | 协议不定义；实现可规定 Node Report 格式，但用户交付件不固定 |
