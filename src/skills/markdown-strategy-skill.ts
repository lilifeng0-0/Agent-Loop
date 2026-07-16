/**
 * Markdown Strategy Skill — 通用 Markdown 策略执行器
 *
 * 将 markdown 策略文件转化为可执行的 StrategySkill。
 * 支持两种策略类型：提示词策略（prompt）和规则策略（rules）。
 *
 * 核心能力：
 * 1. 解析 markdown 策略文件，提取提示词、变量、条件、参数等
 * 2. 变量插值：将 ${VAR} 占位符替换为上下文中的实际值
 * 3. 条件求值：根据条件分支决定是否包含某策略内容
 * 4. 按配置顺序组装输出
 *
 * @module skills/markdown-strategy-skill
 */

import { readFile, readdir } from 'node:fs/promises'
import * as path from 'node:path'
import type { StrategySkill } from '../types/skill.js'
import type { SkillContext, SkillResult, SkillError } from '../types/context.js'
import { BUNDLED_SKILL_PROMPTS } from './bundled-skill-prompts.js'
import { createLogger } from '../utils/logger.js'
const logger = createLogger('MarkdownStrategySkill')

// ─── 配置接口 ───────────────────────────────────────────────

/** MarkdownStrategySkill 构造配置 */
export interface MarkdownStrategyConfig {
  /** Skill 唯一标识 */
  id: string
  /** 人类可读描述 */
  description: string
  /** 策略文件目录路径（相对或绝对） */
  strategiesDir: string
  /** 策略类型：提示词策略 或 规则策略 */
  type: 'prompt' | 'rules'
  /** 提示词段落的组装顺序（文件名列表，不含 .md 后缀） */
  sectionOrder?: string[]
  /** 静态/动态边界标记（用于缓存优化） */
  boundaryMarker?: string
}

// ─── 解析结果类型 ───────────────────────────────────────────

/** 单个 markdown 策略文件解析后的结构 */
export interface ParsedStrategy {
  /** 原始文件名（含 .md 后缀） */
  fileName: string
  /** 一级标题 */
  title: string
  /** 来源信息 */
  source: string[]
  /** 提示词原文（## 提示词原文 下的内容） */
  promptContent: string
  /** 核心逻辑（## 核心逻辑 下的内容，规则策略使用） */
  coreLogic: string
  /** 变量映射：变量名 → 描述 */
  variables: Map<string, string>
  /** 条件分支列表 */
  conditions: ConditionBranch[]
  /** Feature Gate 列表 */
  featureGates: string[]
  /** 设计意图 */
  designIntent: string[]
  /** 关键参数：参数名 → { value, comment } */
  parameters: Map<string, ParameterValue>
  /** 失败模式列表 */
  failureModes: string[]
}

/** 条件分支 */
export interface ConditionBranch {
  /** 条件表达式（如 "userType === 'ant'"） */
  condition: string
  /** 满足条件时的内容描述 */
  content: string
}

/** 参数值（含注释） */
export interface ParameterValue {
  /** 参数值 */
  value: string
  /** 参数说明注释 */
  comment: string
}

// ─── 输出类型 ───────────────────────────────────────────────

/** 内容块参数 — S4: ContentBlockParam[] 格式输出 */
export interface ContentBlockParam {
  /** 内容块类型 */
  type: 'text' | 'image' | 'tool_use' | 'tool_result'
  /** 文本内容（type='text' 时） */
  text?: string
}

/** 提示词策略的输出 */
export interface PromptStrategyOutput {
  /** 组装后的提示词段落 */
  promptSections: PromptSection[]
  /** 解析后的参数 */
  parameters: Record<string, ParameterValue>
  /** 所有失败模式 */
  failureModes: string[]
  /** 完整组装的提示词文本 */
  assembledPrompt: string
}

/** 单个提示词段落 */
export interface PromptSection {
  /** 段落名称 */
  name: string
  /** 段落内容 */
  content: string
  /** 是否为静态区内容 */
  isStatic: boolean
}

/** 规则策略的输出 */
export interface RulesStrategyOutput {
  /** 规则列表 */
  rules: RuleEntry[]
  /** 解析后的参数 */
  parameters: Record<string, ParameterValue>
  /** 所有失败模式 */
  failureModes: string[]
}

