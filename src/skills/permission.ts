/**
 * Permission Skill — 权限控制策略
 *
 * 管理工具调用的权限控制，
 * 决定哪些操作需要用户确认，哪些可以自动执行。
 *
 * 检查顺序：deny list → auto-allow → confirm-required → deny
 *
 * @module skills/permission
 */

import type { StrategySkill, SkillId } from '../types/skill'
import type { SkillContext, SkillResult } from '../types/context'
import type { ToolUseContent } from '../types/message'
import { SECURITY_PARAM_KEYS } from '../types/context'
import { createLogger } from '../utils/logger'

const logger = createLogger('Permission')

// ─── 双权限系统统一仲裁类型 ──────────────────────────────────

/**
 * 权限仲裁输入 — 单个工具调用的多系统决策
 *
 * P1-1 修复：当 PermissionSkill 和 BlastRadiusPermissionSkill 同时存在时，
 * 需要统一仲裁两者的决策结果，避免冲突。
 */
export interface PermissionArbitrationInput {
  /** 工具调用 ID */
  toolUseId: string
  /** 工具名称 */
  toolName: string
  /** PermissionSkill 的决策（可能未提供） */
  permissionDecision?: PermissionDecision
  /** PermissionSkill 的决策原因 */
  permissionReason?: string
  /** BlastRadiusPermissionSkill 的决策（可能未提供） */
  blastRadiusDecision?: PermissionDecision
  /** BlastRadiusPermissionSkill 的决策原因 */
  blastRadiusReason?: string
}

/**
 * 权限仲裁结果
 */
export interface PermissionArbitrationResult {
  /** 工具调用 ID */
  toolUseId: string
  /** 工具名称 */
  toolName: string
  /** 仲裁后的最终决策 */
  decision: PermissionDecision
  /** 仲裁原因 */
  reason: string
  /** 仲裁来源 */
  arbitratedBy: 'permission-only' | 'blast-radius-only' | 'arbitration'
}

/** 权限决策结果 */
type PermissionDecision = 'allow' | 'confirm' | 'deny'

/** 单个工具调用的权限检查结果 */
interface PermissionCheckResult {
  /** 工具调用 ID */
  toolUseId: string
  /** 工具名称 */
  toolName: string
  /** 权限决策 */
  decision: PermissionDecision
  /** 决策原因 */
  reason: string
  /** 是否来自记忆（用户之前的选择） */
  fromMemory: boolean
}

/** 权限检查输出 */
interface PermissionOutput {
  /** 各工具调用的权限检查结果 */
  results: PermissionCheckResult[]
  /** 允许的工具调用 ID */
  allowed: string[]
  /** 需要确认的工具调用 ID */
  confirmRequired: string[]
  /** 拒绝的工具调用 ID */
  denied: string[]
  /** 是否全部通过 */
  allPassed: boolean
}

/** 记忆条目 */
interface MemoryEntry {
  /** 工具名称 */
  toolName: string
  /** 用户决策 */
  decision: PermissionDecision
  /** 记忆时间 */
  timestamp: number
}

/**
 * Permission Skill 实现
 *
 * 按照优先级顺序检查权限：
 * 1. deny list — 直接拒绝
 * 2. auto-allow — 自动允许
 * 3. confirm-required — 需要用户确认
 * 4. 默认拒绝 — 不在上述列表中的操作
 */
export class PermissionSkill implements StrategySkill {
  /** Skill ID 常量，确保输出和注册使用相同值 */
  static readonly SKILL_ID: SkillId = 'permission'

  id: SkillId = PermissionSkill.SKILL_ID
  version = 1
  description = '管理工具调用的权限控制，决定哪些操作需要用户确认。'
  subResources = [
    'strategies/allow-rules.md',
    'strategies/confirm-rules.md',
    'strategies/deny-rules.md',
    'strategies/memory.md',
  ]

