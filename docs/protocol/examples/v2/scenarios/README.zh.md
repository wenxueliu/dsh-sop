# `sop-graph/v2` 的边场景

[English](README.md) | 简体中文

本目录所有文件都是 `protocol: sop-graph/v2` 文档。三个共享节点定义是
[`step.yaml`](step.yaml)、[`router.yaml`](router.yaml) 与 [`merge.yaml`](merge.yaml)：

- `step` —— 输入 `value`，输出 `result`；
- `router` —— 输入 `value`，输出 `result`，路由 `left`、`right`；
- `merge` —— 输入 `left`、`right`，输出 `result`。

在这些示例中，router 的条件写在它的节点行为里：输入包含 `urgent` 时选中 `left`，否则选中 `right`。协议从不读取这句话；它只看到最终选中的路由。

其中的 `spec` 字段（`do`、`output`）是**示意性实现负载**，不是协议成员。把它们写出来是为了让每个节点的行为可读；SOP 图协议把整个 `spec` 对象视为不透明，从不解释或执行它。节点实际做什么，由解析其节点定义的实现定义。

除非场景另有说明，每个执行的节点都成功，并产出自己声明的输出。协议不定义实现如何选择路由或产生失败；那是实现行为，以结算结果记录。

## 1. 扇出与扇入 —— `fan-out-fan-in.yaml`

`source` 有两条出边，指向 `left` 与 `right`。两条边都默认 `activation.outcomes: [success]`，所以 `source` 成功后两条边都激活，`left`、`right` 都运行。每个分支把自己的 `result` 绑定到 `merge` 的两个输入之一。

`merge` 等待两条入边：`left → merge` 与 `right → merge`。两个分支都成功时，两条边都激活；两个绑定填入输入 `left` 与 `right`，`merge` 执行。

若 `left` 失败，`left → merge` 未激活且**阻断**（源结果是 `failure`），而 `right → merge` 激活。`merge` 不执行，结算为 `blocked`。失败沿图作为阻断边传播，不需要显式的跳过指令。

## 2. 分支与汇合 —— `branch-merge.yaml`

`decide` 是一个 `router`：成功时恰好选中 `left` 或 `right` 之一。边 `decide → left` 只有在选中路由是 `left` 时激活；边 `decide → right` 只有在 `right` 时激活。未选中分支的目标只收到一条未激活的**被动**入边，因此不执行，结算为 `not_selected`，它指向 `merge` 的边也是被动的。

`decide` 选中 `left` 且 `left` 成功时，`merge` 收到一条激活边（来自 `left`）和一条被动边（来自未选中的 `right`）。它等两条边都解析完成后执行，只绑定了 `left` 输入；`right` 输入没有值。若 `left` 失败，`left → merge` 阻断，`merge` 结算为 `blocked`。选中 `right` 时对称。

## 3. 选中了没有出边匹配的路由 —— `route-not-covered.yaml`

只有 `left` 路由有出边。若 `decide` 选中 `right`，`decide → left` 未激活且被动（源成功，但选中的路由不匹配）。`left` 既没有激活入边也没有阻断入边，结算为 `not_selected`。若 `decide` 选中 `left`，`left` 正常执行。

## 4. 失败恢复 —— `failure-recovery.yaml`

`source → normal` 是默认的成功边；`source → recovery` 只在 `failure` 时激活。若 `source` 失败，默认边未激活且阻断，`normal` 结算为 `blocked`；失败边激活，`recovery` 运行。`recovery` 没有数据绑定（失败没有成功输出值），所以声明的输入缺失；协议不要求输入被绑定。

若 `source` 成功，`normal` 通过激活的成功边运行。失败边未激活且被动，`recovery` 没有激活入边，结算为 `not_selected`。

## 5. 两条激活边绑定同一个输入 —— `binding-conflict.yaml`

`a` 与 `b` 都是根节点且成功；指向 `target` 的两条边都激活，并且都把 `result` 绑定到 `target` 的输入 `value`。目标规则发现重复绑定，`target` 不执行，结算为 `blocked`。

## 6. 在未选中节点上触发 —— `not-selected-trigger.yaml`

`left` 只在 `left` 路由时被选中。若 `decide` 选中 `right`，`left` 结算为 `not_selected`；边 `left → observer` 显式在 `not_selected` 时激活，于是 `observer` 执行。若 `decide` 选中 `left`，`left` 执行，`not_selected` 边未激活且被动，`observer` 没有激活入边。若 `left` 反而失败，它指向 `observer` 的边未激活且阻断，`observer` 结算为 `blocked`。

## 单条入边的结果矩阵

| 源结算结果 | 边激活条件 | 边状态 |
|---|---|---|
| `success` | 默认 / `outcomes: [success]` 且无路由约束 | 激活 |
| `success` | `routes: [x]` 且选中路由不是 `x` | 未激活、被动 |
| `success` | `outcomes: [failure]` | 未激活、被动 |
| `failure` | 默认 / `outcomes: [success]` | 未激活、**阻断** |
| `failure` | `outcomes: [failure]` | 激活 |
| `not_selected` | 默认 | 未激活、被动 |
| `not_selected` | `outcomes: [not_selected]` | 激活 |
| `blocked` | 默认 | 未激活、**阻断** |
| `blocked` | `outcomes: [blocked]` | 激活 |

目标只有在以下条件全部满足时才执行：全部入边解析完成、至少一条激活、没有阻断边、且没有目标输入收到两次绑定。这些文件是参考示例，不代表某个具体实现如何产生 `success`、`failure`、`not_selected` 或 `blocked`。