/** 单条规则 */
export interface RuleEntry {
  /** 规则名称 */
  name: string
  /** 规则逻辑描述 */
  logic: string
  /** 条件（可选） */
  condition?: string
  /** 来源文件 */
  source: string
}

// ─── MarkdownStrategySkill 实现 ─────────────────────────────

/**
 * MarkdownStrategySkill — 通用 Markdown 策略执行器
 *
 * 读取 markdown 格式的策略文件，解析其中的提示词、变量、条件、参数等，
 * 在 execute 时根据上下文进行变量插值和条件求值，组装最终输出。
 *
 * @example
 * ```typescript
 * const skill = new MarkdownStrategySkill({
 *   id: 'prompt-assembly-architecture',
 *   description: '系统提示词组装策略',
 *   strategiesDir: './skills/prompt-assembly-architecture/strategies',
 *   type: 'prompt',
 *   sectionOrder: ['section-intro', 'section-doing-tasks', 'section-using-tools'],
 * })
 *
 * await skill.loadStrategies(process.cwd())
 * const result = skill.execute(context)
 * ```
 */
export class MarkdownStrategySkill implements StrategySkill {
  readonly id: string
  readonly version = 1
  readonly description: string
  readonly subResources: string[]

  /** 策略类型 */
  private readonly strategyType: 'prompt' | 'rules'
  /** 策略文件目录路径 */
  private readonly strategiesDir: string
  /** 段落组装顺序 */
  private readonly sectionOrder: string[]
  /** 静态/动态边界标记 */
  private readonly boundaryMarker: string
  /** 已解析的策略文件映射：文件名 → ParsedStrategy */
  private readonly parsedStrategies: Map<string, ParsedStrategy> = new Map()

  constructor(config: MarkdownStrategyConfig) {
    this.id = config.id
    this.description = config.description
    this.strategyType = config.type
    this.strategiesDir = config.strategiesDir
    this.sectionOrder = config.sectionOrder ?? []
    this.boundaryMarker = config.boundaryMarker ?? ''
    this.subResources = []
  }

  // ─── 策略文件加载 ────────────────────────────────────────

  /**
   * 从 strategiesDir 加载所有 .md 策略文件
   *
   * @param baseDir - 基础目录，用于解析相对路径。若 strategiesDir 为绝对路径则忽略。
   */
  async loadStrategies(baseDir: string): Promise<void> {
    const dirPath = path.isAbsolute(this.strategiesDir)
      ? this.strategiesDir
      : path.resolve(baseDir, this.strategiesDir)

    let files: string[]
    try {
      files = await readdir(dirPath)
    } catch (err) {
      const error = err as NodeJS.ErrnoException
      // P0 修复：策略目录不存在时优雅降级，不抛异常
      // 之前直接 throw 导致 SystemPromptSkill.loadStrategies 也抛异常，
      // SystemPromptSkill.loaded 不会被设为 true，execute 走硬编码回退路径
      // 修复后：warn 日志 + 正常返回，parsedStrategies 为空，
      // execute 时会走 bundled prompt 回退（如果有）或空 prompt
      if (error.code === 'ENOENT') {
        logger.warn(
          `MarkdownStrategySkill: 策略目录不存在（首次使用或路径错误），跳过加载: "${dirPath}"`
        )
        return
      }
      throw new Error(
        `MarkdownStrategySkill: 无法读取策略目录 "${dirPath}": ${error.message}`
      )
    }

    const mdFiles = files.filter(f => f.endsWith('.md'))

    for (const file of mdFiles) {
      const filePath = path.join(dirPath, file)
      try {
        const content = await readFile(filePath, 'utf-8')
        const parsed = this.parseMarkdown(content, file)
        this.parsedStrategies.set(file, parsed)
        this.subResources.push(path.relative(baseDir, filePath).replace(/\\/g, '/'))
      } catch (err) {
        // P0 修复：单个策略文件读取失败时 warn 并跳过，不阻塞其他文件加载
        const error = err as NodeJS.ErrnoException
        if (error.code === 'ENOENT') {
          logger.warn(`MarkdownStrategySkill: 策略文件不存在（可能被并发删除），跳过: "${filePath}"`)
        } else {
          logger.warn(`MarkdownStrategySkill: 无法读取策略文件，跳过: "${filePath}": ${error.message}`)
        }
      }
    }
  }

  // ─── Markdown 解析 ───────────────────────────────────────

