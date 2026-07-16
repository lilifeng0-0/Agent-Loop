# 画布对齐功能 — 兼容性与对比分析

> 本文档对 EvoForge 画布对齐功能（Grid Snap + Smart Guides）进行技术分析，涵盖与现有交互逻辑的兼容性、引入前后的差异对比、适用场景、优缺点及性能考量。

---

## 1. 对齐功能概述

EvoForge 画布新增了两种对齐策略，帮助用户在拖拽节点时获得更规整的布局：

### 1.1 Grid Snap（网格吸附）

- **工作原理**：当节点释放时，将其位置坐标四舍五入到最近的网格点。网格大小 `gridSize` 默认为 20px（画布坐标系），即节点位置始终落在 20 的整数倍上。
- **实现位置**：`alignment-utils.ts` 中的 `snapToGrid(value, gridSize)` 函数。
- **触发时机**：节点拖拽释放（`onNodeDragStop`）时，若 Smart Guides 在某方向未命中，则回退到 Grid Snap。
- **配置项**：`alignmentConfig.gridSnapEnabled`（开关）、`alignmentConfig.gridSize`（网格大小）。

### 1.2 Smart Guides（智能对齐辅助线）

- **工作原理**：拖拽节点时，实时检测当前节点与画布上其他节点的 6 种对齐关系（左边、右边、顶部、底部、水平中心、垂直中心），当距离小于吸附阈值（默认 5px）时，显示对齐辅助线并在释放时自动吸附。
- **实现位置**：`alignment-utils.ts` 中的 `computeSmartGuides(dragging, others, threshold)` 函数。
- **渲染组件**：`AlignmentGuides.tsx`，使用 SVG 绘制虚线 + 端点圆点，通过 `viewport` 坐标转换将画布坐标映射到屏幕坐标。
- **优先级**：Smart Guides > Grid Snap。若 Smart Guides 在某方向检测到对齐，则使用 Smart Guides 的吸附偏移；未命中的方向才回退到 Grid Snap。
- **配置项**：`alignmentConfig.smartGuidesEnabled`（开关）、`alignmentConfig.snapThreshold`（吸附阈值）。

### 1.3 配置持久化

对齐配置通过 `useFlowStore` 中的 `setAlignmentConfig` 方法同步写入 `localStorage`（key: `evo-forge-alignment-config`），页面刷新后自动恢复。默认配置：

```typescript
{
  gridSnapEnabled: true,
  gridSize: 20,
  smartGuidesEnabled: true,
  snapThreshold: 5,
}
```

### 1.4 用户操作

- **工具栏按钮**：画布左上角提供「网格对齐」和「智能对齐」两个图标按钮，点击切换开关状态。
- **快捷键**：`G` 键切换网格对齐，`Shift+S` 切换智能对齐。
- **视觉反馈**：按钮在启用时使用 `--color-accent` 高亮样式，关闭时使用默认面板样式。

---

## 2. 与现有交互逻辑的兼容性分析

### 2.1 缩放（Zoom）兼容性

| 维度 | 分析 |
|------|------|
| **对齐计算** | 所有对齐计算在画布坐标系中进行，与缩放比例无关。`computeSmartGuides` 和 `snapToGrid` 的输入/输出均为画布坐标值。 |
| **辅助线渲染** | `AlignmentGuides` 组件通过 `viewport.zoom` 将画布坐标转换为屏幕坐标：`screenX = canvasX * zoom + vpX`。缩放变化时，`onMove` 回调更新 `viewport` 状态，触发辅助线重绘。 |
| **网格吸附行为** | `gridSize` 是画布坐标系的固定值（默认 20px）。缩放后视觉网格间距会变化（如缩放 50% 时视觉间距为 10px），但吸附行为始终一致——节点位置始终吸附到画布坐标的 20 整数倍。 |
| **潜在问题** | 极小缩放下（如 10%），对齐线在屏幕上可能过于密集，造成视觉干扰。但用户可通过按钮或快捷键关闭对齐功能来缓解。 |

**结论**：缩放与对齐功能完全兼容，无需特殊处理。

