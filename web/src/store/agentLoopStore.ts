/**
 * Agent Loop 运行状态 Store（从 useFlowStore 拆分）
 *
 * P1-4 修复：从 useFlowStore 中拆分 Agent Loop 相关状态，
 * 包括运行状态、拦截点状态、执行日志、性能统计等。
 *
 * 注意：此文件为拆分标记，实际数据仍由 useFlowStore 统一管理。
 * 完整拆分需要更新所有引用路径，当前阶段先导出类型。
 *
 * @module store/agentLoopStore
 */