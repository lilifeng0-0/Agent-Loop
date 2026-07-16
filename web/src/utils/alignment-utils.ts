/**
 * alignment-utils.ts — 画布对齐核心工具模块
 *
 * 提供 Grid Snap 和 Smart Guides 两种对齐策略的纯函数实现。
 * 所有计算在画布坐标系中进行，不涉及屏幕坐标转换。
 */

import type { Node } from '@xyflow/react'

// ===== 类型定义 =====

/** 对齐线类型 */
export type AlignmentType = 'left' | 'right' | 'top' | 'bottom' | 'centerX' | 'centerY'

/** 对齐线数据 */
export interface AlignmentGuide {
  /** 对齐类型 */
  type: AlignmentType
  /** 对齐线在画布坐标系中的位置（水平线为 Y 值，垂直线为 X 值） */
  position: number
  /** 对齐线起点 */
  start: number
  /** 对齐线终点 */
  end: number
  /** 匹配的目标节点 ID */
  targetNodeId: string
}

/** 对齐计算结果 */
export interface AlignmentResult {
  /** 检测到的对齐线列表 */
  guides: AlignmentGuide[]
  /** 建议的吸附偏移量（dx, dy），未检测到对齐时为 { dx: 0, dy: 0 } */
  snapOffset: { dx: number; dy: number }
}

/** 对齐配置 */
export interface AlignmentConfig {
  /** 是否启用网格对齐 */
  gridSnapEnabled: boolean
  /** 网格大小（像素，画布坐标系） */
  gridSize: number
  /** 是否启用 Smart Guides */
  smartGuidesEnabled: boolean
  /** Smart Guides 吸附阈值（像素，画布坐标系），默认 5 */
  snapThreshold: number
}

/** 对齐配置默认值（单一数据源，所有消费方统一引用） */
export const DEFAULT_ALIGNMENT_CONFIG: AlignmentConfig = {
  gridSnapEnabled: true,
  gridSize: 20,
  smartGuidesEnabled: true,
  snapThreshold: 5,
}

/**
 * 验证对齐配置数据结构的合法性
 *
 * 用于从 localStorage 恢复配置时，检测数据是否被篡改或损坏。
 * 仅做结构验证（字段存在性 + 类型检查），不做值域校验。
 *
 * @param value 待验证的数据
 * @returns 是否为合法的 AlignmentConfig
 */
export function isValidAlignmentConfig(value: unknown): value is AlignmentConfig {
  if (typeof value !== 'object' || value === null) return false
  const obj = value as Record<string, unknown>
  return (
    typeof obj.gridSnapEnabled === 'boolean' &&
    typeof obj.gridSize === 'number' && Number.isFinite(obj.gridSize) && obj.gridSize > 0 &&
    typeof obj.smartGuidesEnabled === 'boolean' &&
    typeof obj.snapThreshold === 'number' && Number.isFinite(obj.snapThreshold) && obj.snapThreshold > 0
  )
}

/** 节点边界信息 */
export interface NodeBounds {
  id: string
  x: number
  y: number
  width: number
  height: number
}

// ===== 节点默认尺寸映射 =====

/** 各节点类型的默认尺寸 */
const NODE_DEFAULT_SIZES: Record<string, { width: number; height: number }> = {
  skillNode: { width: 175, height: 48 },
  functionNode: { width: 175, height: 48 },
  entryNode: { width: 120, height: 48 },
  exitNode: { width: 120, height: 48 },
  interceptionPointNode: { width: 260, height: 80 },
  cliNode: { width: 220, height: 100 },
}

/**
 * 拦截点节点展开时的基础高度
 * 收起时 80px，展开时根据 mountedSkills 数量动态计算
 * 每个 Skill 行约 28px，加上头部和边距
 */
const INTERCEPTION_POINT_COLLAPSED_HEIGHT = 80
const INTERCEPTION_POINT_SKILL_ROW_HEIGHT = 28
const INTERCEPTION_POINT_EXPANDED_BASE_HEIGHT = 120

