/**
 * alignment-utils.ts 单元测试
 *
 * 测试画布对齐核心工具模块的所有导出函数：
 * - getNodeBounds: 节点边界计算
 * - computeSmartGuides: Smart Guides 对齐检测
 * - snapToGrid: 网格吸附
 * - computeAlignment: 综合对齐计算
 */
import { describe, it, expect } from 'vitest'
import type { Node } from '@xyflow/react'
import {
  getNodeBounds,
  computeSmartGuides,
  snapToGrid,
  computeAlignment,
  isValidAlignmentConfig,
  DEFAULT_ALIGNMENT_CONFIG,
} from '../alignment-utils'
import type { NodeBounds, AlignmentConfig } from '../alignment-utils'

// ===== 辅助函数 =====

/** 构造 React Flow Node 对象 */
function makeNode(
  id: string,
  type: string,
  x: number,
  y: number,
  data?: Record<string, unknown>,
): Node {
  return {
    id,
    type,
    position: { x, y },
    data: data ?? {},
  } as unknown as Node
}

/** 构造 NodeBounds 对象 */
function makeBounds(
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
): NodeBounds {
  return { id, x, y, width, height }
}

// ===== getNodeBounds 测试 =====

describe('getNodeBounds', () => {
  it('skillNode 默认尺寸为 175×48', () => {
    const nodes = [makeNode('n1', 'skillNode', 10, 20)]
    const bounds = getNodeBounds(nodes)
    expect(bounds).toHaveLength(1)
    expect(bounds[0]).toEqual({
      id: 'n1',
      x: 10,
      y: 20,
      width: 175,
      height: 48,
    })
  })

  it('functionNode 默认尺寸为 175×48', () => {
    const nodes = [makeNode('n2', 'functionNode', 0, 0)]
    const bounds = getNodeBounds(nodes)
    expect(bounds[0].width).toBe(175)
    expect(bounds[0].height).toBe(48)
  })

  it('entryNode 默认尺寸为 120×48', () => {
    const nodes = [makeNode('n3', 'entryNode', 0, 0)]
    const bounds = getNodeBounds(nodes)
    expect(bounds[0].width).toBe(120)
    expect(bounds[0].height).toBe(48)
  })

  it('exitNode 默认尺寸为 120×48', () => {
    const nodes = [makeNode('n4', 'exitNode', 0, 0)]
    const bounds = getNodeBounds(nodes)
    expect(bounds[0].width).toBe(120)
    expect(bounds[0].height).toBe(48)
  })

  it('cliNode 默认尺寸为 220×100', () => {
    const nodes = [makeNode('n5', 'cliNode', 0, 0)]
    const bounds = getNodeBounds(nodes)
    expect(bounds[0].width).toBe(220)
    expect(bounds[0].height).toBe(100)
  })

  it('interceptionPointNode 收起状态为 260×80', () => {
    const nodes = [makeNode('n6', 'interceptionPointNode', 0, 0, { isExpanded: false })]
    const bounds = getNodeBounds(nodes)
    expect(bounds[0].width).toBe(260)
    expect(bounds[0].height).toBe(80)
  })

  it('interceptionPointNode 缺省 isExpanded 时默认为收起状态 260×80', () => {
    const nodes = [makeNode('n6b', 'interceptionPointNode', 0, 0, {})]
    const bounds = getNodeBounds(nodes)
    expect(bounds[0].width).toBe(260)
    expect(bounds[0].height).toBe(80)
  })

  it('interceptionPointNode 展开状态根据 mountedSkills 数量动态计算高度', () => {
    // 展开状态，3 个 mountedSkills
    // 高度 = 120 + 3 * 28 = 204
    const nodes = [
      makeNode('n7', 'interceptionPointNode', 0, 0, {
        isExpanded: true,
        mountedSkills: ['skill-a', 'skill-b', 'skill-c'],
      }),
    ]
    const bounds = getNodeBounds(nodes)
    expect(bounds[0].width).toBe(260)
    expect(bounds[0].height).toBe(204)
  })

  it('interceptionPointNode 展开状态无 mountedSkills 时高度为基础高度 120', () => {
    const nodes = [
      makeNode('n8', 'interceptionPointNode', 0, 0, {
        isExpanded: true,
        mountedSkills: [],
      }),
    ]
    const bounds = getNodeBounds(nodes)
    expect(bounds[0].height).toBe(120)
  })

  it('interceptionPointNode 展开状态缺省 mountedSkills 时高度为基础高度 120', () => {
    const nodes = [
      makeNode('n9', 'interceptionPointNode', 0, 0, {
        isExpanded: true,
      }),
    ]
    const bounds = getNodeBounds(nodes)
    expect(bounds[0].height).toBe(120)
  })

  it('未知节点类型回退到 skillNode 的默认尺寸 175×48', () => {
    const nodes = [makeNode('n10', 'unknownType', 0, 0)]
    const bounds = getNodeBounds(nodes)
    expect(bounds[0].width).toBe(175)
    expect(bounds[0].height).toBe(48)
  })

  it('节点位置正确映射 x, y 坐标', () => {
    const nodes = [makeNode('n11', 'skillNode', 123, 456)]
    const bounds = getNodeBounds(nodes)
    expect(bounds[0].x).toBe(123)
    expect(bounds[0].y).toBe(456)
  })

  it('多个节点同时计算边界', () => {
    const nodes = [
      makeNode('a', 'skillNode', 10, 20),
      makeNode('b', 'entryNode', 30, 40),
      makeNode('c', 'cliNode', 50, 60),
    ]
    const bounds = getNodeBounds(nodes)
    expect(bounds).toHaveLength(3)
    expect(bounds[0].id).toBe('a')
    expect(bounds[0].width).toBe(175)
    expect(bounds[1].id).toBe('b')
    expect(bounds[1].width).toBe(120)
    expect(bounds[2].id).toBe('c')
    expect(bounds[2].width).toBe(220)
  })

  it('节点 type 为 undefined 时回退到 skillNode 默认尺寸', () => {
    const node = {
      id: 'n12',
      type: undefined,
      position: { x: 0, y: 0 },
      data: {},
    } as unknown as Node
    const bounds = getNodeBounds([node])
    expect(bounds[0].width).toBe(175)
    expect(bounds[0].height).toBe(48)
  })
})

