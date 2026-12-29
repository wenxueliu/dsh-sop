# SOP 图协议 — 第 2 版（节点包与条件边）

```text
文档编号:   SGP-2
协议标识:   sop-graph/v2
状态:       规范草案
Schema:     sop-graph-v2.schema.json
更新:       SGP-1（sop-graph/v1）
```

[English](sop-graph-v2.md) | 简体中文

## 本备忘录的状态

本文档规定 SOP 图协议第 2 版。它在第 1 版（[SGP-1](sop-graph-v1.zh.md)）之上把节点定义明确为带精确包依赖的、不可变的节点包，并加入**条件边、具名路由、结算结果与边数据绑定**。除非本文档作出修改或补充，SGP-1 的一切规定继续适用。本文档不修改第 1 版。

本文中的关键词“必须”“不得”“应当”“不应”“可以”“可选”等，仅在以全大写形式出现时，按 BCP 14 [RFC2119] [RFC8174] 所述解释。中文正文中的“MUST”“MUST NOT”“SHOULD”“MAY”等保留英文，以与规范用语一一对应。

## 摘要

第 2 版保留第 1 版的结构——节点定义，以及由节点实例和边组成的图——并把节点定义视为**节点包**：一个按 `(id, version)` 固定、声明接口与精确包依赖的可复用单元。节点包可以声明具名输入/输出端口、路由，以及对其他节点包版本的精确依赖；包依赖是可用性与复用要求，不是图节点或边。图放置节点实例并固定每个实例使用的定义版本，边把节点实例变成条件可选、可承载数据的依赖。一个节点实例以**结算结果**（`success`、`failure`、`not_selected`、`blocked`）结算，成功时最多选中一条路由。只有当边的激活条件匹配源节点的结算结果时，边才是**激活**的；未激活的边在源节点失败或被阻断时是**阻断**的，否则是被动的。有入边的节点等待全部入边解析完成后，按是否存在激活边或阻断边结算。激活边可以把源节点输出端口的数据显式绑定到目标节点输入端口。

协议只固定这些包身份、接口、依赖与图语义。节点实际做什么，如何打包和解析、如何隔离或复用会话、如何判定和验收输出、以及版本如何提出、评测和晋升，都仍是实现关注点。包通过发布新版本进化；协议不定义原地改写。

## 目录

