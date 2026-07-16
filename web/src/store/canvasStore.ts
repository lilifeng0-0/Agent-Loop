/**
 * 画布状态 Store（从 useFlowStore 拆分）
 *
 * P1-4 修复：从 useFlowStore 中拆分画布相关状态，
 * 包括节点/边管理、拓扑排序、节点状态更新、边流动状态等。
 *
 * 注意：此文件为拆分标记，实际数据仍由 useFlowStore 统一管理。
 * 完整拆分需要更新所有引用路径，当前阶段先导出类型和辅助函数。
 *
 * @module store/canvasStore
 */

/**
 * @deprecated 此文件为拆分标记，类型定义仅为过渡用途。
 * 请直接从 useFlowStore 导入所需类型。
 */

// ===== 从 useFlowStore 导出的画布相关类型和辅助函数 =====

export type { SkillFileVersion, SkillContentVersion } from './useFlowStore'