// ===== computeSmartGuides 测试 =====

describe('computeSmartGuides', () => {
  const threshold = 5

  it('左边对齐：两个节点左边在同一 X 坐标，检测到 left 对齐线', () => {
    const dragging = makeBounds('drag', 100, 200, 175, 48)
    const others = [makeBounds('target', 100, 300, 175, 48)]
    const result = computeSmartGuides(dragging, others, threshold)

    const leftGuide = result.guides.find((g) => g.type === 'left')
    expect(leftGuide).toBeDefined()
    expect(leftGuide!.position).toBe(100)
    expect(leftGuide!.targetNodeId).toBe('target')
  })

  it('右边对齐：两个节点右边在同一 X 坐标，检测到 right 对齐线', () => {
    // dragging: x=100, width=175 → right=275
    // target: x=200, width=75 → right=275
    const dragging = makeBounds('drag', 100, 200, 175, 48)
    const others = [makeBounds('target', 200, 300, 75, 48)]
    const result = computeSmartGuides(dragging, others, threshold)

    const rightGuide = result.guides.find((g) => g.type === 'right')
    expect(rightGuide).toBeDefined()
    expect(rightGuide!.position).toBe(275)
    expect(rightGuide!.targetNodeId).toBe('target')
  })

  it('顶部对齐：两个节点顶部在同一 Y 坐标，检测到 top 对齐线', () => {
    const dragging = makeBounds('drag', 100, 200, 175, 48)
    const others = [makeBounds('target', 300, 200, 175, 48)]
    const result = computeSmartGuides(dragging, others, threshold)

    const topGuide = result.guides.find((g) => g.type === 'top')
    expect(topGuide).toBeDefined()
    expect(topGuide!.position).toBe(200)
    expect(topGuide!.targetNodeId).toBe('target')
  })

  it('底部对齐：两个节点底部在同一 Y 坐标，检测到 bottom 对齐线', () => {
    // dragging: y=200, height=48 → bottom=248
    // target: y=148, height=100 → bottom=248
    const dragging = makeBounds('drag', 100, 200, 175, 48)
    const others = [makeBounds('target', 300, 148, 175, 100)]
    const result = computeSmartGuides(dragging, others, threshold)

    const bottomGuide = result.guides.find((g) => g.type === 'bottom')
    expect(bottomGuide).toBeDefined()
    expect(bottomGuide!.position).toBe(248)
    expect(bottomGuide!.targetNodeId).toBe('target')
  })

  it('水平中心对齐：两个节点水平中心对齐，检测到 centerX 对齐线', () => {
    // dragging: x=100, width=175 → centerX=187.5
    // target: x=137.5, width=100 → centerX=187.5
    const dragging = makeBounds('drag', 100, 200, 175, 48)
    const others = [makeBounds('target', 137.5, 300, 100, 48)]
    const result = computeSmartGuides(dragging, others, threshold)

    const centerXGuide = result.guides.find((g) => g.type === 'centerX')
    expect(centerXGuide).toBeDefined()
    expect(centerXGuide!.position).toBe(187.5)
    expect(centerXGuide!.targetNodeId).toBe('target')
  })

  it('垂直中心对齐：两个节点垂直中心对齐，检测到 centerY 对齐线', () => {
    // dragging: y=200, height=48 → centerY=224
    // target: y=174, height=100 → centerY=224
    const dragging = makeBounds('drag', 100, 200, 175, 48)
    const others = [makeBounds('target', 300, 174, 175, 100)]
    const result = computeSmartGuides(dragging, others, threshold)

    const centerYGuide = result.guides.find((g) => g.type === 'centerY')
    expect(centerYGuide).toBeDefined()
    expect(centerYGuide!.position).toBe(224)
    expect(centerYGuide!.targetNodeId).toBe('target')
  })

  it('超出阈值不检测：节点间距超过阈值时不产生对齐线', () => {
    // dragging: x=100
    // target: x=110, 差值=10, 超过 threshold=5
    const dragging = makeBounds('drag', 100, 200, 175, 48)
    const others = [makeBounds('target', 110, 300, 175, 48)]
    const result = computeSmartGuides(dragging, others, threshold)

    expect(result.guides).toHaveLength(0)
  })

  it('吸附偏移量计算：snapOffset.dx 和 snapOffset.dy 正确', () => {
    // dragging: x=102, y=203
    // target: x=100, y=200
    // left 对齐：dx = 100 - 102 = -2
    // top 对齐：dy = 200 - 203 = -3
    const dragging = makeBounds('drag', 102, 203, 175, 48)
    const others = [makeBounds('target', 100, 200, 175, 48)]
    const result = computeSmartGuides(dragging, others, threshold)

    expect(result.snapOffset.dx).toBe(-2)
    expect(result.snapOffset.dy).toBe(-3)
  })

  it('多节点对齐：拖拽节点同时与多个目标节点对齐', () => {
    // dragging: x=100, y=200
    // target1: x=100, y=300 → left 对齐
    // target2: x=300, y=200 → top 对齐
    const dragging = makeBounds('drag', 100, 200, 175, 48)
    const others = [
      makeBounds('target1', 100, 300, 175, 48),
      makeBounds('target2', 300, 200, 175, 48),
    ]
    const result = computeSmartGuides(dragging, others, threshold)

    const leftGuide = result.guides.find((g) => g.type === 'left' && g.targetNodeId === 'target1')
    const topGuide = result.guides.find((g) => g.type === 'top' && g.targetNodeId === 'target2')
    expect(leftGuide).toBeDefined()
    expect(topGuide).toBeDefined()
  })

  it('对齐线范围：start/end 是两个节点在对应维度上的并集范围', () => {
    // 左边对齐（垂直线）：
    //   dragging: y=200, height=48 → y 范围 [200, 248]
    //   target: y=300, height=48 → y 范围 [300, 348]
    //   并集范围：start=200, end=348
    const dragging = makeBounds('drag', 100, 200, 175, 48)
    const others = [makeBounds('target', 100, 300, 175, 48)]
    const result = computeSmartGuides(dragging, others, threshold)

    const leftGuide = result.guides.find((g) => g.type === 'left')
    expect(leftGuide).toBeDefined()
    expect(leftGuide!.start).toBe(200)
    expect(leftGuide!.end).toBe(348)
  })

  it('对齐线范围（水平线）：start/end 是 X 维度上的并集范围', () => {
    // 顶部对齐（水平线）：
    //   dragging: x=100, width=175 → x 范围 [100, 275]
    //   target: x=50, width=100 → x 范围 [50, 150]
    //   并集范围：start=50, end=275
    const dragging = makeBounds('drag', 100, 200, 175, 48)
    const others = [makeBounds('target', 50, 200, 100, 48)]
    const result = computeSmartGuides(dragging, others, threshold)

    const topGuide = result.guides.find((g) => g.type === 'top')
    expect(topGuide).toBeDefined()
    expect(topGuide!.start).toBe(50)
    expect(topGuide!.end).toBe(275)
  })

  it('无其他节点时返回空 guides 和零偏移', () => {
    const dragging = makeBounds('drag', 100, 200, 175, 48)
    const result = computeSmartGuides(dragging, [], threshold)

    expect(result.guides).toHaveLength(0)
    expect(result.snapOffset.dx).toBe(0)
    expect(result.snapOffset.dy).toBe(0)
  })

  it('选择距离最近的对齐线作为吸附偏移', () => {
    // dragging: x=102
    // target1: x=100 → left 对齐，dx = -2
    // target2: x=101 → left 对齐，dx = -1（更近）
    const dragging = makeBounds('drag', 102, 200, 175, 48)
    const others = [
      makeBounds('target1', 100, 300, 175, 48),
      makeBounds('target2', 101, 400, 175, 48),
    ]
    const result = computeSmartGuides(dragging, others, threshold)

    // 应选择距离更近的 target2 的对齐
    expect(result.snapOffset.dx).toBe(-1)
  })
})

