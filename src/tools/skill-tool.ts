/**
 * SkillTool — 技能加载与发现工具
 *
 * 让 LLM 可以在对话中按需加载技能内容，并感知可用技能列表。
 * 从 SkillRegistry 获取指定技能，执行后提取内容，
 * 以结构化 XML 格式返回给 LLM。
 *
 * S1 增强：技能发现与预算感知列表
 * - 新增 listSkills() 方法，生成预算感知的技能列表
 * - 预算计算：context window 的 1% 字符预算
 * - bundled 技能描述永不截断
 * - description 包含"当技能匹配用户请求时，先调用 Skill 工具再生成其他响应"的指导
 *
 * 设计参考：MiMo Code opencode 的 SkillTool 实现，
  16→ * 适配 EvoForge 的 SkillRegistry / MarkdownStrategySkill 体系。
 *
 * 安全设计：
 * - concurrentSafe = true（只读操作，不修改文件系统）
 * - 技能不存在时返回错误和可用技能列表
 * - 技能执行失败时回退到技能描述
 *
 * @module tools/skill-tool
 */

import * as path from 'node:path'
import * as fs from 'node:fs'
import * as os from 'node:os'
import { pathToFileURL } from 'node:url'
import { readdir, mkdir, stat, readFile } from 'node:fs/promises'
import type { ToolExecutor, ToolExecutionResult, ToolExecutionContext } from './types.js'
import type { SkillRegistry, StrategySkill } from '../types/skill.js'
import type { SkillContext } from '../types/context.js'
import type { SubAgentRunner, SubAgentConfig, SubAgentResult } from './sub-agent-runner.js'
import type { FineGrainedPermission } from '../skills/fine-grained-permission.js'
import { createLogger } from '../utils/logger.js'
import { getConfig } from '../config/loader.js'

const logger = createLogger('SkillTool')

const MAX_SKILL_FILES = 10

const DEFAULT_CONTEXT_WINDOW_CHARS = getConfig().tools.skillToolContextWindowChars


const SKILL_LIST_BUDGET_RATIO = 0.01

/** 技能列表条目中描述的最大长度（字符数） */
const MAX_DESCRIPTION_LENGTH = 200

/** S17: 提取文件临时目录前缀 */
const SKILL_FILES_TEMP_DIR_PREFIX = 'evo-forge-extracted-'

/** S17: 提取文件的最大大小（字节），防止提取过大文件 */
const MAX_EXTRACTED_FILE_SIZE = 1024 * 1024 // 1MB

/** 技能来源类型 — 用于区分 bundled 和动态技能 */
type SkillSourceType = 'bundled' | 'user' | 'mcp'

/** 技能列表条目 — 用于预算感知列表生成 */
interface SkillListEntry {
  /** 技能 ID */
  name: string
  /** 技能描述 */
  description: string
  /** 何时使用（简短触发条件） */
  whenToUse: string
  /** 技能来源 */
  source: SkillSourceType
}

/**
 * SkillTool 实现
 *
 * 让 LLM 可以按需加载技能内容，获取完整指令和关联文件列表。
 * 只读操作，并发安全。
 *
 * 执行流程：
 * 1. 从 SkillRegistry 获取指定名称的 Skill
 * 2. 如果 Skill 不存在，返回错误和可用技能列表
 * 3. 执行 Skill 获取内容（assembledPrompt）
 * 4. 列举 Skill 目录下的关联文件
 * 5. 返回结构化 XML 输出
 *
 * S1 增强：
 * - listSkills() 生成预算感知的技能列表
 * - 技能列表注入 system prompt 的 composeSkillsBlock
 *
 * @example
 * ```typescript
 * const skillTool = new SkillTool(skillRegistry, '/path/to/skills')
 * toolRegistry.register(skillTool)
 * const skillList = skillTool.listSkills(2000) // 2000 字符预算
 * ```
 */
export class SkillTool implements ToolExecutor {
  name = 'skill'
  description =
    '加载一个技能，获取其完整内容和关联文件列表。使用可用技能列表中的名称。' +
    '当技能匹配用户请求时，先调用 Skill 工具再生成其他响应。' +
    '技能是可复用的策略和工作流，加载后可获得完整的执行指令。'
  concurrentSafe = true
  inputSchema = {
    type: 'object' as const,
    properties: {
      name: { type: 'string', description: '要加载的技能名称' },
    },
    required: ['name'],
  }

