/**
 * Skill 管道模块
 *
 * 提供 Skill 输出校验、权限解析和工具结果验证。
 * 从 agent-loop.ts 提取，职责单一化。
 *
 * 核心功能：
 * - PermissionSkillOutput / MessagesSkillOutput 类型定义与类型守卫
 * - validateSkillOutput() — 运行时校验 Skill 输出契约
 * - isValidToolOutput() — 验证工具执行输出格式
 * - resolvePermissionAndFilterCalls() — 解析权限输出并合并 Hook/Permission 决策
 *
 * @module engine/skill-pipeline
 */

import type { ToolUseContent } from '../types/message.js'
import type { SkillResult } from '../types/context.js'
import type { HookDecision, MergedDecision, PermissionDecision } from '../hooks/types.js'
import type { SkillHooksIntegration } from '../integration/skill-hooks.js'
import type { ConfirmManager } from './confirm-manager.js'
import { createLogger } from '../utils/logger.js'
import { DEFAULT_CONFIRM_TIMEOUT } from '../config/llm.js'

const logger = createLogger('SkillPipeline')

/** Permission Skill 输出结构 */
export interface PermissionSkillOutput {
  allowed: string[]
  confirmRequired: string[]
  denied: string[]
}

/** Compression / Postprocess Skill 输出结构 */
export interface MessagesSkillOutput {
  messages?: import('../types/message.js').Message[]
}

/** 脚本 Skill 的强制执行输出 */
export interface EnforcementOutput {
  /** 决策：allow / deny / confirm / modify */
  decision: 'allow' | 'deny' | 'confirm' | 'modify'
  /** 决策原因 */
  reason: string
  /** 修改后的数据（decision='modify' 时） */
  modifiedData?: unknown
  /** 被阻止的操作列表（decision='deny' 时） */
  blockedItems?: string[]
}

/**
 * 类型守卫：判断 Skill 输出是否为 PermissionSkillOutput
 */
export function isPermissionOutput(output: PermissionSkillOutput | MessagesSkillOutput): output is PermissionSkillOutput {
  return 'allowed' in output && 'confirmRequired' in output && 'denied' in output
}

/**
 * 类型守卫：判断 Skill 输出是否为 EnforcementOutput
 *
 * P0 #9 修复：增加 decision 值校验，只接受合法的 'allow' | 'deny' | 'confirm' | 'modify'。
 * 防止攻击者构造包含非法 decision 值的对象绕过类型守卫。
 *
 * 脚本 Skill 的输出包含 decision 字段且值为合法枚举时，视为 EnforcementOutput。
 * EnforcementOutput 的格式由脚本自身保证，不做额外校验转换。
 */
const VALID_ENFORCEMENT_DECISIONS = new Set(['allow', 'deny', 'confirm', 'modify'])

export function isEnforcementOutput(output: unknown): output is EnforcementOutput {
  if (typeof output !== 'object' || output === null) return false
  if (!('decision' in output)) return false
  // P0 #9 修复：校验 decision 值是否为合法枚举
  const decision = (output as Record<string, unknown>).decision
  return typeof decision === 'string' && VALID_ENFORCEMENT_DECISIONS.has(decision)
}

/** 工具执行结果项结构 */
export interface ToolResultItem {
  toolUseId: string
  toolName: string
  success: boolean
  result: string
  isError: boolean
}

/** 工具管道输出结果项结构（兼容 ToolRuntimePipelineSkill） */
export interface ToolPipelineResultItem {
  toolUseId: string
  toolName: string
  success: boolean
  result: string
  isError: boolean
  errorCategory?: string
  pipelineDuration?: number
}

/**
 * 类型守卫：验证工具执行输出是否包含有效的 results 数组
 *
 * 支持两种格式：
 * 1. ToolExecutionSkill 输出格式：{ results: ToolResultItem[] }
 * 2. ToolRuntimePipelineSkill 输出格式：{ results: ToolPipelineResultItem[], totalDuration: number, pipelineSteps: string[] }
 *
 * 安全地从 SkillResult.output 中提取工具执行结果列表。
 */
export function isValidToolOutput(output: unknown): output is { results: (ToolResultItem | ToolPipelineResultItem)[] } {
  if (typeof output !== 'object' || output === null) return false
  if (!('results' in output)) return false
  const results = (output as Record<string, unknown>).results
  if (!Array.isArray(results)) return false
  if (results.length === 0) return true
  const firstItem = results[0]
  if (typeof firstItem !== 'object' || firstItem === null) return false
  return 'toolUseId' in firstItem && 'toolName' in firstItem && 'result' in firstItem && 'isError' in firstItem
}