// ===== snapToGrid 测试 =====

describe('snapToGrid', () => {
  it('整数网格吸附：20 的网格，45 → 40', () => {
    expect(snapToGrid(45, 20)).toBe(40)
  })

  it('向上吸附：20 的网格，35 → 40', () => {
    // 35 / 20 = 1.75, Math.round(1.75) = 2, 2 * 20 = 40
    expect(snapToGrid(35, 20)).toBe(40)
  })

  it('精确网格点：20 的网格，40 → 40', () => {
    expect(snapToGrid(40, 20)).toBe(40)
  })

  it('不同网格大小：10 的网格，35 → 40', () => {
    // 35 / 10 = 3.5, Math.round(3.5) = 4, 4 * 10 = 40
    expect(snapToGrid(35, 10)).toBe(40)
  })

  it('零值：0 → 0', () => {
    expect(snapToGrid(0, 20)).toBe(0)
  })

  it('负值吸附：20 的网格，-15 → -20', () => {
    // -15 / 20 = -0.75, Math.round(-0.75) = -1, -1 * 20 = -20
    expect(snapToGrid(-15, 20)).toBe(-20)
  })

  it('小网格吸附：5 的网格，12 → 10', () => {
    expect(snapToGrid(12, 5)).toBe(10)
  })
})

