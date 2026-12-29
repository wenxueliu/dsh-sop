# SOP 节点主会话化方案设计（草案）

> 状态：设计评审稿，未实现。
> 范围：单宿主机、单用户部署；owners 暂作责任人标识，通知与多用户权限后续接入。
> 关联：[ADR 0001](../adr/0001-one-session-per-task.md)、[ADR 0004](../adr/0004-retry-is-a-policy-on-attempts-inside-a-task.md)、[ADR 0007](../adr/0007-a-human-gate-parks-the-run.md)、[ADR 0016](../adr/0016-a-task-child-asks-its-owner.md)（子会话模式下的人工提问；本方案下由节点主会话的宿主工具自然替代）。

## 1. 结论与范围

所有可执行节点从“每次尝试新建一个子 Session”改为：

- 每个节点拥有一个**归责任人所有的持久主 Session**（普通 Session，不是 subagent）；
- 责任人可以在该会话里和节点自由对话，节点完成后仍可继续对话；
- 节点内提问（`ask_user_question`）、人工门（`human: true`）都在该节点会话里发生；
- 节点完成后把**本次尝试的 Node Report（状态文件）和交付件**写到约定位置；
- Coordinator Service 读取报告、校验交付件、更新自己的权威状态，驱动下游、重试、退回、闸门和通知；
- 节点不直接更新共享 run 状态，也不互相同步状态；Coordinator 是唯一权威写入者；
- 消息只用于 Coordinator → 节点的任务指令/唤醒、人机问答/人工门、owner 通知，不作为节点向 Coordinator 汇报完成的通道；
- 不新起外部服务；Coordinator Service 仍然是 DSH 宿主内的插件 Service。本期不增加“协调器主会话”；run 控制先通过 Coordinator API/SOP 页面提供，未来需要时可再加只读控制台。

**不是目标**：跨宿主/多机协调、独立进程、宿主停止后继续运行、组织级用户系统、以模型会话当状态存储。

## 2. 术语

| 术语 | 含义 |
|---|---|
| Coordinator Service | 宿主内插件服务，持有权威 run 状态、节点/尝试/会话绑定、调度、重试/退回、闸门、通知 outbox、权限检查 |
| Node Session | 一个节点的持久主会话；一个节点任一时刻至多一个当前主会话；普通 origin；归 owner |
| Attempt | 节点会话内一次任务回合；同一个 Node Session 可以承载多个 Attempt；Attempt 是重试/退回/调整的计量单位 |
| Node Report | 节点写入自己 attempt 目录的 `status.json` 及其引用的交付件；是节点对本次尝试的提交，不是 run 权威状态 |
| Deliverable | 模板 `output` 声明的交付件；由 Node Report 引用路径和哈希 |
| Gate | 节点工作完成后由责任人决定“通过/退回”的记录；表现位于节点会话 |
| Owner | 节点的责任人；本阶段为标识，后续映射到登录用户和通知地址 |

节点内部为完成工作仍可启动普通 subagent（如模型检查、并行子任务）；这些是节点内部工具，不是 SOP 节点，也没有节点 owner。

## 3. 架构

```
                    Coordinator Service (host plugin service)
              ┌──────────────────────────────────────────────────┐
              │  authoritative run store (single writer)          │
              │  scheduler · status ingestor · session manager    │
              │  gate manager · retry/rework · notification outbox│
              └───────┬───────────────────────────────▲──────────┘
                      │ task/retry/rework message      │ read status.json
                      │ create/resume/wake session     │ watch/scan
                      ▼                                 │
   ┌──────────────────────────────┐      ┌──────────────────────────────┐
   │ Node Session (owner A)       │      │ Node Session (owner B)       │
   │ main, ordinary, persistent   │      │ main, ordinary, persistent   │
   │  · owner chat                │      │  · owner chat                │
   │  · ask_user_question card    │      │  · ask_user_question card    │
   │  · gate card                 │      │  · gate card                 │
   │  · task attempt              │      │  · task attempt              │
   └──────────────┬───────────────┘      └──────────────┬───────────────┘
                  │ write own attempt dir               │
                  ▼                                     ▼
        runDir/nodes/<node>/attempts/<attempt>/
        status.json + deliverables (outside this dir by template path)
```

