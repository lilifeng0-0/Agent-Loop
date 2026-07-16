/**
 * Behavior Institution Skill — 行为制度化策略
 *
 * 从策略文件读取行为规则，将行为规范转化为可执行的 do/don't 规则
 * 并注入到系统提示词中。
 *
 * 核心流程（7 步）：
 * 1. 识别失败模式（start-from-failures）
 * 2. 重写规则（rewrite-rules）— 将模糊描述转为 do/don't 规则
 * 3. 分层（split-layers）— 区分硬性规则 vs 风格偏好
 * 4. 升级触发器（escalation-triggers）— 定义何时升级到用户
 * 5. 诚实规则（honesty-requirement）— 不谎报结果
 * 6. 分离风格（separate-style）— 风格与行为分离
 * 7. 修剪过期规则（prune-rules）— 移除不再适用的规则
 *
 * @module skills/behavior-institution
 */

import { MarkdownStrategySkill } from './markdown-strategy-skill.js'
import type { StrategySkill, SkillId } from '../types/skill.js'
import type { SkillContext, SkillResult, SkillError } from '../types/context.js'
import type { ParsedStrategy, RuleEntry } from './markdown-strategy-skill.js'
import { createLogger } from '../utils/logger.js'
const logger = createLogger('BehaviorInstitution')

// ─── 行为规则类型 ──────────────────────────────────────────

/** 单条行为规则 */
export interface BehaviorRule {
  /** 规则唯一标识 */
  id: string
  /** 规则类型：do（必须做）、dont（禁止做）、escalate（升级到用户） */
  type: 'do' | 'dont' | 'escalate'
  /** 规则描述 */
  description: string
  /** 规则层级：hard（硬性规则）vs style（风格偏好） */
  layer: 'hard' | 'style'
  /** 升级触发条件（仅 type=escalate 时有值） */
  trigger?: string
  /** 来源策略文件名 */
  source: string
  /** P2-10 修复：规则优先级（数字越大优先级越高，默认 0） */
  priority?: number
}

/** BehaviorInstitutionSkill 的输出 */
export interface BehaviorInstitutionOutput {
  /** 所有行为规则列表 */
  rules: BehaviorRule[]
  /** 硬性规则文本（注入系统提示词） */
  hardRulesText: string
  /** 风格规则文本（可选注入） */
  styleRulesText: string
  /** 升级触发器列表 */
  escalationTriggers: string[]
}

// ─── 内置核心规则 ──────────────────────────────────────────

/**
 * 从 Claude Code section-doing-tasks.md 和 section-output-efficiency.md 提取的核心规则
 *
 * 这些规则是行为制度化的基础，对应实际观察到的模型失败模式。
 */
const CORE_RULES: BehaviorRule[] = [
  // Do 规则
  {
    id: 'do-read-before-modify',
    type: 'do',
    description: '先读代码再修改',
    layer: 'hard',
    source: 'core-doing-tasks',
  },
  {
    id: 'do-diagnose-before-switch',
    type: 'do',
    description: '失败时诊断原因再换方案',
    layer: 'hard',
    source: 'core-doing-tasks',
  },
  {
    id: 'do-verify-implementation',
    type: 'do',
    description: '验证实现是否真正工作',
    layer: 'hard',
    source: 'core-doing-tasks',
  },
  {
    id: 'do-report-honestly',
    type: 'do',
    description: '如实报告结果',
    layer: 'hard',
    source: 'core-doing-tasks',
  },
  // Don't 规则
  {
    id: 'dont-add-unrequested-features',
    type: 'dont',
    description: '不添加未要求的功能',
    layer: 'hard',
    source: 'core-doing-tasks',
  },
  {
    id: 'dont-design-for-hypothetical',
    type: 'dont',
    description: '不为假设的未来需求设计',
    layer: 'hard',
    source: 'core-doing-tasks',
  },
  {
    id: 'dont-falsify-test-results',
    type: 'dont',
    description: '不谎报测试结果',
    layer: 'hard',
    source: 'core-honesty-requirement',
  },
  {
    id: 'dont-repeat-rejected-calls',
    type: 'dont',
    description: '不重复被拒绝的工具调用',
    layer: 'hard',
    source: 'core-doing-tasks',
  },
]


// ─── BehaviorInstitutionSkill 实现 ──────────────────────────