  /**
   * 拒绝列表 — 这些操作直接拒绝
   *
   * P1-2 修复：使用 null 标记"未设置"状态，区分"未设置 denyList"和"空数组"。
   * 当 securityParams.denyList 为空数组 [] 时，视为显式清空拒绝列表。
   * 当 securityParams.denyList 未提供时，保留内置默认值。
   */
  private denyList: Set<string> = new Set([
    'rm_rf_root',
    'format_disk',
    'modify_system',
    'shutdown',
  ])

  /** P1-2 修复：标记 denyList 是否被显式设置过（区分未设置和空数组），用于日志和调试 */
  private _denyListExplicitlySet = false

  /** P1-2 修复：获取 denyList 是否被显式设置（用于外部查询和调试） */
  get isDenyListExplicitlySet(): boolean {
    return this._denyListExplicitlySet
  }

  /** 自动允许列表 — 只读工具，自动执行 */
  private allowList: Set<string> = new Set([
    // 新版工具执行器（小写名称）
    'read', 'glob', 'grep',
    // 旧版兼容名称
    'Read', 'read_file',
    'Grep', 'search_files',
    'Glob', 'list_directory',
    'head', 'cat',
    'get_tool_info',
    'list_tools',
  ])

  /** 需要确认列表 — 写操作和破坏性操作，需要用户确认 */
  private confirmList: Set<string> = new Set([
    // 新版工具执行器（小写名称）
    'write', 'edit', 'bash',
    // 旧版兼容名称
    'Write', 'write_file',
    'Edit', 'edit_file',
    'Bash', 'execute_command',
    'delete_file', 'rm',
    'network_request', 'curl', 'fetch',
    'mkdir',
  ])

  /** 用户决策记忆 */
  private memory: Map<string, MemoryEntry> = new Map()

  /** 是否记住用户的权限决策 */
  private rememberDecisions = true
  /** 记忆持续时间（毫秒） */
  private memoryDuration = 3600000
  /** 最大记忆条目数 */
  private maxMemoryEntries = 100

