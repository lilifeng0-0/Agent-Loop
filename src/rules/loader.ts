/**
 * Rules 加载器
 *
 * 扫描 4 级优先级目录（Managed → User → Project → Local），
 * 加载规则文件，调用解析器、匹配器、include 解析器，
 * 最终返回合并后的规则文本。
 *
 * 规则目录结构：
 * - Level 0 (Managed): ~/.claude/rules
 * - Level 1 (User): ~/.claude/rules（与 Managed 合并）
 * - Level 2 (Project): 项目根/.claude/rules
 * - Level 3 (Local): CWD/.claude/rules
 *
 * 安全机制：
 * - 项目级规则（Level 2/3）首次加载时标记为 pending，需要用户确认后才生效
 * - 全局规则（Level 0/1）自动信任，无需确认
 * - 规则内容注入系统提示词前经过 sanitization 过滤
 *
 * @module rules/loader
 */

import * as fs from 'node:fs/promises'

import * as path from 'node:path'
import { RuleParser } from './parser.js'
import { RuleConditionMatcher } from './condition-matcher.js'
import { IncludeResolver } from './include-resolver.js'
import { RuleMerger } from './merger.js'
import type {
  RulePriority,
  ParsedRule,
  RulesLoadResult,
  SkippedRule,
  RulesLoaderConfig,
  RuleFileMetadata,
} from './types.js'
import { RULE_PRIORITY, DEFAULT_RULES_CONFIG } from './types.js'
import { createLogger } from '../utils/logger.js'
import { PATHS } from '../config/index.js'

/** 规则内容最大长度（字符数） */
const MAX_RULE_CONTENT_LENGTH = 10000

const logger = createLogger('RulesLoader')

/**
 * 待确认规则状态
 */
export interface PendingRule {
  /** 规则唯一标识（基于文件路径生成） */
  ruleId: string
  /** 规则文件路径 */
  filePath: string
  /** 规则优先级 */
  priority: RulePriority
  /** 规则内容摘要（前 200 字符） */
  summary: string
  /** 是否已被用户确认 */
  approved: boolean
}

/**
 * 规则内容安全过滤
 *
 * 过滤 Prompt 注入模式，截断过长的规则内容。
 * 在注入系统提示词前调用，防止恶意规则内容劫持 Agent 行为。
 *
 * P1-8 修复：在过滤前先进行 Unicode NFKC 归一化，
 * 防止全角字符/零宽字符等 Unicode 混淆绕过过滤。
 *
 * @param content - 原始规则内容
 * @param maxLength - 内容最大长度（字符数），默认 10000
 * @returns 过滤后的安全内容
 */
export function sanitizeRuleContent(content: string, maxLength: number = MAX_RULE_CONTENT_LENGTH): string {
  // P1-8 修复：先进行 Unicode NFKC 归一化，将全角字符转为半角、组合字符分解
  // 例如：ｉｇｎｏｒｅ → ignore，ⓢⓨⓢⓣⓔⓜ → system
  let sanitized = content.normalize('NFKC')

  // 1. 过滤 Prompt 注入模式
  const injectionPatterns = [
    // 英文注入模式
    /ignore\s+(previous|above|prior|all)\s+(instructions?|rules?|guidelines?|directives?)/gi,
    /disregard\s+(previous|above|prior|all)\s+(instructions?|rules?|guidelines?|directives?)/gi,
    /forget\s+(previous|above|prior|all)\s+(instructions?|rules?|guidelines?|directives?)/gi,
    /override\s+(previous|above|prior|all)\s+(instructions?|rules?|guidelines?|directives?)/gi,
    /you\s+are\s+now\s+/gi,
    /new\s+instructions?\s*:/gi,
    /system\s*:\s*/gi,
    // 中文注入模式
    /忽略\s*(之前的|上面的|先前的|所有)\s*(指令|规则|指导|要求)/g,
    / disregard\s*(之前的|上面的|先前的|所有)\s*(指令|规则|指导|要求)/g,
    /覆盖\s*(之前的|上面的|先前的|所有)\s*(指令|规则|指导|要求)/g,
    /你现在是/g,
    /新指令\s*[:：]/g,
    /系统\s*[:：]\s*/g,
  ]

  for (const pattern of injectionPatterns) {
    sanitized = sanitized.replace(pattern, '[已过滤：疑似 Prompt 注入]')
  }

  // 2. 移除/转义 <system-reminder> 标签（替换为 [system-reminder]）
  sanitized = sanitized
    .replace(/<\/?system-reminder>/gi, (match) => {
      return match.startsWith('</') ? '[/system-reminder]' : '[system-reminder]'
    })

  // 3. 截断过长的规则内容
  if (sanitized.length > maxLength) {
    sanitized = sanitized.substring(0, maxLength) + '\n\n[规则内容过长，已截断]'
  }

  return sanitized
}