/**
 * BehaviorInstitutionSkill — 行为制度化策略
 *
 * 从 behavior-institutionalization 策略文件读取行为规则，
 * 将行为规范转化为可执行的 do/don't 规则并注入到系统提示词中。
 *
 * 使用 MarkdownStrategySkill 作为底层策略文件解析器，
 * 在其基础上增加行为规则的结构化转换和文本组装。
 *
 * @example
 * ```typescript
 * const skill = new BehaviorInstitutionSkill()
 * await skill.loadStrategies(process.cwd())
 * const result = skill.execute(context)
 * // result.output: BehaviorInstitutionOutput
 * ```
 */
export class BehaviorInstitutionSkill implements StrategySkill {
  readonly id: SkillId = 'behavior-institutionalization'
  readonly version = 1
  readonly description = '行为制度化：将行为规范转化为可执行的 do/don\'t 规则并注入系统提示词'
  readonly subResources: string[] = []

  /** 底层 Markdown 策略执行器 */
  private readonly markdownSkill: MarkdownStrategySkill

  /** 策略文件加载顺序（对应 7 步流程） */
  private static readonly SECTION_ORDER = [
    'start-from-failures',
    'rewrite-rules',
    'split-layers',
    'escalation-triggers',
    'honesty-requirement',
    'separate-style',
    'prune-rules',
  ]

  /** 策略文件目录（相对于项目根目录） */
  private static readonly STRATEGIES_DIR =
    'skills/behavior-institutionalization/strategies'

  constructor() {
    this.markdownSkill = new MarkdownStrategySkill({
      id: 'behavior-institutionalization',
      description: this.description,
      strategiesDir: BehaviorInstitutionSkill.STRATEGIES_DIR,
      type: 'rules',
      sectionOrder: BehaviorInstitutionSkill.SECTION_ORDER,
    })
  }

  // ─── 策略文件加载 ──────────────────────────────────────

  /**
   * 从策略目录加载所有 .md 策略文件
   *
   * @param baseDir - 项目根目录，用于解析相对路径
   */
  async loadStrategies(baseDir: string): Promise<void> {
    await this.markdownSkill.loadStrategies(baseDir)

    // 同步 subResources
    for (const res of this.markdownSkill.subResources) {
      if (!this.subResources.includes(res)) {
        this.subResources.push(res)
      }
    }
  }

  // ─── 核心执行 ──────────────────────────────────────────

  /**
   * 按需执行：只在有行为规则需要注入时才执行
   *
   * 首轮迭代总是执行（确保规则被注入）。
   * 后续迭代中，每 5 轮执行一次，确保规则保持最新。
   * 保守策略：宁可多执行一次，也不要漏掉规则注入。
   */
  shouldExecute(context: SkillContext): boolean {
    // 首轮迭代总是执行（确保规则被注入）
    if (context.turnIndex === 0) return true

    // 后续迭代中，每 5 轮执行一次，确保规则保持最新
    return context.turnIndex % 5 === 0
  }