/**
 * 运行时校验 Skill 输出契约
 *
 * 对 Permission/Compression/Postprocess Skill 的输出做运行时校验，
 * 校验失败时使用默认值而非崩溃。
 *
 * @param skillId - Skill ID，用于判断输出类型
 * @param output - Skill 执行结果中的 output 字段
 * @returns 校验后的安全输出（类型断言安全）
 */
export function validateSkillOutput(skillId: string, output: unknown): PermissionSkillOutput | MessagesSkillOutput {
  if (output == null || typeof output !== 'object') {
    logger.warn(`Skill "${skillId}" 输出校验失败：output 为空或非对象，使用默认值`)
    // P1-10: 权限降级默认值修复
    // Permission Skill 降级时，所有工具需要确认（confirmRequired: ["*"]），
    // 而非"既不允许也不拒绝"的空列表。
    // 安全原则：宁可多确认，不可漏放。
    return skillId === 'permission' || skillId === 'blast-radius-permission'
      ? { allowed: [], confirmRequired: ['*'], denied: [] }
      : {}
  }

  // 安全：前面已校验 output 是非空对象
  const obj = output as Record<string, unknown>

  // EnforcementOutput 处理：脚本 Skill 输出包含 decision 字段时直接透传
  if (isEnforcementOutput(output)) {
    return obj as unknown as PermissionSkillOutput | MessagesSkillOutput
  }

  // Permission Skill 校验
  if (skillId === 'permission') {
    const allowed = Array.isArray(obj.allowed) ? obj.allowed.filter((v): v is string => typeof v === 'string') : []
    const confirmRequired = Array.isArray(obj.confirmRequired) ? obj.confirmRequired.filter((v): v is string => typeof v === 'string') : []
    const denied = Array.isArray(obj.denied) ? obj.denied.filter((v): v is string => typeof v === 'string') : []

    if (!Array.isArray(obj.allowed) || !Array.isArray(obj.confirmRequired) || !Array.isArray(obj.denied)) {
      logger.warn(`Permission Skill 输出校验失败：缺少 allowed/confirmRequired/denied 数组，使用默认值`)
      // P1-10: 校验失败时使用安全默认值 — 所有工具需要确认
      return { allowed, confirmRequired: confirmRequired.length > 0 ? confirmRequired : ['*'], denied }
    }

    return { allowed, confirmRequired, denied }
  }

  // Compression / Postprocess / ContextHygiene Skill 校验
  if (skillId === 'compression' || skillId === 'message-postprocess' || skillId === 'context-hygiene-system') {
    const messages = Array.isArray(obj.messages) ? obj.messages : undefined

    if (obj.messages != null && !Array.isArray(obj.messages)) {
      logger.warn(`Skill "${skillId}" 输出校验失败：messages 不是数组，忽略该字段`)
    }

    return messages ? { messages } : {}
  }

  // BehaviorInstitution Skill 校验
  if (skillId === 'behavior-institutionalization') {
    const hardRulesText = typeof obj.hardRulesText === 'string' ? obj.hardRulesText : ''
    const styleRulesText = typeof obj.styleRulesText === 'string' ? obj.styleRulesText : ''

    if (obj.hardRulesText != null && typeof obj.hardRulesText !== 'string') {
      logger.warn(`Skill "${skillId}" 输出校验失败：hardRulesText 不是字符串，使用默认值`)
    }

    // BehaviorInstitution 输出包含 hardRulesText/styleRulesText，
    // 与 MessagesSkillOutput 接口不完全匹配，但下游代码通过类型守卫安全访问
    return { hardRulesText, styleRulesText } as MessagesSkillOutput
  }

  // BlastRadiusPermission Skill 校验（降级到 Permission 校验）
  if (skillId === 'blast-radius-permission') {
    const allowed = Array.isArray(obj.allowed) ? obj.allowed.filter((v): v is string => typeof v === 'string') : []
    const confirmRequired = Array.isArray(obj.confirmRequired) ? obj.confirmRequired.filter((v): v is string => typeof v === 'string') : []
    const denied = Array.isArray(obj.denied) ? obj.denied.filter((v): v is string => typeof v === 'string') : []

    // P1-10: 如果 confirmRequired 为空且 allowed 也为空，默认所有工具需要确认
    if (confirmRequired.length === 0 && allowed.length === 0) {
      return { allowed, confirmRequired: ['*'], denied }
    }

    return { allowed, confirmRequired, denied }
  }

  // 其他 Skill 不做校验，原样返回
  // 安全：obj 已通过前面的 null/类型检查，且下游代码通过属性访问守卫处理
  return obj as MessagesSkillOutput
}