## 4. 数据归属与存储

### 4.1 单一权威

| 数据 | 放在哪里 | 谁写 | 是否权威 |
|---|---|---|---|
| run 图、节点状态、attempts、edges、gates、失效范围、重试预算、会话绑定、owner、通知 outbox | Coordinator 的宿主级存储（按 run 索引，独立于任何 owner/发起者会话） | Coordinator Service 唯一写入 | 是 |
| Node Report（`status.json`）与交付件 | run 目录下每个节点/attempt 的独立目录 + 模板 `output` 指向的工作区路径 | 各节点写本次 attempt 自己的目录 | 节点提交，Coordinator 校验后采信 |
| Node Session 的对话记录 | DSH 持久化会话日志 | 宿主/会话正常机制 | 证据与现场，不是调度状态 |
| 状态视图、run 图、通知 | 从权威存储派生 | Coordinator/投影 | 只读派生 |

**节点不能改 Coordinator 存储，也不能写其他节点/共享状态文件。** 节点只写：

- `runDir/nodes/<nodeId>/attempts/<attemptId>/status.json`；
- 模板声明的交付件路径；
- 本节点 attempt 目录里的临时文件。

`status.json` 被 Coordinator 读取、校验、记录后，节点可改写自己的状态文件但不能改变 Coordinator 已接受的权威状态；迟到/重复的旧 attempt 报告会被拒绝。

### 4.2 目录与状态文件

建议（路径待定，见不确定项）：

```
$DSH_HOME/sops/runs/<runId>/
  nodes/<nodeId>/attempts/<attemptId>/
    status.json            # 节点写入，原子替换
    progress.json          # 可选心跳/进度，节点可更新
```

`status.json` 草案：

```json
{
  "schemaVersion": 1,
  "runId": "run-...",
  "nodeId": "requirements",
  "attemptId": "att-...",
  "sessionId": "sess-...",
  "ownerId": "owner-id",
  "status": "completed | failed | blocked | cancelled",
  "startedAt": "2026-12-22T00:00:00+08:00",
  "finishedAt": "2026-12-22T00:10:00+08:00",
  "summary": "一句话结果",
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
    "evidence": ["..."]
  },
  "unresolved": ["用户跳过的问题"]
}
```

规则：

- 文件是**本次 attempt 的最终报告**，只在 attempt 结束时写一次；长任务的进度放 `progress.json` 或由节点会话/心跳观察，不能覆盖最终报告；
- 写入必须 temp + rename，带 `runId/nodeId/attemptId/sessionId`，Coordinator 拒绝缺少这些字段、attempt 不匹配或 session 不匹配的报告；
- Coordinator 校验交付件存在、非空（至少路径和哈希；不强制哈希算法细节），状态 `completed` 而没有有效交付件时不能释放下游；
- `failed` 是节点的自报；Coordinator 还会根据节点会话的终态/运行时错误补齐不可见的失败，二者不矛盾时以可验证证据为准；
- 节点报告未出现但节点会话已终止 → Coordinator 识别为 attempt 失败/缺失报告，按重试/故障策略处理；
- 重试继续同一 Node Session 时，必须使用新的 `attemptId` 和新目录；旧 attempt 报告保留；
- 节点完成后 owner 继续聊天不会自动修改 `status.json`；要纳入 run 必须由 Coordinator 创建新 attempt/rework。

### 4.3 交付件

- 交付件属于模板声明的业务路径，不要求放进 attempt 目录；Node Report 只引用它们；
- 多个节点可能写同一路径时，要么模板声明互不重叠的路径，要么 Coordinator 作为合并/唯一写入方；禁止两个节点并发覆盖同一交付件；
- `output` 的权威引用在 Coordinator，不在会话最后一条消息；
- 交付件被后续退回/重跑替换时，Coordinator 记录失效和新的引用/哈希。

## 5. Node Session 模型

### 5.1 创建与身份