// ===== computeAlignment 测试 =====

describe('computeAlignment', () => {
  const defaultConfig: AlignmentConfig = {
    gridSnapEnabled: true,
    gridSize: 20,
    smartGuidesEnabled: true,
    snapThreshold: 5,
  }

  it('Smart Guides 优先：当 Smart Guides 命中时，不使用 Grid Snap', () => {
    // dragging: x=102, y=203
    // target: x=100, y=200
    // Smart Guides: dx=-2, dy=-3
    // Grid Snap: x=102 → 100 (dx=-2), y=203 → 200 (dy=-3)
    // Smart Guides 命中，应使用 Smart Guides 的偏移
    const dragging = makeBounds('drag', 102, 203, 175, 48)
    const others = [makeBounds('target', 100, 200, 175, 48)]
    const result = computeAlignment(dragging, others, defaultConfig)

    // Smart Guides 命中，snapOffset 应来自 Smart Guides
    expect(result.snapOffset.dx).toBe(-2)
    expect(result.snapOffset.dy).toBe(-3)
    expect(result.guides.length).toBeGreaterThan(0)
  })

  it('Grid Snap 降级：当 Smart Guides 未命中时，使用 Grid Snap', () => {
    // dragging: x=33, y=47
    // target: x=100, y=200（距离远，Smart Guides 不会命中）
    // Grid Snap: x=33 → 40 (dx=7), y=47 → 40 (dy=-7)
    const dragging = makeBounds('drag', 33, 47, 175, 48)
    const others = [makeBounds('target', 100, 200, 175, 48)]
    const result = computeAlignment(dragging, others, defaultConfig)

    // Smart Guides 未命中，应使用 Grid Snap
    expect(result.snapOffset.dx).toBe(7)   // 40 - 33
    expect(result.snapOffset.dy).toBe(-7)  // 40 - 47
    expect(result.guides).toHaveLength(0)
  })

  it('两种都禁用：返回空的 guides 和零偏移', () => {
    const config: AlignmentConfig = {
      gridSnapEnabled: false,
      gridSize: 20,
      smartGuidesEnabled: false,
      snapThreshold: 5,
    }
    const dragging = makeBounds('drag', 33, 47, 175, 48)
    const others = [makeBounds('target', 100, 200, 175, 48)]
    const result = computeAlignment(dragging, others, config)

    expect(result.guides).toHaveLength(0)
    expect(result.snapOffset.dx).toBe(0)
    expect(result.snapOffset.dy).toBe(0)
  })

  it('仅 Grid Snap 启用：只进行网格吸附', () => {
    const config: AlignmentConfig = {
      gridSnapEnabled: true,
      gridSize: 20,
      smartGuidesEnabled: false,
      snapThreshold: 5,
    }
    // x=33 → 40 (dx=7), y=47 → 40 (dy=-7)
    const dragging = makeBounds('drag', 33, 47, 175, 48)
    const others = [makeBounds('target', 100, 200, 175, 48)]
    const result = computeAlignment(dragging, others, config)

    expect(result.guides).toHaveLength(0)
    expect(result.snapOffset.dx).toBe(7)
    expect(result.snapOffset.dy).toBe(-7)
  })

  it('仅 Smart Guides 启用：只进行智能对齐', () => {
    const config: AlignmentConfig = {
      gridSnapEnabled: false,
      gridSize: 20,
      smartGuidesEnabled: true,
      snapThreshold: 5,
    }
    // dragging: x=102, y=203
    // target: x=100, y=200
    // Smart Guides: dx=-2, dy=-3
    const dragging = makeBounds('drag', 102, 203, 175, 48)
    const others = [makeBounds('target', 100, 200, 175, 48)]
    const result = computeAlignment(dragging, others, config)

    expect(result.snapOffset.dx).toBe(-2)
    expect(result.snapOffset.dy).toBe(-3)
    expect(result.guides.length).toBeGreaterThan(0)
  })

  it('Smart Guides 命中水平方向，Grid Snap 补充垂直方向', () => {
    // dragging: x=102, y=47
    // target: x=100, y=200（x 方向 Smart Guides 命中，y 方向未命中）
    // Smart Guides: dx=-2, dy=0
    // Grid Snap: y=47 → 40 (dy=-7)
    const dragging = makeBounds('drag', 102, 47, 175, 48)
    const others = [makeBounds('target', 100, 200, 175, 48)]
    const result = computeAlignment(dragging, others, defaultConfig)

    expect(result.snapOffset.dx).toBe(-2)  // 来自 Smart Guides
    expect(result.snapOffset.dy).toBe(-7)  // 来自 Grid Snap
  })

  it('Grid Snap 对精确网格点不产生偏移', () => {
    const config: AlignmentConfig = {
      gridSnapEnabled: true,
      gridSize: 20,
      smartGuidesEnabled: false,
      snapThreshold: 5,
    }
    // x=40, y=60 已经在网格上
    const dragging = makeBounds('drag', 40, 60, 175, 48)
    const others: NodeBounds[] = []
    const result = computeAlignment(dragging, others, config)

    expect(result.snapOffset.dx).toBe(0)
    expect(result.snapOffset.dy).toBe(0)
  })
})