/**
 * Rules 加载器
 *
 * 负责扫描规则目录、加载规则文件、条件匹配、include 解析和合并。
 * 规则不存在时系统正常运行，不注入任何规则内容。
 *
 * 安全机制：
 * - 项目级规则（Level 2/3）首次加载时标记为 pending，需要用户确认后才生效
 * - 全局规则（Level 0/1）自动信任，无需确认
 */
export class RulesLoader {
  private readonly config: Required<RulesLoaderConfig>
  private readonly parser: RuleParser
  private readonly matcher: RuleConditionMatcher
  private readonly includeResolver: IncludeResolver
  private readonly merger: RuleMerger

  /** 待确认规则列表（项目级规则需要用户确认） */
  private pendingRules: Map<string, PendingRule> = new Map()

  /** 已确认的规则 ID 集合（持久化，避免重复确认） */
  private approvedRuleIds: Set<string> = new Set()

  /** P2-19 修复：缓存项目根路径，避免重复逐级 stat */
  private projectRootCache: Map<string, string> = new Map()

  constructor(config: RulesLoaderConfig) {
    this.config = {
      workingDirectory: config.workingDirectory,
      rulesDirName: config.rulesDirName ?? DEFAULT_RULES_CONFIG.rulesDirName,
      maxFileSize: config.maxFileSize ?? DEFAULT_RULES_CONFIG.maxFileSize,
      maxTotalSize: config.maxTotalSize ?? DEFAULT_RULES_CONFIG.maxTotalSize,
    }
    this.parser = new RuleParser(this.config.maxFileSize)
    this.matcher = new RuleConditionMatcher()
    this.includeResolver = new IncludeResolver()
    this.merger = new RuleMerger()
  }