  /** 技能注册表（只读访问） */
  private skillRegistry: SkillRegistry

  /** 技能目录根路径（用于构建文件 URL 和扫描目录） */
  private skillsDir: string

  /** Bundled 技能 ID 集合 — 这些技能的描述永不截断 */
  private bundledSkillIds: Set<string>

  /** 子 Agent 执行器（可选，用于 fork 模式） */
  private subAgentRunner: SubAgentRunner | null

  /** 进度回调（可选，将子 Agent 工具使用情况报告给父 Agent） */
  private progressCallback: ((progress: ForkProgress) => void) | null

  /** S3: 细粒度权限评估器（可选，用于权限检查） */
  private permissionChecker: FineGrainedPermission | null

  /** S3: 用户确认回调（可选，用于非安全技能的用户确认） */
  private confirmationCallback: ((skillId: string, reason: string) => Promise<boolean>) | null

  /** S3: 拒绝规则集合（直接拒绝的技能 ID） */
  private denySet: Set<string>

  /**
   * @param skillRegistry - 技能注册表实例（通过构造函数注入）
   * @param skillsDir - 技能目录根路径（绝对路径）
   * @param bundledSkillIds - Bundled 技能 ID 集合（这些技能的描述永不截断）
   * @param subAgentRunner - 子 Agent 执行器（可选，用于 fork 模式）
   * @param progressCallback - 进度回调（可选，将子 Agent 工具使用情况报告给父 Agent）
   * @param permissionChecker - 细粒度权限评估器（可选，用于权限检查）
   * @param confirmationCallback - 用户确认回调（可选，用于非安全技能的用户确认）
   * @param denySet - 拒绝规则集合（直接拒绝的技能 ID）
   */
  constructor(
    skillRegistry: SkillRegistry,
    skillsDir: string,
    bundledSkillIds?: Set<string>,
    subAgentRunner?: SubAgentRunner,
    progressCallback?: (progress: ForkProgress) => void,
    permissionChecker?: FineGrainedPermission,
    confirmationCallback?: (skillId: string, reason: string) => Promise<boolean>,
    denySet?: Set<string>,
  ) {
    this.skillRegistry = skillRegistry
    this.skillsDir = skillsDir
    this.bundledSkillIds = bundledSkillIds ?? new Set<string>()
    this.subAgentRunner = subAgentRunner ?? null
    this.progressCallback = progressCallback ?? null
    this.permissionChecker = permissionChecker ?? null
    this.confirmationCallback = confirmationCallback ?? null
    this.denySet = denySet ?? new Set<string>()
  }