- Node Session 是普通 Agent/Session（`origin` 不是 `subagent`），不设 `parentSession` 作为 subagent 归属；run/node 关系只由 Coordinator 的 SessionBinding 记录。
- 创建时由 Coordinator 设置/应用：节点专用的 agent preset、模型/provider/reasoning/max-tokens（沿用模板 defaults/覆盖）、工作目录、工具策略。不能用 owner 的个人助理 preset，避免个人上下文和工具混入。
- 节点专用 preset 的 system prompt 至少说明：
  - 你是某个 run 某个节点的节点会话；本轮 attempt 的输入/上游引用；
  - 提问用宿主 `ask_user_question`（主会话默认可用，卡片在本会话）；
  - 结束时原子写 `status.json` 和交付件；不要直接改 run 状态、不要替下游节点工作；
  - 编排器消息与 owner 消息的来源区别；owner 消息不等于对别的节点的授权；
  - 完成后仍可对话，但聊天不改变已提交的 attempt 报告；新任务消息才开启新 attempt。
- 会话标题/元数据带 run、节点、owner 标签，便于 UI 归类和通知；owner 当前只是标签，不是访问权限。

### 5.2 一个节点一个会话，按范围复用

默认一个节点一个当前 Node Session。Attempt 在同一会话中继续；遇到“范围改变”等规则才新建会话，旧会话保留可查。

| 情形 | 会话动作 | 说明 |
|---|---|---|
| 节点首次开始 | 新 Node Session | 模板任务指令作为首条任务消息 |
| 临时/技术失败（provider 抖动、超时、未产生有效动作） | 同一会话，新 Attempt | 恢复会话，追加失败说明/重试指令 |
| 同一需求内返工、评审退回、上游小修 | 同一会话，新 Attempt | 追加“修改范围 + 新上游引用 + 旧产物作废”；不重发初始系统说明 |
| 需求/范围/契约基线改变 | 新 Node Session，新 Attempt | 旧会话保留；新会话可带已接受的交付件/摘要 |
| 上下文污染、超长、恢复会重复犯错 | 分叉或新会话 | 从旧会话前缀 fork 或新会话加摘要/交付件；旧历史不删 |
| 节点完成后 owner 继续聊天 | 不改变 Attempt/状态 | 需要改工作成果时显式请求重试/返工 → 新 Attempt（按上两行决定复用/新建） |

一个节点的会话代次（generation）由 Coordinator 记录；`attemptId` 永远属于一个 `sessionId`，不能把旧 attempt 的报告用于新会话。

### 5.3 活与冷

节点主会话是持久的，但不要求永远有 live Agent。建议按需恢复：

- Coordinator 需要投递任务/重试/退回消息时：若无 live Agent，先 resume 会话再唤醒；
- owner 打开会话/发消息时：宿主正常恢复会话；
- 人工门/提问需要展示卡片时：需要 live Agent（`user-questions` 要求 live root），因此要在“专用持久 gate UI”和“恢复节点 Agent 弹 user-questions 卡”之间做选择（见不确定项）；
- 空闲会话不保留运行时占位；避免几十上百个节点常驻。

节点内部 subagent 的生命周期仍由宿主 subagent 管理；节点被退回/重跑时，内部子会话不自动成为 SOP 节点，按新 attempt 清理/归档。

## 6. 提示词注入、消息与 subagent 的区别

| 方面 | 当前 subagent 节点 | 主会话节点 |
|---|---|---|
| 上下文 | 每个 attempt 全新子会话，只见 `do`/params/上游输出 | 持久主会话；有历史、owner 对话、多次 attempt |
| 首条任务注入 | 单条 JSON 用户消息 | 首条任务消息；复用会话时追加增量任务/修改消息 |
| 消息来源 | 宿主 `user` 消息 | 必须区分“编排器任务消息”和“owner 用户消息”；来源/类型可扩展，UI 标明 |
| system prompt/工具 | 子代理 preset/工具过滤 | 节点专用主会话 preset；不能继承个人助理 |
| 结果获取 | subagent 管理器返回 `result` | 节点写 Node Report 状态文件；Coordinator 读取校验 |
| 会话生命周期 | attempt 结束即销毁 | 持久、可继续、可按需 resume/fork |
| 人工提问 | 被子代理 origin 拒绝；需要额外 shadow 机制 | 普通主会话默认可用 `ask_user_question`，卡片在本会话 |
| 与父/协调关系 | 子代理树内父子/成员 | 独立根；不在 subagent 树；Coordinator 用 run 成员表（不能复用 `send_message`/`list_agents`） |
| 重试 | 新子会话 | 依复用规则，同一主会话新 attempt、分叉或新会话 |