### 2.2 平移（Pan）兼容性

| 维度 | 分析 |
|------|------|
| **对齐计算** | 平移不影响对齐计算。计算完全基于画布坐标，与视口偏移无关。 |
| **辅助线渲染** | `AlignmentGuides` 组件通过 `viewport.x` / `viewport.y` 偏移正确渲染。平移时 `onMove` 回调实时更新 `viewport` 状态。 |
| **平移与拖拽的区分** | React Flow 通过 `panOnDrag={[1]}` 配置（中键拖拽平移）和 `panOnScroll={true}`（滚轮平移），与节点拖拽（左键）互不干扰。 |

**结论**：平移与对齐功能完全兼容，辅助线跟随平移正确偏移。

### 2.3 节点拖拽兼容性

| 维度 | 分析 |
|------|------|
| **拖拽中实时反馈** | `onNodeDrag` 回调在每次拖拽事件中调用 `computeAlignment`，实时计算对齐线并通过 `setAlignmentGuides` 更新状态，辅助线即时渲染。 |
| **释放时吸附** | `onNodeDragStop` 回调在节点释放时重新计算吸附偏移，通过 `reactFlowInstance.setNodes` 更新节点位置到吸附后的坐标，然后清除辅助线。 |
| **拖拽开始清除** | `onNodeDragStart` 回调清除旧的对齐辅助线，避免残留。 |
| **与 React Flow 内置 snapToGrid 的互斥** | 关键处理：当 Smart Guides 启用时，禁用 React Flow 内置的 `snapToGrid` prop。代码逻辑为 `snapToGrid={alignmentConfig.gridSnapEnabled && !alignmentConfig.smartGuidesEnabled}`。这避免了两种吸附机制同时作用导致位置冲突。 |
| **从侧栏拖入节点** | `onDrop` 回调中通过 `screenToFlowPosition` 计算放置位置，该位置可能不在网格上。释放后若启用对齐，下次拖拽该节点时才会应用吸附。 |

**结论**：节点拖拽与对齐功能兼容，互斥处理确保了 Smart Guides 和内置 snapToGrid 不会冲突。

### 2.4 多画布（Workflow Tab）兼容性

| 维度 | 分析 |
|------|------|
| **配置共享** | `alignmentConfig` 存储在全局 Zustand store 中，所有 Workflow Tab 共享同一份配置。切换 Tab 时对齐开关状态保持一致。 |
| **辅助线状态** | `alignmentGuides` 同样存储在全局 store 中。拖拽开始（`onNodeDragStart`）和结束（`onNodeDragStop`）时正确清除辅助线，切换 Tab 不会出现残留辅助线。 |
| **节点数据隔离** | 各 Workflow 的节点数据独立存储（通过 `workflows` 数组），对齐计算仅针对当前活跃 Workflow 的节点，不会跨 Tab 计算。 |

**结论**：多画布与对齐功能兼容，配置共享合理，辅助线状态正确清除。

### 2.5 节点选择/右键菜单兼容性

| 维度 | 分析 |
|------|------|
| **鼠标事件穿透** | `AlignmentGuides` 组件的 SVG 容器设置了 `pointerEvents: 'none'`，对齐线不会拦截或阻挡任何鼠标事件（点击、右键、拖拽等）。 |
| **层级关系** | 对齐线 SVG 容器 `zIndex: 5`，位于节点之上但在弹窗（`zIndex: 10+`）之下。这确保了对齐线始终可见，但不会覆盖配置面板、右键菜单等弹窗。 |
| **节点选择** | 对齐线不影响节点的点击选择行为，`onNodeClick` 回调正常触发。 |
| **右键菜单** | 对齐线不影响右键菜单的弹出，`onNodeContextMenu` 和 `onPaneContextMenu` 回调正常触发。 |

**结论**：节点选择和右键菜单与对齐功能完全兼容，`pointerEvents: none` 确保了事件穿透。

---

## 3. 引入对齐机制前后的交互逻辑差异

