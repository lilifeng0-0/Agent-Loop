/**
 * Advisor Hook 配置 — 已降级为空操作
 *
 * 根因修复（Issue 2）：Hook 轨道使用 prompt 类型 Hook 直接调用 LLM，
 * 完全绕过了 AdvisorSkill，导致：
 * 1. adviceCount 不递增 → maxAdvicePerSession 限制可被绕过
 * 2. 审查质量不一致（缺少 AdvisorSkill 的上下文收集、提示词构建、响应解析）
 * 3. 审查结果不记录到审查历史
 *
 * 修复方案：消除 Hook 轨道的并行实现，将触发逻辑移入 AgentLoop，
 * 统一通过 AdvisorSkill.execute() 执行。
 *
 * 本模块保留文件和导出签名以保持向后兼容，但所有函数均降级为空操作。
 * 常量仍保留导出以避免破坏测试中的导入。
 *
 * @module skills/advisor-hook-config
 */

import type { AdvisorConfig } from '../config/loader.js'
import type { HookConfig } from '../hooks/types.js'
import { HookRegistry } from '../hooks/registry.js'

// ─── 审查提示词常量（保留导出以保持向后兼容）──────────────────
// 注意：这些常量不再被 Hook 轨道使用，触发逻辑已移入 AgentLoop。
// 保留导出以避免破坏测试中的导入。

/**
 * 任务完成前审查提示词（已弃用，保留导出以保持向后兼容）
 *
 * @deprecated 触发逻辑已移入 AgentLoop，由 AdvisorSkill 统一执行
 */
export const ADVISOR_PRE_COMPLETE_PROMPT = ''

/**
 * 错误策略审查提示词（已弃用，保留导出以保持向后兼容）
 *
 * @deprecated 触发逻辑已移入 AgentLoop，由 AdvisorSkill 统一执行
 */
export const ADVISOR_ERROR_REVIEW_PROMPT = ''

/**
 * 用户不满审查提示词（已弃用，保留导出以保持向后兼容）
 *
 * @deprecated 触发逻辑已移入 AgentLoop，由 AdvisorSkill 统一执行
 */
export const ADVISOR_DISSATISFACTION_PROMPT = ''

// ─── Hook 配置生成（降级为空操作）────────────────────────────

/**
 * 根据 Advisor 配置生成 Hook 配置列表（已降级为空操作）
 *
 * 根因修复：Hook 轨道已被消除，触发逻辑移入 AgentLoop。
 * 此函数始终返回空数组，不再生成 prompt 类型 Hook。
 *
 * @param _advisorConfig - Advisor 配置对象（不再使用）
 * @returns 始终返回空数组
 */
export function getAdvisorHookConfigs(_advisorConfig: AdvisorConfig): HookConfig[] {
  return []
}

// ─── Hook 注册（降级为空操作）────────────────────────────────

/**
 * 在 HookRegistry 中注册 Advisor Hooks（已降级为空操作）
 *
 * 根因修复：Hook 轨道已被消除，触发逻辑移入 AgentLoop。
 * 此函数不再注册任何 Hook，保持向后兼容的调用签名。
 *
 * @param _registry - Hook 注册表实例（不再使用）
 * @param _advisorConfig - Advisor 配置对象（不再使用）
 */
export function registerAdvisorHooks(
  _registry: HookRegistry,
  _advisorConfig: AdvisorConfig,
): void {
  // 空操作：Hook 轨道已消除，触发逻辑移入 AgentLoop
}