编排器 → 节点的任务消息应包含：

```json
{
  "kind": "task | retry | rework",
  "runId": "...", "nodeId": "...", "attemptId": "...",
  "ownerId": "...",
  "input": { "params": {}, "upstream": {}, "entry": {} },
  "rework": { "round": 2, "feedback": "...", "invalidated": ["..."] },
  "statusFile": "<absolute path>"
}
```

- 任务消息不是 owner 消息；它不能让模型替 owner 批准 gate，也不能作为不可逆操作的 owner 授权；
- owner 的消息保留普通 `user` 来源；同一个会话里两者都可能存在，模型和 UI 都要能区分；
- 完成后 owner 继续聊天，Coordinator 不会把后续 chat 当任务结果；新 attempt 必须有新的任务消息/attemptId；
- 节点没有向 Coordinator 发消息的义务；Coordinator 读状态文件和宿主会话状态，不依赖“最后一条聊天内容”。

## 7. 状态机与流程

### 7.1 状态

Coordinator 侧建议区分：

- Run：`running / awaiting_human / succeeded / failed / aborted`（具体沿用/扩展）
- Node：`pending → running → awaiting_gate? → done`，或 `failed / skipped`；退回后回到 `pending`
- Attempt：`running → succeeded | failed | aborted`；节点状态文件里的 `completed` 是“工作完成”，不自动等于节点 `done`（有 gate 时还要等通过）
- Gate：`open / approved / returned / superseded`，由 Coordinator 记录，owner 决定

Node 的 `done` 只在 Coordinator 验收报告（并处理 gate/check）后产生；节点不能直接写 `done` 到权威状态。

### 7.2 正常流程

1. Coordinator 依据 DAG 释放就绪节点；创建/复用 Node Session，写 attempt 记录，注入任务消息；可选通知 owner。
2. 节点执行。需要确认时在主会话调用 `ask_user_question`，卡片在本会话；owner 回答后工具结果返回节点；可多轮。
3. 节点完成工作，原子写 `status.json` + 交付件。
4. Coordinator 通过文件监听/周期扫描发现报告；按 runId/nodeId/attemptId 校验、读取交付件、计算哈希、记录尝试状态。
5. 若模板声明 `human: true`：Coordinator 打开 Gate，节点显示等待 owner；owner 在节点会话通过/退回。通过则算子任务验收，退回则进入退回流程；owner 的通过/退回是 Coordinator 的输入，不由节点自己写。
6. 若配置 checks：按当前设计执行检查（见不确定项）；通过释放下游，失败按 cause 退回；不能归因或预算耗尽进入 Gate。
7. Coordinator 记录输出、释放下游、产生通知事件；进入下一步。
8. 节点完成后的 owner 聊天只写会话日志；Coordinator 状态不变。

### 7.3 失败与跨节点重试

1. 节点写 `failed` 报告（或会话终止且缺报告）；Coordinator 补齐可观察失败、分类、保存证据。
2. Coordinator 按模板重试策略和失败性质决定：
   - **本地重试**：只在当前节点；按 5.2 决定同会话/分叉/新会话，新 attempt 重新派发；
   - **上游退回**：确定目标和影响闭包（目标及其下游），把相关节点标为失效、清理下游旧输出/旧 attempt 的权威状态；按 5.2 决定各节点会话复用策略；重新派发目标，待其完成后再派发下游；
   - **无法归因/预算耗尽**：打开 Gate（在对应节点会话/责任人处）。
