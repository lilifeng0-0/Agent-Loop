/**
 * FineGrainedPermission — 细粒度权限评估器
 *
 * 支持 permission + pattern 二维匹配的权限系统，
 * 实现"允许编辑所有文件但拒绝 .env 文件"等细粒度控制。
 *
 * 参考 MiMo Code opencode 的权限评估模型：
 * - evaluate.ts: permission × pattern 二维匹配，last-match-wins
 * - config/permission.ts: Rule = Action | Object，Object 支持 per-pattern 规则
 *
 * 评估逻辑：
 * 1. 按 priority 降序排列规则
 * 2. 对每条规则，检查 permission 是否匹配（支持通配符 *）
 * 3. 如果 pattern 存在，检查 targetPath 是否匹配 pattern（minimatch 风格 glob）
 * 4. 第一条匹配的规则决定结果（first-match-wins）
 * 5. 无匹配规则时默认 ask
 *
 * @module skills/fine-grained-permission
 */

import type { ToolDefinition } from '../types/message.js'
import type { BashClassifier, ClassifierDecision, ApprovalMode } from './bash-classifier.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('FineGrainedPermission')

// ─── 类型定义 ─────────────────────────────────────────────────

/** 权限规则 — 支持 permission + pattern 二维匹配 */
export interface PermissionRule {
  /** 权限类别：工具名或类别（如 edit, bash, read, web, external_directory） */
  permission: string
  /** 路径模式: glob 匹配 (如 *.env, src/**, .git/**) */
  pattern?: string
  /** 决策：allow / deny / ask */
  decision: 'allow' | 'deny' | 'ask'
  /** 优先级（数字越大优先级越高，默认 0） */
  priority?: number
  /** 审批模式：static（静态规则）/ classifier（LLM 分类器）/ manual（人工审批） */
  approvalMode?: ApprovalMode
}

/** 权限评估结果 */
export interface PermissionDecision {
  /** 最终决策 */
  action: 'allow' | 'deny' | 'ask'
  /** 匹配到的规则 */
  matchedRule?: PermissionRule
  /** 决策原因 */
  reason?: string
  /** 分类器决策（如果使用了分类器路径） */
  classifierDecision?: ClassifierDecision
}

// ─── Glob 匹配工具 ────────────────────────────────────────────

/**
 * 简易 minimatch 风格的 glob 匹配
 *
 * 支持的模式：
 * - `*` — 匹配除路径分隔符外的任意字符
 * - `**` — 匹配任意路径段（包括跨目录）
 * - `?` — 匹配单个字符
 * - `{a,b}` — 匹配 a 或 b
 * - 普通字符 — 精确匹配
 *
 * 不引入外部依赖，自行实现核心子集。
 *
 * @param str - 待匹配的字符串（通常是文件路径）
 * @param pattern - glob 模式
 * @returns 是否匹配
 */
export function globMatch(str: string, pattern: string): boolean {
  // 统一路径分隔符为 /
  const normalizedStr = str.replace(/\\/g, '/')
  const normalizedPattern = pattern.replace(/\\/g, '/')

  return globMatchCore(normalizedStr, normalizedPattern)
}

/**
 * glob 匹配核心逻辑
 *
 * 递归实现，支持 *, **, ?, {a,b} 模式。
 * ** 必须作为独立路径段出现（前后为 / 或字符串边界）。
 */
function globMatchCore(str: string, pattern: string): boolean {
  // 快速路径：精确匹配
  if (str === pattern) return true

  // 快速路径：无特殊字符
  if (!hasGlobChars(pattern)) {
    return false
  }

  // 将 glob 模式转换为正则表达式
  const regex = globToRegex(pattern)
  if (regex === null) return false

  return regex.test(str)
}

/**
 * 检查模式中是否包含 glob 特殊字符
 */