  async execute(input: Record<string, unknown>, context: ToolExecutionContext): Promise<ToolExecutionResult> {
    const startTime = Date.now()
    const name = input.name as string | undefined

    // 参数验证
    if (!name || typeof name !== 'string') {
      return {
        success: false,
        output: '错误：缺少必需参数 name',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 获取技能
    // P2-8 修复：get() 现在对禁用/不存在的 Skill 返回 null 而非抛异常
    const skill = this.skillRegistry.get(name)
    if (!skill) {
      // 技能不存在或已禁用，返回可用列表
      const available = this.listSkills(context.maxOutputLength)
      return {
        success: false,
        output: `技能 "${name}" 不存在。\n\n${available}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // S3: 权限检查
    const permissionResult = await this.checkPermission(skill)
    if (!permissionResult.allowed) {
      return {
        success: false,
        output: `权限拒绝：${permissionResult.reason}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    try {
      // S2: 检查技能的执行上下文模式
      const executionMode = skill.context ?? 'inline'
      let content: string

      if (executionMode === 'fork') {
        // 分叉模式：在独立子 Agent 上下文中执行
        content = await this.executeForkedSkill(skill, context)
      } else {
        // 内联模式：在主线程内执行（默认，向后兼容）
        content = await this.getSkillContent(skill, context)
      }

      // 获取技能目录和关联文件
      const skillDir = path.join(this.skillsDir, skill.id)
      const base = pathToFileURL(skillDir).href
      const files = await this.listSkillFiles(skillDir, skill)

      // 构建结构化 XML 输出（参考 MiMo Code SkillTool 的输出格式）
      const output = [
        `<skill_content name="${skill.id}">`,
        `# Skill: ${skill.id}`,
        '',
        content.trim(),
        '',
        `Base directory for this skill: ${base}`,
        'Relative paths in this skill (e.g., scripts/, reference/) are relative to this base directory.',
        'Note: file list is sampled.',
        '',
        '<skill_files>',
        files,
        '</skill_files>',
        '</skill_content>',
      ].join('\n')

      return {
        success: true,
        output,
        isError: false,
        duration: Date.now() - startTime,
      }
    } catch (error) {
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      const errorMsg = error instanceof Error ? error.message : String(error)
      return {
        success: false,
        output: `技能加载失败：${errorMsg}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }
  }

  // ─── S1: 预算感知技能列表 ─────────────────────────────────

  /**
   * 生成预算感知的技能列表
   *
   * 在 context window 的 1% 字符预算内，生成包含 name + description + whenToUse
   * 的技能列表。bundled 技能描述永不截断，其他技能描述按预算截断。
   *
   * 预算计算：
   * - 默认预算 = contextWindowChars * 1%
   * - 可通过 charBudget 参数覆盖
   * - bundled 技能不计入预算（永不截断）
   *
   * @param charBudget - 字符预算（默认使用 context window 的 1%）
   * @param contextWindowChars - context window 大小（字符数，默认 200000）
   * @returns 格式化的技能列表文本
   */
  listSkills(charBudget?: number, contextWindowChars?: number): string {
    const budget = charBudget ?? Math.floor((contextWindowChars ?? DEFAULT_CONTEXT_WINDOW_CHARS) * SKILL_LIST_BUDGET_RATIO)
    const entries = this.buildSkillListEntries()

    if (entries.length === 0) {
      return '当前无可用技能。'
    }

    const lines: string[] = ['可用技能列表：', '']


    const headerOverhead = lines.join('\n').length

    // 先写入 bundled 技能（不计入预算）
    const bundledEntries = entries.filter(e => e.source === 'bundled')
    const dynamicEntries = entries.filter(e => e.source !== 'bundled')

    for (const entry of bundledEntries) {
      const line = this.formatSkillEntry(entry)
      lines.push(line)
    }

    // 再写入动态技能（计入预算）
    const remainingBudget = budget - headerOverhead
    let dynamicBudget = 0

    for (const entry of dynamicEntries) {
      const line = this.formatSkillEntry(entry)
      const lineCost = line.length + 1 // +1 for newline

      if (dynamicBudget + lineCost > remainingBudget && remainingBudget > 0) {
        // 预算不足，截断描述
        const truncatedDesc = entry.description.slice(0, MAX_DESCRIPTION_LENGTH) + '...'
        const truncatedEntry: SkillListEntry = { ...entry, description: truncatedDesc }
        const truncatedLine = this.formatSkillEntry(truncatedEntry)
        const truncatedCost = truncatedLine.length + 1

        if (dynamicBudget + truncatedCost <= remainingBudget) {
          lines.push(truncatedLine)
          dynamicBudget += truncatedCost
        }
        // 完全放不下的条目跳过
        continue
      }

      lines.push(line)
      dynamicBudget += lineCost
    }

    lines.push('')
    lines.push('调用方式：skill(name="技能名")')
    lines.push('当技能匹配用户请求时，先调用 Skill 工具再生成其他响应。')

    return lines.join('\n')
  }

  /**
   * 获取技能列表数据（供 system-prompt.ts 的 composeSkillsBlock 使用）
   *
   * 返回简化的技能列表，用于注入系统提示词。
   *
   * @param charBudget - 字符预算
   * @returns 技能列表条目数组
   */
  getSkillListForPrompt(charBudget?: number): SkillListEntry[] {
    const budget = charBudget ?? Math.floor(DEFAULT_CONTEXT_WINDOW_CHARS * SKILL_LIST_BUDGET_RATIO)
    const entries = this.buildSkillListEntries()

    // 在预算内裁剪描述
    let usedBudget = 0

    return entries.map(entry => {
      // bundled 技能不截断
      if (entry.source === 'bundled') {
        return entry
      }

      // 动态技能按预算截断描述
      const entryCost = entry.name.length + entry.description.length + entry.whenToUse.length + 10
      if (usedBudget + entryCost > budget) {
        const truncatedDesc = entry.description.slice(0, MAX_DESCRIPTION_LENGTH)
        usedBudget += entry.name.length + truncatedDesc.length + entry.whenToUse.length + 10
        return { ...entry, description: truncatedDesc + '...' }
      }

      usedBudget += entryCost
      return entry
    })
  }

  /**
   * 构建技能列表条目
   *
   * 从 SkillRegistry 获取所有技能，构建 SkillListEntry 列表。
   *
   * @returns 技能列表条目数组
   */
  private buildSkillListEntries(): SkillListEntry[] {
    const skills = this.skillRegistry.list()
    const entries: SkillListEntry[] = []

    for (const [id, skill] of skills) {
      const source: SkillSourceType = this.bundledSkillIds.has(id) ? 'bundled' : 'user'
      const whenToUse = this.inferWhenToUse(id, skill.description)

      entries.push({
        name: id,
        description: skill.description,
        whenToUse,
        source,
      })
    }

    return entries
  }

  /**
   * 推断技能的触发条件（whenToUse）
   *
   * 根据技能 ID 和描述推断简短的触发条件。
   *
   * @param id - 技能 ID
   * @param description - 技能描述
   * @returns 简短的触发条件
   */
  private inferWhenToUse(id: string, description: string): string {
    // 基于 ID 的常见模式推断
    const idLower = id.toLowerCase()

    if (idLower.includes('verify') || idLower.includes('verification')) {
      return '验证变更或实现时'
    }
    if (idLower.includes('debug')) {
      return '调试排障时'
    }
    if (idLower.includes('review')) {
      return '代码审查时'
    }
    if (idLower.includes('test') || idLower.includes('tdd')) {
      return '测试驱动开发时'
    }
    if (idLower.includes('plan')) {
      return '制定计划时'
    }
    if (idLower.includes('brainstorm')) {
      return '需求探索时'
    }
    if (idLower.includes('execute')) {
      return '执行实施时'
    }
    if (idLower.includes('permission') || idLower.includes('blast')) {
      return '权限检查时'
    }
    if (idLower.includes('compress') || idLower.includes('hygiene') || idLower.includes('context')) {
      return '上下文管理时'
    }
    if (idLower.includes('error') || idLower.includes('recovery')) {
      return '错误恢复时'
    }
    if (idLower.includes('hook')) {
      return '钩子治理时'
    }
    if (idLower.includes('mcp')) {
      return 'MCP 集成时'
    }
    if (idLower.includes('agent') || idLower.includes('orchestrat') || idLower.includes('subagent')) {
      return '多智能体编排时'
    }
    if (idLower.includes('prompt') || idLower.includes('cache')) {
      return '提示词管理时'
    }
    if (idLower.includes('skill') || idLower.includes('workflow')) {
      return '技能工作流时'
    }
    if (idLower.includes('tool') || idLower.includes('runtime') || idLower.includes('pipeline')) {
      return '工具执行时'
    }
    if (idLower.includes('behavior') || idLower.includes('institution')) {
      return '行为制度化时'
    }
    if (idLower.includes('merge')) {
      return '合并集成时'
    }
    if (idLower.includes('report')) {
      return '生成报告时'
    }
    if (idLower.includes('feedback')) {
      return '处理反馈时'
    }
    if (idLower.includes('ask') || idLower.includes('question')) {
      return '需要用户决策时'
    }
    if (idLower.includes('parallel') || idLower.includes('batch')) {
      return '并行执行时'
    }
    if (idLower.includes('worktree')) {
      return 'Git worktree 隔离时'
    }
    if (idLower.includes('simplify')) {
      return '代码简化时'
    }
    if (idLower.includes('remember') || idLower.includes('memory')) {
      return '记忆审查时'
    }
    if (idLower.includes('stuck')) {
      return '诊断卡住问题时'
    }

    // 兜底：从描述中提取前 50 个字符
    return description.length > 50 ? description.slice(0, 50) + '...' : description
  }

  /**
   * 格式化单个技能列表条目
   *
   * @param entry - 技能列表条目
   * @returns 格式化的文本行
   */
  private formatSkillEntry(entry: SkillListEntry): string {
    return `- ${entry.name}: ${entry.description} (触发: ${entry.whenToUse})`
  }

  // ─── 内部方法 ──────────────────────────────────────────────

  /**
   * 执行技能并提取内容
   *
   * 尝试执行技能获取 assembledPrompt（MarkdownStrategySkill 输出），
   * 其次尝试 prompt（SystemPromptSkill 输出），
   * 失败时回退到技能描述。
   *
   * @param skill - 技能实例
   * @param context - 工具执行上下文
   * @returns 技能内容文本
   */
  private async getSkillContent(skill: StrategySkill, context: ToolExecutionContext): Promise<string> {
    const skillContext: SkillContext = {
      params: {},
      tools: [],
      messages: [],
      sessionId: context.sessionId,
      workingDirectory: context.workingDirectory,
      tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      modelConfig: { model: 'default', maxTokens: 4096 },
      turnIndex: 0,
      logger: {
        log: () => {},
        getEvents: () => [],
      },
    }

    try {
      const result = await skill.execute(skillContext)
      if (result.success && result.output) {
        const output = result.output as Record<string, unknown>

        // 优先提取 assembledPrompt（MarkdownStrategySkill 输出）
        if (typeof output.assembledPrompt === 'string') {
          return output.assembledPrompt
        }

        // 其次提取 prompt（SystemPromptSkill 输出）
        if (typeof output.prompt === 'string') {
          return output.prompt
        }

        // 兜底：JSON 序列化输出
        try {
          return JSON.stringify(output, null, 2)
        } catch {
          // JSON 序列化失败，回退到描述
        }
      }
    } catch {
      // 技能执行失败，回退到描述
    }

    return skill.description
  }

  /**
   * 列举技能目录下的关联文件
   *
   * 优先使用 skill.subResources（已解析的文件相对路径列表），
   * 如果为空则尝试扫描技能目录。
   *
   * @param skillDir - 技能目录绝对路径
   * @param skill - 技能实例
   * @returns XML 格式的文件列表
   */
  private async listSkillFiles(skillDir: string, skill: StrategySkill): Promise<string> {
    // 优先使用 subResources（MarkdownStrategySkill 加载策略文件时填充）
    if (skill.subResources && skill.subResources.length > 0) {
      return skill.subResources
        .slice(0, MAX_SKILL_FILES)
        .map(f => `<file>${path.join(skillDir, f)}</file>`)
        .join('\n')
    }

    // 回退：扫描技能目录（仅顶层文件和目录）
    try {
      const entries = await readdir(skillDir)
      const files = entries
        .filter(f => f !== 'SKILL.md')
        .slice(0, MAX_SKILL_FILES)
        .map(f => `<file>${path.join(skillDir, f)}</file>`)
        .join('\n')
      return files
    } catch {
      // 目录不存在或无法读取
      return ''
    }
  }


  // ─── S2: 分叉执行 ─────────────────────────────────────────

  /**
   * 在独立子 Agent 上下文中执行技能（fork 模式）
   *
   * fork 模式适用于：
   * - 复杂/长时间运行的技能
   * - 需要独立上下文的技能
   * - 需要独立迭代计数的技能
   *
   * 执行流程：
   * 1. 检查 SubAgentRunner 是否可用
   * 2. 构建子 Agent 配置（技能内容作为 prompt）
   * 3. 调用 SubAgentRunner 在独立上下文中执行
   * 4. 收集子 Agent 所有消息后提取结果文本
   * 5. 通过进度回调报告子 Agent 工具使用情况
   *
   * @param skill - 技能实例
   * @param context - 工具执行上下文
   * @returns 技能内容文本
   */
  private async executeForkedSkill(skill: StrategySkill, context: ToolExecutionContext): Promise<string> {
    if (!this.subAgentRunner) {
      // SubAgentRunner 不可用，回退到内联执行
      logger.warn(
        `技能 "${skill.id}" 要求 fork 模式，但 SubAgentRunner 不可用，回退到内联执行`
      )
      return this.getSkillContent(skill, context)
    }

    // 先获取技能内容作为子 Agent 的 prompt
    const skillContent = await this.getSkillContent(skill, context)

    // 构建子 Agent 配置
    const subAgentConfig: SubAgentConfig = {
      prompt: skillContent,
      systemPrompt: `你是技能 "${skill.id}" 的执行器。请按照以下技能指令执行任务：\n\n${skillContent}`,
      availableTools: [],
      toolRegistry: {} as any, // SubAgentRunner 需要 ToolRegistry，但 fork 模式下技能本身不需要工具
      llmClient: {} as any, // 将由外部注入
      maxIterations: 5,
      workingDirectory: context.workingDirectory,
      modelConfig: {
        model: 'default',
        maxTokens: 4096,
      },
      sessionId: context.sessionId,
      agentType: `skill-fork:${skill.id}`,
    }

    try {
      // 调用 SubAgentRunner 在独立上下文中执行
      const result: SubAgentResult = await this.subAgentRunner.run(subAgentConfig)

      // 报告进度
      if (this.progressCallback) {
        this.progressCallback({
          skillId: skill.id,
          iterations: result.iterations,
          tokenUsage: result.tokenUsage,
          success: result.success,
        })
      }

      if (result.success && result.output) {
        return result.output
      }

      // fork 执行失败，回退到技能描述
      if (result.cancelled) {
        return `[技能 "${skill.id}" 分叉执行被取消]\n\n${skill.description}`
      }
      if (result.timedOut) {
        return `[技能 "${skill.id}" 分叉执行超时]\n\n${skill.description}`
      }

      return `[技能 "${skill.id}" 分叉执行失败]\n\n${skill.description}`
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error)
      logger.warn(`技能 "${skill.id}" 分叉执行异常: ${errorMsg}`)

      // fork 执行异常，回退到技能描述
      return `[技能 "${skill.id}" 分叉执行异常: ${errorMsg}]\n\n${skill.description}`
    }
  }

  // ─── S3: 权限检查 ─────────────────────────────────────────

  /**
   * 检查技能执行权限
   *
   * 权限检查流程：
   * 1. 检查 denySet — 直接拒绝的技能
   * 2. 检查安全属性 — concurrentSafe=true 且 readOnly=true 的技能自动允许
   * 3. 检查 FineGrainedPermission — 按规则评估
   * 4. 非安全技能 — 要求用户确认
   *
   * @param skill - 技能实例
   * @returns 权限检查结果
   */
  private async checkPermission(skill: StrategySkill): Promise<PermissionCheckResult> {
    // 1. denySet 直接拒绝
    if (this.denySet.has(skill.id)) {
      return {
        allowed: false,
        reason: `技能 "${skill.id}" 在拒绝列表中，禁止执行`,
      }
    }

    // 2. 安全属性自动允许
    //    concurrentSafe=true 的技能是只读操作，自动允许
    //    注意：SkillTool 本身是 concurrentSafe 的，但技能可能不是
    const isReadOnly = this.isSafeSkill(skill)
    if (isReadOnly) {
      return { allowed: true, reason: '安全技能（只读），自动允许' }
    }

    // 3. FineGrainedPermission 规则评估
    if (this.permissionChecker) {
      const decision = await this.permissionChecker.evaluate('skill', skill.id)

      if (decision.action === 'deny') {
        return {
          allowed: false,
          reason: decision.reason ?? `权限规则拒绝执行技能 "${skill.id}"`,
        }
      }

      if (decision.action === 'allow') {
        return { allowed: true, reason: decision.reason ?? '权限规则允许' }
      }

      // decision.action === 'ask' → 需要用户确认
    }

    // 4. 非安全技能要求用户确认
    if (this.confirmationCallback) {
      const confirmed = await this.confirmationCallback(
        skill.id,
        `技能 "${skill.id}" 不是只读操作，需要用户确认`,
      )
      if (!confirmed) {
        return {
          allowed: false,
          reason: `用户拒绝执行技能 "${skill.id}"`,
        }
      }
      return { allowed: true, reason: '用户确认允许' }
    }

    // 无权限检查器且无确认回调，默认允许（向后兼容）
    return { allowed: true, reason: '无权限检查器，默认允许' }
  }

  /**
   * 判断技能是否为安全技能（只读操作）
   *
   * 安全属性判断：
   * - 技能的 context 为 'inline'（默认）且无副作用
   * - bundled 技能默认视为安全
   * - MCP 技能默认视为不安全（外部来源）
   *
   * @param skill - 技能实例
   * @returns 是否为安全技能
   */
  private isSafeSkill(skill: StrategySkill): boolean {
    // bundled 技能默认安全
    if (this.bundledSkillIds.has(skill.id)) {
      return true
    }

    // MCP 技能默认不安全
    if (skill.id.startsWith('mcp:')) {
      return false
    }

    // 内联执行 + 无 subResources 的简单技能视为安全
    const executionMode = skill.context ?? 'inline'
    if (executionMode === 'inline' && skill.subResources.length === 0) {
      return true
    }

    // fork 模式的技能不安全（可能修改状态）
    if (executionMode === 'fork') {
      return false
    }

    // 默认不安全
    return false
  }

  // ─── S17: Bundled Skill 文件提取 ──────────────────────────

  /**
   * 提取技能的参考文件到临时目录
   *
   * 将技能目录下的参考文件（strategies/、scripts/、reference/ 等）
   * 写入临时目录，使其他节点可以访问这些文件。
   *
   * 安全设计：
   * - 使用 O_EXCL 标志创建文件（防止符号链接攻击）
   * - 使用 O_NOFOLLOW 标志（不跟随符号链接）
   * - 限制提取文件大小（MAX_EXTRACTED_FILE_SIZE）
   * - 临时目录使用随机后缀（防止路径预测）
   *
   * @param skillId - 技能 ID
   * @returns 提取结果（包含临时目录路径和文件列表）
   */
  async extractSkillFiles(skillId: string): Promise<SkillFileExtractionResult> {
    const startTime = Date.now()

    // 获取技能
    // P2-8 修复：get() 现在对禁用/不存在的 Skill 返回 null 而非抛异常
    const skill = this.skillRegistry.get(skillId)
    if (!skill) {
      return {
        success: false,
        skillId,
        tempDir: '',
        extractedFiles: [],
        error: `技能 "${skillId}" 不存在`,
        duration: Date.now() - startTime,
      }
    }

    // 获取技能目录
    const skillDir = path.join(this.skillsDir, skill.id)

    // 检查技能目录是否存在
    try {
      const dirStat = await stat(skillDir)
      if (!dirStat.isDirectory()) {
        return {
          success: false,
          skillId,
          tempDir: '',
          extractedFiles: [],
          error: `技能目录 "${skillDir}" 不是目录`,
          duration: Date.now() - startTime,
        }
      }
    } catch {
      // 技能目录不存在，返回空结果（不是错误，有些技能没有文件）
      return {
        success: true,
        skillId,
        tempDir: '',
        extractedFiles: [],
        duration: Date.now() - startTime,
      }
    }

    // 创建临时目录
    const tempDir = await this.createSecureTempDir(skillId)

    // 提取文件
    const extractedFiles: string[] = []

    // 优先使用 subResources 列表
    if (skill.subResources && skill.subResources.length > 0) {
      for (const relativePath of skill.subResources) {
        const sourcePath = path.join(skillDir, relativePath)
        const destPath = path.join(tempDir, relativePath)

        try {
          const success = await this.extractFileSecure(sourcePath, destPath)
          if (success) {
            extractedFiles.push(relativePath)
          }
        } catch (error) {
          // 单个文件提取失败不阻塞其他文件
          logger.warn(
            `文件提取失败: ${sourcePath} → ${destPath}: ${
              error instanceof Error ? error.message : String(error)
            }`
          )
        }
      }
    } else {
      // 回退：扫描技能目录下的所有文件
      try {
        const entries = await this.scanDirectoryRecursive(skillDir)
        for (const relativePath of entries) {
          const sourcePath = path.join(skillDir, relativePath)
          const destPath = path.join(tempDir, relativePath)

          try {
            const success = await this.extractFileSecure(sourcePath, destPath)
            if (success) {
              extractedFiles.push(relativePath)
            }
          } catch (error) {
            logger.warn(
              `文件提取失败: ${sourcePath} → ${destPath}: ${
                error instanceof Error ? error.message : String(error)
              }`
            )
          }
        }
      } catch (error) {
        // 目录扫描失败
        logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
        return {
          success: false,
          skillId,
          tempDir,
          extractedFiles,
          error: `目录扫描失败: ${error instanceof Error ? error.message : String(error)}`,
          duration: Date.now() - startTime,
        }
      }
    }

    return {
      success: true,
      skillId,
      tempDir,
      extractedFiles,
      duration: Date.now() - startTime,
    }
  }

  /**
   * 创建安全的临时目录
   *
   * 使用随机后缀防止路径预测攻击。
   *
   * @param skillId - 技能 ID（用于目录命名）
   * @returns 临时目录路径
   */
  private async createSecureTempDir(skillId: string): Promise<string> {
    const safeId = skillId.replace(/[^a-zA-Z0-9-_]/g, '_')
    const randomSuffix = Math.random().toString(36).slice(2, 10)
    const tempDir = path.join(os.tmpdir(), `${SKILL_FILES_TEMP_DIR_PREFIX}${safeId}-${randomSuffix}`)

    await mkdir(tempDir, { recursive: true, mode: 0o700 })

    return tempDir
  }

  /**
   * 安全提取单个文件
   *
   * 使用安全写入策略：
   * - 检查源文件大小（不超过 MAX_EXTRACTED_FILE_SIZE）
   * - 创建目标目录（如果不存在）
   * - 使用 O_EXCL | O_NOFOLLOW 标志写入文件
   *
   * @param sourcePath - 源文件路径
   * @param destPath - 目标文件路径
   * @returns 是否提取成功
   */
  private async extractFileSecure(sourcePath: string, destPath: string): Promise<boolean> {
    // 检查源文件是否存在且为普通文件
    let sourceStat: fs.Stats
    try {
      sourceStat = await stat(sourcePath)
      if (!sourceStat.isFile()) return false
    } catch {
      return false
    }

    // 检查文件大小
    if (sourceStat.size > MAX_EXTRACTED_FILE_SIZE) {
      logger.warn(
        `文件过大，跳过提取: ${sourcePath} (${sourceStat.size} bytes)`
      )
      return false
    }

    // 创建目标目录
    const destDir = path.dirname(destPath)
    await mkdir(destDir, { recursive: true, mode: 0o700 })

    // 读取源文件内容
    const content = await readFile(sourcePath)

    // 安全写入：使用 O_EXCL（文件不存在时创建）+ O_NOFOLLOW（不跟随符号链接）
    // 注意：Windows 上 O_NOFOLLOW 不可用，使用 O_EXCL 即可
    const flags = process.platform === 'win32'
      ? (fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL)
      : (fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW)

    try {
      const fd = await new Promise<number>((resolve, reject) => {
        fs.open(destPath, flags, 0o600, (err, fd) => {
          if (err) reject(err)
          else resolve(fd)
        })
      })

      await new Promise<void>((resolve, reject) => {
        fs.write(fd, content as unknown as string, 0, undefined, (err: NodeJS.ErrnoException | null) => {
          if (err) reject(err)
          else resolve()
        })
      })

      await new Promise<void>((resolve, reject) => {
        fs.close(fd, (err) => {
          if (err) reject(err)
          else resolve()
        })
      })

      return true
    } catch (error) {
      // 文件已存在或写入失败
      const errCode = (error as NodeJS.ErrnoException).code
      if (errCode === 'EEXIST') {
        // 文件已存在，跳过（幂等操作）
        return true
      }
      throw error
    }
  }

  /**
   * 递归扫描目录，返回所有文件的相对路径
   *
   * @param dirPath - 目录路径
   * @param basePath - 基础路径（用于计算相对路径）
   * @returns 相对路径列表
   */
  private async scanDirectoryRecursive(dirPath: string, basePath?: string): Promise<string[]> {
    const effectiveBasePath = basePath ?? dirPath
    const results: string[] = []

    let entries: string[]
    try {
      entries = await readdir(dirPath)
    } catch {
      return results
    }

    for (const entry of entries) {
      const entryPath = path.join(dirPath, entry)

      try {
        const entryStat = await stat(entryPath)

        if (entryStat.isDirectory()) {
          // 递归扫描子目录
          const subResults = await this.scanDirectoryRecursive(entryPath, effectiveBasePath)
          results.push(...subResults)
        } else if (entryStat.isFile()) {
          // 计算相对路径
          const relativePath = path.relative(effectiveBasePath, entryPath).replace(/\\/g, '/')
          results.push(relativePath)
        }
      } catch {
        // 跳过无法访问的条目
      }
    }

    return results
  }
}

// ─── S2: 分叉执行进度类型 ─────────────────────────────────────

/**
 * 分叉执行进度信息
 *
 * 通过 progressCallback 报告给父 Agent，
 * 让父 Agent 了解子 Agent 的执行状态。
 */
export interface ForkProgress {
  /** 技能 ID */
  skillId: string
  /** 子 Agent 已执行迭代次数 */
  iterations: number
  /** 子 Agent token 使用情况 */
  tokenUsage: import('../types/context.js').TokenUsage
  /** 子 Agent 是否成功完成 */
  success: boolean
}

// ─── S3: 权限检查结果类型 ─────────────────────────────────────

/**
 * 权限检查结果
 */
export interface PermissionCheckResult {
  /** 是否允许执行 */
  allowed: boolean
  /** 决策原因 */
  reason: string
}

// ─── S17: 文件提取结果类型 ─────────────────────────────────────

/**
 * 技能文件提取结果
 *
 * extractSkillFiles() 方法的返回值。
 */
export interface SkillFileExtractionResult {
  /** 是否提取成功 */
  success: boolean
  /** 技能 ID */
  skillId: string
  /** 临时目录路径（提取文件的根目录） */
  tempDir: string
  /** 已提取的文件相对路径列表 */
  extractedFiles: string[]
  /** 错误信息（失败时） */
  error?: string
  /** 提取耗时（毫秒） */
  duration: number
}