// ===== isValidAlignmentConfig 测试 =====

describe('isValidAlignmentConfig', () => {
  it('合法配置通过验证', () => {
    expect(isValidAlignmentConfig({
      gridSnapEnabled: true,
      gridSize: 20,
      smartGuidesEnabled: false,
      snapThreshold: 5,
    })).toBe(true)
  })

  it('默认配置通过验证', () => {
    expect(isValidAlignmentConfig(DEFAULT_ALIGNMENT_CONFIG)).toBe(true)
  })

  it('null 不通过验证', () => {
    expect(isValidAlignmentConfig(null)).toBe(false)
  })

  it('undefined 不通过验证', () => {
    expect(isValidAlignmentConfig(undefined)).toBe(false)
  })

  it('字符串不通过验证', () => {
    expect(isValidAlignmentConfig('not an object')).toBe(false)
  })

  it('缺少字段不通过验证', () => {
    expect(isValidAlignmentConfig({ gridSnapEnabled: true })).toBe(false)
    expect(isValidAlignmentConfig({ gridSize: 20 })).toBe(false)
  })

  it('字段类型错误不通过验证', () => {
    expect(isValidAlignmentConfig({
      gridSnapEnabled: 'true',  // 应为 boolean
      gridSize: 20,
      smartGuidesEnabled: true,
      snapThreshold: 5,
    })).toBe(false)
  })

  it('gridSize 为 0 不通过验证', () => {
    expect(isValidAlignmentConfig({
      gridSnapEnabled: true,
      gridSize: 0,
      smartGuidesEnabled: true,
      snapThreshold: 5,
    })).toBe(false)
  })

  it('gridSize 为负数不通过验证', () => {
    expect(isValidAlignmentConfig({
      gridSnapEnabled: true,
      gridSize: -10,
      smartGuidesEnabled: true,
      snapThreshold: 5,
    })).toBe(false)
  })

  it('gridSize 为 NaN 不通过验证', () => {
    expect(isValidAlignmentConfig({
      gridSnapEnabled: true,
      gridSize: NaN,
      smartGuidesEnabled: true,
      snapThreshold: 5,
    })).toBe(false)
  })

  it('snapThreshold 为 Infinity 不通过验证', () => {
    expect(isValidAlignmentConfig({
      gridSnapEnabled: true,
      gridSize: 20,
      smartGuidesEnabled: true,
      snapThreshold: Infinity,
    })).toBe(false)
  })

  it('多余字段仍通过验证（只检查必需字段）', () => {
    expect(isValidAlignmentConfig({
      gridSnapEnabled: true,
      gridSize: 20,
      smartGuidesEnabled: true,
      snapThreshold: 5,
      extraField: 'ignored',
    })).toBe(true)
  })
})