/**
 * resolvePermissionAndFilterCalls 的依赖参数
 *
 * 将 AgentLoop 中所需的依赖通过此接口传入，
 * 避免提取的函数直接访问 AgentLoop 的 this。
 */
export interface PermissionResolverDeps {
  /** Hooks 集成（可选） */
  hooksIntegration: SkillHooksIntegration | null
  /** settings.json deny 规则集合 */
  settingsDenySet: Set<string>
  /** 确认管理器（可选） */
  confirmManager: ConfirmManager | null
  /** 会话 ID */
  sessionId: string
  /** 当前权限模式（可选，用于 bypassPermissions 模式跳过交互式确认） */
  permissionMode?: 'strict' | 'default' | 'auto' | 'plan' | 'dontAsk' | 'bypassPermissions' | 'acceptEdits'
}

/**
 * 解析权限输出并合并 Hook 决策与 Permission 决策
 *
 * 公共逻辑：validateSkillOutput → isPermissionOutput → filterAllowedByMergedDecision →
 *           交互式确认 → 过滤 allowedCalls。
 * V1/V3 管道共享此逻辑。
 *
 * @param deps - 依赖参数
 * @param permSkillId - 权限 Skill ID（用于 validateSkillOutput）
 * @param permissionResult - 权限 Skill 执行结果
 * @param toolCalls - 工具调用列表
 * @param hookDecision - Hook 合并决策
 * @returns 过滤后的允许执行的工具调用列表
 */
export async function resolvePermissionAndFilterCalls(
  deps: PermissionResolverDeps,
  permSkillId: string,
  permissionResult: SkillResult,
  toolCalls: ToolUseContent[],
  hookDecision: HookDecision,
): Promise<ToolUseContent[]> {


  logger.debug(`[resolvePermission] ENTER: skillId=${permSkillId}, calls=${toolCalls.length}`)

  // P0-2 修复：bypassPermissions 模式跳过交互式确认，但仍尊重 settings.json deny 规则
  // 原实现直接返回所有工具调用，跳过了 settingsDenySet 检查，
  // 导致即使用户在 settings.json 中明确拒绝的工具也能被执行
  if (deps.permissionMode === 'bypassPermissions') {
    const filtered = toolCalls.filter(call => !deps.settingsDenySet.has(call.name))
    if (filtered.length < toolCalls.length) {
      logger.warn(
        `bypassPermissions 模式：${toolCalls.length - filtered.length} 个工具被 settings.json deny 规则阻止`,
      )
    }
    return filtered
  }

  // P0 修复：权限系统全面修复
  // 核心问题：MarkdownStrategySkill 返回 confirmRequired:['*']（通配符），
  // 但 getConfirmRequiredIds 用 includes(call.id) 匹配不到 '*'，
  // 导致所有工具被静默拒绝。
  // 修复策略：
  // 1. 无输出时默认允许所有
  // 2. 支持 '*' 通配符
  // 3. 无 confirmManager 时自动允许 confirmRequired 的工具

  if (!permissionResult.output) {
    logger.warn('权限Skill未返回输出，开发模式下默认允许所有工具调用')
    return toolCalls
  }

  const rawPermOutput = validateSkillOutput(permSkillId, permissionResult.output)
  const isPermOutput = isPermissionOutput(rawPermOutput)

  // 当权限输出不是标准格式时，默认允许所有工具
  if (!isPermOutput) {
    logger.info(`权限Skill输出不是标准PermissionSkillOutput格式，开发模式下默认允许所有工具调用`)
    return toolCalls
  }

  const permOutput = rawPermOutput

  // P1-1 修复：通配符 '*' 安全处理
  // allowed 中的 '*' 是危险的 — 它意味着"允许所有工具"，绕过所有权限检查。
  // 安全不变式：allowed 中的 '*' 必须降级为 confirmRequired（需要确认），
  // 只有具体的工具调用 ID 才能被直接允许。
  // confirmRequired 和 denied 中的 '*' 保持原有语义（所有工具需确认/拒绝）。
  const expandWildcard = (ids: string[], fallbackIds: string[], category: 'allowed' | 'confirmRequired' | 'denied'): string[] => {
    if (!ids.includes('*')) return ids

    // P1-1 修复：allowed 中的 '*' 降级为 confirmRequired
    if (category === 'allowed') {
      logger.warn(
        `P1-1 安全告警：PermissionSkill 返回 allowed: ['*']（通配符允许），` +
        `已降级为 confirmRequired（需要确认）。` +
        `只有具体的工具调用 ID 才能被直接允许。`
      )
      // 不展开为所有 ID，返回空数组 — 这些工具将走 confirmRequired 路径
      return []
    }

    // confirmRequired 和 denied 中的 '*' 正常展开
    return fallbackIds
  }

  const expandedAllowed = expandWildcard(permOutput.allowed, toolCalls.map(tc => tc.id), 'allowed')
  // P1-1 修复：allowed 中的 '*' 被降级后，这些工具需要加入 confirmRequired
  const wildcardDowngradeIds = permOutput.allowed.includes('*')
    ? toolCalls.map(tc => tc.id).filter(id => !expandedAllowed.includes(id) && !permOutput.denied.includes(id) && !permOutput.denied.includes('*'))
    : []
  const expandedConfirmRequired = [
    ...expandWildcard(permOutput.confirmRequired, toolCalls.map(tc => tc.id), 'confirmRequired'),
    ...wildcardDowngradeIds,
  ]
  const expandedDenied = expandWildcard(permOutput.denied, toolCalls.map(tc => tc.id), 'denied')

  // 从 denied 中移除已在 allowed 中的ID
  const effectiveDenied = expandedDenied.filter(id => !expandedAllowed.includes(id))

  // 没有 confirmManager 时，将 confirmRequired 视为 allowed（开发模式）
  const effectiveAllowed = deps.confirmManager
    ? expandedAllowed
    : [...expandedAllowed, ...expandedConfirmRequired.filter(id => !effectiveDenied.includes(id))]

  if (!deps.confirmManager && expandedConfirmRequired.length > 0) {
    logger.info(`无确认管理器，${expandedConfirmRequired.length}个工具调用从confirm自动升级为allow（开发模式）`)
  }

  // 合并 Hook 决策（如果有）
  let finalAllowedIds: string[]
  if (deps.hooksIntegration && hookDecision.action !== 'none') {
    // Hook 集成路径：使用合并决策
    const expandedPermOutput = {
      allowed: effectiveAllowed,
      confirmRequired: deps.confirmManager ? expandedConfirmRequired : [],
      denied: effectiveDenied,
    }
    finalAllowedIds = filterAllowedByMergedDecision(deps, toolCalls, expandedPermOutput, hookDecision)

    // 无 confirmManager 时，将 Hook 合并后的 confirm 也视为 allowed
    if (!deps.confirmManager) {
      const hookConfirmIds = getConfirmRequiredIds(deps, toolCalls, expandedPermOutput, hookDecision)
      finalAllowedIds = [...new Set([...finalAllowedIds, ...hookConfirmIds])]
    }
  } else {
    finalAllowedIds = effectiveAllowed
  }

  // 如果有 confirmManager，处理交互式确认
  if (deps.confirmManager) {
    const confirmIds = getConfirmRequiredIds(deps, toolCalls, permOutput, hookDecision)
    if (confirmIds.length > 0) {
      const confirmedIds = await processInteractiveConfirm(deps, toolCalls, confirmIds)
      finalAllowedIds = [...finalAllowedIds, ...confirmedIds]
    }
  }

  return toolCalls.filter(call => finalAllowedIds.includes(call.id))
}