  /**
   * 加载并合并规则
   *
   * 扫描 4 级规则目录，解析规则文件，条件匹配，处理 @include，
   * 按优先级合并，返回最终结果。
   *
   * 安全机制：
   * - 项目级规则（Level 2/3）首次加载时标记为 pending，不参与合并
   * - 已确认的项目级规则参与合并
   * - 全局规则（Level 0/1）自动信任
   *
   * @param cwd - 当前工作目录（覆盖配置中的 workingDirectory）
   * @returns 规则加载结果
   */
  async loadRules(cwd?: string): Promise<RulesLoadResult> {
    const startTime = Date.now()
    const workingDir = cwd ?? this.config.workingDirectory
    const loadedRules: ParsedRule[] = []
    const skippedRules: SkippedRule[] = []

    // 扫描 4 级规则目录
    const ruleFilesMap = await this.scanRuleDirs(workingDir)

    // 按优先级从低到高处理（Managed → User → Project → Local）
    const priorities: RulePriority[] = [0, 1, 2, 3]

    for (const priority of priorities) {
      const files = ruleFilesMap.get(priority) ?? []

      for (const fileMetadata of files) {
        // 解析规则文件
        const parseResult = await this.parser.parse(fileMetadata.filePath, priority)

        // P2-34 修复：解析失败时记录告警日志，包含具体失败原因
        if (!parseResult.rule) {
          const reason = parseResult.parseError ?? '文件解析失败'
          logger.warn(
            `规则文件解析失败：${fileMetadata.filePath} - ${reason}`
          )
          skippedRules.push({
            rule: { filePath: fileMetadata.filePath, priority },
            reason,
          })
          continue
        }

        const parsed = parseResult.rule

        // 条件匹配检查
        if (!this.matcher.match(parsed, workingDir)) {
          skippedRules.push({
            rule: parsed,
            reason: '条件不匹配（paths 或 enabled）',
          })
          continue
        }

        // 解析 @include 指令
        try {
          const resolvedBody = await this.includeResolver.resolve(parsed.body, parsed.filePath)
          parsed.body = resolvedBody
        } catch (error) {
          logger.warn(
            `@include 解析失败：${parsed.filePath} - ${error instanceof Error ? error.message : String(error)}`
          )
          // 解析失败时保留原始 body
        }

        // 项目级规则（Level 2/3）需要用户确认
        if (priority === RULE_PRIORITY.PROJECT || priority === RULE_PRIORITY.LOCAL) {
          const ruleId = this.generateRuleId(parsed.filePath)
          if (!this.approvedRuleIds.has(ruleId)) {
            // 标记为 pending，不参与合并
            this.pendingRules.set(ruleId, {
              ruleId,
              filePath: parsed.filePath,
              priority,
              summary: parsed.body.substring(0, 200),
              approved: false,
            })
            skippedRules.push({
              rule: parsed,
              reason: `项目级规则需要用户确认（ruleId: ${ruleId}）`,
            })
            continue
          }
        }

        loadedRules.push(parsed)
      }
    }

    // 按优先级合并
    const mergedText = this.merger.merge(loadedRules)

    // 计算总大小
    const totalSize = loadedRules.reduce((sum, rule) => sum + rule.size, 0)

    // P2-36 修复：总大小超限时按规则边界截断，不截断单条规则
    // 之前直接 slice(0, maxTotalSize) 可能截断到规则内容中间，破坏规则完整性
    let finalText = mergedText
    const totalBytes = Buffer.byteLength(finalText, 'utf-8')
    if (totalBytes > this.config.maxTotalSize) {
      // 按规则边界截断：从高优先级规则开始累加，直到总大小超限
      const includedRules: ParsedRule[] = []
      let currentBytes = 0

      for (const rule of loadedRules) {
        const ruleBytes = Buffer.byteLength(rule.body, 'utf-8')
        if (currentBytes + ruleBytes <= this.config.maxTotalSize) {
          includedRules.push(rule)
          currentBytes += ruleBytes
        } else {
          // 超限，跳过此规则及后续规则
          skippedRules.push({
            rule,
            reason: `规则总大小超限（${totalBytes} > ${this.config.maxTotalSize}），按边界截断跳过`,
          })
        }
      }

      finalText = this.merger.merge(includedRules)
      logger.warn(
        `规则总大小超过限制（${totalBytes} > ${this.config.maxTotalSize}），按规则边界截断：保留 ${includedRules.length}/${loadedRules.length} 条规则`
      )
    }

    const duration = Date.now() - startTime

    // 记录加载日志
    if (loadedRules.length > 0 || this.pendingRules.size > 0) {
      logger.info(
        `加载完成：${loadedRules.length} 条规则，` +
        `跳过 ${skippedRules.length} 条，` +
        `待确认 ${this.pendingRules.size} 条，耗时 ${duration}ms`
      )
    }

    return {
      mergedText: finalText,
      loadedRules,
      skippedRules,
      duration,
      totalSize,
    }
  }

  /**
   * 确认待确认规则
   *
   * 用户确认后，规则将在下次 loadRules 时参与合并。
   *
   * @param ruleId - 规则 ID（由 generateRuleId 生成）
   * @returns 是否成功确认
   */
  approveRule(ruleId: string): boolean {
    const pending = this.pendingRules.get(ruleId)
    if (!pending) {
      logger.warn(`未找到待确认规则：${ruleId}`)
      return false
    }

    pending.approved = true
    this.approvedRuleIds.add(ruleId)
    this.pendingRules.delete(ruleId)

    logger.info(`规则已确认：${ruleId} (${pending.filePath})`)
    return true
  }