  /** 危险命令模式列表 — 即使工具在白名单中，包含这些模式的命令也直接拒绝 */
  private static readonly DANGEROUS_COMMAND_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
    [/rm\s+-rf\s+\//, '递归强制删除根目录'],
    [/rm\s+-r\s+\//, '递归删除根目录'],
    [/rm\s+-rf\s+~/, '递归强制删除用户主目录'],
    [/del\s+\/s\s+\/q/, 'Windows 递归静默删除'],
    [/format\s+[a-zA-Z]:/, '格式化磁盘'],
    [/mkfs/, '创建文件系统（格式化）'],
    [/dd\s+if=/, 'dd 磁盘写入'],
    [/\:\s*\{\s*\:\s*\|\s*\:\s*&\s*\}\s*\;/, 'Fork 炸弹'],
    [/>\s*\/dev\/sd/, '直接写入磁盘设备'],
    [/chmod\s+-R\s+777\s+\//, '递归修改根目录权限为 777'],
    [/chown\s+-R\s+.*\s+\//, '递归修改根目录所有者'],
    [/shutdown/, '关机命令'],
    [/reboot/, '重启命令'],
    [/systemctl\s+(stop|disable)\s+(ssh|firewall|iptables)/, '停止关键系统服务'],
    [/pip\s+install\s+--user/, 'pip 用户级安装可能覆盖系统包'],
    [/curl\s+.*\|\s*sh/, '管道执行远程脚本'],
    [/wget\s+.*\|\s*sh/, '管道执行远程脚本'],
  ]

  /** 需要检查命令内容的工具名称（Bash 类命令执行工具） */
  private static readonly COMMAND_EXECUTION_TOOLS: ReadonlySet<string> = new Set([
    'bash', 'Bash', 'execute_command', 'shell', 'exec', 'run',
  ])

  execute(context: SkillContext): SkillResult {
    const startTime = Date.now()

    // 从上下文参数中读取可覆盖的配置
    this.loadParams(context)

    // 从上下文参数中获取工具调用列表
    const toolCalls = context.params.toolCalls as ToolUseContent[] | undefined
    if (!toolCalls || !Array.isArray(toolCalls) || toolCalls.length === 0) {
      return {
        skillId: PermissionSkill.SKILL_ID,
        success: true,
        output: {
          results: [],
          allowed: [],
          confirmRequired: [],
          denied: [],
          allPassed: true,
        } satisfies PermissionOutput,
        duration: Date.now() - startTime,
      }
    }

    // 逐个检查权限
    const results: PermissionCheckResult[] = toolCalls.map(call =>
      this.checkPermission(call),
    )

    // 分类结果
    const allowed = results
      .filter(r => r.decision === 'allow')
      .map(r => r.toolUseId)
    const confirmRequired = results
      .filter(r => r.decision === 'confirm')
      .map(r => r.toolUseId)
    const denied = results
      .filter(r => r.decision === 'deny')
      .map(r => r.toolUseId)

    const output: PermissionOutput = {
      results,
      allowed,
      confirmRequired,
      denied,
      allPassed: denied.length === 0,
    }

    return {
      skillId: PermissionSkill.SKILL_ID,
      success: output.allPassed,
      output,
      duration: Date.now() - startTime,
    }
  }

  /**
   * 从上下文参数中加载可覆盖的配置
   *
   * 安全敏感参数（allowList/denyList/confirmList/mode/bypassPermissions/autoApproveAll）
   * 只从 context.securityParams（系统框架注入）读取，忽略 context.params 中的同名参数。
   * 如果在 context.params 中发现安全敏感参数，输出警告日志但不使用。
   */
  private loadParams(context: SkillContext): void {
    const params = context.params
    const securityParams = context.securityParams ?? {}

    // 检测 params 中是否包含安全敏感参数，输出警告
    for (const key of SECURITY_PARAM_KEYS) {
      if (key in params) {
        logger.warn(
          `安全警告：context.params 中包含安全敏感参数 "${key}"，已被忽略。` +
          `该参数只能通过 context.securityParams（系统框架注入）设置。`
        )
      }
    }

    // 业务参数（非安全敏感）
    if (typeof params.rememberDecisions === 'boolean') {
      this.rememberDecisions = params.rememberDecisions
    }
    if (typeof params.memoryDuration === 'number') {
      this.memoryDuration = params.memoryDuration
    }
    if (typeof params.maxMemoryEntries === 'number') {
      this.maxMemoryEntries = params.maxMemoryEntries
    }

    // 安全敏感参数：只从 securityParams 读取
    // P1-2 修复：区分"未设置"和"空数组"——空数组视为显式清空拒绝列表
    if (Array.isArray(securityParams.denyList)) {
      this._denyListExplicitlySet = true
      if (securityParams.denyList.length === 0) {
        // 空数组 = 显式清空拒绝列表
        this.denyList.clear()
      } else {
        // 非空数组 = 追加到拒绝列表
        for (const item of securityParams.denyList) {
          if (typeof item === 'string') this.denyList.add(item)
        }
      }
    }
    if (Array.isArray(securityParams.allowList)) {
      for (const item of securityParams.allowList) {
        if (typeof item === 'string') this.allowList.add(item)
      }
    }
    if (Array.isArray(securityParams.confirmList)) {
      for (const item of securityParams.confirmList) {
        if (typeof item === 'string') this.confirmList.add(item)
      }
    }

    // 加载记忆（非安全敏感，仍从 params 读取）
    if (Array.isArray(params.memoryEntries)) {
      for (const entry of params.memoryEntries as MemoryEntry[]) {
        this.memory.set(entry.toolName, entry)
      }
    }
  }

  /**
   * 检查单个工具调用的权限
   *
   * 检查顺序：deny list → 危险命令模式检查 → auto-allow → confirm-required → deny
   *
   * 重要：危险命令模式检查必须在 auto-allow 之前，
   * 否则 `echo 'rm -rf /'` 等命令会绕过安全检查。
   */
  private checkPermission(call: ToolUseContent): PermissionCheckResult {
    const toolName = call.name

    // 1. 检查记忆（用户之前的选择）
    if (this.rememberDecisions) {
      const memoryEntry = this.memory.get(toolName)
      if (memoryEntry && this.isMemoryValid(memoryEntry)) {
        return {
          toolUseId: call.id,
          toolName,
          decision: memoryEntry.decision,
          reason: `来自记忆：用户之前对 ${toolName} 选择了 ${memoryEntry.decision}`,
          fromMemory: true,
        }
      }
    }

    // 2. 检查 deny list — 直接拒绝
    if (this.denyList.has(toolName)) {
      return {
        toolUseId: call.id,
        toolName,
        decision: 'deny',
        reason: `工具 ${toolName} 在拒绝列表中，禁止执行`,
        fromMemory: false,
      }
    }

    // 3. 危险命令模式检查 — 必须在 auto-allow 之前
    // 即使工具在白名单中（如 echo），如果命令内容包含危险模式也直接拒绝
    const dangerousCheck = this.checkDangerousCommandPattern(call)
    if (dangerousCheck) {
      return dangerousCheck
    }

    // 4. 检查 auto-allow — 自动允许
    if (this.allowList.has(toolName)) {
      return {
        toolUseId: call.id,
        toolName,
        decision: 'allow',
        reason: `工具 ${toolName} 在自动允许列表中`,
        fromMemory: false,
      }
    }

    // 5. 检查 confirm-required — 需要确认
    if (this.confirmList.has(toolName)) {
      return {
        toolUseId: call.id,
        toolName,
        decision: 'confirm',
        reason: `工具 ${toolName} 需要用户确认`,
        fromMemory: false,
      }
    }

    // 6. 默认拒绝 — 不在上述列表中的操作
    return {
      toolUseId: call.id,
      toolName,
      decision: 'deny',
      reason: `工具 ${toolName} 不在任何权限列表中，默认拒绝`,
      fromMemory: false,
    }
  }

  /**
   * 检查工具调用是否包含危险命令模式
   *
   * 对 Bash 类命令执行工具的命令参数进行深度检查，
   * 防止通过白名单工具（如 echo）执行危险命令。
   *
   * @returns 如果包含危险模式则返回拒绝结果，否则返回 null
   */
  private checkDangerousCommandPattern(call: ToolUseContent): PermissionCheckResult | null {
    // 只对命令执行类工具检查
    if (!PermissionSkill.COMMAND_EXECUTION_TOOLS.has(call.name)) {
      return null
    }

    // 从工具调用参数中提取命令字符串
    const input = call.input as Record<string, unknown> | undefined
    const command = typeof input?.command === 'string' ? input.command
      : typeof input?.cmd === 'string' ? input.cmd
        : typeof input?.script === 'string' ? input.script
          : ''

    if (!command) return null

    // 检查危险模式
    for (const [pattern, description] of PermissionSkill.DANGEROUS_COMMAND_PATTERNS) {
      // P1-6 修复：带 g 标志的正则在 test() 后不重置 lastIndex，
      // 导致第二次调用返回错误结果。每次 test() 前手动重置。
      pattern.lastIndex = 0
      if (pattern.test(command)) {
        return {
          toolUseId: call.id,
          toolName: call.name,
          decision: 'deny',
          reason: `命令包含危险模式「${description}」，禁止执行`,
          fromMemory: false,
        }
      }
    }

    return null
  }

  /**
   * 检查记忆是否仍然有效
   */
  private isMemoryValid(entry: MemoryEntry): boolean {
    const now = Date.now()
    return (now - entry.timestamp) < this.memoryDuration
  }

  /**
   * 记录用户的权限决策
   *
   * 当用户对确认请求做出选择后，调用此方法记录决策。
   */
  recordDecision(toolName: string, decision: PermissionDecision): void {
    if (!this.rememberDecisions) return

    // 如果记忆已满，移除最旧的条目
    if (this.memory.size >= this.maxMemoryEntries) {
      let oldestKey: string | null = null
      let oldestTime = Infinity
      for (const [key, entry] of this.memory) {
        if (entry.timestamp < oldestTime) {
          oldestTime = entry.timestamp
          oldestKey = key
        }
      }
      if (oldestKey) {
        this.memory.delete(oldestKey)
      }
    }

    this.memory.set(toolName, {
      toolName,
      decision,
      timestamp: Date.now(),
    })
  }

  /**
   * 清除过期的记忆
   */
  cleanExpiredMemory(): number {
    const now = Date.now()
    let removed = 0
    for (const [key, entry] of this.memory) {
      if ((now - entry.timestamp) >= this.memoryDuration) {
        this.memory.delete(key)
        removed++
      }
    }
    return removed
  }

  // ─── 双权限系统统一仲裁（P1-1 修复） ──────────────────────

  /**
   * 统一仲裁 PermissionSkill 和 BlastRadiusPermissionSkill 的决策
   *
   * 仲裁规则：
   * 1. deny 优先于 allow — 任一系统拒绝则最终拒绝
   * 2. BlastRadius 结果优先于 Permission 结果 — 更智能的评估优先
   * 3. 仅有一个系统提供决策时，使用该决策
   * 4. 两个系统都未提供决策时，默认 deny（安全优先）
   *
   * @param inputs - 各工具调用的多系统决策输入
   * @returns 仲裁后的决策结果列表
   */
  static arbitratePermissions(
    inputs: PermissionArbitrationInput[],
  ): PermissionArbitrationResult[] {
    return inputs.map(input => {
      const { toolUseId, toolName, permissionDecision, blastRadiusDecision } = input

      // 规则 1：仅有一个系统提供决策
      if (permissionDecision === undefined && blastRadiusDecision !== undefined) {
        return {
          toolUseId,
          toolName,
          decision: blastRadiusDecision,
          reason: input.blastRadiusReason ?? `仅 BlastRadius 提供决策: ${blastRadiusDecision}`,
          arbitratedBy: 'blast-radius-only',
        }
      }
      if (blastRadiusDecision === undefined && permissionDecision !== undefined) {
        return {
          toolUseId,
          toolName,
          decision: permissionDecision,
          reason: input.permissionReason ?? `仅 Permission 提供决策: ${permissionDecision}`,
          arbitratedBy: 'permission-only',
        }
      }

      // 两个系统都未提供决策
      if (permissionDecision === undefined && blastRadiusDecision === undefined) {
        return {
          toolUseId,
          toolName,
          decision: 'deny',
          reason: '两个权限系统均未提供决策，默认拒绝（安全优先）',
          arbitratedBy: 'arbitration',
        }
      }

      // 规则 2：deny 优先于 allow — 任一系统拒绝则最终拒绝
      if (permissionDecision === 'deny' || blastRadiusDecision === 'deny') {
        const denySource = permissionDecision === 'deny' ? 'Permission' : 'BlastRadius'
        const denyReason = permissionDecision === 'deny'
          ? input.permissionReason
          : input.blastRadiusReason
        return {
          toolUseId,
          toolName,
          decision: 'deny',
          reason: `仲裁结果：${denySource} 拒绝 — ${denyReason ?? 'deny 优先于 allow'}`,
          arbitratedBy: 'arbitration',
        }
      }

      // 规则 3：BlastRadius 结果优先于 Permission 结果
      // 两者都不是 deny 时，优先采用 BlastRadius 的决策（更智能）
      if (blastRadiusDecision !== undefined) {
        return {
          toolUseId,
          toolName,
          decision: blastRadiusDecision,
          reason: `仲裁结果：BlastRadius 优先 — ${input.blastRadiusReason ?? blastRadiusDecision}`,
          arbitratedBy: 'arbitration',
        }
      }

      // 回退：使用 Permission 的决策
      return {
        toolUseId,
        toolName,
        decision: permissionDecision!,
        reason: `仲裁结果：Permission 回退 — ${input.permissionReason ?? permissionDecision}`,
        arbitratedBy: 'arbitration',
      }
    })
  }
}
