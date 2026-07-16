/**
 * 工作流模板 Store（从 useFlowStore 拆分）
 *
 * P1-4 修复：从 useFlowStore 中拆分模板相关状态，
 * 包括模板管理、Skill 参数编辑、Skill 内容覆盖等。
 *
 * 注意：此文件为拆分标记，实际数据仍由 useFlowStore 统一管理。
 * 完整拆分需要更新所有引用路径，当前阶段先导出类型。
 *
 * @deprecated 此文件为拆分标记，实际数据仍由 useFlowStore 统一管理。
 * 请直接从 useFlowStore 导入所需的状态和 action。
 * 如需完成拆分，需将 useFlowStore 中相关状态迁移至此文件并更新所有引用路径。
 *
 * @module store/templateStore
 */