| 交互场景 | 引入前 | 引入后 | 差异说明 |
|---------|--------|--------|---------|
| **节点拖拽释放位置** | 自由放置，位置可能不规整（如坐标为 137.3, 89.7） | 自动吸附到网格或对齐位置（如坐标为 140, 100） | 位置更规整，但可能限制精确放置。需要微调时可临时关闭对齐 |
| **拖拽过程中视觉反馈** | 无辅助线，仅靠目测判断对齐 | 显示对齐辅助线（虚线 + 端点圆点），颜色为 `--color-accent` | 增加视觉引导，降低对齐的认知负担 |
| **缩放后拖拽** | 无影响 | 网格吸附基于画布坐标，缩放不影响吸附行为 | 行为一致，但极小缩放下辅助线视觉间距变小 |
| **极小缩放下的拖拽** | 无影响 | 对齐线可能密集，但可通过按钮/快捷键关闭 | 可通过 `G` / `Shift+S` 快捷键快速切换 |
| **多节点对齐** | 手动目测对齐，效率低且不精确 | 自动检测 6 种对齐关系（left/right/top/bottom/centerX/centerY） | 效率大幅提升，精度从目测级提升到像素级 |
| **节点从侧栏拖入** | 自由放置，初始位置可能不规整 | 释放时应用吸附（若 Smart Guides 启用且附近有对齐目标） | 初始位置更规整 |
| **节点复制粘贴** | 偏移 50px 放置，位置可能不在网格上 | 偏移 50px 放置，下次拖拽时吸附 | 粘贴后首次拖拽才会吸附，行为渐进式 |
| **React Flow 内置 snapToGrid** | 可独立启用/禁用 | Smart Guides 启用时自动禁用内置 snapToGrid | 避免双重吸附冲突，优先使用 Smart Guides |
| **配置持久化** | 无对齐配置 | 对齐配置持久化到 localStorage | 刷新页面后配置保持一致 |

---

## 4. 适用场景

### 4.1 工作流设计

多个拦截点节点需要整齐排列时，Smart Guides 可以快速实现左对齐、顶部对齐、中心对齐等布局。典型场景：将同一行的拦截点节点顶部对齐，使工作流图看起来更专业。

### 4.2 团队协作

多人编辑同一工作流时，Grid Snap 确保所有节点位置都在统一的网格上，避免不同成员放置节点时出现参差不齐的布局。

### 4.3 演示/截图

需要整洁的画布布局进行展示或文档截图时，Grid Snap + Smart Guides 可以快速整理节点位置，无需手动微调。

### 4.4 大规模工作流

节点数量多时（如超过 20 个节点），手动对齐耗时且容易遗漏。Smart Guides 自动检测所有相邻节点的对齐关系，显著提升布局整理效率。

### 4.5 不适用场景

- **精确像素级放置**：需要将节点放在非网格位置时，应临时关闭对齐功能
- **自由草图式布局**：创意探索阶段不需要严格对齐，可关闭对齐
- **极小缩放下的全局概览**：辅助线可能过于密集，建议关闭

---

## 5. 优缺点分析

### 5.1 优点

1. **提高布局效率**：Smart Guides 自动检测 6 种对齐关系，无需手动目测对齐，显著减少布局调整时间
2. **即时视觉反馈**：拖拽过程中实时显示对齐辅助线（虚线 + 端点圆点），降低认知负担，用户可以直观判断对齐状态
3. **网格吸附确保规整**：Grid Snap 确保节点位置始终在网格上，布局更整洁
4. **灵活开关**：通过工具栏按钮或快捷键（`G` / `Shift+S`）灵活切换，不影响不需要对齐的场景
5. **配置持久化**：对齐配置持久化到 `localStorage`，刷新页面后保持一致
6. **优先级合理**：Smart Guides 优先于 Grid Snap，确保精确对齐不被网格吸附干扰
7. **事件穿透**：`pointerEvents: none` 确保对齐线不影响任何鼠标交互
8. **React.memo 优化**：`AlignmentGuides` 组件使用 `memo` 包裹，避免不必要的重渲染

### 5.2 缺点