3. 跨 owner 的退回：
   - 模板 checks 的自动退回可在模板规则允许下由 Coordinator 执行；
   - 人工发起的跨节点退回应通知目标节点 owner；是否必须目标 owner 批准见不确定项；
   - Coordinator 不得代替 owner 批准任何 Gate。
4. 退回/重跑后旧交付件保留历史，但不再作为当前权威输出；节点会话内若复用，要明确哪些产物已作废，避免模型引用旧版本。

### 7.4 会话恢复和失败后的“回到之前”

- 会话持久化后可 resume 到末尾继续，适合同需求继续/技术失败；
- 会话日志是 append-only；不能原地回滚已发生的消息。要从早期状态重来，使用从某个前缀 fork 新会话，或新建会话加摘要/产物；旧会话留档；
- 失败重试不撤销外部副作用（文件、命令、外部调用），重跑可能重复执行；节点/模板需要幂等或补偿，或选择新会话并明确禁止重复的副作用；
- 节点完成后 owner 修改交付件但未走新 attempt：Coordinator 可能通过哈希检测不一致（是否自动检测见不确定项）。

## 8. 通信边界

- **Node → Coordinator**：不要求消息/API；只写自己的状态文件和交付件。Coordinator 读文件、观察宿主会话状态。任务完成信号是 Node Report；会话空闲、最后聊天消息都不作为完成。
- **Coordinator → Node**：投递任务/重试/退回消息，唤醒或恢复会话；消息带来源和 attempt 关联。
- **Owner ↔ Node**：节点会话内普通对话；`ask_user_question` 和 Gate 也在此。
- **Owner → Coordinator 的输入**：Gate 决定、owner 通过 UI/受限工具提出的重试/退回请求，由 Coordinator 记录并应用。
- **Coordinator Main Session**：本期不增加。未来若需要，只能通过 run 作用域只读/控制工具查询结构化状态；不能替 owner 批准、不能直接写 run 状态。
- **没有全局 agent 通信总线**：跨节点状态变更只经过 Coordinator；节点间不互相修改状态；不提供“一个 agent 通知所有 agent”的宿主级权限。

## 9. 责任、权限和通知

- owners 是不同的人；本阶段 Coordinator 记录 `ownerId`（建议稳定 ID、显示名、通知地址分开），Node Session 标题/标签显示 owner；
- **目前 DSH 是单宿主单用户部署**：owner 尚不是登录/访问权限边界；主会话化不会自动实现“每人只见自己的节点”。这需要后续用户/会话 ACL；本方案不假装已完成；
- 通知 outbox 是稳定的实现契约：事件至少带 `eventId`、`kind`（`gate.opened`、`node.failed`、`node.needs_attention`、`run.completed`、`rework.requested` 等）、`runId`、`nodeId`、`ownerId`、`payload`、`createdAt`、`dedupKey`。通知 handler/路由可扩展、可由用户自定义注册；Coordinator 不假定渠道、在线状态或聚合策略。通知只负责“让人关注”，不承载状态真值；
- 节点会话文件和 Coordinator 存储需权限隔离：节点只写自己的 attempt 目录；Coordinator 是唯一写共享 run 状态；节点不能伪造其他 owner 的 Gate 决定；原所有者个人会话数据不能被随意读取；
- 节点接收的会话内容（尤其是外部消息/文件）是不可信数据，不能当作授权指令。

## 10. 人工门与问答

- **节点内提问**：主会话默认可调用宿主 `ask_user_question`，卡片在本会话；不需要子代理 shadow。多轮问答是同一会话上下文。若卡片不可显示（owner 不在/客户端断开），工具错误后节点应把未决问题写入 `blocked`/`unresolved` 或任务状态，Coordinator 产生待办通知；不能默认放行。
- **完成后人工门**：Gate 的权威记录在 Coordinator；展示在节点会话中。需要解决空闲/冷会话如何展示和重开 Gate（见不确定项）。Owner 通过/退回都记入 Coordinator；Gate 未定不让下游开始；owner 可以看完会话/继续对话再决定。
- Owner 在 Gate 未决期间/节点完成后可自由聊天；只有通过/退回（或新 attempt）影响 run。
- Owner 的 Gate 决定与节点模型的自动输出严格区分；模型不能自批。