/**
 * 计算拦截点节点展开时的高度
 * @param mountedSkillCount 挂载的 Skill 数量
 * @returns 展开状态下的节点高度
 */
function computeInterceptionPointExpandedHeight(mountedSkillCount: number): number {
  return INTERCEPTION_POINT_EXPANDED_BASE_HEIGHT + mountedSkillCount * INTERCEPTION_POINT_SKILL_ROW_HEIGHT
}

// ===== 核心函数 =====

/**
 * 从 React Flow Node 数组计算节点边界
 *
 * 需要处理不同节点类型的默认尺寸：
 *   - skillNode: 175×48
 *   - functionNode: 175×48
 *   - entryNode: 120×48
 *   - exitNode: 120×48
 *   - interceptionPointNode: 260×80（收起）/ 动态高度（展开）
 *   - cliNode: 220×100
 *
 * @param nodes React Flow 节点数组
 * @returns 节点边界信息数组
 */
export function getNodeBounds(nodes: Node[]): NodeBounds[] {
  return nodes.map((node) => {
    const nodeType = node.type ?? 'skillNode'
    const defaultSize = NODE_DEFAULT_SIZES[nodeType] ?? NODE_DEFAULT_SIZES.skillNode

    // 优先使用节点实际测量尺寸（node.measured），回退到默认值
    const measured = node.measured as { width?: number; height?: number } | undefined
    let width = measured?.width ?? defaultSize.width
    let height = measured?.height ?? defaultSize.height

    // 拦截点节点：根据展开状态和 mountedSkills 数量动态计算高度
    // （measured 高度可能更准确，但展开/收起状态变化时 measured 可能滞后，
    //   因此对拦截点节点仍使用动态计算作为补充）
    if (nodeType === 'interceptionPointNode') {
      const data = node.data as {
        isExpanded?: boolean
        mountedSkills?: string[]
      }
      const isExpanded = data.isExpanded ?? false
      const skillCount = data.mountedSkills?.length ?? 0

      if (isExpanded) {
        // 展开状态使用动态计算（更准确）
        height = computeInterceptionPointExpandedHeight(skillCount)
      } else if (!measured?.height) {
        // 收起状态且无 measured 值时使用默认高度
        height = INTERCEPTION_POINT_COLLAPSED_HEIGHT
      }
    }

    return {
      id: node.id,
      x: node.position.x,
      y: node.position.y,
      width,
      height,
    }
  })
}

/**
 * 计算当前拖拽节点与其它节点的对齐关系（Smart Guides）
 *
 * 检测 6 种对齐关系：
 *   - left:   dragging.x ≈ target.x
 *   - right:  dragging.x + dragging.width ≈ target.x + target.width
 *   - top:    dragging.y ≈ target.y
 *   - bottom: dragging.y + dragging.height ≈ target.y + target.height
 *   - centerX: dragging.x + dragging.width/2 ≈ target.x + target.width/2
 *   - centerY: dragging.y + dragging.height/2 ≈ target.y + target.height/2
 *
 * 对齐线的范围（start/end）取两个节点在对应维度上的并集范围。
 *
 * @param dragging 拖拽节点的边界信息
 * @param others 其它节点的边界信息列表
 * @param threshold 吸附阈值（像素）
 * @returns 对齐计算结果
 */