// ===== DEFAULT_ALIGNMENT_CONFIG 测试 =====

describe('DEFAULT_ALIGNMENT_CONFIG', () => {
  it('默认配置自身通过 isValidAlignmentConfig 验证', () => {
    expect(isValidAlignmentConfig(DEFAULT_ALIGNMENT_CONFIG)).toBe(true)
  })

  it('默认配置包含所有必需字段', () => {
    expect(DEFAULT_ALIGNMENT_CONFIG).toHaveProperty('gridSnapEnabled')
    expect(DEFAULT_ALIGNMENT_CONFIG).toHaveProperty('gridSize')
    expect(DEFAULT_ALIGNMENT_CONFIG).toHaveProperty('smartGuidesEnabled')
    expect(DEFAULT_ALIGNMENT_CONFIG).toHaveProperty('snapThreshold')
  })

  it('默认配置的值符合预期', () => {
    expect(DEFAULT_ALIGNMENT_CONFIG.gridSnapEnabled).toBe(true)
    expect(DEFAULT_ALIGNMENT_CONFIG.gridSize).toBe(20)
    expect(DEFAULT_ALIGNMENT_CONFIG.smartGuidesEnabled).toBe(true)
    expect(DEFAULT_ALIGNMENT_CONFIG.snapThreshold).toBe(5)
  })
})