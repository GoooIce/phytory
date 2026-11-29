# 画布语义缩放（work / map / glyph）异常根因调研

> 对应工单：[`GoooIce/phytory#2`](https://github.com/GoooIce/phytory/issues/2)（所属地图 `#1`）  
> 调研依据：仓库源码与本地 `@xyflow/react@12.10.0` / `@xyflow/system` 运行时实现（静态源码核对）。

---

## 一、语义缩放实现盘点

### 1.1 档位状态机与缩放来源双轨制

- **滞回阈值**（`workbench/src/lib/zoom.ts:10-28`，`CanvasRoute.tsx:1079-1080`：`minZoom={0.2}`, `maxZoom={2}`）：
  - `work -> map`：`zoom <= 0.8`；`work/map -> glyph`：`zoom <= 0.32`
  - `glyph -> map`：`zoom >= 0.4`；`map/glyph -> work`：`zoom >= 0.9`
- **双轨缩放源**：
  - `useZoomTier()`（`workbench/src/lib/use-zoom-tier.ts:6-12`）订阅 `@xyflow/react` 内部实时 `state.transform[2]`，仅在档位变化时触发组件重渲染。
  - `--wb-zoom` 由两条路径写入 `.wb-flowwrap`：
    1. `CanvasRoute.tsx:561-563`：`onMove` 每帧命令式执行 `wrapperRef.current?.style.setProperty('--wb-zoom', String(next.zoom))`；
    2. `CanvasRoute.tsx:858`：JSX 内联 `style={{ '--wb-zoom': viewport.zoom }}`，而 Zustand 的 `viewport.zoom` 仅在 `onMoveEnd`（`CanvasRoute.tsx:556-559`）提交。
- **样式表注入顺序**（`workbench/src/main.tsx:57`、`workbench/src/styles.css:2`）：
  `xyflowCss` → `research-canvas-examples.css`（`styles.css:2` `@import`）→ `styles.css` → `canvas-redesign.css` → `analysis-charts.css`。

### 1.2 各节点卡片语义缩放覆盖矩阵

| 节点类型 / 组件 | `work` | `map` | `glyph` | 问题摘要 |
| --- | --- | --- | --- | --- |
| `ThoughtNodeCard.tsx:57,244-273` | 完整卡（408px） | `.wb-plaque`（408px） | `.wb-glyph` + `.wb-seal`（Unicode 字符） | `glyph` 退回 520px 宽且残留 3px 紫色左边框 |
| `ParadigmNodeCard.tsx:10,62-75` | 完整卡（440px） | `.wb-plaque`（440px） | `.wb-glyph` + `<Icon size={48}>` | `glyph` 容器仍为 440px 宽 |
| `ContentNodeCard.tsx:65-66,514-532` | 完整卡（360px） | **仅 `note` 折叠**；`file`/`link` 强制 `cardTier='work'` | `.wb-glyph` + `<Icon size={48}>` | `map` 档 `file`/`link` 不折叠；`excerpt`/`pdf` 在 `glyph` 仍显白底卡片盒 |
| `FrameNodeCard.tsx:10,31` | 区域框 | 加 `.is-folded` | 加 `.is-folded` | **`.wb-frame.is-folded` 无任何 CSS 规则**，三档视觉无变化 |
| `CanvasDraftNodeCard.tsx` | 完整卡（408px） | 未接入 `useZoomTier` | 未接入 `useZoomTier` | `map`/`glyph` 仍渲染完整编辑卡 |
| `ResearchOpportunityNodeCard.tsx` | 完整卡 | 未接入 `useZoomTier` | 未接入 `useZoomTier` | `map`/`glyph` 仍渲染完整卡 |
| `CanvasComposedViewCard.tsx` | 完整卡 | 未接入 `useZoomTier` | 未接入 `useZoomTier` | `map`/`glyph` 仍渲染完整卡 |
| `FoldChain`（`CanvasRoute.tsx:60-74`） | 折叠胶囊 | 未接入 `useZoomTier` | 未接入 `useZoomTier` | 无缩放降级 |

> 附：`ZoomText.tsx:21-27` 虽然按 `glyph/map/work` 区分 `topic/takeaway/excerpt`，但实际**仅在 `map` 档的 `.wb-plaque-takeaway` 中被渲染**（`ThoughtNodeCard.tsx:263`、`ContentNodeCard.tsx:527`），`glyph`/`work` 分支为死代码，且为每张 `map` 卡多挂了一层 `useZoomTier()` 订阅。

---

## 二、缩小到 `map` 与 `glyph` 档位时的异常根因

### 2.1 节点图标与卡片样式异常

1. **Thought 节点在 `glyph` 档宽度暴涨（408px → 520px）且左侧浮出 3px 竖线**
   - `workbench/src/styles.css:727` 对 `.wb-node` 定义基础宽度 `width: 520px`。
   - `workbench/src/canvas/canvas-redesign.css:288-295` 用 `408px !important` 锁定了 `.wb-node--thought.wb-node--work`、`.wb-node--thought.wb-node--map`、`.is-compact-topic`、`.is-expanded-topic`，**遗漏了 `.wb-node--thought.wb-node--glyph`**。因此进入 `glyph` 档时宽度从 `408px` 反而扩回 `520px`。
   - `workbench/src/canvas/research-canvas-examples.css:143-146` 中 `.wb-stage .wb-node--thought { border-left: 3px solid var(--wb-accent); }`（特异性 `0,2,0`）高于 `styles.css:1478-1482` 的 `.wb-node--glyph { border: 0; }`（特异性 `0,1,0`）。结果 `glyph` 档每个思考节点的透明盒最左侧悬空挂着一条 3px 紫色竖线，距离居中印章 204px。

2. **摘录卡（`excerpt`）与 PDF 卡在 `glyph` 档残留白底实框与阴影**
   - `research-canvas-examples.css:207-212` 对 `.wb-stage .wb-node--excerpt, .wb-stage .wb-node--pdf` 写了 `background: #fff !important; border-color: var(--wb-line-strong) !important; box-shadow: ...;`。
   - `styles.css:1478-1482` 的 `.wb-node--glyph` 未使用 `!important` 且特异性更低，导致摘录卡和 PDF 卡在 `glyph` 档无法透明化，印章背后出现一个 360px 宽的白色卡片矩形。

3. **`glyph` 印章缩放溢出容器、图标体系割裂且 `is-pending` 外框被吞掉**
   - `styles.css:1492-1518`：`.wb-glyph` 高 `128px`，内部 `.wb-seal` 固定 `112×112` 并应用 `transform: scale(calc(0.32 / var(--wb-zoom, 0.32)))`。当缩放到 `minZoom = 0.2` 时，放大倍率达 `1.6×`（流坐标 `179.2px`），**垂直方向直接溢出 `128px` 容器**；而 CSS `transform` 不改变盒模型布局，节点实际 DOM 占位仍是 `520×128`（Thought）/ `440×128`（Paradigm）/ `360×128`（Content，由 `CanvasRoute.tsx:104-105` 内联 `style.width` 锁定）。
   - `ThoughtNodeCard.tsx:251` 在 `.wb-seal` 内渲染 48px Unicode 字符（`◉`/`✦`/`·`），而 `ContentNodeCard.tsx:517` 和 `ParadigmNodeCard.tsx:65` 渲染 `<Icon size={48} />`（`icons.tsx:78-81` 为 `viewBox="0 0 16 16"`、`strokeWidth={1.6}` 的线性图标，放大 3× 再叠 1.6× 缩放后笔划粗重失真）。
   - `styles.css:1569-1571` 的 `.wb-node--glyph .wb-seal { outline: 0; }` 与上方 `styles.css:1560-1563` 的 `.wb-seal.is-pending { outline: 3px solid #3b82f6; }` 同为特异性 `0,2,0` 且排在后面，**直接覆盖清除了待回答节点的蓝色外框**。

4. **`map` 档字号无上限反比放大，而图标/徽章不缩放，导致比例崩坏**
   - `styles.css:1401,1424`：`.wb-plaque-question` 使用 `font-size: calc(12px / var(--wb-zoom, 1))`，`.wb-plaque-takeaway` 使用 `font-size: max(16px, calc(14px / var(--wb-zoom, 1)))`，**均无上界 `clamp`**。
   - 当 `zoom = 0.33` 时，408px/360px 卡片内的字号分别涨到 **36.4px** 和 **42.4px**，撑高卡片并触发严苛截断；与此同时，同行的 `<Icon name={icon} size={13} />`（`ContentNodeCard.tsx:523`）、`.wb-type-badge`（`42×42`，`styles.css:1440-1455`）与 `.wb-plaque-status` 胶囊均未做缩放补偿，在屏幕空间缩成约 4px 的噪点，图文比例严重失调。

---

### 2.2 端口锚点与连线几何异常

1. **历史纵向端口规则（`top`/`bottom`）与现行横向端口规则（`!important`）残留冲突，`glyph` 档端口完全悬空**
   - 早期画布采用上下端口，`styles.css:1660-1670` 仍保留着 `.wb-handle--in { top: -4px; }`、`.wb-handle--out { bottom: -4px; }`，以及专门给 `glyph` 档留间距的 `.wb-node--glyph .react-flow__handle.wb-handle--in { top: calc(-12px / var(--wb-zoom, 1)); }` / `.wb-handle--out { bottom: calc(-12px / var(--wb-zoom, 1)); }`。
   - 现行 `NodePorts.tsx:32-48` 已全面改为左右端口（`Position.Left` / `Position.Right`），且 `research-canvas-examples.css:105-124` 用 `!important` 锁死了位置：
     - `.wb-stage .react-flow__handle.wb-handle--in { top: 50% !important; left: 0 !important; ... }`
     - `.wb-stage .react-flow__handle.wb-handle--out.wb-port--wire-out { right: 0 !important; bottom: 12px !important; ... }`
   - 后果：
     - `styles.css:1669-1670` 的 `glyph` 端口偏移规则**彻底失效**；
     - 在 `glyph` 档，`in` 端口钉在 520px 透明盒最左中点、`out`（`+` 号）钉在透明盒**右下角**（`right: 0; bottom: 12px`，甚至不与印章垂直居中），`used-in`（`top: 34%; left: 0`）/ `material-in`（`top: 78%; left: 0`）也全部钉在透明盒外缘——**所有端口与连线端点均漂浮在印章外侧约 200px 的空白处**；
     - 端口命中区 `.wb-port`（`styles.css:1603-1604`：`calc(28px / var(--wb-zoom, 1))`）与 `+` 按钮（`research-canvas-examples.css:129-131`：`calc(15px / var(--wb-zoom, 1))`，hover/选中 `18px / zoom`）在 `zoom = 0.2` 时分别膨胀为 **`140×140px`**（比 `128px` 节点本身还高）与 **`75–90px`**，视觉上反客为主。

2. **连线端点与可见端口圆点之间存在随缩放扩大的“断口”**
   - `@xyflow/system` 的 `getHandleBounds`（`node_modules/@xyflow/system/dist/esm/index.js:870-887`）计算 `x = (handleBounds.left - nodeBounds.left) / zoom` 并记录 `offsetWidth`/`offsetHeight`；`getHandlePosition`（同文件 `1421-1438`）在 `Position.Left` 返回 `handle.x`（命中盒**左边缘**），在 `Position.Right` 返回 `handle.x + handle.width`（命中盒**右边缘**）。
   - 因为 `.wb-port` 通过 `transform: translate(±50%, ±50%)` 居中，其命中盒宽为 `28px / zoom`，所以左右外边缘距卡片边框各偏出 `14px / zoom`（在 `zoom = 0.2` 时达 **70px 流坐标**），而可见圆点 `.wb-port::after` 居中在卡片边框上、半径仅 `3.5px / zoom`（`in`）或 `7.5px / zoom`（`out`）。结果**连线起止点始终停在命中盒外缘，与可见圆点之间出现 6.5–10.5px（屏幕像素）的悬空缝隙**。

3. **镜像回绕连线使用静态 `work` 尺寸，脱离实际渲染节点**
   - `workbench/src/lib/edge-path.ts:52-64` 在 `targetCenter.x < sourceCenter.x` 时，舍弃 React Flow 测量的 `sourceX`/`targetX`，改用 `nodeRect()`（`workbench/src/lib/graph.ts:197-222`）返回的静态常量（`NODE_WIDTH = 408`、`CONTENT_WIDTH = 360`）覆写端点。该计算完全不感知 `glyph` 档实际 DOM 宽度（520px）或印章边界，导致反向连线悬空或穿模。

4. **`glyph` 档强行放大 `stroke-width` 导致 SVG 箭头等比畸变，且 `map` 档缺乏线宽补偿**
   - `styles.css:1672-1674`：`[data-workbench-zoom-tier='glyph'] .wb-edge .react-flow__edge-path { stroke-width: calc(6px * 0.32 / var(--wb-zoom, 0.32)) !important; }`。
   - **箭头畸变**：`CanvasRoute.tsx:823-831` 的 `<marker>` 未指定 `markerUnits="userSpaceOnUse"`，默认使用 `strokeWidth`。当 `stroke-width` 从 `1.8px` 突跳至 `6px–9.6px`（`zoom = 0.2`）时，箭头面积按线宽放大 **3.3×–5.3×**（流坐标达 `42–67px`），直接盖住端口和印章。
   - **档位断层**：`map` 档（`0.32 < zoom <= 0.8`）无任何线宽补偿，`zoom = 0.35` 时屏幕线宽仅 `0.63px`（发虚断线），跨过 `0.32` 瞬间跳粗 3.3 倍。
   - **动效线与标签脱节**：`.wb-wire-motion-path`（`research-canvas-examples.css:481-489`）写死 `stroke-width: 3.5` 不随 `glyph` 档变粗；`ThoughtEdgeView.tsx:88-147` 中 `EdgeLabelRenderer` 渲染的剪刀图标、合并序号圆标、选中胶囊均无 `--wb-zoom` 补偿，在 `map`/`glyph` 档缩成极小像素点。

---

## 三、`updateNodeInternals` 与 CSS 缩放补偿之间的核心冲突

`CanvasRoute.tsx:235-241` 的设计初衷是：在 `tier` 或 `viewport.zoom` 变化时批量调用 `updateNodeInternals(nodes.map(n => n.id))` 刷新 React Flow 缓存的 `handleBounds`。但该机制与当前 CSS `--wb-zoom` 补偿存在四重结构性冲突：

1. **跨档重渲染覆盖 `--wb-zoom`，导致 `updateNodeInternals` 测得“错位坐标”**
   - 连续滚轮/捏合缩放时，`onMove` 实时更新 DOM 的 `--wb-zoom`，但 Zustand 的 `viewport.zoom` 停留在缩放前的旧值（仅 `onMoveEnd` 更新，`CanvasRoute.tsx:556-563`）。
   - 一旦缩放跨过 `0.8` / `0.32` / `0.4` / `0.9`，`useZoomTier()` 触发 `CanvasRoute` 重渲染，JSX 的 `style={{ '--wb-zoom': viewport.zoom }}`（`CanvasRoute.tsx:858`）会**瞬间把 `--wb-zoom` 回写成缩放前的旧值**。
   - 紧接着 `useEffect`（`CanvasRoute.tsx:237-241`）同步调用 `updateNodeInternals`。此时 `@xyflow/system` 用**旧 `--wb-zoom`** 算出的句柄尺寸与 `getBoundingClientRect()`，除以**新实时 `zoom`**（`index.js:882-884`），产出一组错误偏移的 `handleBounds`，导致连线在跨档瞬间剧烈跳动，直到松手触发 `onMoveEnd` 二次刷新才归位。

2. **缩放过程中句柄尺寸持续变动，但 `updateNodeInternals` 不触发**
   - 只要 `.wb-port` 依赖 `width/height: calc(28px / var(--wb-zoom, 1))`（`styles.css:1603-1604`），在同档位内缩放时每帧句柄的流坐标边界都在漂移；因为 `viewport.zoom` 在拖动/滚轮期间不变，`updateNodeInternals` 不会运行，连线端点在整个缩放手势期间与端口视觉位置持续分离。

3. **CSS 宽度过渡动画（`160ms`）与同步测量竞态**
   - `research-canvas-examples.css:145` 对 `.wb-stage .wb-node--thought` 设置了 `transition: width 160ms ease`。当 `map`（408px）切换到 `glyph`（520px）时，`useEffect` 在过渡第 1 帧即执行 `updateNodeInternals`，采到的是未完成的中间宽度，造成连线端点停在过渡中途位置。

4. **全图无差别 `O(N)` 同步重排**
   - `CanvasRoute.tsx:240` 在每次 `viewport.zoom` 变化后（即使始终在 `work` 档）都会对**全部节点**调用 `updateNodeInternals`，每个节点包含最多 6 个 `<Handle>`，每次缩放结束均触发全图 `getBoundingClientRect()` 强制布局回流。此外 `ThoughtEdgeView.tsx:39,80` 与 `ConnectionPreview`（`ConnectionFeedback.tsx:9,13`）读取的也是滞后的 `viewport.zoom`，与实时缩放不同步。

---

## 四、给后续重构方案的关键约束结论

1. **端口几何应与 `--wb-zoom` 脱钩**：将 `.react-flow__handle` 本身固定为 0/极小流坐标锚点（定位在卡片或印章真实边界），把点击热区与视觉圆点放到内部伪元素或外扩层上，从而消除句柄边界随缩放漂移及全图 `updateNodeInternals` 对 `viewport.zoom` 的依赖。
2. **清理三份 CSS 的特异性与历史纵向规则残留**：删除 `styles.css:1660-1670` 的 `top`/`bottom` 纵向残留，统一 `.wb-node--glyph` 自身盒尺寸（不再套在 520/440/360px 透明外框内），并消除 `research-canvas-examples.css` 的 `!important` 覆盖冲突。
3. **单一实时缩放源与可预测的档位边界**：避免 `onMove` 命令式写 `--wb-zoom` 与 JSX `style={{ '--wb-zoom': viewport.zoom }}` 互相踩踏；`map` 档字号加合理上限并同步缩放图标/徽章；SVG `<marker>` 改用 `markerUnits="userSpaceOnUse"` 或按档位独立控制箭头尺寸；所有画布节点类型（含 Draft / Opportunity / ComposedView / Frame / File / Link）纳入统一语义缩放契约。