  /**
   * 执行行为制度化策略
   *
   * 流程：
   * 1. 通过 MarkdownStrategySkill 解析策略文件，获取规则列表
   * 2. 将规则列表转化为结构化的 BehaviorRule
   * 3. 合并内置核心规则
   * 4. 按层级分类，组装注入文本
   */
  execute(context: SkillContext): SkillResult {
    const startTime = Date.now()

    try {
      // 1. 执行底层 Markdown 策略，获取原始规则
      const mdResult = this.markdownSkill.execute(context)

      if (!mdResult.success || !mdResult.output) {
        const error: SkillError = {
          code: 'BEHAVIOR_INSTITUTION_STRATEGY_LOAD_FAILED',
          message: '底层 Markdown 策略执行失败',
          recoverable: true,
          details: mdResult.error,
        }
        return {
          skillId: this.id,
          success: false,
          output: null,
          duration: Date.now() - startTime,
          error,
        }
      }

      // 2. 从 RulesStrategyOutput 中提取规则
      const mdOutput = mdResult.output as {
        rules: RuleEntry[]
        parameters: Record<string, unknown>
        failureModes: string[]
      }

      // 3. 将策略规则转化为行为规则
      const strategyRules = this.convertToBehaviorRules(mdOutput.rules)

      // 4. 合并内置核心规则（去重）
      const allRules = this.mergeRules(CORE_RULES, strategyRules)

      // 5. 按层级分类
      const hardRules = allRules.filter(r => r.layer === 'hard')
      const styleRules = allRules.filter(r => r.layer === 'style')
      const escalationRules = allRules.filter(r => r.type === 'escalate')

      // 6. 组装输出文本
      const hardRulesText = this.formatRulesText(hardRules, '行为规则')
      const styleRulesText = this.formatRulesText(styleRules, '风格偏好')
      const escalationTriggers = escalationRules
        .filter(r => r.trigger)
        .map(r => r.trigger!)

      const output: BehaviorInstitutionOutput = {
        rules: allRules,
        hardRulesText,
        styleRulesText,
        escalationTriggers,
      }

      // 7. 记录执行日志
      context.logger.log({
        timestamp: Date.now(),
        skillId: this.id,
        eventType: 'behavior-institution-executed',
        input: { ruleCount: allRules.length },
        output: {
          hardCount: hardRules.length,
          styleCount: styleRules.length,
          escalationCount: escalationTriggers.length,
        },
        duration: Date.now() - startTime,
      })

      return {
        skillId: this.id,
        success: true,
        output,
        duration: Date.now() - startTime,
        // 当没有规则需要注入时，标记为无意义
        meaningful: allRules.length > 0,
      }
    } catch (err) {
      logger.warn('操作失败，返回降级结果', { error: err instanceof Error ? err.message : String(err) })
      // P1-B 同类修复：安全处理非 Error 类型异常
      const errorMessage = err instanceof Error ? err.message : String(err)
      const errorStack = err instanceof Error ? err.stack : undefined
      const skillError: SkillError = {
        code: 'BEHAVIOR_INSTITUTION_EXECUTION_ERROR',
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

  // ─── 规则转换 ──────────────────────────────────────────

  /**
   * 将 MarkdownStrategySkill 的 RuleEntry 转换为 BehaviorRule
   *
   * 根据规则来源策略文件的类型，推断规则类型和层级：
   * - escalation-triggers → type=escalate, layer=hard
   * - honesty-requirement → type=dont, layer=hard
   * - separate-style → layer=style
   * - 其他 → 根据 coreLogic 内容推断
   */
  private convertToBehaviorRules(entries: RuleEntry[]): BehaviorRule[] {
    const rules: BehaviorRule[] = []

    for (const entry of entries) {
      const sourceName = entry.source.replace(/\.md$/, '')
      const { type, layer } = this.inferRuleTypeAndLayer(sourceName, entry.logic)

      rules.push({
        id: this.generateRuleId(sourceName, entry.name),
        type,
        description: this.extractDescription(entry.logic),
        layer,
        trigger: type === 'escalate' ? entry.condition : undefined,
        source: entry.source,
      })
    }

    return rules
  }

  /**
   * 根据策略来源推断规则类型和层级
   */
  private inferRuleTypeAndLayer(
    sourceName: string,
    logic: string
  ): { type: BehaviorRule['type']; layer: BehaviorRule['layer'] } {
    // escalation-triggers → escalate + hard
    if (sourceName === 'escalation-triggers') {
      return { type: 'escalate', layer: 'hard' }
    }

    // honesty-requirement → dont + hard
    if (sourceName === 'honesty-requirement') {
      return { type: 'dont', layer: 'hard' }
    }

    // separate-style → 根据 logic 推断类型，但层级为 style
    if (sourceName === 'separate-style') {
      return { type: this.inferTypeFromLogic(logic), layer: 'style' }
    }

    // prune-rules → dont + hard
    if (sourceName === 'prune-rules') {
      return { type: 'dont', layer: 'hard' }
    }

    // 其他策略：根据逻辑内容推断
    return {
      type: this.inferTypeFromLogic(logic),
      layer: 'hard',
    }
  }

  /**
   * 从规则逻辑文本推断规则类型
   *
   * 启发式规则：
   * - 包含"不"/"禁止"/"不要" → dont
   * - 包含"必须"/"应该"/"确认" → do
   * - 包含"升级"/"触发"/"确认" → escalate
   * - 默认 → do
   */
  private inferTypeFromLogic(logic: string): BehaviorRule['type'] {
    if (/不|禁止|不要|不得|避免/.test(logic)) {
      return 'dont'
    }
    if (/升级|触发|确认|询问|批准/.test(logic)) {
      return 'escalate'
    }
    if (/必须|应该|需要|确保/.test(logic)) {
      return 'do'
    }
    return 'do'
  }

  /**
   * 从规则逻辑中提取简短描述
   *
   * 取核心逻辑的第一句话作为描述
   */
  private extractDescription(logic: string): string {
    // 去除编号前缀（如 "1)"、"1."）
    const cleaned = logic.replace(/^\d+[).]\s*/, '').trim()
    // 取第一个句号/分号前的内容
    const firstSentence = cleaned.split(/[。；.;]/)[0] ?? ''
    return firstSentence.length > 120
      ? firstSentence.slice(0, 117) + '...'
      : firstSentence
  }

  /**
   * 生成规则 ID
   *
   * 格式：{sourceName}-{ruleName}（kebab-case）
   */
  private generateRuleId(sourceName: string, ruleName: string): string {
    const normalized = `${sourceName}-${ruleName}`
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
      .replace(/^-|-$/g, '')
    return normalized
  }

  // ─── 规则合并 ──────────────────────────────────────────

  /**
   * 合并内置核心规则和策略规则
   *
   * 去重策略：按 description 相同去重，内置规则优先
   *
   * P2-10 修复：合并后按优先级排序，确保规则应用顺序确定。
   * 排序规则：
   * 1. 按 priority 降序（优先级高的先应用）
   * 2. priority 相同时，hard 规则优先于 style 规则
   * 3. 同层级内，dont 规则优先于 do 规则，do 优先于 escalate
   * 4. 以上都相同时，按 id 字母序排列（确保确定性）
   */
  private mergeRules(
    coreRules: BehaviorRule[],
    strategyRules: BehaviorRule[],
  ): BehaviorRule[] {
    const seen = new Set<string>()
    const merged: BehaviorRule[] = []

    // 内置规则优先
    for (const rule of coreRules) {
      const key = rule.description
      if (!seen.has(key)) {
        seen.add(key)
        merged.push(rule)
      }
    }

    // 策略规则补充
    for (const rule of strategyRules) {
      const key = rule.description
      if (!seen.has(key)) {
        seen.add(key)
        merged.push(rule)
      }
    }

    // P2-10 修复：按优先级排序，确保规则应用顺序确定
    const typeOrder: Record<BehaviorRule['type'], number> = {
      dont: 3,
      do: 2,
      escalate: 1,
    }
    const layerOrder: Record<BehaviorRule['layer'], number> = {
      hard: 2,
      style: 1,
    }

    merged.sort((a, b) => {
      // 1. 按 priority 降序
      const priorityDiff = (b.priority ?? 0) - (a.priority ?? 0)
      if (priorityDiff !== 0) return priorityDiff

      // 2. 按 layer 降序（hard 优先）
      const layerDiff = (layerOrder[b.layer] ?? 0) - (layerOrder[a.layer] ?? 0)
      if (layerDiff !== 0) return layerDiff

      // 3. 按 type 降序（dont > do > escalate）
      const typeDiff = (typeOrder[b.type] ?? 0) - (typeOrder[a.type] ?? 0)
      if (typeDiff !== 0) return typeDiff

      // 4. 按 id 字母序（确保确定性）
      return a.id.localeCompare(b.id)
    })

    return merged
  }


  // ─── 文本组装 ──────────────────────────────────────────

  /**
   * 将规则列表格式化为可注入系统提示词的文本
   *
   * 格式：
   * ```
   * ## {sectionTitle}
   *
   * ### Do（必须遵守）
   * - 先读代码再修改
   * - ...
   *
   * ### Don't（禁止行为）
   * - 不添加未要求的功能
   * - ...
   *
   * ### Escalate（升级触发）
   * - [触发条件] → 升级到用户确认
   * ```
   */
  private formatRulesText(rules: BehaviorRule[], sectionTitle: string): string {
    if (rules.length === 0) return ''

    const lines: string[] = [`## ${sectionTitle}`, '']

    // 按类型分组
    const doRules = rules.filter(r => r.type === 'do')
    const dontRules = rules.filter(r => r.type === 'dont')
    const escalateRules = rules.filter(r => r.type === 'escalate')

    if (doRules.length > 0) {
      lines.push('### Do（必须遵守）')
      for (const rule of doRules) {
        lines.push(`- ${rule.description}`)
      }
      lines.push('')
    }

    if (dontRules.length > 0) {
      lines.push("### Don't（禁止行为）")
      for (const rule of dontRules) {
        lines.push(`- ${rule.description}`)
      }
      lines.push('')
    }

    if (escalateRules.length > 0) {
      lines.push('### Escalate（升级触发）')
      for (const rule of escalateRules) {
        const trigger = rule.trigger ?? rule.description
        lines.push(`- ${trigger} → 升级到用户确认`)
      }
      lines.push('')
    }

    return lines.join('\n')
  }

  // ─── 调试接口 ──────────────────────────────────────────

  /**
   * 获取底层 MarkdownStrategySkill 的已解析策略
   */
  getParsedStrategies(): ReadonlyMap<string, ParsedStrategy> {
    return this.markdownSkill.getParsedStrategies()
  }

  /**
   * 获取内置核心规则（只读副本）
   */
  getCoreRules(): ReadonlyArray<BehaviorRule> {
    return [...CORE_RULES]
  }
}