1. [引言](#1-引言)
2. [术语](#2-术语)
3. [协议标识与继承规则](#3-协议标识与继承规则)
4. [节点定义的补充](#4-节点定义的补充)
5. [边的补充](#5-边的补充)
6. [结算与边语义](#6-结算与边语义)
7. [数据绑定](#7-数据绑定)
8. [分支、扇出与扇入](#8-分支扇出与扇入)
9. [良构图规则](#9-良构图规则)
10. [一致性](#10-一致性)
11. [版本与可扩展性](#11-版本与可扩展性)
12. [安全考虑](#12-安全考虑)
13. [IANA 考虑](#13-iana-考虑)
14. [参考文献](#14-参考文献)
15. [附录 A：示例](#附录-a示例)
16. [附录 B：边场景](#附录-b边场景)

## 1. 引言

SGP-1 把边建模为没有条件、没有数据的有向依赖。第 2 版保留这一默认行为，并加入四项可选能力：

- **节点包**：节点定义是一个固定版本的包，可声明接口端口、路由与精确包依赖；图用节点实例固定定义版本，包依赖不同于执行边；
- 节点定义上的**具名路由**：能在具名结果之间做决定的节点声明这些路由，并在成功时选中一条；
- **边激活**：边可以声明哪些结算结果使其激活，以及哪些选中的路由使其激活；
- **边数据绑定**：边可以指定源节点的哪些输出端口喂给目标节点的哪些输入端口。

本版本固定目标规则：有入边的节点等全部入边解析完成后，在至少一条边激活且没有阻断边时运行。其他汇合策略（any、quorum、race）不属于第 2 版。包依赖不参与这一规则：它既不创建节点实例，也不建立执行顺序。

### 1.1 不在范围内

除 SGP-1 的排除项外，第 2 版不定义：

- “等待全部入边解析”之外的汇合策略；
- 有环图或循环（图仍是有向无环图）；
- 运行时创建或修改节点或边，包括运行时实例化子任务图；
- 条件的表达式语言（条件通过声明的结果与路由表达，不是任意脚本）；
- 端口值的类型、schema、必需性或校验规则；
- 节点如何选择路由，及其 `spec`、`config` 如何解释；
- 包注册表、版本范围、依赖解析策略、包发布或依赖升级；
- 验收标准、测试套件、评测器、版本晋升或节点包的进化；
- 尝试次数、每次尝试是否使用全新会话、会话隔离或复用；这些属于运行态，不属于节点包或协议图；
- 重试、超时、人工门、校验、预算或运行记录。

### 1.2 条件与动态图

第 2 版中的条件不是谓词表达式。节点定义声明路由名；执行该节点的实现在成功结算时选中其中之一；边的 `activation.routes` 包含选中路由时，边才带路由条件。产生该路由的决策逻辑属于节点的实现行为（不透明的 `spec` 与运行态），不属于图文档。第 2 版没有 `when` 表达式或脚本字段；所有可能的路由名与所有边都在设计时固定。

图是静态的。每个节点实例和边在 run 启动前就已存在；run 可以激活边的一个子集，把未选中的目标结算为 `not_selected`，但不能增删或改写节点与边。因此第 2 版不把动态子任务表示为协议图节点。节点在内部启动的子任务属于该节点的不透明行为，不是图节点或边。执行前的静态模板展开同样是实现关注点。运行时创建图节点或边需要新的协议版本，并定义它们的身份、边与结算语义。

### 1.3 为什么不采用 `when` 表达式

`when` 成员必须回答这个版本刻意留给实现的问题：条件能读取哪些值（源输出端口、输入、run 参数、外部状态），运算符与值比较是什么意思，值缺失或类型不符会怎样，条件在源结算与绑定之间的什么时机求值，以及多条 guard 如何相互作用。如果协议把这些全都定义了，它就在一个端口值仍是不透明 JSON 的图协议里加入完整表达式语言、类型规则与求值器；如果留给实现，协议就无法校验条件，也无法告诉两个一致实现“激活边”指什么，一致性就变成实现相关的。

具名路由避开了这个选择。节点实现作决定，并从封闭的、已声明的集合中报告一个标识符。协议能校验这个标识符、让边激活可确定、在成功时强制恰好选中一条路由，并在运行记录或检查点中表示该决定。条件本身仍然存在；它位于节点的实现行为（`spec` 与运行态）中，而不是图上的表达式字段。

这个取舍是真实的：图不能直接对节点输出写数据谓词，除非该节点产生一个路由。如果确实需要图侧对输出写条件，干净的设计是新的协议版本，带显式 guard 模型——其可见数据、运算符、值比较、缺失值行为、求值时机与多 guard 规则——而不是一个不透明的 `when` 字符串。如果一个节点只需要选择分支，声明路由并选中一条就满足了需求，不必给协议再加一套表达式语言。

## 2. 术语

SGP-1 的术语保持原义。新增：

**节点包（Node package）**
: 作为可复用、带版本单元看待的节点定义。在本文档中，`node-definition` 是文档种类，节点包在强调版本、接口和包依赖时指同一个资源。包本身不是 run、节点实例、尝试或会话。

**包依赖（Package dependency）**
: 一个节点包按精确 `(id, version)` 对另一个节点包提出的要求，声明在 `dependencies` 中。它是可用性与复用要求，不是图节点或边，不携带执行顺序或数据。

**定义闭包（Definition closure）**
: 从图的节点定义引用出发，沿 `dependencies` 传递可达的全部节点包，包含这些引用本身。在把图视为可用之前必须解析整个定义闭包；依赖不会变成节点实例。

**结算结果（Settlement outcome）**
: 一个节点实例结算时的唯一结果：`success`（工作成功完成）、`failure`（工作被尝试且失败）、`not_selected`（因没有入边激活且没有阻断而没有运行）、`blocked`（因某条入边阻断，或数据绑定冲突而没有运行）。

**选中的路由（Selected route）**
: 当定义声明了 `routes` 的节点成功结算时，恰好一个该定义声明的路由标识。路由由实现选择，而非本协议。其他结算结果没有选中路由。

**激活边（Active edge）**
: 激活条件匹配源节点的结算结果、并且在指定时匹配选中路由的边。只有激活边才促成其目标运行并投递绑定的数据。

**未激活边（Inactive edge）**
: 激活条件不匹配的边。如果源节点的结算结果是 `failure` 或 `blocked`，未激活边是**阻断边**；否则它是**被动边**。

**端口（Port）**
: 节点定义上声明的输入或输出名字。输入端口与输出端口是相互独立的命名空间。端口值是不透明的 JSON 值。

**绑定（Binding）**
: 边上声明的一对“源定义的输出端口名 + 目标定义的输入端口名”。绑定只在边激活时携带数据。

## 3. 协议标识与继承规则

协议标识是 `sop-graph/v2`。每份文档都用 `protocol: sop-graph/v2` 声明它，`kind` 与 SGP-1 一样，为 `node-definition` 或 `graph`。

序列化（单个 YAML 1.2 文档、JSON 兼容数据模型、无锚点/别名/自定义标签/重复键/未知成员）、标识符规则、节点实例结构、基础图规则、定义解析以及 JSON Schema 惯例，均沿用 SGP-1。本版本的 schema 是 [`sop-graph-v2.schema.json`](sop-graph-v2.schema.json)。

第 2 版读取方必须要求 `protocol` 精确为 `sop-graph/v2`，并且必须拒绝被当作 v2 提交的 v1 文档。实现可以额外支持第 1 版，但每份文档只按其声明的协议版本解释。

## 4. 节点定义的补充

第 2 版的 `node-definition` 文档可以携带四个额外可选成员。`inputs`、`outputs` 与 `routes` 若存在，是非空、无重复标识符的数组；`dependencies` 若存在，是非空、无重复定义引用的数组。

| 成员 | 类型 | 必需 | 含义 |
|---|---|---|---|
| `inputs` | 标识符数组 | 否 | 该定义接受的具名输入端口 |
| `outputs` | 标识符数组 | 否 | 该定义成功结算时提供的具名输出端口 |
| `routes` | 标识符数组 | 否 | 该定义在成功结算时可能选中的具名结果 |
| `dependencies` | 定义引用数组 | 否 | 该节点包按精确版本要求的其他节点包；不是图边 |

基础成员（`protocol`、`kind`、`id`、`version`、`spec`）不变；与 SGP-1 一样，`spec` 对协议不透明。数组缺省表示没有端口、路由或包依赖。任一数组内的重复名字或重复引用无效。

若 `routes` 存在，使用该定义的节点实例在 `success` 结算时必须从声明的 `routes` 中恰好选中一个标识符。无法选中声明路由的结算不得为 `success`；无法产生路由的实现按 `failure` 结算。`failure`、`not_selected` 或 `blocked` 结算不带选中路由。

在 `success` 结算时，实现必须为每个声明的输出端口提供 JSON 值。协议关于数据只固定端口名；值、类型及其校验由实现定义。

### 4.1 节点行为在哪里定义

本协议不定义节点做什么。该行为属于解析其节点定义的实现：实现按自己的 schema 与执行规则读取定义中不透明的 `spec`（以及某个节点实例的 `config`）。一致的协议读取方保留 `spec`、`config` 而不解释或执行它们；协议只固定身份、可选的端口、路由与包依赖，以及上面的图与结算语义。附录 B 在一个实现的字段名（`do`、`output`）下把可读指令放进 `spec`，让示例能按“工作”来读；这些字段名是示意性实现负载，不是协议成员。

### 4.2 节点包与图实例

第 2 版把每个节点定义视为一个节点包。`(id, version)` 标识一个包版本；`inputs`、`outputs`、`routes` 是它的接口，`dependencies` 是它的包要求，`spec` 携带实现元数据。包本身不执行：图放置节点实例，每个实例固定在精确的定义版本上；节点实例才是 run 执行并结算的单位。同一张图或不同 run 中的多个实例可以各自引用同一个包版本。

节点包版本的内容是固定的。在一个解析作用域内，一个 `(id, version)` 必须只对应一个定义；行为、接口、包依赖或实现元数据的任何改变，都必须使用新的版本。第 1 版把版本是否不可变留给实现，第 2 版要求版本身份固定。协议不定义版本存放在哪里、如何发布或许可谁发布。

协议不定义会话、尝试、隔离、并发、重试、人工门、验收标准、测试套件、评测、晋升或回滚。实现可以让每次尝试在一个全新的隔离会话中运行，并在节点执行时或之后按包级或运行级验收标准判断结果；这些都属于实现，不是协议成员。协议从已执行节点观察到的只有结算结果、选中路由与声明的输出值；成功判定可以包含实现自己的验收，协议不规定它。多个节点实例可以并行执行，协议不规定它们共享还是隔离执行环境。

节点包通过发布新版本进化。协议没有原地修改节点包或图的机制。候选版本的提出、评测、接受、晋升或回滚由实现负责，它们不改变图已经固定的精确引用。

### 4.3 包依赖

`dependencies` 条目是一个定义引用，只含 `id` 与 `version`，二者均必需且指向精确版本。它声明本节点包需要另一个节点包可用；不表示范围、标签或 `latest`。它是可用性与复用要求，不是图节点、图边、实例 `config` 或运行指令。解析策略、版本范围与升级属于设计态或解析域；协议文档只携带已经解析的精确引用。

包依赖不创建节点实例，不要求被依赖包在本节点的边之前执行，不产生数据流，也不绑定端口。只有第 5 节的边产生执行顺序与绑定。若包实现内部使用了依赖包，这属于该实现的不透明行为；协议不建模嵌套调用，也不会在图中显示内部节点。若需要它在图中可见，作者必须自己放置节点实例并画边。

包依赖是传递的：被依赖的定义自身声明的依赖（如果有）也适用。实现必须在把包或图视为可用之前解析完整的定义闭包；任何直接或传递依赖无法解析都使图不可用（见第 9 节）。被依赖的包不必作为节点出现在图中。

一个示例：

```yaml
protocol: sop-graph/v2
kind: node-definition
id: review-invoice
version: 1
inputs: [label]
outputs: [finding]
dependencies:
  - id: invoice-labels
    version: 1
spec:
  # 实现元数据
```

这里 `review-invoice` 需要 `invoice-labels` 的版本 1。这个声明不会在图中放置 `invoice-labels` 实例，也不会添加边。

## 5. 边的补充

第 2 版的 `graph` 文档可以给每条边两个额外可选成员：

| 成员 | 类型 | 必需 | 含义 |
|---|---|---|---|
| `activation` | 对象 | 否 | 这条边何时激活 |
| `bindings` | 绑定对数组 | 否 | 激活时从源输出端口投递给目标输入端口的绑定 |

边的 `activation` 对象可以包含：

| 成员 | 类型 | 必需 | 含义 |
|---|---|---|---|
| `outcomes` | 结算结果数组 | 否 | 激活该边的源结算结果；缺省为 `[success]` |
| `routes` | 标识符数组 | 否 | 激活该边的路由；缺省为任意选中路由 |

每个数组非空且条目唯一。`routes` 数组中的每个成员都必须在源定义的 `routes` 中声明。源定义声明了 `routes` 时，`success` 结算总会选中一条路由；没有 `routes` 的边不受选中的路由影响；有 `routes` 的边只在成功且选中路由在其列表中时激活。

若 `routes` 存在，边的有效 `outcomes` 必须恰好是 `[success]`（缺省即 `[success]`）。路由只为成功结算定义，因此把 `routes` 与其他结果组合无效。

`bindings` 条目是一个只含 `output` 与 `input`（均为标识符）的映射。`output` 必须在源定义的 `outputs` 中声明，`input` 必须在目标定义的 `inputs` 中声明。同一个目标输入不得在一条边里出现两次。若 `bindings` 存在，边的有效 `outcomes` 必须恰好是 `[success]`。

## 6. 结算与边语义

一次 run 没有环；每个节点实例至多结算一次。没有入边的节点是根节点，在 run 启动时执行。其他每个节点实例都等待其所有入边解析（即每个源节点都已结算、边为激活或未激活），然后按以下规则结算：

1. 若任一条入边是**阻断边**，该节点不执行，结算为 `blocked`。
2. 否则，若没有激活的入边，该节点不执行，结算为 `not_selected`。
3. 否则，若激活入边的绑定把同一个目标输入名分配了多次，该节点不执行，结算为 `blocked`。
4. 否则，该节点执行。执行后的节点结算为 `success` 或 `failure`；在 `success` 时，若其定义声明了路由，它同时恰好选中一条声明过的路由。

没有入边的节点总是执行；根节点不会被上述规则判为 `not_selected` 或 `blocked`。

### 6.1 边解析

源节点结算时，边只求值一次。满足以下两者时边是**激活**的：

- 源结算结果在其有效 `outcomes` 中（缺省 `[success]`）；且
- 若存在 `routes`，源以 `success` 结算且选中路由在边的 `routes` 列表中。

否则边是未激活的。当源结果是 `failure` 或 `blocked` 时，未激活边是**阻断边**；其他未激活边是被动边。

这样失败传播有了精确形状：失败节点的默认（成功）出边成为阻断边，下游节点结算为 `blocked`；`outcomes` 含 `failure` 的边则激活，可以启动恢复工作。未选中的分支产生 `not_selected` 结算结果，其默认出边是被动边，因此不阻断汇合。来自成功源的、因路由不匹配而未激活的边是被动边，不是阻断边。

### 6.2 边界上的结果与路由

协议定义结果词汇，不定义产生结果的机制。实现可以重试节点、等人处理人工门，或施加自己 schema 内的其他策略；节点结算时报告上述四种结果之一。定义声明了路由的节点只在 `success` 时报告选中路由。`failure`、`not_selected`、`blocked` 结算不带路由，因此按路由条件的边不会因这些结果而激活。

对于给定的执行，实现必须让结算结果与选中路由（若有）是确定的，使边激活与随之而来的绑定可复现。实现如何记录这些事实、run 日志保留多少，由实现定义。

## 7. 数据绑定

只有激活的入边投递数据。对每条激活入边，每个绑定对取源输出端口在源 `success` 结算时的 JSON 值，并在目标执行时把它作为目标输入端口的值提供。未激活边的绑定被忽略。没有 `bindings` 的边即使激活也不投递数据：它是控制依赖。

节点定义的输入端点只是一个可供绑定的命名空间，不是“必需输入”的声明。若某输入没有来自激活入边的绑定，它就没有值；节点实现要求它、给它默认值，还是拒绝其缺失，属于协议之外。值是不透明 JSON；协议不校验类型或形状。端口名不匹配属于无效图引用，必须拒绝（第 9 节）。

## 8. 分支、扇出与扇入

**分支。** 定义声明了 `routes` 的节点在成功时恰好选中一条路由。`routes` 列表包含该路由的出边激活；不包含的未激活且被动。由于选中路由唯一，带路由条件、指向不同目标的边互斥；未选中路由上的目标结算为 `not_selected`，并作为被动边向外传播。某条路由也可能没有任何出边匹配，此时该结果不会选中任何目标。

**扇出。** 一个节点的多条出边可以对同一次结算同时激活。没有 `routes` 时，所有成功边在成功时激活；有 `routes` 时，列表包含选中路由的每条边都激活。所有激活目标可以在同一次 run 中并行推进。

**扇入。** 有多条入边的目标等待全部入边解析完成。当至少一条激活且没有一条阻断时运行。对分支汇合来说，被选中分支的激活边与未选中分支的被动边都解析完成，汇合就推进；若被选中分支失败，其阻断边使汇合节点结算为 `blocked`。`outcomes` 为 `failure` 或 `blocked` 的边是激活边，可以让恢复目标运行，而不是阻断。

第 6 节固定规则之外的汇合模式不属于第 2 版。

## 9. 良构图规则

SGP-1 的全部良构规则适用，外加：

1. 节点定义的 `inputs`、`outputs`、`routes` 中每个名字在其数组内唯一；`dependencies` 中每个定义引用唯一；这些数组存在时都非空。
2. 图中节点实例引用的每个定义，以及这些定义的完整定义闭包，都解析到精确的 `(id, version)` 定义。任何直接或传递包依赖无法解析都使图无效。
3. 节点实例的 `id` 仍在图内唯一，每条边仍指向同一图中存在的节点；边按 `(from, to)` 仍唯一，无自环，图无环。
4. 边上的每个 `routes` 名字都在解析后的源定义 `routes` 中声明；有 `routes` 但源定义没有路由的边无效。
5. 每个绑定的 `output` 都在解析后的源定义 `outputs` 中声明；每个绑定的 `input` 都在解析后的目标定义 `inputs` 中声明。有 `bindings` 但定义缺少端口的边无效。
6. 在一条边内，同一个目标输入不得出现在多个绑定中。（两条激活边填充同一个目标输入不是静态图错误；运行时目标结算为 `blocked`，见第 6 节。）
7. 有效 `outcomes` 不是恰好 `[success]` 的边不得带 `routes` 或 `bindings`。
8. 重复键/成员与未知成员按 SGP-1 拒绝。

规则 2 与规则 4–5 的检查需要解析后的定义。实现必须在宣告图可用之前解析图的定义闭包，并把无法解析的引用、未声明的端口或路由报告为无效。包依赖不必在图中有节点实例。

## 10. 一致性

第 2 版的一致读取方必须：

1. 要求 `protocol: sop-graph/v2` 与合法 `kind`，校验 schema，并在每个非不透明映射拒绝未知成员；
2. 把节点的 `definition` 引用解析到精确 `(id, version)`，并解析每个引用的完整定义闭包；把同一解析作用域内一个 `(id, version)` 当作一个内容固定的节点包，不得静默替换为不同版本或同一版本的不同内容；
3. 执行 SGP-1 的全部图规则与第 9 节的附加规则；
4. 把 `spec`、`config` 作为不透明 JSON 对象保留；
5. 不把 `dependencies` 当作图节点、边、执行顺序或数据流；仅按第 5–8 节处理边与绑定；
6. 按第 6–8 节精确解释边激活、阻断/被动未激活、目标结算、路由匹配与数据绑定；
7. 不重新解释未知的协议版本，也不静默回退到 v1。

一致写入方输出 `sop-graph/v2`、本文档定义的完整成员集合，并且不在非不透明层级输出未知成员。写入方发出的 `dependencies` 条目必须是精确版本的定义引用。[`sop-graph-v2.schema.json`](sop-graph-v2.schema.json) 描述结构；schema 无法表达之处，以本文档为准。

符合协议仍不要求任何特定的创作界面、存储、节点包注册表、依赖解析实现、调度、执行机制、会话管理、验收评测、版本晋升流程、重试策略或运行记录。

## 11. 版本与可扩展性

增加、删除或改变必需/允许成员、结算结果、激活规则、目标规则、绑定规则或包依赖规则，都需要新的协议标识。第 2 版扩展第 1 版而不修改第 1 版；`sop-graph/v1` 文档仍由 SGP-1 约束。实现特有行为继续放在不透明 `spec`、`config` 中，且不得借它们夹带不同的边语义。

节点包版本是不变的：一个版本的全部协议定义成员（接口与包依赖）以及其不透明 `spec` 都固定属于该版本。改变其中任何一项都产生一个新版本。因此，节点包的进化是发布新版本；图引用精确版本，不会被后续版本替换。版本范围、`latest`、标签与升级选择不属于协议值，它们是设计态或解析域的策略，写入协议文档前必须解析为精确引用。

第 2 版相对第 1 版强化了版本身份：SGP-1 把定义版本是否不可变留给实现，第 2 版要求同一解析作用域内的 `(id, version)` 始终对应同一内容。版本如何被提出、评测、晋升或回滚，由实现定义；协议不规定这些流程。

## 12. 安全考虑

激活结果与选中的路由可以编码决定哪些工作运行、哪些数据到达目标的决策。实现应当校验结果与路由来自自身执行模型，必须在求值前拒绝未声明的路由与端口，并应当施加文档与图的资源限制。不透明端口值以及 `spec`/`config` 对象可能来自不可信来源，必须获得与任何其他输入相同的授权与沙箱处理。节点包及其依赖构成的定义闭包同样可能来自不可信来源：实现必须把整个闭包当作不可信输入校验，按与任何可执行扩展相同的授权、来源与完整性规则处理，并不得让同一版本的不同内容或新版本替换已固定的引用。本协议仍不提供认证、完整性或机密性；这些必须由承载文档的目录、注册表或存储系统提供。

## 13. IANA 考虑

本文档不包含 IANA 行动。

## 14. 参考文献

规范性参考文献与 SGP-1 相同，包括 BCP 14（[RFC2119]、[RFC8174]）、JSON（[RFC8259]）、YAML 1.2 与 JSON Schema 2020-12。凡本文档未改动的规则，以 SGP-1 为准：[SGP-1](sop-graph-v1.zh.md)。

## 附录 A：示例

- [`examples/v2/graph.yaml`](examples/v2/graph.yaml)：包含路由分支、激活与被动边、数据绑定，以及等待两条分支的汇合。
- [`examples/v2/`](examples/v2/)：该图引用的节点定义，包含 `routes`、`inputs`、`outputs` 与 `dependencies`。其中 `review-invoice` 声明对 `invoice-labels` 的包依赖；该包不出现在图节点中，也不产生边。

这些示例展示的结果与路由选择只是示意；协议不定义实现如何选择它们。附录 B 与 [`examples/v2/scenarios/`](examples/v2/scenarios/README.zh.md) 展开了这些图及其逐步结果。

## 附录 B：边场景

本附录把第 6–8 节具体化。以下每份文档都是 `sop-graph/v2` 文档，也存放在 [`examples/v2/scenarios/`](examples/v2/scenarios/README.zh.md) 下。共享节点定义是：

```yaml
# step.yaml
protocol: sop-graph/v2
kind: node-definition
id: step
version: 1
inputs: [value]
outputs: [result]
spec:
  do: |
    取输入值，返回一段简短文本结果。
  output: 一段简短文本结果。
```

```yaml
# router.yaml
protocol: sop-graph/v2
kind: node-definition
id: router
version: 1
inputs: [value]
outputs: [result]
routes: [left, right]
spec:
  do: |
    检查输入值。若其中包含单词 "urgent"，选择路由 "left"；
    否则选择路由 "right"。返回该路由以及一段简短文本结果。
  output: 选中的路由与一段简短文本结果。
```

```yaml
# merge.yaml
protocol: sop-graph/v2
kind: node-definition
id: merge
version: 1
inputs: [left, right]
outputs: [result]
spec:
  do: |
    把可用的输入合并成一段简短文本结果。
  output: 一段简短文本结果。
```

`spec` 成员（`do`、`output`）是**示意性实现负载**，不是协议成员。把它们写出来是为了让每个节点的行为可读；协议把整个 `spec` 对象视为不透明，从不解释或执行它（第 4.1 节）。

除非正文另有说明，每个执行的节点都成功并产出自己声明的输出。“路由选中 `left`”表示某个实现对该节点的成功结算选择了路由 `left`；如何选择由实现定义。

### B.1 扇出与扇入（`fan-out-fan-in.yaml`）

```yaml
protocol: sop-graph/v2
kind: graph
nodes:
  - { id: source, definition: { id: step, version: 1 } }
  - { id: left, definition: { id: step, version: 1 } }
  - { id: right, definition: { id: step, version: 1 } }
  - { id: merge, definition: { id: merge, version: 1 } }
edges:
  - { from: source, to: left, bindings: [{ output: result, input: value }] }
  - { from: source, to: right, bindings: [{ output: result, input: value }] }
  - { from: left, to: merge, bindings: [{ output: result, input: left }] }
  - { from: right, to: merge, bindings: [{ output: result, input: right }] }
```

`source` 是根节点，会运行。默认的两条成功边在 `source` 成功后都激活：`left` 与 `right` 运行。`merge` 等待两条入边。两个分支都成功时，两条边都激活，两个绑定填入 `merge` 的 `left` 与 `right` 输入，`merge` 运行。

若 `left` 失败而 `source`、`right` 成功，`left → merge` 未激活且**阻断**（源结果是 `failure`），`right → merge` 激活。`merge` 随后结算为 `blocked` 且不运行：未处理的失败分支通过汇合传播。若 `source` 失败，两条默认出边都阻断，`left`、`right` 随后 `merge` 依次结算为 `blocked`。

### B.2 分支与汇合（`branch-merge.yaml`）

```yaml
protocol: sop-graph/v2
kind: graph
nodes:
  - { id: decide, definition: { id: router, version: 1 } }
  - { id: left, definition: { id: step, version: 1 } }
  - { id: right, definition: { id: step, version: 1 } }
  - { id: merge, definition: { id: merge, version: 1 } }
edges:
  - { from: decide, to: left, activation: { routes: [left] }, bindings: [{ output: result, input: value }] }
  - { from: decide, to: right, activation: { routes: [right] }, bindings: [{ output: result, input: value }] }
  - { from: left, to: merge, bindings: [{ output: result, input: left }] }
  - { from: right, to: merge, bindings: [{ output: result, input: right }] }
```

若 `decide` 选中 `left` 且 `left` 成功，`decide → left` 激活，`decide → right` 未激活且被动。`right` 因此结算为 `not_selected`，它的边 `right → merge` 也是被动的。`merge` 等到 `left → merge`（激活）与 `right → merge`（被动）都解析完成后运行，只有 `left` 输入被绑定。若 `left` 失败，`left → merge` 阻断，`merge` 结算为 `blocked`。选中 `right` 时对称。若 `decide` 失败，两条带路由条件的边都未激活且阻断，两个分支与 `merge` 都结算为 `blocked`。

### B.3 选中了没有出边匹配的路由（`route-not-covered.yaml`）

```yaml
protocol: sop-graph/v2
kind: graph
nodes:
  - { id: decide, definition: { id: router, version: 1 } }
  - { id: left, definition: { id: step, version: 1 } }
edges:
  - { from: decide, to: left, activation: { routes: [left] }, bindings: [{ output: result, input: value }] }
```

若 `decide` 成功并选中 `right`，唯一的带路由条件边 `decide → left` 未激活且被动。`left` 既没有激活入边也没有阻断入边，不运行，结算为 `not_selected`。若 `decide` 选中 `left`，`left` 正常运行。

### B.4 失败恢复（`failure-recovery.yaml`）

```yaml
protocol: sop-graph/v2
kind: graph
nodes:
  - { id: source, definition: { id: step, version: 1 } }
  - { id: normal, definition: { id: step, version: 1 } }
  - { id: recovery, definition: { id: step, version: 1 } }
edges:
  - { from: source, to: normal, bindings: [{ output: result, input: value }] }
  - { from: source, to: recovery, activation: { outcomes: [failure] } }
```

若 `source` 失败，默认成功边 `source → normal` 未激活且阻断，`normal` 结算为 `blocked`。失败边 `source → recovery` 激活，`recovery` 运行。这条边没有绑定（失败不产生 `success` 输出值），所以 `recovery` 的 `value` 输入未被绑定；协议不要求输入存在。若 `source` 成功，`normal` 运行，失败边未激活且被动，`recovery` 没有激活入边，结算为 `not_selected`。

### B.5 两条激活边绑定同一个输入（`binding-conflict.yaml`）

```yaml
protocol: sop-graph/v2
kind: graph
nodes:
  - { id: a, definition: { id: step, version: 1 } }
  - { id: b, definition: { id: step, version: 1 } }
  - { id: target, definition: { id: step, version: 1 } }
edges:
  - { from: a, to: target, bindings: [{ output: result, input: value }] }
  - { from: b, to: target, bindings: [{ output: result, input: value }] }
```

`a` 与 `b` 都是根节点且成功。指向 `target` 的两条边都激活，并且都把 `result` 绑定到 `target` 的输入 `value`。目标规则发现重复输入绑定，`target` 不执行，结算为 `blocked`。

### B.6 在未选中节点上触发（`not-selected-trigger.yaml`）

```yaml
protocol: sop-graph/v2
kind: graph
nodes:
  - { id: decide, definition: { id: router, version: 1 } }
  - { id: left, definition: { id: step, version: 1 } }
  - { id: observer, definition: { id: step, version: 1 } }
edges:
  - { from: decide, to: left, activation: { routes: [left] } }
  - { from: left, to: observer, activation: { outcomes: [not_selected] } }
```

若 `decide` 选中 `right`，`decide → left` 被动，`left` 结算为 `not_selected`，`left → observer` 显式在 `not_selected` 时激活，`observer` 运行。若 `decide` 选中 `left`，`left` 成功，它的 `not_selected` 边未激活且被动，`observer` 没有激活边，结算为 `not_selected`。若 `left` 失败，它指向 `observer` 的边未激活且阻断，`observer` 结算为 `blocked`。

### B.7 单条边速查表

| 源结算结果 | 边声明 | 边状态 |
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

目标处的最终步骤始终是：全部入边解析完成；有阻断边 → `blocked`；否则有激活边 → 执行；否则 → `not_selected`；激活边产生重复输入绑定也会让目标结算为 `blocked`。