/**
 * 合并 Hook 决策与 Permission 决策，过滤允许的工具调用 ID
 *
 * 实现安全不变式：
 * 1. settings.json deny — 最高优先级，不可绕过
 * 2. Permission deny — 优先于 Hook allow
 * 3. Hook deny — 优先于 Permission allow
 * 4. Hook allow + Permission allow → 最终 allow
 * 5. 任一方 confirm/modify → 最终 confirm
 * 6. 默认拒绝
 *
 * @param deps - 依赖参数
 * @param toolCalls - 工具调用列表
 * @param permOutput - Permission Skill 输出
 * @param hookDecision - Hook 执行决策
 * @returns 允许执行的工具调用 ID 列表
 */
export function filterAllowedByMergedDecision(
  deps: PermissionResolverDeps,
  toolCalls: ToolUseContent[],
  permOutput: { allowed: string[]; confirmRequired: string[]; denied: string[] },
  hookDecision: HookDecision,
): string[] {
  const allowedIds: string[] = []

  for (const call of toolCalls) {
    // 确定 Permission 决策
    // P1-1 修复：allowed 中的 '*' 降级为 confirm，不直接允许
    let permDecision: PermissionDecision = 'deny'
    if (permOutput.allowed.includes('*')) {
      // P1-1 修复：allowed 通配符降级为 confirm
      permDecision = 'confirm'
    } else if (permOutput.allowed.includes(call.id)) {
      permDecision = 'allow'
    } else if (permOutput.confirmRequired.includes(call.id) || permOutput.confirmRequired.includes('*')) {
      permDecision = 'confirm'
    } else if (permOutput.denied.includes(call.id) || permOutput.denied.includes('*')) {
      permDecision = 'deny'
    }

    // 使用 SkillHooksIntegration 的安全不变式合并决策
    let mergedDecision: MergedDecision
    if (deps.hooksIntegration) {
      mergedDecision = deps.hooksIntegration.mergeDecisions(
        hookDecision,
        permDecision,
        deps.settingsDenySet,
        call.name,
      )
    } else {
      // 无 Hooks 集成时，仅使用 Permission 决策和 settingsDeny
      if (deps.settingsDenySet.has(call.name)) {
        mergedDecision = 'deny'
      } else {
        mergedDecision = permDecision === 'allow' ? 'allow' : permDecision === 'confirm' ? 'confirm' : 'deny'
      }
    }

    // 只有 allow 决策才加入允许列表
    if (mergedDecision === 'allow') {
      allowedIds.push(call.id)
    }
  }

  return allowedIds
}