## 11. 会话存放、UI 和归档

- 所有节点主会话显示为独立主会话；给它们 Session 标签（run、节点、attempt/代次）、owner 徽标，提供按 run 分组/过滤的视图，避免会话列表淹没；
- SOP 页面：节点状态来自 Coordinator，不来自会话标题；节点可深链到当前 Node Session；显示尝试历史和当前 Gate/等待 owner 状态；
- 会话删除/归档：节点会话是 run 的输入/证据，不能静默删除或让 run 失去会话；建议由 Coordinator 保护、归档 run 时联动标记会话，旧尝试会话保留可查（具体保留策略见不确定项）；
- Run 删除不等于删除所有节点对话；UI 要给出明确选项。

## 12. 重启、恢复与部署

- 权威状态在 Coordinator 宿主存储，重启后重新加载；Node Report 文件作为可重建/核对依据；启动时扫描全部节点 attempt 目录与权威记录，拒绝/隔离旧 attempt 的迟到写入；
- live Agent 不在时按需 resume；Gate/提问需要 live Agent 时按 5.3/10 处理；重启后是否自动继续派发节点、还是等待人工恢复见不确定项；
- 单机内不需要外部消息队列/数据库服务；文件监听 + 周期扫描 + 单写者足够。跨宿主/多用户外部服务不在本期范围。

## 13. 与现有 dsh-sop 的关系和迁移

- 新方案是新的执行模式（主会话节点）；现有子会话模式（ADR 0001/0007/0016）保留为 legacy，不能混合节点语义不说明；
- 全量切换新 run 的节点；已有 run 应保持旧模式可读/可恢复/可审计，不能因升级被误解释为节点主会话；
- 模板：
  - 模板 `do` 和技能里“本 SOP 没有交互式提问通道/必须 draft/不要多轮提问”的限制需要移除或改写；
  - Node Report 协议可由节点专用 preset/系统提示和状态文件工具注入，尽量减少每个模板重复写；
  - checks、`human`、输出路径、重试配置尽量保留模板语义，但它们的展示/执行从子会话改为节点主会话/Coordinator 规则；
- 现有检查节点、fan-out/模板引用边界是否都实例化成主会话有架构差异，需要先确认（见不确定项）；建议引用/foreach 边界仍为图机制（不产生会话），检查节点作为特殊节点单独设计，最终“全量节点”以可执行工作节点为准还是包含检查节点需拍板；
- 仍需验证的宿主能力：主会话的 agent preset/工作目录/工具组合的创建路径、跨会话消息注入/唤醒/恢复、持久会话的 host storage 归属、只保留普通 origin 且不进入 subagent 树。接口通过 Coordinator Service 封装，模型不直接依赖这些低层 API。

## 14. 验收要点（后续实现时）

1. 一个 run 两个并行节点、两个 owner：各自 Node Session 是普通主会话，可调用 `ask_user_question`，多轮问答在同一会话；owner 自由聊天。
2. 节点完成写 `status.json` + 交付件；无报告或坏交付件不推进；迟到旧 attempt 报告被拒绝。
3. `human: true` Gate 在节点会话，owner 通过才释放下游；退回只由 Coordinator 重置目标/下游并复用/新建会话。
4. 失败跨节点：B 的失败触发退回 A；Coordinator 使 A+下游失效、派发新 attempt；旧会话/产物有明确作废标记；通知 owner。
5. 同需求重试复用会话；范围改变/上下文损坏时新会话或 fork；完成后 owner 聊天不改变权威输出。
6. 宿主重启：权威状态、Node Report、会话比对恢复；丢失的 live Agent 可按需 resume；Gate/提问不丢决定。
7. 所有通知只指向 owner，不泄露其他 owner 的会话内容；Coordinator 代理不能替 owner 批准。

## 15. 实现中立协议 v2（含 Edge）