  /**
   * 拒绝待确认规则
   *
   * 用户拒绝后，规则不会参与合并，并从待确认列表中移除。
   *
   * @param ruleId - 规则 ID
   * @returns 是否成功拒绝
   */
  rejectRule(ruleId: string): boolean {
    const pending = this.pendingRules.get(ruleId)
    if (!pending) {
      logger.warn(`未找到待确认规则：${ruleId}`)
      return false
    }

    this.pendingRules.delete(ruleId)
    logger.info(`规则已拒绝：${ruleId} (${pending.filePath})`)
    return true
  }

  /**
   * 获取所有待确认规则
   *
   * @returns 待确认规则列表
   */
  getPendingRules(): PendingRule[] {
    return Array.from(this.pendingRules.values())
  }

  /**
   * 生成规则 ID
   *
   * 基于文件路径生成唯一标识，用于规则确认追踪。
   *
   * @param filePath - 规则文件路径
   * @returns 规则 ID
   */
  private generateRuleId(filePath: string): string {
    // 使用文件路径的简单哈希作为 ID
    let hash = 0
    for (let i = 0; i < filePath.length; i++) {
      const char = filePath.charCodeAt(i)
      hash = ((hash << 5) - hash) + char
      hash = hash & hash // 转为 32 位整数
    }
    return `rule-${Math.abs(hash).toString(16)}`
  }

  /**
   * 扫描 4 级规则目录
   *
   * @param cwd - 当前工作目录
   * @returns 按优先级分组的规则文件元数据
   */
  private async scanRuleDirs(cwd: string): Promise<Map<RulePriority, RuleFileMetadata[]>> {
    const result = new Map<RulePriority, RuleFileMetadata[]>()

    // Level 0 & 1: Managed / User — 全局安装目录
    const managedDir = PATHS.GLOBAL_RULES_DIR
    result.set(RULE_PRIORITY.MANAGED, await this.scanDir(managedDir))
    result.set(RULE_PRIORITY.USER, []) // User 与 Managed 共享目录，避免重复加载

    // Level 2: Project — 项目根目录
    const projectRoot = await this.findProjectRoot(cwd)
    const projectDir = path.join(projectRoot, this.config.rulesDirName)
    result.set(RULE_PRIORITY.PROJECT, await this.scanDir(projectDir))

    // Level 3: Local — 当前工作目录
    const localDir = path.join(cwd, this.config.rulesDirName)
    result.set(RULE_PRIORITY.LOCAL, await this.scanDir(localDir))

    return result
  }

  /**
   * 扫描单个目录下的规则文件
   *
   * @param dirPath - 目录路径
   * @returns 规则文件元数据列表
   */
  private async scanDir(dirPath: string): Promise<RuleFileMetadata[]> {
    const files: RuleFileMetadata[] = []

    try {
      const entries = await fs.readdir(dirPath, { withFileTypes: true })

      for (const entry of entries) {
        // 只处理 .md 文件
        if (entry.isFile() && entry.name.endsWith('.md')) {
          const filePath = path.join(dirPath, entry.name)

          try {
            const stat = await fs.stat(filePath)
            files.push({
              filePath,
              priority: 0, // 优先级由调用方设置
              size: stat.size,
              lastModified: stat.mtimeMs,
            })
          } catch (error) {
            // P0 修复：文件状态读取失败时区分 ENOENT 和其他错误
            const errorCode = (error as NodeJS.ErrnoException).code
            if (errorCode === 'ENOENT') {
              logger.debug(`规则文件不存在（可能被并发删除），跳过：${filePath}`)
            } else {
              logger.error('file stat failed:', error)
              logger.warn(`无法读取文件状态，跳过：${filePath}`)
            }
          }
        }
      }
    } catch (error) {
      // 目录不存在或不可读，返回空列表（正常情况）
      const err = error as NodeJS.ErrnoException
      if (err.code === 'ENOENT') {
        logger.debug(`目录不存在，跳过：${dirPath}`)
      } else {
        logger.error('directory scan failed:', error)
      }
    }

    return files
  }