  /**
   * 解析单个 markdown 策略文件
   *
   * 识别以下 section：
   * - # 标题 → title
   * - ## 来源 → source
   * - ## 提示词原文 → promptContent
   * - ## 核心逻辑 → coreLogic
   * - ## 变量说明 → variables
   * - ## 条件分支 → conditions
   * - ## Feature Gate → featureGates
   * - ## 设计意图 → designIntent
   * - ## 关键参数 → parameters
   * - ## 失败模式 → failureModes
   */
  parseMarkdown(content: string, fileName: string): ParsedStrategy {
    const result: ParsedStrategy = {
      fileName,
      title: '',
      source: [],
      promptContent: '',
      coreLogic: '',
      variables: new Map(),
      conditions: [],
      featureGates: [],
      designIntent: [],
      parameters: new Map(),
      failureModes: [],
    }

    const lines = content.split('\n')
    let currentSection = ''
    let sectionContent: string[] = []

    const flushSection = (): void => {
      if (currentSection === '') return
      const text = sectionContent.join('\n').trim()

      switch (currentSection) {
        case '来源':
          result.source = sectionContent.filter(l => l.startsWith('-')).map(l => l.replace(/^-\s*/, ''))
          break
        case '提示词原文':
          result.promptContent = text
          break
        case '核心逻辑':
          result.coreLogic = text
          break
        case '变量说明':
          this.parseVariables(sectionContent, result.variables)
          break
        case '条件分支':
          this.parseConditions(sectionContent, result.conditions)
          break
        case 'Feature Gate':
          this.parseFeatureGates(sectionContent, result.featureGates)
          break
        case '设计意图':
          result.designIntent = sectionContent.filter(l => l.startsWith('-')).map(l => l.replace(/^-\s*/, ''))
          break
        case '关键参数':
          this.parseParameters(sectionContent, result.parameters)
          break
        case '失败模式':
          result.failureModes = sectionContent.filter(l => l.startsWith('-')).map(l => l.replace(/^-\s*/, ''))
          break
      }

      sectionContent = []
    }

    for (const line of lines) {
      // 一级标题
      const h1Match = line.match(/^#\s+(.+)$/)
      if (h1Match) {
        flushSection()
        currentSection = ''
        result.title = (h1Match[1] ?? '').trim()
        continue
      }

      // 二级标题
      const h2Match = line.match(/^##\s+(.+)$/)
      if (h2Match) {
        flushSection()
        currentSection = (h2Match[1] ?? '').trim()
        continue
      }

      // 内容行
      sectionContent.push(line)
    }

    // 处理最后一个 section
    flushSection()

    return result
  }

  /**
   * 解析变量说明
   *
   * 格式：- `${VAR}`：描述 或 - ${VAR}: 描述
   */
  private parseVariables(lines: string[], variables: Map<string, string>): void {
    for (const line of lines) {
      // 匹配 - `${VAR}`：描述 或 - ${VAR}: 描述 或 - `${VAR}`：描述
      const match = line.match(/^-\s*`?\$\{(\w+)\}`?\s*[：:]\s*(.+)$/)
      if (match) {
        variables.set(match[1] ?? '', (match[2] ?? '').trim())
      }
    }
  }

  /**
   * 解析条件分支
   *
   * 格式：- **条件描述**：`conditionExpression` → 内容
   * 或：- conditionExpression → 内容
   */
  private parseConditions(lines: string[], conditions: ConditionBranch[]): void {
    for (const line of lines) {
      // 格式1：- **描述**：`condition` → 内容
      const match1 = line.match(/^-\s*\*\*(.+?)\*\*\s*[：:]\s*`?(.+?)`?\s*→\s*(.+)$/)
      if (match1) {
        conditions.push({
          condition: (match1[2] ?? '').trim(),
          content: (match1[3] ?? '').trim(),
        })
        continue
      }

      // 格式2：- condition → 内容
      const match2 = line.match(/^-\s*(.+?)\s*→\s*(.+)$/)
      if (match2) {
        conditions.push({
          condition: (match2[1] ?? '').trim(),
          content: (match2[2] ?? '').trim(),
        })
      }
    }
  }

  /**
   * 解析 Feature Gate
   *
   * 格式：- 无 或 - featureFlagName
   */
  private parseFeatureGates(lines: string[], featureGates: string[]): void {
    for (const line of lines) {
      const trimmed = line.replace(/^-\s*/, '').trim()
      if (trimmed && trimmed !== '无' && trimmed !== 'none') {
        // 提取功能标志名（可能在更复杂的描述中）
        // 如 "outputStyleConfig.keepCodingInstructions：当..."
        const colonIdx = trimmed.indexOf('：')
        const colonIdxEn = trimmed.indexOf(':')
        const firstColon = colonIdx !== -1 ? colonIdx : colonIdxEn
        if (firstColon !== -1) {
          featureGates.push(trimmed.slice(0, firstColon).trim())
        } else {
          featureGates.push(trimmed)
        }
      }
    }
  }

  /**
   * 解析关键参数
   *
   * 支持两种格式：
   * 1. - param: value # 说明（有值和注释）
   * 2. - param # 说明（无值，只有注释）
   * 3. - param: value（有值无注释）
   */
  private parseParameters(lines: string[], parameters: Map<string, ParameterValue>): void {
    for (const line of lines) {
      // 格式1：- param: value # 说明
      const matchWithValue = line.match(/^-\s*(\S+(?:\.\S+)*\??)\s*:\s*(.+?)(?:\s*#\s*(.+))?$/)
      if (matchWithValue) {
        parameters.set(matchWithValue[1] ?? '', {
          value: (matchWithValue[2] ?? '').trim(),
          comment: matchWithValue[3]?.trim() ?? '',
        })
        continue
      }

      // 格式2：- param # 说明（无冒号分隔的值）
      const matchNoValue = line.match(/^-\s*(\S+(?:\.\S+)*\??)(?:\s*#\s*(.+))?$/)
      if (matchNoValue) {
        parameters.set(matchNoValue[1] ?? '', {
          value: '',
          comment: matchNoValue[2]?.trim() ?? '',
        })
      }
    }
  }

  // ─── 变量插值 ────────────────────────────────────────────

  /**
   * 将模板中的 ${variableName} 占位符替换为实际值
   *
   * 未匹配的变量保持原样（不删除），确保缺失变量不会导致提示词损坏。
   *
   * @param template - 包含 ${VAR} 占位符的模板字符串
   * @param variables - 变量名 → 值的映射
   * @returns 插值后的字符串
   */
  renderTemplate(template: string, variables: Record<string, string>): string {
    return template.replace(/\$\{(\w+)\}/g, (match, key: string) => {
      return variables[key] ?? match
    })
  }

  /**
   * 支持点分路径的变量插值（如 ${MACRO.ISSUES_EXPLAINER}）
   *
   * @param template - 包含 ${VAR.SUB} 占位符的模板字符串
   * @param variables - 变量名 → 值的映射
   * @returns 插值后的字符串
   */
  renderTemplateDeep(template: string, variables: Record<string, string>): string {
    return template.replace(/\$\{([\w.]+)\}/g, (match, key: string) => {
      return variables[key] ?? match
    })
  }

  // ─── 条件求值 ────────────────────────────────────────────

  /**
   * 求值条件表达式
   *
   * 支持的条件格式：
   * - `userType === 'ant'` → 检查 context.params.userType
   * - `feature.VERIFICATION_AGENT` → 检查 context.params.feature?.VERIFICATION_AGENT
   * - `process.env.USER_TYPE === 'ant'` → 检查 context.params.userType
   * - `有 outputStyleConfig` → 检查 context.params.outputStyleConfig 是否存在
   * - `无 outputStyleConfig` → 检查 context.params.outputStyleConfig 是否不存在
   *
   * @param condition - 条件表达式字符串
   * @param context - 执行上下文
   * @returns 条件是否满足
   */
  evaluateCondition(condition: string, context: SkillContext): boolean {
    const params = context.params

    // "有 XXX" 格式：检查参数是否存在且非空
    const hasMatch = condition.match(/^有\s+(\w+)$/)
    if (hasMatch) {
      const key = hasMatch[1] ?? ''
      if (!key) return true
      return params[key] != null && params[key] !== false
    }

    // "无 XXX" 格式：检查参数是否不存在或为空
    const noMatch = condition.match(/^无\s+(\w+)$/)
    if (noMatch) {
      const key = noMatch[1] ?? ''
      if (!key) return true
      return params[key] == null || params[key] === false
    }

    // `process.env.USER_TYPE === 'value'` 格式
    const envMatch = condition.match(/^process\.env\.(\w+)\s*===?\s*['"](.+?)['"]$/)
    if (envMatch) {
      const envKey = envMatch[1] ?? ''
      const envValue = envMatch[2] ?? ''
      if (!envKey) return true
      const actualValue = params[envKey]
      return String(actualValue) === envValue
    }

    // `variable === 'value'` 格式
    const strictEqualMatch = condition.match(/^(\w+)\s*===?\s*['"](.+?)['"]$/)
    if (strictEqualMatch) {
      const key = strictEqualMatch[1] ?? ''
      const expectedValue = strictEqualMatch[2] ?? ''
      if (!key) return true
      const actualValue = params[key]
      return String(actualValue) === expectedValue
    }

    // `feature.FLAG` 格式：检查功能标志
    const featureMatch = condition.match(/^feature\.(\w+)$/)
    if (featureMatch) {
      const flag = featureMatch[1] ?? ''
      if (!flag) return true
      const features = params.feature as Record<string, unknown> | undefined
      return features?.[flag] === true
    }

    // `variable !== 'value'` 格式
    const notEqualMatch = condition.match(/^(\w+)\s*!==?\s*['"](.+?)['"]$/)
    if (notEqualMatch) {
      const key = notEqualMatch[1] ?? ''
      const expectedValue = notEqualMatch[2] ?? ''
      if (!key) return true
      const actualValue = params[key]
      return String(actualValue) !== expectedValue
    }

    // 兜底：尝试将条件作为 params 的 key 检查真值
    const simpleKey = condition.trim()
    if (params[simpleKey] != null) {
      return Boolean(params[simpleKey])
    }

    // 无法解析的条件默认返回 true（宽松策略，避免因条件解析失败而丢失内容）
    return true
  }

  // ─── 按需执行 ────────────────────────────────────────────

  /**
   * 默认的 shouldExecute 实现：总是返回 true
   * 子类可以覆盖此方法来实现按需执行逻辑
   */
  shouldExecute(_context: import('../types/context.js').SkillContext): boolean {
    return true
  }

  // ─── 核心执行 ────────────────────────────────────────────

  /**
   * 执行策略
   *
   * 1. 遍历所有已加载的策略
   * 2. 对每个策略，检查 Feature Gate 和条件
   * 3. 通过条件的策略，进行变量插值
   * 4. 收集所有提示词片段或规则
   * 5. 组装为输出
   */
  execute(context: SkillContext): SkillResult {
    const startTime = Date.now()

    try {
      // S4: 如果没有加载策略文件，尝试使用 bundled prompt
      if (this.parsedStrategies.size === 0) {
        const bundledPrompt = BUNDLED_SKILL_PROMPTS[this.id]
        if (bundledPrompt) {
          return this.executeBundledPrompt(bundledPrompt, context, startTime)
        }
      }

      if (this.strategyType === 'prompt') {
        return this.executePromptStrategy(context, startTime)
      } else {
        return this.executeRulesStrategy(context, startTime)
      }
    } catch (err) {
      logger.warn('操作失败，返回降级结果', { error: err instanceof Error ? err.message : String(err) })
      // P1-B 同类修复：安全处理非 Error 类型异常
      const errorMessage = err instanceof Error ? err.message : String(err)
      const errorStack = err instanceof Error ? err.stack : undefined
      const skillError: SkillError = {
        code: 'MARKDOWN_STRATEGY_EXECUTION_ERROR',
        message: errorMessage,
        recoverable: true,
        details: { stack: errorStack },
      }

      return {
        skillId: this.id,
        success: false,
        output: null,
        duration: Date.now() - startTime,
        error: skillError,
      }
    }
  }

  /**
   * S4: 执行 bundled prompt（从 bundled-skill-prompts.ts 获取）
   *
   * 当没有策略文件时，使用预定义的 bundled prompt 作为可执行内容。
   * 返回 ContentBlockParam[] 格式的输出，而非元数据。
   *
   * @param prompt - bundled prompt 内容
   * @param context - 执行上下文
   * @param startTime - 开始时间
   * @returns Skill 执行结果
   */
  private executeBundledPrompt(prompt: string, context: SkillContext, startTime: number): SkillResult {
    // 构建变量映射
    const variables = this.buildVariableMap(context)

    // 变量插值
    const renderedPrompt = this.renderTemplateDeep(prompt, variables)

    // 构建 ContentBlockParam[] 格式的输出
    const contentBlocks: ContentBlockParam[] = [
      {
        type: 'text',
        text: renderedPrompt,
      },
    ]

    const output: PromptStrategyOutput = {
      promptSections: [{
        name: this.id,
        content: renderedPrompt,
        isStatic: true,
      }],
      parameters: {},
      failureModes: [],
      assembledPrompt: renderedPrompt,
    }

    return {
      skillId: this.id,
      success: true,
      output: {
        ...output,
        contentBlocks,
      },
      duration: Date.now() - startTime,
    }
  }

  /**
   * 执行提示词策略
   */
  private executePromptStrategy(context: SkillContext, startTime: number): SkillResult {
    const promptSections: PromptSection[] = []
    const allParameters: Record<string, ParameterValue> = {}
    const allFailureModes: string[] = []
    const assembledParts: string[] = []

    // 构建变量映射
    const variables = this.buildVariableMap(context)

    // 确定遍历顺序
    const orderedFiles = this.getOrderedFiles()

    for (const fileName of orderedFiles) {
      const strategy = this.parsedStrategies.get(fileName)
      if (!strategy) continue

      // 检查 Feature Gate
      if (!this.checkFeatureGates(strategy, context)) {
        continue
      }

      // 检查条件分支
      if (!this.checkConditions(strategy, context)) {
        continue
      }

      // 变量插值
      const renderedContent = this.renderTemplateDeep(strategy.promptContent, variables)

      // 判断是否为静态区（边界标记之前）
      const isStatic = this.isStaticSection(strategy)

      const sectionName = strategy.title || fileName.replace(/\.md$/, '')

      promptSections.push({
        name: sectionName,
        content: renderedContent,
        isStatic,
      })

      assembledParts.push(renderedContent)

      // 收集参数
      for (const [key, value] of strategy.parameters) {
        allParameters[key] = value
      }

      // 收集失败模式
      allFailureModes.push(...strategy.failureModes)
    }

    const output: PromptStrategyOutput = {
      promptSections,
      parameters: allParameters,
      failureModes: allFailureModes,
      assembledPrompt: assembledParts.join('\n\n'),
    }

    return {
      skillId: this.id,
      success: true,
      output,
      duration: Date.now() - startTime,
    }
  }

  /**
   * 执行规则策略
   */
  private executeRulesStrategy(context: SkillContext, startTime: number): SkillResult {
    const rules: RuleEntry[] = []
    const allParameters: Record<string, ParameterValue> = {}
    const allFailureModes: string[] = []

    // 构建变量映射
    const variables = this.buildVariableMap(context)

    // 确定遍历顺序
    const orderedFiles = this.getOrderedFiles()

    for (const fileName of orderedFiles) {
      const strategy = this.parsedStrategies.get(fileName)
      if (!strategy) continue

      // 检查 Feature Gate
      if (!this.checkFeatureGates(strategy, context)) {
        continue
      }

      // 检查条件分支
      if (!this.checkConditions(strategy, context)) {
        continue
      }

      const ruleName = strategy.title || fileName.replace(/\.md$/, '')

      // 变量插值核心逻辑
      const renderedLogic = this.renderTemplateDeep(strategy.coreLogic, variables)

      // 查找适用的条件
      let applicableCondition: string | undefined
      for (const cond of strategy.conditions) {
        if (this.evaluateCondition(cond.condition, context)) {
          applicableCondition = cond.condition
          break
        }
      }

      rules.push({
        name: ruleName,
        logic: renderedLogic,
        condition: applicableCondition,
        source: fileName,
      })

      // 收集参数
      for (const [key, value] of strategy.parameters) {
        allParameters[key] = value
      }

      // 收集失败模式
      allFailureModes.push(...strategy.failureModes)
    }

    const output: RulesStrategyOutput = {
      rules,
      parameters: allParameters,
      failureModes: allFailureModes,
    }

    return {
      skillId: this.id,
      success: true,
      output,
      duration: Date.now() - startTime,
    }
  }

  // ─── 辅助方法 ────────────────────────────────────────────

  /**
   * 从上下文构建变量映射
   *
   * 将 context.params 中的值转换为字符串映射，供变量插值使用。
   */
  private buildVariableMap(context: SkillContext): Record<string, string> {
    const variables: Record<string, string> = {}

    for (const [key, value] of Object.entries(context.params)) {
      if (typeof value === 'string') {
        variables[key] = value
      } else if (value != null) {
        variables[key] = String(value)
      }
    }

    return variables
  }

  /**
   * 获取有序的策略文件列表
   *
   * 如果配置了 sectionOrder，按其顺序排列；
   * 否则按文件名字母顺序排列。
   */
  private getOrderedFiles(): string[] {
    const allFiles = Array.from(this.parsedStrategies.keys())

    if (this.sectionOrder.length === 0) {
      return allFiles.sort()
    }

    // 按 sectionOrder 排序，未在列表中的文件追加到末尾
    const ordered: string[] = []
    const remaining = new Set(allFiles)

    for (const sectionName of this.sectionOrder) {
      const fileName = sectionName.endsWith('.md') ? sectionName : `${sectionName}.md`
      if (remaining.has(fileName)) {
        ordered.push(fileName)
        remaining.delete(fileName)
      }
    }

    // 追加未在 sectionOrder 中的文件
    for (const file of remaining) {
      ordered.push(file)
    }

    return ordered
  }

  /**
   * 检查 Feature Gate 是否通过
   *
   * 如果策略的 Feature Gate 列表为空或包含"无"，则始终通过。
   * 否则检查 context.params 中对应的功能标志是否为 true。
   */
  private checkFeatureGates(strategy: ParsedStrategy, context: SkillContext): boolean {
    if (strategy.featureGates.length === 0) {
      return true
    }

    for (const gate of strategy.featureGates) {
      // 解析点分路径（如 outputStyleConfig.keepCodingInstructions）
      const parts = gate.split('.')
      let current: unknown = context.params

      for (const part of parts) {
        if (current == null || typeof current !== 'object') {
          return false
        }
        current = (current as Record<string, unknown>)[part]
      }

      // 如果最终值为 false，则 Gate 不通过
      if (current === false) {
        return false
      }
    }

    return true
  }

  /**
   * 检查条件分支
   *
   * 如果策略有条件分支，检查是否有至少一个条件满足。
   * 无条件分支的策略始终通过。
   */
  private checkConditions(strategy: ParsedStrategy, context: SkillContext): boolean {
    if (strategy.conditions.length === 0) {
      return true
    }

    // 至少一个条件满足即通过
    return strategy.conditions.some(cond =>
      this.evaluateCondition(cond.condition, context)
    )
  }

  /**
   * 判断策略是否属于静态区
   *
   * 根据来源信息中的"缓存区域"标记判断。
   */
  private isStaticSection(strategy: ParsedStrategy): boolean {
    // 检查来源信息中是否有缓存区域标记
    const cacheInfo = strategy.source.find(s => s.includes('缓存区域'))
    if (cacheInfo) {
      return cacheInfo.includes('静态区')
    }

    // 如果配置了边界标记，检查文件名是否在边界标记之前
    if (this.boundaryMarker) {
      const boundaryIndex = this.sectionOrder.indexOf(this.boundaryMarker)
      if (boundaryIndex !== -1) {
        const fileName = strategy.fileName.replace(/\.md$/, '')
        const fileIndex = this.sectionOrder.indexOf(fileName)
        return fileIndex !== -1 && fileIndex < boundaryIndex
      }
    }

    return false
  }

  /**
   * 获取已解析的策略（用于调试和测试）
   */
  getParsedStrategies(): ReadonlyMap<string, ParsedStrategy> {
    return this.parsedStrategies
  }

  /**
   * 获取策略类型
   */
  getType(): 'prompt' | 'rules' {
    return this.strategyType
  }

  /**
   * S17: 获取可提取的文件路径列表
   *
   * 返回 subResources 中的所有路径，供 SkillTool.extractSkillFiles() 使用。
   * 这些路径是相对于 baseDir 的相对路径。
   *
   * @returns 可提取的文件路径列表
   */
  getExtractableFilePaths(): string[] {
    return [...this.subResources]
  }

  /**
   * S17: 获取策略文件目录的绝对路径
   *
   * 用于 extractSkillFiles() 时定位源文件。
   *
   * @param baseDir - 基础目录
   * @returns 策略文件目录的绝对路径
   */
  getStrategiesDirPath(baseDir: string): string {
    return path.isAbsolute(this.strategiesDir)
      ? this.strategiesDir
      : path.resolve(baseDir, this.strategiesDir)
  }
}