/**
 * 获取需要交互式确认的工具调用 ID 列表
 *
 * 遍历工具调用，找出合并决策为 confirm 的调用。
 * 这些调用需要通过 ConfirmManager 请求用户确认。
 *
 * @param deps - 依赖参数
 * @param toolCalls - 工具调用列表
 * @param permOutput - Permission Skill 输出
 * @param hookDecision - Hook 执行决策
 * @returns 需要确认的工具调用 ID 列表
 */
export function getConfirmRequiredIds(
  deps: PermissionResolverDeps,
  toolCalls: ToolUseContent[],
  permOutput: { allowed: string[]; confirmRequired: string[]; denied: string[] },
  hookDecision: HookDecision,
): string[] {
  const confirmIds: string[] = []

  for (const call of toolCalls) {
    // 确定 Permission 决策
    // P1-1 修复：allowed 中的 '*' 降级为 confirm，不直接允许
    let permDecision: PermissionDecision = 'deny'
    if (permOutput.allowed.includes('*')) {
      // P1-1 修复：allowed 通配符降级为 confirm
      permDecision = 'confirm'
    } else if (permOutput.allowed.includes(call.id)) {
      permDecision = 'allow'
    } else if (permOutput.confirmRequired.includes(call.id) || permOutput.confirmRequired.includes('*')) {
      permDecision = 'confirm'
    } else if (permOutput.denied.includes(call.id) || permOutput.denied.includes('*')) {
      permDecision = 'deny'
    }

    // 计算合并决策
    let mergedDecision: MergedDecision
    if (deps.hooksIntegration) {
      mergedDecision = deps.hooksIntegration.mergeDecisions(
        hookDecision,
        permDecision,
        deps.settingsDenySet,
        call.name,
      )
    } else {
      if (deps.settingsDenySet.has(call.name)) {
        mergedDecision = 'deny'
      } else {
        mergedDecision = permDecision === 'allow' ? 'allow' : permDecision === 'confirm' ? 'confirm' : 'deny'
      }
    }

    // 收集 confirm 决策的调用
    if (mergedDecision === 'confirm') {
      confirmIds.push(call.id)
    }
  }

  return confirmIds
}

/**
 * 处理交互式确认
 *
 * 对需要确认的工具调用，通过 ConfirmManager 逐一请求用户确认。
 * 用户确认 allow 的调用 ID 被收集返回，用于加入 allowedIds。
 *
 * @param deps - 依赖参数
 * @param toolCalls - 工具调用列表
 * @param confirmIds - 需要确认的工具调用 ID 列表
 * @returns 用户确认允许的工具调用 ID 列表
 */
export async function processInteractiveConfirm(
  deps: PermissionResolverDeps,
  toolCalls: ToolUseContent[],
  confirmIds: string[],
): Promise<string[]> {
  const confirmedIds: string[] = []

  for (const call of toolCalls) {
    if (!confirmIds.includes(call.id)) continue

    try {
      const decision = await deps.confirmManager!.requestConfirm({
        sessionId: deps.sessionId,
        toolName: call.name,
        toolInput: call.input,
        reason: `工具「${call.name}」需要用户确认才能执行`,
        timeout: DEFAULT_CONFIRM_TIMEOUT,
      })

      if (decision === 'allow') {
        confirmedIds.push(call.id)
      }
    } catch (error) {
      // 确认请求失败不阻塞 Agent Loop，视为 deny
      logger.warn(
        `交互式确认失败 (toolName=${call.name}):`,
        error instanceof Error ? error.message : String(error),
      )
    }
  }

  return confirmedIds
}