export function computeSmartGuides(
  dragging: NodeBounds,
  others: NodeBounds[],
  threshold: number,
): AlignmentResult {
  const guides: AlignmentGuide[] = []

  // 拖拽节点的 6 个对齐参考值
  const dragLeft = dragging.x
  const dragRight = dragging.x + dragging.width
  const dragTop = dragging.y
  const dragBottom = dragging.y + dragging.height
  const dragCenterX = dragging.x + dragging.width / 2
  const dragCenterY = dragging.y + dragging.height / 2

  for (const target of others) {
    // 目标节点的 6 个对齐参考值
    const targetLeft = target.x
    const targetRight = target.x + target.width
    const targetTop = target.y
    const targetBottom = target.y + target.height
    const targetCenterX = target.x + target.width / 2
    const targetCenterY = target.y + target.height / 2

    // 左边对齐：dragging.x ≈ target.x
    if (Math.abs(dragLeft - targetLeft) <= threshold) {
      // 垂直线，X 位置为对齐值，Y 范围取两个节点的 Y 并集
      const yStart = Math.min(dragTop, targetTop)
      const yEnd = Math.max(dragBottom, targetBottom)
      guides.push({
        type: 'left',
        position: targetLeft,
        start: yStart,
        end: yEnd,
        targetNodeId: target.id,
      })
    }

    // 右边对齐：dragging.x + dragging.width ≈ target.x + target.width
    if (Math.abs(dragRight - targetRight) <= threshold) {
      const yStart = Math.min(dragTop, targetTop)
      const yEnd = Math.max(dragBottom, targetBottom)
      guides.push({
        type: 'right',
        position: targetRight,
        start: yStart,
        end: yEnd,
        targetNodeId: target.id,
      })
    }

    // 顶部对齐：dragging.y ≈ target.y
    if (Math.abs(dragTop - targetTop) <= threshold) {
      // 水平线，Y 位置为对齐值，X 范围取两个节点的 X 并集
      const xStart = Math.min(dragLeft, targetLeft)
      const xEnd = Math.max(dragRight, targetRight)
      guides.push({
        type: 'top',
        position: targetTop,
        start: xStart,
        end: xEnd,
        targetNodeId: target.id,
      })
    }

    // 底部对齐：dragging.y + dragging.height ≈ target.y + target.height
    if (Math.abs(dragBottom - targetBottom) <= threshold) {
      const xStart = Math.min(dragLeft, targetLeft)
      const xEnd = Math.max(dragRight, targetRight)
      guides.push({
        type: 'bottom',
        position: targetBottom,
        start: xStart,
        end: xEnd,
        targetNodeId: target.id,
      })
    }

    // 水平中心对齐：dragging.x + dragging.width/2 ≈ target.x + target.width/2
    if (Math.abs(dragCenterX - targetCenterX) <= threshold) {
      const yStart = Math.min(dragTop, targetTop)
      const yEnd = Math.max(dragBottom, targetBottom)
      guides.push({
        type: 'centerX',
        position: targetCenterX,
        start: yStart,
        end: yEnd,
        targetNodeId: target.id,
      })
    }

    // 垂直中心对齐：dragging.y + dragging.height/2 ≈ target.y + target.height/2
    if (Math.abs(dragCenterY - targetCenterY) <= threshold) {
      const xStart = Math.min(dragLeft, targetLeft)
      const xEnd = Math.max(dragRight, targetRight)
      guides.push({
        type: 'centerY',
        position: targetCenterY,
        start: xStart,
        end: xEnd,
        targetNodeId: target.id,
      })
    }
  }

  // 计算最优吸附偏移量
  const snapOffset = computeSnapOffset(dragging, guides)

  return { guides, snapOffset }
}

/**
 * 根据检测到的对齐线计算吸附偏移量
 *
 * 分别在水平和垂直方向上，找到距离最近的对齐线，
 * 计算偏移量使拖拽节点吸附到该对齐线。
 *
 * @param dragging 拖拽节点的边界信息
 * @param guides 检测到的对齐线列表
 * @returns 吸附偏移量 { dx, dy }
 */
function computeSnapOffset(
  dragging: NodeBounds,
  guides: AlignmentGuide[],
): { dx: number; dy: number } {
  let bestDx = 0
  let bestDy = 0
  let bestDxDist = Infinity
  let bestDyDist = Infinity

  for (const guide of guides) {
    // 根据对齐类型计算偏移量和距离
    const offset = computeOffsetForGuide(dragging, guide)
    const dist = Math.abs(offset)

    // 水平方向的对齐线（left, right, centerX）影响 dx
    if (guide.type === 'left' || guide.type === 'right' || guide.type === 'centerX') {
      if (dist < bestDxDist) {
        bestDx = offset
        bestDxDist = dist
      }
    }

    // 垂直方向的对齐线（top, bottom, centerY）影响 dy
    if (guide.type === 'top' || guide.type === 'bottom' || guide.type === 'centerY') {
      if (dist < bestDyDist) {
        bestDy = offset
        bestDyDist = dist
      }
    }
  }

  return { dx: bestDx, dy: bestDy }
}

