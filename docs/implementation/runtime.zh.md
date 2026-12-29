# 运行时实现

[English](runtime.md)

权威设计见 [`../design/final-design.zh.md`](../design/final-design.zh.md)。本文对应实现的主要记录和模块。

## 模块

| 模块 | 职责 |
|---|---|
| `src/model.ts` | 协议文档、模板、Run 记录、Attempt、Gate、Invocation、产物、通知的 Zod schema 与类型 |
| `src/definitions.ts` | 不可变节点定义目录（`<templatesDir>/definitions/<id>/<version>.yaml`）与依赖闭包检查 |
| `src/graph.ts` | 图结构校验、failure route 校验、拓扑层级与图哈希 |
| `src/template-authoring.ts` | YAML 编写文档与规范化模板版本 |
| `src/template-catalog.ts` | 每个模板一个 YAML 文件的可编辑目录 |
| `src/expansion.ts` | 静态模板引用展开、限定 id 与边界重接 |
| `src/engine.ts` | 单一静态执行图：节点、Attempt、Settlement、Edge Resolution、Gate、检查、修复预算、能力调用及 foreach 动态展开 |
| `src/node-execution.ts` | 主会话节点执行、Node Report 校验、Verifier 子会话与脚本检查 |
| `src/node-report.ts` | Node Report schema、路径、身份匹配与交付物校验 |
| `src/run-store.ts` | 权威 Run 存储与中断 Run 修复 |
| `src/runtime.ts` | 模板准备、Run 启动/恢复/中止/删除、Gate 决策与卡片、通知路由、嵌套能力调用 |
| `src/service.ts` | `ctx.sops` 服务面：目录、编写、Run 控制、浏览器适配与通知处理器 |
| `src/projection-v2.ts` | 权威 Run 快照的 Session 投影 |
| `src/legacy-view.ts` | 当前浏览器任务视图的只读适配 |

## Run 生命周期

1. `start` 解析模板版本、定义闭包与静态模板引用展开，校验结构与宿主能力，解析 Owner，并先持久化新的 `RunRecord`，再开始控制流。
2. 引擎按并发上限调度 ready 节点。每次 Attempt 使用主 Node Session；Node Report 经身份校验，是 Coordinator 接受的唯一工作结果。
3. Attempt 按重试策略重试。工作节点成功后结算一次（或打开人工 Gate）；检查节点并行运行 verifier、消耗修复预算、选择 failure route，预算用尽后打开一个 Gate。
4. 边只在源结算后解析一次，决定下游激活或阻断。`foreach` 边界在 ready 时展开一次，把正式条目节点和边加入同一 Run；源节点重置不会重新展开。
5. Run 最终进入 `succeeded`、`failed` 或 `aborted`；重启会把未结束的 `running` 记录修复为 `interrupted`，并保留暂停中的 Gate。

## Resume

`resume` 使用同一模板版本与完全相同参数创建新 Run。已经以 `success` 结算的节点以 `restored` 继承且不产生新 Attempt；失败与未完成节点重新执行。对 foreach 边界保留已展开的条目：已完成条目继承，失败条目重试，不重新展开边界。

## Gate 与能力语义

- 节点等待人工决定时进入 `awaiting_gate`；Coordinator 持久化 Gate。Owner 可以批准节点提案，或退回并只为该节点创建新 Attempt。
- 检查失败路由指向上游或显式能力时，在当前 Attempt 内成为 Capability Invocation，不新增主图节点、边、Settlement 或 Gate；指向未结算下游时只在节点最终失败时激活该失败边。
- 每次 Run 状态变化都先持久化再推进控制流。通知事件追加到 Run 记录的 outbox，可被注册的 handler 观察；它们只是提醒路由，不是状态真值。