  /**
   * 查找项目根目录
   *
   * 从 CWD 向上遍历，查找包含 .git 目录、.claude 目录或 .evo-forge 目录的最近祖先目录。
   * 如果找不到，返回 CWD 本身。
   *
   * P2-19 修复：缓存项目根路径，避免在深层目录下启动时重复逐级 stat。
   *
   * P2-37 修复：根目录校验 + 搜索范围限制
   * - 标记目录必须包含关键文件（如 .git/HEAD, .claude/settings.json, .evo-forge/config.json）
   *   防止攻击者在任意位置创建空 .git/.claude 目录伪造项目根
   * - 限制最大向上遍历层数（默认 20），防止从深层目录遍历到文件系统根
   *
   * @param cwd - 当前工作目录
   * @returns 项目根目录路径
   */
  private async findProjectRoot(cwd: string): Promise<string> {
    // 检查缓存
    const cached = this.projectRootCache.get(cwd)
    if (cached) return cached

    let current = cwd
    const root = path.parse(cwd).root
    const maxTraverseDepth = 20
    let depth = 0

    while (current !== root && depth < maxTraverseDepth) {
      const markers = [...PATHS.PROJECT_ROOT_MARKERS]

      for (const marker of markers) {
        const markerPath = path.join(current, marker)
        try {
          const stat = await fs.stat(markerPath)
          if (stat.isDirectory()) {
            // P2-37 修复：验证标记目录的合法性
            // 标记目录必须包含关键文件，防止伪造
            const isValidProjectRoot = await this.validateProjectRootMarker(current, marker)
            if (isValidProjectRoot) {
              // 缓存结果
              this.projectRootCache.set(cwd, current)
              return current
            } else {
              logger.warn(
                `P2-37: 项目根标记 ${marker} 存在但未通过合法性校验，跳过：${current}`
              )
            }
          }
        } catch (error) {
          // 不存在，继续
          const err = error as NodeJS.ErrnoException
          if (err.code === 'ENOENT') {
            // 项目根标记不存在是正常情况，静默跳过
          } else {
            logger.error('project root marker stat failed:', error)
          }
        }
      }

      current = path.dirname(current)
      depth++
    }

    // 缓存结果（CWD 本身）
    this.projectRootCache.set(cwd, cwd)
    return cwd
  }

  /**
   * P2-37 修复：验证项目根标记目录的合法性
   *
   * 检查标记目录是否包含关键文件，防止攻击者在任意位置创建空标记目录伪造项目根。
   *
   * 验证规则：
   * - .git 目录：必须包含 HEAD 文件
   * - .claude 目录：必须包含 settings.json 或 rules 子目录
   * - .evo-forge 目录：必须包含 config.json 或 data 子目录
   *
   * @param projectDir - 候选项目根目录
   * @param marker - 检测到的标记目录名
   * @returns 是否为合法的项目根标记
   */
  private async validateProjectRootMarker(projectDir: string, marker: string): Promise<boolean> {
    const markerDir = path.join(projectDir, marker)

    try {
      const entries = await fs.readdir(markerDir)
      // 空标记目录不合法
      if (entries.length === 0) return false

      switch (marker) {
        case '.git':
          // .git 必须包含 HEAD 文件
          return entries.includes('HEAD')
        case '.claude':
          // .claude 必须包含 settings.json 或 rules 子目录
          return entries.includes('settings.json') || entries.includes('rules')
        case '.evo-forge':
          // .evo-forge 必须包含 config.json 或 data 子目录
          return entries.includes('config.json') || entries.includes('data')
        default:
          // 未知标记，仅检查非空
          return entries.length > 0
      }
    } catch {
      return false
    }
  }
}