/**
 * 计算单条对齐线对应的偏移量
 *
 * 偏移量 = 目标对齐位置 - 拖拽节点当前对齐位置
 *
 * @param dragging 拖拽节点的边界信息
 * @param guide 对齐线
 * @returns 偏移量（正或负）
 */
function computeOffsetForGuide(dragging: NodeBounds, guide: AlignmentGuide): number {
  switch (guide.type) {
    case 'left':
      // 将 dragging.x 吸附到 guide.position
      return guide.position - dragging.x
    case 'right':
      // 将 dragging.x + dragging.width 吸附到 guide.position
      return guide.position - (dragging.x + dragging.width)
    case 'centerX':
      // 将 dragging.x + dragging.width/2 吸附到 guide.position
      return guide.position - (dragging.x + dragging.width / 2)
    case 'top':
      // 将 dragging.y 吸附到 guide.position
      return guide.position - dragging.y
    case 'bottom':
      // 将 dragging.y + dragging.height 吸附到 guide.position
      return guide.position - (dragging.y + dragging.height)
    case 'centerY':
      // 将 dragging.y + dragging.height/2 吸附到 guide.position
      return guide.position - (dragging.y + dragging.height / 2)
    default:
      // 防御性编程：未知对齐类型返回零偏移
      return 0
  }
}

/**
 * 将坐标吸附到网格
 *
 * 使用四舍五入将坐标值吸附到最近的网格点。
 *
 * @param value 坐标值
 * @param gridSize 网格大小
 * @returns 吸附后的坐标值
 */
export function snapToGrid(value: number, gridSize: number): number {
  return Math.round(value / gridSize) * gridSize
}

/**
 * 主入口函数，综合计算对齐结果
 *
 * 优先级：Smart Guides > Grid Snap
 * - 先尝试 Smart Guides 吸附
 * - 如果 Smart Guides 在某方向未命中，再尝试 Grid Snap
 *
 * @param draggingNode 拖拽节点的边界信息
 * @param otherNodes 其它节点的边界信息列表
 * @param config 对齐配置
 * @returns 对齐计算结果
 */
export function computeAlignment(
  draggingNode: NodeBounds,
  otherNodes: NodeBounds[],
  config: AlignmentConfig,
): AlignmentResult {
  const result: AlignmentResult = {
    guides: [],
    snapOffset: { dx: 0, dy: 0 },
  }

  // 第一步：尝试 Smart Guides
  if (config.smartGuidesEnabled) {
    const smartResult = computeSmartGuides(
      draggingNode,
      otherNodes,
      config.snapThreshold,
    )
    result.guides = smartResult.guides
    result.snapOffset = { ...smartResult.snapOffset }
  }

  // 第二步：对 Smart Guides 未命中的方向，尝试 Grid Snap
  if (config.gridSnapEnabled) {
    // 水平方向：Smart Guides 未命中时，使用 Grid Snap
    if (result.snapOffset.dx === 0) {
      const snappedX = snapToGrid(draggingNode.x, config.gridSize)
      const gridDx = snappedX - draggingNode.x
      if (gridDx !== 0) {
        result.snapOffset.dx = gridDx
      }
    }

    // 垂直方向：Smart Guides 未命中时，使用 Grid Snap
    if (result.snapOffset.dy === 0) {
      const snappedY = snapToGrid(draggingNode.y, config.gridSize)
      const gridDy = snappedY - draggingNode.y
      if (gridDy !== 0) {
        result.snapOffset.dy = gridDy
      }
    }
  }

  return result
}