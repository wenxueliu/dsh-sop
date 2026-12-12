# 0001 · 手机端模板与实例页面无法滚动

- 状态：`fixed`
- 严重度：**高**（页面下半部分完全不可达，不是观感问题）
- 发现：2026-12-12，用户在手机上实测（390×844，`pointer: coarse`，Chrome + `dsh web`）
- 影响面：Pipelines 页面（**模板**与**实例**两个标签页），以及运行详情、任务详情等所有比视口高的页面；**桌面端同样存在**，只是长页更少被翻到底

## 现象

手机上打开 Pipelines，模板列表和实例列表都能渲染出来，但**手指上下滑动页面没有任何反应**：列表只能看到第一屏，下面的行、页脚都停在那里，既没有滚动条效果也没有回弹。桌面端把运行详情滚到底时同样到不了 `Run parameters` 和页脚。

## 复现

1. 手机或 DevTools 移动视口（390×844，`pointer: coarse`）。
2. 打开 Pipelines → 实例（21 条运行，内容约 5100px）。
3. 上下滑动：`scrollTop` 始终为 0。

## 根因

宿主把插件页面放进一个**定高且 `overflow: clip`** 的主面板里（`pI_x6G_frame`，高 844px）。插件自己只是 `min-height: 100%`，**没有自己的滚动容器**，于是超出框的内容被裁掉，而不是形成一个可滚动区域：

```
.dsh-pipeline-pageWrap  scrollHeight 5139 / clientHeight 796 / overflow-y visible
祖先 pI_x6G_frame        height 844 / overflow: clip
祖先 pI_x6G_mainPanel    scrollHeight 5163 / clientHeight 844 / overflow-y visible
```

没有元素同时满足「内容溢出」+「可滚」，所以既没有滚动条，也没有任何滚动行为。改版前的页面同样没有自带滚动，只是页面更短、没人翻到底，所以一直潜伏着。

## 修复

页面自己填满宿主给的框并滚动，滚动链不传给外壳：

```css
.dsh-pipeline-pageWrap {
  height: 100%;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}
```

同一份契约还包括另外两条随宽度变化的规则（同一次改版落地，一并受本问题的用例保护）：

- **≤40rem**：撑不下的表格不再横向拖动，而是每行拆成"字段名 + 值"的块（`td[data-label]`，表头隐藏）；模板索引因为放得下，仍是表格。
- **`pointer: coarse`**：控件 40px 高，背后 48px 命中区（`::after { inset: -4px }`），输入 16px 以免 iOS 聚焦缩放。

## 验证

手工（真实浏览器，测量值）：

| 场景 | 结果 |
| --- | --- |
| 390×844 粗指针 · 实例 | `scrollTop` 可到 600；**真实触摸拖动后到 285**；页面无横向溢出 |
| 390×844 · 模板 | 内容 872 / 容器 796，可滚到底 |
| 390×844 · 图内横移 | 嵌套滚动正常：一次拖动后画布 `scrollLeft 158`（上限 488） |
| 1440×900 · 运行详情 | 内容 1015 / 容器 900，滚到 115 即可见 `Run parameters` 与页脚 |

自动化（`pnpm test` 与 `pnpm test:ui`）：

- `tests/client-shell.spec.ts` — 页面必须是滚动容器（`height`/`min-height`/`overflow-y`/`overscroll-behavior`）、≤40rem 必须重排并带 `attr(data-label)`、粗指针必须是 40px + `inset:-4px` + 16px。
- `scripts/ui-check.mjs` — 真 Chrome 中复刻宿主的定高裁切框，14 项检查：页面可滚（赋值与真实触摸两种）、无横向溢出、控件 40px/命中区 48px、手机隐藏表头且每个单元格都有标签、堆叠行不超宽、桌面保留真表头与紧凑控件。
- `tests/pages.spec.tsx` — 运行详情的每个 `td` 必须带 `data-label`。
- **变异验证**：删除 `overflow-y: auto` 后 `pnpm test:ui` 有 5 项失败，随后还原——用例守的正是这个问题。

## 提交

| 提交 | 说明 |
| --- | --- |
| `7e3e1ca` | feat: 图纸式改版（引入当前的页面外框与上述触控/重排规则） |
| `f5b26c9` | fix: 页面在宿主的裁切框内自行滚动 |
| `e526555` | test: 滚动 / 重排 / 触控三层护栏，并把决定写进 ADR 0010 |

## 关联

- 决定：`docs/adr/0010-the-page-owns-its-scroll.md`
- 用例：`tests/client-shell.spec.ts`、`scripts/ui-check.mjs`、`tests/pages.spec.tsx`
- 文档：`docs/DETAIL.md`、`docs/DETAIL.zh.md`（页面行为已按现状更新）

## 教训

- **截图不会滚。** 一张"看起来完整"的长页截图不能证明页面可滚动；必须量 `scrollHeight` 与 `clientHeight`，并真的拖一次。
- **宿主给的框是裁切框，不是滚动框。** 插件页面的每一个顶层表面都必须自己填满并滚动，这是 `ADR 0010` 的契约。
- 这个缺陷在桌面端也存在，只是没人翻到底——**移动端先暴露的问题，往往不是移动端独有的**。