function hasGlobChars(pattern: string): boolean {
  return /[*?{[\]]/.test(pattern)
}

/**
 * 将 glob 模式转换为正则表达式
 *
 * 处理顺序：
 * 1. 转义正则特殊字符（除 *, ?, {, } 外）
 * 2. 处理双星号斜杠和斜杠双星号 — 跨目录匹配
 * 3. 处理 * — 单段匹配
 * 4. 处理 ? — 单字符匹配
 * 5. 处理 {a,b} — 分组匹配
 *
 * @returns 正则表达式，如果模式无效则返回 null
 */
function globToRegex(pattern: string): RegExp | null {
  let result = ''
  let i = 0

  while (i < pattern.length) {
    const ch = pattern[i]

    if (ch === '*') {
      // ** — 匹配任意路径（包括跨目录）
      if (i + 1 < pattern.length && pattern[i + 1] === '*') {
        // **/ — 匹配零个或多个路径段 + 分隔符
        if (i + 2 < pattern.length && pattern[i + 2] === '/') {
          result += '(?:[^/]*(?:/|$)*)*'
          i += 3
        } else if (i + 2 >= pattern.length) {
          // 模式以 ** 结尾 — 匹配剩余所有内容
          result += '.*'
          i += 2
        } else {
          // ** 后跟非 / 字符，视为两个 *
          result += '[^/]*[^/]*'
          i += 2
        }
      } else {
        // 单 * — 匹配除路径分隔符外的任意字符
        result += '[^/]*'
        i += 1
      }
    } else if (ch === '?') {
      // ? — 匹配单个非路径分隔符字符
      result += '[^/]'
      i += 1
    } else if (ch === '{') {
      // {a,b} — 分组匹配
      const closeIdx = pattern.indexOf('}', i)
      if (closeIdx === -1) {
        // 无闭合 }，按字面量处理
        result += escapeRegex(ch)
        i += 1
        continue
      }
      const inner = pattern.slice(i + 1, closeIdx)
      const alternatives = inner.split(',').map(s => s.trim())
      result += `(?:${alternatives.map(escapeRegex).join('|')})`
      i = closeIdx + 1
    } else if (ch === '[') {
      // [...] — 字符类，按字面量转义（简化处理）
      const closeIdx = pattern.indexOf(']', i)
      if (closeIdx === -1) {
        result += escapeRegex(ch)
        i += 1
        continue
      }
      result += pattern.slice(i, closeIdx + 1).replace(/\\/g, '\\\\')
      i = closeIdx + 1
    } else {
      // 普通字符 — 转义正则特殊字符
      result += escapeRegex(ch!)
      i += 1
    }
  }

  try {
    return new RegExp(`^${result}$`)
  } catch (error) {
    logger.error('regex compilation failed:', error)
    return null
  }
}

/**
 * 转义正则表达式特殊字符
 */
function escapeRegex(ch: string): string {
  if (/[.+^${}()|[\]\\]/.test(ch)) {
    return `\\${ch}`
  }
  return ch
}

// ─── 通配符匹配工具 ────────────────────────────────────────────

/**
 * 通配符匹配 — 用于 permission 维度匹配
 *
 * 参考 MiMo Code opencode 的 Wildcard.match 实现：
 * - `*` 匹配任意字符序列
 * - `?` 匹配单个字符
 * - 模式以 ` *` 结尾时，尾部部分可选
 *
 * @param str - 待匹配的字符串（工具名或类别）
 * @param pattern - 通配符模式
 * @returns 是否匹配
 */
export function wildcardMatch(str: string, pattern: string): boolean {
  // 统一路径分隔符
  const normalizedStr = str.replace(/\\/g, '/')
  const normalizedPattern = pattern.replace(/\\/g, '/')

  let escaped = normalizedPattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&') // 转义正则特殊字符
    .replace(/\*/g, '.*')                   // * → .*
    .replace(/\?/g, '.')                    // ? → .

  // 模式以 " *" 结尾时，尾部部分可选
  // 例如 "ls *" 可以匹配 "ls" 和 "ls -la"
  if (escaped.endsWith(' .*')) {
    escaped = escaped.slice(0, -3) + '( .*)?'
  }

  try {
    const flags = process.platform === 'win32' ? 'si' : 's'
    return new RegExp(`^${escaped}$`, flags).test(normalizedStr)
  } catch (error) {
    logger.error('wildcard regex match failed:', error)
    return false
  }
}

// ─── FineGrainedPermission 实现 ────────────────────────────────

/**
 * 细粒度权限评估器
 *
 * 支持 permission + pattern 二维匹配，实现细粒度权限控制。
 *
 * @example
 * ```typescript
 * const perm = new FineGrainedPermission([
 *   { permission: 'edit', pattern: '*.env', decision: 'deny', priority: 10 },
 *   { permission: 'edit', pattern: 'src/**', decision: 'allow', priority: 5 },
 *   { permission: 'edit', decision: 'ask', priority: 0 },
 *   { permission: 'read', decision: 'allow' },
 * ])
 *
 * // 允许编辑 src/main.ts
 * perm.evaluate('edit', 'src/main.ts') // { action: 'allow', ... }
 *
 * // 拒绝编辑 .env
 * perm.evaluate('edit', '.env') // { action: 'deny', ... }
 *
 * // 询问编辑 config.json
 * perm.evaluate('edit', 'config.json') // { action: 'ask', ... }
 *
 * // 允许读取任意文件
 * perm.evaluate('read', 'any/file') // { action: 'allow', ... }
 * ```
 */
export class FineGrainedPermission {
  /** 已注册的权限规则列表 */
  private rules: PermissionRule[]

  /**
   * P2-12 修复：规则索引，加速按 permission 维度的查找
   *
   * 结构：permission 字符串 → 匹配该 permission 的规则列表
   * 每次添加规则时更新索引，evaluate 时先查索引再精确匹配。
   */
  private rulesByPermission: Map<string, PermissionRule[]> = new Map()

  /** P2-12 修复：标记规则是否已变更，需要重建索引 */
  private rulesDirty = true

  /**
   * P2-12 修复：已排序的规则缓存，避免每次 evaluate 都重新排序
   */
  private sortedRulesCache: PermissionRule[] | null = null

  /** Bash 命令安全分类器（可选） */
  private bashClassifier: BashClassifier | null = null

  /**
   * @param rules - 初始规则列表
   */
  constructor(rules?: PermissionRule[]) {
    this.rules = rules ? [...rules] : []
  }

  /**
   * 设置 Bash 分类器
   *
   * 设置后，对 bash 类工具的权限评估会先尝试分类器路径。
   *
   * @param classifier - BashClassifier 实例
   */
  setBashClassifier(classifier: BashClassifier): void {
    this.bashClassifier = classifier
  }

  /**
   * 获取 Bash 分类器实例
   */
  getBashClassifier(): BashClassifier | null {
    return this.bashClassifier
  }

  /**
   * 添加规则
   *
   * 规则添加后标记索引为脏，evaluate 时按需重建。
   *
   * @param rule - 权限规则
   */
  addRule(rule: PermissionRule): void {
    this.rules.push(rule)
    // P2-12 修复：标记索引为脏，下次 evaluate 时重建
    this.rulesDirty = true
    this.sortedRulesCache = null
  }

  /**
   * 获取所有规则（只读副本）
   */
  getRules(): ReadonlyArray<PermissionRule> {
    return [...this.rules]
  }

  /**
   * 评估权限 — permission + pattern 二维匹配 + 分类器路径
   *
   * 评估逻辑：
   * 1. 按 priority 降序排列规则
   * 2. 对每条规则，检查 permission 是否匹配（支持通配符 *）
   * 3. 如果 pattern 存在，检查 targetPath 是否匹配 pattern（glob 匹配）
   * 4. 第一条匹配的规则决定结果（first-match-wins）
   * 5. 如果规则指定了 approvalMode 为 classifier 且有 BashClassifier，走分类器路径
   * 6. 无匹配规则时，对 bash 类工具尝试分类器路径
   * 7. 最终默认 ask
   *
   * P2-12 修复：使用规则索引加速查找，避免每次遍历所有规则。
   * 先通过 permission 精确匹配索引查找候选规则，
   * 再对候选规则进行通配符匹配和 pattern 匹配。
   *
   * @param permission - 权限类别（工具名或类别）
   * @param targetPath - 目标路径（可选，用于 pattern 匹配）
   * @param command - Bash 命令内容（可选，用于分类器路径）
   * @returns 权限评估结果
   */
  async evaluate(permission: string, targetPath?: string, command?: string): Promise<PermissionDecision> {
    // P2-12 修复：使用缓存的排序规则，避免每次重新排序
    const sorted = this.getSortedRules()

    // P2-12 修复：先通过索引查找精确匹配的候选规则
    const indexedRules = this.rulesByPermission.get(permission)
    // 合并索引规则和全量规则（去重后优先检查索引规则）
    const candidateRules = indexedRules
      ? this.mergeAndDedupRules(indexedRules, sorted)
      : sorted

    for (const rule of candidateRules) {
      // 维度 1：permission 匹配
      if (!wildcardMatch(permission, rule.permission)) {
        continue
      }

      // 维度 2：pattern 匹配（如果规则定义了 pattern）
      if (rule.pattern !== undefined && rule.pattern !== '*') {
        if (targetPath === undefined) {
          // 规则需要 pattern 匹配但未提供 targetPath，跳过此规则
          continue
        }
        if (!globMatch(targetPath, rule.pattern)) {
          continue
        }
      }

      // 两个维度都匹配，检查审批模式
      if (rule.approvalMode === 'classifier' && this.bashClassifier && command) {
        // 分类器路径
        const classifierResult = await this.bashClassifier.classify(command)
        return {
          action: classifierResult.action,
          matchedRule: rule,
          reason: `分类器决策: ${classifierResult.reasoning}`,
          classifierDecision: classifierResult,
        }
      }

      // 静态规则决策
      return {
        action: rule.decision,
        matchedRule: rule,
        reason: this.buildReason(permission, targetPath, rule),
      }
    }

    // 无匹配规则，对 bash 类工具尝试分类器路径
    if (this.bashClassifier && command && this.isBashPermission(permission)) {
      const classifierResult = await this.bashClassifier.classify(command)
      return {
        action: classifierResult.action,
        reason: `分类器决策（无匹配规则）: ${classifierResult.reasoning}`,
        classifierDecision: classifierResult,
      }
    }

    // 最终默认 ask
    return {
      action: 'ask',
      reason: `无匹配规则：permission="${permission}"${targetPath ? `, path="${targetPath}"` : ''}，默认 ask`,
    }
  }

  /**
   * 同步评估权限（向后兼容）
   *
   * 不支持分类器路径，仅使用静态规则匹配。
   * 如果需要分类器支持，请使用异步 evaluate() 方法。
   *
   * P2-12 修复：使用规则索引加速查找。
   *
   * @param permission - 权限类别
   * @param targetPath - 目标路径
   * @returns 权限评估结果
   */
  evaluateSync(permission: string, targetPath?: string): PermissionDecision {
    // P2-12 修复：使用缓存的排序规则
    const sorted = this.getSortedRules()

    // P2-12 修复：先通过索引查找精确匹配的候选规则
    const indexedRules = this.rulesByPermission.get(permission)
    const candidateRules = indexedRules
      ? this.mergeAndDedupRules(indexedRules, sorted)
      : sorted

    for (const rule of candidateRules) {
      if (!wildcardMatch(permission, rule.permission)) {
        continue
      }

      if (rule.pattern !== undefined && rule.pattern !== '*') {
        if (targetPath === undefined) continue
        if (!globMatch(targetPath, rule.pattern)) continue
      }

      return {
        action: rule.decision,
        matchedRule: rule,
        reason: this.buildReason(permission, targetPath, rule),
      }
    }

    return {
      action: 'ask',
      reason: `无匹配规则：permission="${permission}"${targetPath ? `, path="${targetPath}"` : ''}，默认 ask`,
    }
  }

  /**
   * 检查是否为 bash 类权限
   */
  private isBashPermission(permission: string): boolean {
    return ['bash', 'Bash', 'execute_command'].includes(permission)
  }

  /**
   * 获取被拒绝的工具列表（用于从 LLM 可见工具中移除）
   *
   * 对每个工具，使用工具名作为 permission 进行评估。
   * 如果评估结果为 deny，则该工具被拒绝。
   *
   * @param tools - 全量工具定义列表
   * @returns 被拒绝的工具列表
   */
  getDeniedTools(tools: ToolDefinition[]): ToolDefinition[] {
    return tools.filter(tool => {
      const decision = this.evaluateSync(tool.name)
      return decision.action === 'deny'
    })
  }

  /**
   * 获取被允许的工具列表
   *
   * 对每个工具，使用工具名作为 permission 进行评估。
   * 如果评估结果为 allow，则该工具被允许。
   *
   * @param tools - 全量工具定义列表
   * @returns 被允许的工具列表
   */
  getAllowedTools(tools: ToolDefinition[]): ToolDefinition[] {
    return tools.filter(tool => {
      const decision = this.evaluateSync(tool.name)
      return decision.action === 'allow'
    })
  }

  /**
   * 获取需要确认的工具列表
   *
   * 对每个工具，使用工具名作为 permission 进行评估。
   * 如果评估结果为 ask，则该工具需要用户确认。
   *
   * @param tools - 全量工具定义列表
   * @returns 需要确认的工具列表
   */
  getAskTools(tools: ToolDefinition[]): ToolDefinition[] {
    return tools.filter(tool => {
      const decision = this.evaluateSync(tool.name)
      return decision.action === 'ask'
    })
  }

  /**
   * 过滤工具列表 — 移除被拒绝的工具
   *
   * 返回未被拒绝的工具列表（包含 allow 和 ask 状态的工具）。
   * ask 状态的工具保留在列表中，运行时再进行确认。
   *
   * @param tools - 全量工具定义列表
   * @returns 过滤后的工具列表
   */
  filterDeniedTools(tools: ToolDefinition[]): ToolDefinition[] {
    return tools.filter(tool => {
      const decision = this.evaluateSync(tool.name)
      return decision.action !== 'deny'
    })
  }

  /**
   * 从配置加载规则
   *
   * 支持两种配置格式：
   *
   * 1. 简单格式（兼容旧配置）：
   * ```json
   * { "edit": "ask", "read": "allow", "bash": "deny" }
   * ```
   *
   * 2. 细粒度格式（支持 pattern）：
   * ```json
   * {
   *   "edit": { "*.env": "deny", "src/**": "allow", "*": "ask" },
   *   "read": "allow"
   * }
   * ```
   *
   * 3. 规则数组格式（最完整）：
   * ```json
   * {
   *   "rules": [
   *     { "permission": "edit", "pattern": "*.env", "decision": "deny", "priority": 10 },
   *     { "permission": "edit", "decision": "ask" }
   *   ]
   * }
   * ```
   *
   * @param config - 配置对象
   * @returns FineGrainedPermission 实例
   */
  static fromConfig(config: Record<string, unknown>): FineGrainedPermission {
    const instance = new FineGrainedPermission()

    // 格式 3：规则数组
    if (Array.isArray(config.rules)) {
      for (const rule of config.rules) {
        if (isValidRule(rule)) {
          instance.addRule(rule as PermissionRule)
        }
      }
      return instance
    }

    // 格式 1 & 2：键值对格式
    for (const [permission, value] of Object.entries(config)) {
      if (permission === 'rules') continue // 已处理

      if (typeof value === 'string') {
        // 格式 1：简单格式 "edit": "ask"
        const decision = parseDecision(value)
        if (decision !== null) {
          instance.addRule({ permission, decision })
        }
      } else if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
        // 格式 2：细粒度格式 "edit": { "*.env": "deny", "*": "ask" }
        const obj = value as Record<string, unknown>
        for (const [pattern, patternValue] of Object.entries(obj)) {
          if (typeof patternValue === 'string') {
            const decision = parseDecision(patternValue)
            if (decision !== null) {
              // pattern 为 "*" 时等同于无 pattern
              if (pattern === '*') {
                instance.addRule({ permission, decision })
              } else {
                instance.addRule({ permission, pattern, decision })
              }
            }
          }
        }
      }
    }

    return instance
  }

  /**
   * 构建决策原因字符串
   */
  private buildReason(permission: string, targetPath: string | undefined, rule: PermissionRule): string {
    const parts: string[] = []
    parts.push(`permission="${permission}"`)

    if (targetPath !== undefined) {
      parts.push(`path="${targetPath}"`)
    }

    if (rule.pattern !== undefined) {
      parts.push(`matched pattern="${rule.pattern}"`)
    }

    parts.push(`decision=${rule.decision}`)

    if (rule.priority !== undefined && rule.priority !== 0) {
      parts.push(`priority=${rule.priority}`)
    }

    return parts.join(', ')
  }

  // ─── P2-12 修复：规则索引和缓存辅助方法 ──────────────────────

  /**
   * 获取排序后的规则列表（带缓存）
   *
   * 如果规则未变更，直接返回缓存的排序结果；
   * 如果规则已变更，重新排序并更新缓存。
   */
  private getSortedRules(): PermissionRule[] {
    if (this.sortedRulesCache && !this.rulesDirty) {
      return this.sortedRulesCache
    }

    // 重新排序
    this.sortedRulesCache = [...this.rules].sort(
      (a, b) => (b.priority ?? 0) - (a.priority ?? 0),
    )

    // 重建索引
    this.rebuildIndex()

    this.rulesDirty = false
    return this.sortedRulesCache
  }

  /**
   * 重建 permission 索引
   *
   * 将规则按 permission 字段分组，构建精确匹配索引。
   * evaluate 时先查索引，再对未命中的规则进行通配符匹配。
   */
  private rebuildIndex(): void {
    this.rulesByPermission.clear()

    for (const rule of this.rules) {
      // 精确 permission 值作为索引 key
      const key = rule.permission
      const existing = this.rulesByPermission.get(key)
      if (existing) {
        existing.push(rule)
      } else {
        this.rulesByPermission.set(key, [rule])
      }
    }
  }

  /**
   * 合并索引规则和全量规则，去重
   *
   * 索引规则（精确匹配 permission）优先检查，
   * 然后检查全量规则中不在索引中的通配符规则。
   *
   * @param indexedRules - 索引中精确匹配的规则
   * @param allRules - 全量排序后的规则
   * @returns 合并去重后的候选规则列表
   */
  private mergeAndDedupRules(
    indexedRules: PermissionRule[],
    allRules: PermissionRule[],
  ): PermissionRule[] {
    const seen = new Set<PermissionRule>()
    const result: PermissionRule[] = []

    // 先添加索引规则（按 priority 排序）
    const sortedIndexed = [...indexedRules].sort(
      (a, b) => (b.priority ?? 0) - (a.priority ?? 0),
    )
    for (const rule of sortedIndexed) {
      if (!seen.has(rule)) {
        seen.add(rule)
        result.push(rule)
      }
    }

    // 再添加全量规则中不在索引中的规则（通配符规则）
    for (const rule of allRules) {
      if (!seen.has(rule)) {
        seen.add(rule)
        result.push(rule)
      }
    }

    return result
  }
}

// ─── 辅助函数 ─────────────────────────────────────────────────

/**
 * 解析决策字符串
 *
 * @param value - 决策字符串（allow/deny/ask）
 * @returns 决策值，无效时返回 null
 */
function parseDecision(value: string): 'allow' | 'deny' | 'ask' | null {
  const normalized = value.toLowerCase().trim()
  if (normalized === 'allow' || normalized === 'deny' || normalized === 'ask') {
    return normalized
  }
  return null
}

/**
 * 校验规则对象是否有效
 */
function isValidRule(rule: unknown): rule is PermissionRule {
  if (typeof rule !== 'object' || rule === null) return false
  const obj = rule as Record<string, unknown>

  // permission 必须是字符串
  if (typeof obj.permission !== 'string' || obj.permission.length === 0) return false

  // decision 必须是 allow/deny/ask
  if (typeof obj.decision !== 'string') return false
  const decision = parseDecision(obj.decision)
  if (decision === null) return false

  // pattern 可选，但必须是字符串
  if (obj.pattern !== undefined && typeof obj.pattern !== 'string') return false

  // priority 可选，但必须是数字
  if (obj.priority !== undefined && typeof obj.priority !== 'number') return false

  return true
}