1. **限制精确放置**：启用对齐后，节点释放位置会被吸附，可能无法精确放置到期望位置。需要微调时必须临时关闭对齐功能
2. **性能开销**：`computeSmartGuides` 在每次 `onNodeDrag` 事件中执行，节点数量极多时（如超过 100 个）可能影响拖拽流畅度
3. **极小缩放干扰**：缩放比例很小时，对齐线在屏幕上可能过于密集，造成视觉干扰
4. **互斥处理复杂度**：与 React Flow 内置 `snapToGrid` 的互斥需要额外逻辑判断（`snapToGrid={gridSnapEnabled && !smartGuidesEnabled}`），增加了代码理解成本
5. **节点尺寸假设**：`getNodeBounds` 使用硬编码的默认尺寸映射（如 `interceptionPointNode: 260×80`），若节点实际渲染尺寸与默认值不一致，对齐计算可能不准确
6. **无吸附动画**：节点释放时直接跳到吸附位置，没有平滑过渡动画，视觉上可能略显生硬
7. **单方向最近吸附**：`computeSnapOffset` 在每个方向上只选择距离最近的对齐线吸附，可能忽略用户意图的多点对齐

---

## 6. 性能考量

### 6.1 时间复杂度

| 函数 | 时间复杂度 | 说明 |
|------|-----------|------|
| `getNodeBounds(nodes)` | O(n) | 遍历所有节点计算边界 |
| `computeSmartGuides(dragging, others, threshold)` | O(n) | 遍历其他节点检测 6 种对齐关系 |
| `computeAlignment(draggingNode, otherNodes, config)` | O(n) | 组合 Smart Guides + Grid Snap |
| `snapToGrid(value, gridSize)` | O(1) | 简单四舍五入 |

其中 n 为画布上的节点数量。

### 6.2 调用频率

`onNodeDrag` 在拖拽过程中以高频率触发（通常 60fps，即每秒约 60 次调用）。每次调用执行 `getNodeBounds` + `computeAlignment`，总时间复杂度为 O(n)。

### 6.3 性能阈值建议

| 节点数量 | 建议措施 |
|---------|---------|
| < 50 | 无需优化，计算开销可忽略 |
| 50 ~ 100 | 可选优化：对 `onNodeDrag` 添加 16ms 节流（throttle），约 60fps |
| > 100 | 建议优化：节流 + 空间索引（如 R-tree）减少 `others` 数量，仅检测视口内或附近的节点 |

### 6.4 现有优化

- **React.memo**：`AlignmentGuides` 组件使用 `memo` 包裹，仅当 `guides` 或 `viewport` 变化时重渲染
- **提前退出**：`onNodeDrag` 中若两种对齐都未启用，直接调用 `clearAlignmentGuides()` 跳过计算
- **轻量渲染**：对齐线使用 SVG `<line>` + `<circle>` 绘制，无复杂 DOM 结构

### 6.5 潜在优化方向

1. **节流 onNodeDrag**：使用 `requestAnimationFrame` 或 `lodash.throttle` 限制调用频率
2. **空间索引**：对节点建立 R-tree 索引，仅检测拖拽节点附近一定范围内的节点
3. **Web Worker**：将 `computeSmartGuides` 移到 Web Worker 中执行，避免阻塞主线程
4. **增量计算**：缓存节点边界信息，仅在节点位置变化时重新计算

---

## 附录：核心代码引用

| 模块 | 文件路径 | 关键函数/组件 |
|------|---------|-------------|
| 对齐计算 | `src/utils/alignment-utils.ts` | `getNodeBounds`, `computeSmartGuides`, `snapToGrid`, `computeAlignment` |
| 辅助线渲染 | `src/components/AlignmentGuides.tsx` | `AlignmentGuides` (React.memo) |
| 状态管理 | `src/store/useFlowStore.ts` | `alignmentConfig`, `alignmentGuides`, `setAlignmentGuides`, `clearAlignmentGuides`, `toggleGridSnap`, `toggleSmartGuides` |
| 画布集成 | `src/components/FlowCanvas.tsx` | `onNodeDrag`, `onNodeDragStart`, `onNodeDragStop`, `onMove`, `snapToGrid`/`snapGrid` props |