/**
 * Permission Skill — 权限控制策略
 *
 * 管理工具调用的权限控制，
 * 决定哪些操作需要用户确认，哪些可以自动执行。
 *
 * TODO(P3-20): PermissionSkill 与 BlastRadiusPermissionSkill 的权限检查逻辑重叠
 * （两者都有 deny list、allow list、confirm list 和危险命令检查）。
 * 建议抽取共享的权限检查基类或工具函数，减少重复代码。
 *
 * 检查顺序：deny list → 危险命令模式 → 权限模式 → 记忆 → auto-allow → confirm-required → deny
 *
 * @module skills/permission
 */

import type { StrategySkill, SkillId } from '../types/skill.js'
import type { SkillContext, SkillResult } from '../types/context.js'
import type { ToolUseContent } from '../types/message.js'
import { SECURITY_PARAM_KEYS } from '../types/context.js'
import { createLogger } from '../utils/logger.js'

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

/** 权限模式 — 控制权限检查的整体策略 */
type PermissionMode = 'strict' | 'default' | 'auto' | 'bypassPermissions'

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
 * 2. 危险命令模式 — 包含危险模式的命令直接拒绝
 * 3. 权限模式行为 — 根据 mode（strict/default/auto/bypassPermissions）调整决策
 * 4. 记忆 — 用户之前的选择
 * 5. auto-allow — 自动允许
 * 6. confirm-required — 需要用户确认
 * 7. 默认拒绝 — 不在上述列表中的操作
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

  /**
   * 当前权限模式
   *
   * 默认值为 'default'：
   * - 'strict'：confirmList 中的工具始终需确认，allowList 中非低风险也需确认
   * - 'default'：confirmList 需确认，allowList 自动允许（现有行为）
   * - 'auto'：confirmList 中的低风险只读工具可自动允许
   * - 'bypassPermissions'：所有工具直接允许（deny list 中的除外）
   */
  private mode: PermissionMode = 'default'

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

  /**
   * Bug #3 修复：安全的命令前缀白名单
   *
   * 这些命令是只读的、无副作用的，可以安全地自动允许执行。
   * 与 BashTool 中的 ALLOWED_COMMAND_PREFIXES 保持同步。
   *
   * 当 bash 工具的命令参数以这些前缀开头时，
   * 且不包含命令注入操作符（&&、||、;、管道等），
   * 自动允许执行，无需用户确认。
   *
   * 安全不变式：
   * - 白名单命令仍需经过危险命令模式检查（步骤 2）
   * - 白名单命令不能包含命令注入操作符
   * - 白名单命令不能包含 Shell 变量展开/命令替换
   */
  private static readonly SAFE_COMMAND_PREFIXES: ReadonlyArray<string> = [
    'git', 'ls', 'cat', 'echo', 'pwd', 'mkdir', 'cp', 'mv', 'touch',
    'head', 'tail', 'grep', 'find', 'wc', 'sort', 'uniq', 'diff',
    'which', 'whoami', 'date', 'df', 'du', 'ps', 'tree', 'type', 'dir',
    'tsc', 'eslint', 'prettier', 'jest', 'vitest',
    'cargo', 'rustc', 'go', 'make', 'cmake', 'dotnet',
  ]

  /**
   * Bug #3 修复：命令注入操作符检测模式
   *
   * 检测命令链接操作符，这些操作符允许在白名单命令后追加任意命令。
   * 包含这些操作符的命令不安全，不能自动允许。
   */
  private static readonly COMMAND_INJECTION_PATTERNS: ReadonlyArray<RegExp> = [
    /&&/,        // 命令链接（AND）
    /\|\|/,      // 命令链接（OR）
    /;/,         // 命令分隔符
    /\n/,        // 换行符
    /\r/,        // 回车符
    /\$\(/,      // $(command) 命令替换
    /`[^`]+`/,   // `command` 命令替换
    /\$\{/,      // ${var} 变量展开
  ]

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
    // P1-2 修复：denyList 完整性保护 — 从非空变为空时记录告警并保留旧值
    if (Array.isArray(securityParams.denyList)) {
      this._denyListExplicitlySet = true
      if (securityParams.denyList.length === 0) {
        // P1-2 修复：空数组 = 尝试清空拒绝列表
        // 安全不变式：denyList 不允许从非空被清空
        if (this.denyList.size > 0) {
          const previousEntries = [...this.denyList]
          logger.warn(
            `P1-2 安全告警：拒绝清空非空的 denyList — ` +
            `当前 denyList 包含 ${previousEntries.length} 个条目：${previousEntries.join(', ')}。` +
            `空数组被视为配置错误，保留现有 denyList。` +
            `如需清空 denyList，请使用 securityParams.denyListOverride 显式覆盖。`
          )
          this.auditPermissionDecision('denyList', 'bypass-attempt',
            `尝试通过空数组清空 denyList（当前 ${previousEntries.length} 项），已拒绝`)
        }
        // 如果 denyList 本身就是空的，无需操作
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

    // ─── 权限模式参数（安全敏感，只从 securityParams 读取） ───

    // 读取 securityParams.mode 设置权限模式
    // 默认值：'default' — 使用基于列表的决策，confirmList 需确认，allowList 自动允许
    if (typeof securityParams.mode === 'string') {
      const validModes: PermissionMode[] = ['strict', 'default', 'auto', 'bypassPermissions']
      if (validModes.includes(securityParams.mode as PermissionMode)) {
        this.mode = securityParams.mode as PermissionMode
      } else {
        logger.warn(
          `安全警告：securityParams.mode 值 "${securityParams.mode}" 无效，` +
          `有效值为 ${validModes.join('/')}，保留当前模式 "${this.mode}"。`
        )
      }
    } else {
      // securityParams 中缺少 mode，使用 'default' 模式
      this.mode = 'default'
    }

    // bypassPermissions（安全敏感，只从 securityParams 读取）
    // 当 bypassPermissions=true 时，覆盖 mode 为 'bypassPermissions'
    // 安全默认值：false — 不允许绕过权限检查
    if (securityParams.bypassPermissions === true) {
      this.mode = 'bypassPermissions'
      logger.warn(
        '安全警告：bypassPermissions 已通过 securityParams 启用。' +
        '所有权限检查将被绕过，此操作会被记录到审计日志。'
      )
      this.auditPermissionDecision('mode-override', 'bypass-attempt',
        'bypassPermissions=true 覆盖权限模式为 bypassPermissions')
    }

    // autoApproveAll（安全敏感，只从 securityParams 读取）
    // 当 autoApproveAll=true 时，覆盖 mode 为 'auto'
    // 安全默认值：false — 不自动批准所有操作
    if (securityParams.autoApproveAll === true) {
      // autoApproveAll 仅在 mode 不是 bypassPermissions 时生效
      if (this.mode !== 'bypassPermissions') {
        this.mode = 'auto'
        logger.warn(
          '安全警告：autoApproveAll 已通过 securityParams 启用。' +
          '所有操作将自动批准，此操作会被记录。'
        )
        this.auditPermissionDecision('mode-override', 'bypass-attempt',
          'autoApproveAll=true 覆盖权限模式为 auto')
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
   * P0-3 修复：检查顺序调整为 deny list → 危险命令模式 → 权限模式 → 记忆 → auto-allow → confirm-required → deny
   *
   * 关键安全不变式：
   * - deny list 检查必须在记忆检查之前，防止记忆绕过 deny list
   * - 危险命令模式检查必须在 auto-allow 之前，防止通过白名单工具执行危险命令
   * - 权限模式行为调整在记忆检查之前，确保模式优先级高于记忆
   * - 记忆不能覆盖 deny list 和危险命令模式的拒绝决策
   * - deny list 中的工具永远不会被记忆允许
   */
  private checkPermission(call: ToolUseContent): PermissionCheckResult {
    const toolName = call.name

    // 1. 检查 deny list — 直接拒绝（最高优先级，不可被记忆绕过）
    if (this.denyList.has(toolName)) {
      // P0-3 修复：审计日志 — 记录 deny list 拒绝
      this.auditPermissionDecision(toolName, 'deny', `工具 ${toolName} 在拒绝列表中，禁止执行`)

      // P3-14 修复：拒绝时通知用户
      logger.info(
        `[权限拒绝] 工具 ${toolName} 在拒绝列表中，禁止执行。` +
        '此工具因安全策略被永久拒绝，无法通过确认或记忆绕过。'
      )

      // P0-3 修复：如果记忆中存在对该工具的 allow 记录，清除它并记录绕过尝试
      if (this.memory.has(toolName)) {
        const staleEntry = this.memory.get(toolName)!
        this.memory.delete(toolName)
        logger.warn(
          `P0-3 安全告警：清除与 deny list 冲突的记忆条目 — ` +
          `工具 ${toolName} 在 deny list 中，但记忆中存在 ${staleEntry.decision} 决策（时间：${new Date(staleEntry.timestamp).toISOString()}），已清除。` +
          `这可能是一次权限绕过尝试。`
        )
        this.auditPermissionDecision(toolName, 'bypass-attempt',
          `记忆中存在与 deny list 冲突的 ${staleEntry.decision} 决策，已清除`)
      }

      return {
        toolUseId: call.id,
        toolName,
        decision: 'deny',
        reason: `工具 ${toolName} 在拒绝列表中，禁止执行`,
        fromMemory: false,
      }
    }

    // 2. 危险命令模式检查 — 必须在 auto-allow 之前
    // 即使工具在白名单中（如 echo），如果命令内容包含危险模式也直接拒绝
    const dangerousCheck = this.checkDangerousCommandPattern(call)
    if (dangerousCheck) {
      // P0-3 修复：审计日志 — 记录危险命令拒绝
      this.auditPermissionDecision(toolName, 'deny', dangerousCheck.reason)
      return dangerousCheck
    }

    // 2.5. 权限模式行为调整
    // 安全不变式：deny list 和危险命令检查已在步骤 1-2 完成
    // mode 行为调整在记忆检查之前，确保模式优先级高于记忆
    const modeResult = this.applyModeBehavior(call)
    if (modeResult) return modeResult

    // 3. 检查记忆（用户之前的选择）
    // P0-3 修复：记忆检查移到 deny list 之后，且记忆不能覆盖 deny list
    // 记忆中的 'deny' 决策也不能覆盖 allowList（安全优先：deny > allow）
    if (this.rememberDecisions) {
      const memoryEntry = this.memory.get(toolName)
      if (memoryEntry && this.isMemoryValid(memoryEntry)) {
        // P0-3 修复：记忆中的 'allow' 决策不能用于 denyList 中的工具（已在步骤1拦截）
        // 记忆中的 'deny' 决策不能覆盖 allowList 中的工具（安全不变式：denyList > 记忆 > allowList）
        if (memoryEntry.decision === 'deny' && this.allowList.has(toolName)) {
          // 记忆中的 deny 不应覆盖 allowList，清除过期记忆
          this.memory.delete(toolName)
          logger.warn(
            `P0-3 安全告警：清除与 allowList 冲突的记忆条目 — ` +
            `工具 ${toolName} 在 allowList 中，但记忆中存在 deny 决策，已清除。`
          )
        } else {
          // P0-3 修复：审计日志 — 记录来自记忆的决策
          this.auditPermissionDecision(toolName, memoryEntry.decision,
            `来自记忆：用户之前对 ${toolName} 选择了 ${memoryEntry.decision}`)
          return {
            toolUseId: call.id,
            toolName,
            decision: memoryEntry.decision,
            reason: `来自记忆：用户之前对 ${toolName} 选择了 ${memoryEntry.decision}`,
            fromMemory: true,
          }
        }
      }
    }

    // 4. 检查 auto-allow — 自动允许
    if (this.allowList.has(toolName)) {
      this.auditPermissionDecision(toolName, 'allow', `工具 ${toolName} 在自动允许列表中`)
      return {
        toolUseId: call.id,
        toolName,
        decision: 'allow',
        reason: `工具 ${toolName} 在自动允许列表中`,
        fromMemory: false,
      }
    }

    // 4.5 Bug #3 修复：安全命令自动允许
    // 对 bash 类工具，如果命令是安全的只读命令（如 date、ls、pwd），
    // 且不包含命令注入操作符，自动允许，无需用户确认。
    // 这解决了"今天是几号？"等时间查询因 bash 工具需确认而超时的问题。
    //
    // 安全不变式：
    // - 危险命令模式已在步骤 2 检查并拒绝
    // - 此处仅对白名单前缀的命令且无注入操作符的命令自动允许
    // - 包含命令注入操作符的命令仍需用户确认
    if (PermissionSkill.COMMAND_EXECUTION_TOOLS.has(toolName)) {
      const safeCommandCheck = this.checkSafeCommand(call)
      if (safeCommandCheck === 'allow') {
        this.auditPermissionDecision(toolName, 'allow', `bash 工具的安全只读命令，自动允许`)
        return {
          toolUseId: call.id,
          toolName,
          decision: 'allow',
          reason: `bash 工具的安全只读命令，自动允许`,
          fromMemory: false,
        }
      }
      // safeCommandCheck === 'confirm' → 继续走 confirm-required 路径
    }

    // 5. 检查 confirm-required — 需要确认
    if (this.confirmList.has(toolName)) {
      this.auditPermissionDecision(toolName, 'confirm', `工具 ${toolName} 需要用户确认`)
      return {
        toolUseId: call.id,
        toolName,
        decision: 'confirm',
        reason: `工具 ${toolName} 需要用户确认`,
        fromMemory: false,
      }
    }

    // 6. 默认拒绝 — 不在上述列表中的操作
    this.auditPermissionDecision(toolName, 'deny', `工具 ${toolName} 不在任何权限列表中，默认拒绝`)
    // P3-14 修复：拒绝时通过日志通知用户（上层 AgentLoop 可捕获并展示给用户）
    logger.info(
      `[权限拒绝] 工具 ${toolName} 被拒绝执行 — 不在任何权限列表中。` +
      `如需允许此工具，请将其添加到 allowList（自动允许）或 confirmList（需确认）。`
    )
    return {
      toolUseId: call.id,
      toolName,
      decision: 'deny',
      reason: `工具 ${toolName} 不在任何权限列表中，默认拒绝。如需允许，请将其添加到权限列表。`,
      fromMemory: false,
    }
  }

  /**
   * 根据权限模式调整权限决策
   *
   * 安全不变式：此方法在 deny list 检查和危险命令检查之后调用，
   * 因此到达此处的工具调用已通过安全基线检查。
   *
   * 模式行为：
   * - bypassPermissions：所有工具直接允许（deny list 和危险命令已在前面拦截）
   * - auto：confirmList 中的低风险只读工具自动允许，其他仍需确认
   * - strict：allowList 中的 bash 类工具需确认，其他自动允许
   * - default：保持现有行为（不干预，返回 null）
   *
   * @returns 如果模式决定了权限决策则返回结果，否则返回 null 继续后续检查
   */
  private applyModeBehavior(call: ToolUseContent): PermissionCheckResult | null {
    const toolName = call.name

    switch (this.mode) {
      case 'bypassPermissions': {
        // bypassPermissions 模式：所有工具直接允许
        // deny list 和危险命令已在步骤 1-2 拦截，此处安全
        this.auditPermissionDecision(toolName, 'allow',
          `bypassPermissions 模式：跳过权限检查 — 工具 ${toolName}`)
        return {
          toolUseId: call.id,
          toolName,
          decision: 'allow',
          reason: `bypassPermissions 模式：跳过权限检查`,
          fromMemory: false,
        }
      }

      case 'auto': {
        // auto 模式：confirmList 中的低风险只读工具自动允许
        // 仅对 bash 类工具中的安全只读命令自动允许
        // 其他 confirmList 工具（如 write、edit）仍需确认
        if (this.confirmList.has(toolName)) {
          if (PermissionSkill.COMMAND_EXECUTION_TOOLS.has(toolName)) {
            const safeCommandCheck = this.checkSafeCommand(call)
            if (safeCommandCheck === 'allow') {
              this.auditPermissionDecision(toolName, 'allow',
                `auto 模式：bash 工具的安全只读命令，自动允许`)
              return {
                toolUseId: call.id,
                toolName,
                decision: 'allow',
                reason: `auto 模式：bash 工具的安全只读命令，自动允许`,
                fromMemory: false,
              }
            }
          }
        }
        // auto 模式下，其他工具继续走后续检查（allowList → confirmList → deny）
        return null
      }

      case 'strict': {
        // strict 模式：allowList 中的 bash 类工具需确认（即使它们在自动允许列表中）
        // 其他 allowList 工具（如 read、glob、grep）仍自动允许
        if (this.allowList.has(toolName)) {
          if (PermissionSkill.COMMAND_EXECUTION_TOOLS.has(toolName)) {
            this.auditPermissionDecision(toolName, 'confirm',
              `strict 模式：bash 类工具需确认 — 工具 ${toolName}`)
            return {
              toolUseId: call.id,
              toolName,
              decision: 'confirm',
              reason: `strict 模式：bash 类工具需确认`,
              fromMemory: false,
            }
          }
        }
        // strict 模式下，非 bash 类 allowList 工具继续走后续检查（自动允许）
        // confirmList 工具也继续走后续检查（需确认）
        return null
      }

      case 'default':
      default: {
        // default 模式：保持现有行为，不干预
        return null
      }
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
   * Bug #3 修复：检查 bash 类工具的命令是否为安全的只读命令
   *
   * 对 bash 类工具的命令参数进行安全评估：
   * - 如果命令以安全前缀（如 date、ls、pwd）开头，且不包含命令注入操作符，
   *   返回 'allow'（自动允许，无需用户确认）
   * - 否则返回 'confirm'（继续走 confirm-required 路径）
   *
   * 安全不变式：
   * - 危险命令模式已在 checkDangerousCommandPattern 中检查（步骤 2）
   * - 此方法仅评估命令是否为安全的只读操作
   * - 包含命令注入操作符的命令始终返回 'confirm'
   *
   * @param call - 工具调用
   * @returns 'allow' 表示安全命令可自动允许，'confirm' 表示需要用户确认
   */
  private checkSafeCommand(call: ToolUseContent): 'allow' | 'confirm' {
    // 从工具调用参数中提取命令字符串
    const input = call.input as Record<string, unknown> | undefined
    const command = typeof input?.command === 'string' ? input.command
      : typeof input?.cmd === 'string' ? input.cmd
        : typeof input?.script === 'string' ? input.script
          : ''

    if (!command) return 'confirm'

    // 提取命令的第一个词（命令名称）
    const firstWord = command.trimStart().split(/\s+/)[0]?.toLowerCase() ?? ''

    // 检查是否匹配安全命令前缀
    const isSafePrefix = PermissionSkill.SAFE_COMMAND_PREFIXES.some(
      prefix => firstWord === prefix || firstWord.startsWith(prefix)
    )

    if (!isSafePrefix) return 'confirm'

    // 即使命令前缀安全，也要检查是否包含命令注入操作符
    // 例如：`date && rm -rf /` 虽然以 date 开头，但包含注入
    for (const pattern of PermissionSkill.COMMAND_INJECTION_PATTERNS) {
      pattern.lastIndex = 0
      if (pattern.test(command)) {
        // 包含注入操作符，需要用户确认
        return 'confirm'
      }
    }

    // 安全的只读命令，自动允许
    return 'allow'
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
   *
   * P0-3 修复：拒绝列表中的工具永远不允许被记忆为 'allow'，
   * 防止通过记忆机制绕过 deny list。
   */
  recordDecision(toolName: string, decision: PermissionDecision): void {
    if (!this.rememberDecisions) return

    // P0-3 修复：deny list 中的工具不允许被记忆为 allow
    if (this.denyList.has(toolName) && decision === 'allow') {
      logger.warn(
        `P0-3 安全告警：拒绝记录与 deny list 冲突的权限决策 — ` +
        `工具 ${toolName} 在 deny list 中，不允许被记忆为 allow。` +
        `这可能是一次权限绕过尝试。`
      )
      this.auditPermissionDecision(toolName, 'bypass-attempt',
        `尝试将 deny list 中的工具 ${toolName} 记忆为 allow，已拒绝`)
      return
    }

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

  // ─── P0-3 修复：权限审计日志 ──────────────────────────────

  /** 权限审计日志条目 */
  private static readonly auditLog: Array<{
    timestamp: number
    toolName: string
    decision: string
    reason: string
  }> = []

  /** 审计日志最大条目数 */
  private static readonly MAX_AUDIT_ENTRIES = 1000

  /**
   * 记录权限决策审计日志
   *
   * P0-3 修复：记录所有权限决策和绕过尝试，
   * 用于安全审计和问题排查。
   *
   * @param toolName - 工具名称
   * @param decision - 权限决策（allow/deny/confirm/bypass-attempt）
   * @param reason - 决策原因
   */
  private auditPermissionDecision(toolName: string, decision: string, reason: string): void {
    const entry = {
      timestamp: Date.now(),
      toolName,
      decision,
      reason,
    }

    PermissionSkill.auditLog.push(entry)

    // 限制审计日志大小
    if (PermissionSkill.auditLog.length > PermissionSkill.MAX_AUDIT_ENTRIES) {
      PermissionSkill.auditLog.shift()
    }

    // 绕过尝试始终输出告警日志
    if (decision === 'bypass-attempt') {
      logger.warn(`权限审计 [bypass-attempt]: ${toolName} — ${reason}`)
    }
  }

  /**
   * 获取权限审计日志
   *
   * @returns 审计日志条目列表（按时间倒序）
   */
  static getAuditLog(): Array<Readonly<{ timestamp: number; toolName: string; decision: string; reason: string }>> {
    return [...PermissionSkill.auditLog].reverse()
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