协议层与主会话节点层是两个正交维度，不能把“任务依赖”直接当 v2 Edge。v2 的节点实例结算是唯一的（`success/failure/not_selected/blocked`），边按 `activation.outcomes/routes` 激活或阻塞，`bindings` 把源输出端口值投递给目标输入端口；`routes`、端口和包依赖都必须先解析定义闭包。

本方案把：

- **Node Session/Node Report** 作为节点实现层：一个节点实例执行时绑定主会话，节点写 attempt 报告和交付件；
- **Coordinator** 把节点报告经过 gate/检查/验收后，映射成一次协议结算（settlement）；
- **Edge 解析器** 按 v2 规则在每次结算后解析出边，决定目标执行/`not_selected`/`blocked`，并在目标执行时把 bindings 放入任务消息；
- **Logical Run 与协议 Graph Execution** 分开：一次 Graph Execution 中节点只结算一次；当前 `send back` 到已结算上游、check 自动退回、跨节点重做属于 Logical Run 的新 Execution Generation，不是同一 Graph Execution 内重结算。

完整设计、状态机、端口/路由/绑定接口、检查节点与 fan-out 冲突、模板/包目录与迁移方案见配套文档：

- [main-session-nodes-v2-edges.zh.md](main-session-nodes-v2-edges.zh.md)

## 16. 决策记录与剩余问题

以下 Q1–Q5、Q7–Q8、Q11–Q12 按推荐方案采用；Q6、Q9、Q10 按确认结果修订。

| 编号 | 结论 | 说明 |
|---|---|---|
| Q1 | 已定 | 提供固定状态写入 helper/协议（原子写、schema、attempt 标识）；文件仍是节点唯一汇报通道；helper 只写文件，不等同于与 Coordinator 发消息 |
| Q2 | 已定 | Node Session 按需恢复，不要求 live Agent 常驻；Gate 用持久状态展示，不依赖 Agent 常驻 |
| Q3 | 已定 | 第一次成功写 `status.json` 即冻结本轮权威输出；完成后 owner 继续聊天不改 run 状态，显式新 Attempt/rework 才更新 |
| Q4 | 已定（按建议执行） | 模板引用/foreach 边界不建 Node Session；可执行的工作节点和检查节点各是主会话；检查节点内部 verifier 继续用其内部子会话；若后续要改变检查节点形态单列 |
| Q5 | 已定（按建议执行） | 模板 checks 的自动退回按模板规则执行；人工发起跨节点退回到另一个 owner 的节点，需目标 owner 确认 |
| Q6 | 已定（用户确认） | 本阶段只保存 `ownerId` 标签与通知 outbox；通知能力做成可扩展、用户可自定义；暂不做用户/会话 ACL |
| Q7 | 已定（按建议执行） | 宿主重启后恢复权威状态、重开 Gate/发送通知，不自动重新派发未完成节点；重跑由 owner/配置显式决定 |
| Q8 | 已定（按建议执行） | Gate 采用 Coordinator 持久 Gate 状态 + 节点会话内卡片/入口，支持重开和重启，不依赖 live Agent |
| Q9 | 已定（用户确认） | 交付件路径/形态由用户自定义；节点报告协议和状态目录由 Coordinator 约定；报告中的交付件引用由模板/用户定义 |
| Q10 | 已定（用户确认） | 本期不增加 Coordinator Main Session；未来需要时再加，且只作为受限控制台 |
| Q11 | 已定（按建议执行） | 旧 attempt/Node Session 保留可查，不静默删除；run 删除与会话保留策略在实现前细化留存周期 |
| Q12 | 已定（按建议执行） | 新 run 全量切换主会话节点；旧 run 保持 legacy 子会话模式；现有模板中“无交互式通道/只能 draft/不要多轮提问”等文本同步清理和升级 |

还需拍的协议层事项见 v2 配套文档的未决章节，重点包括：**v2 节点只结算一次与现有“退回上游/check 自动退回”的语义冲突、运行时 foreach/fan-out 与 v2 静态图限制、检查节点采用内部验收还是独立协议节点、节点包目录与旧模板迁移**。这些会直接影响检查/退回/模板能力的实现方式，不能由节点层设计覆盖。
