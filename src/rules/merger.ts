/**
 * Rules 合并器
 *
 * 按优先级合并规则文本，支持语义级冲突检测与解决。
 * 当两条规则在同一个语义 key 上矛盾时，高优先级覆盖低优先级，
 * 而非简单拼接导致 LLM 收到矛盾指令。
 *
 * 合并策略：
 * - 按优先级排序（低 → 高），高优先级在后
 * - 语义级冲突检测：提取 key=value 对，检测同 key 不同 value
 * - 冲突解决：override（高优先级覆盖）、merge（共存）、conflict（标记警告）
 * - 无冲突时行为与原 merge 一致（向后兼容）
 *
 * @module rules/merger
 */

import type { ParsedRule } from './types.js'
import { RULE_PRIORITY_LABELS } from './types.js'
import type { RuleConflict, ConflictDetectionResult } from './types.js'

// ─── 语义 key 提取 ────────────────────────────────────────────────

/**
 * 已知的语义 key 前缀模式
 *
 * 每个模式匹配规则文本中的一类配置指令，
 * 提取出 key=value 对用于冲突检测。
 */
const SEMANTIC_PATTERNS: ReadonlyArray<{
  /** 正则表达式，需包含 named group `key` 和 `value` */
  pattern: RegExp
  /** key 的命名空间前缀 */
  namespace: string
}> = [
  // TypeScript 配置：`TypeScript strict: true` / `TypeScript strict mode: true`
  {
    pattern: /(?:use\s+)?typescript[:\s]+(?<key>strict|noStrict|noImplicitAny|esModuleInterop|strictNullChecks|target)(?:\s+mode)?\s*[:=]\s*(?<value>\S+)/i,
    namespace: 'typescript',
  },
  // 简写形式：`TypeScript strict` / `TypeScript no-strict`（无显式值，key 即值）
  {
    pattern: /typescript\s+(?<value>strict|no-strict|no-implicit-any)\b/i,
    namespace: 'typescript',
  },
  // 代码风格：缩进
  {
    pattern: /(?:indent(?:ation)?)\s*[:=]?\s*(?<value>\d+)\s*(?:spaces|tab)?/i,
    namespace: 'style.indent',
  },
  // 代码风格：行宽
  {
    pattern: /(?:max[_\s]?line[_\s]?length|line[_\s]?width|line[_\s]?limit)\s*[:=]?\s*(?<value>\d+)/i,
    namespace: 'style.maxLineLength',
  },
  // 代码风格：引号（single/double 即值）
  {
    pattern: /(?:use\s+)?(?<value>single|double)\s+quotes?\b/i,
    namespace: 'style.quotes',
  },
  // 代码风格：分号
  {
    pattern: /(?:use\s+)?semicolons?\s*[:=]?\s*(?<value>always|never|true|false|yes|no)/i,
    namespace: 'style.semicolons',
  },
  // 框架选择：`Use React` / `Framework: Vue`
  {
    pattern: /(?:use\s+|framework\s*[:=]\s*)(?<value>react|vue|svelte|angular|solid|next\.js|nuxt)/i,
    namespace: 'framework',
  },
  // 语言选择：`Use Python` / `Language: TypeScript`
  {
    pattern: /(?:use\s+|language\s*[:=]\s*)(?<value>typescript|javascript|python|rust|go|java|c\+\+|ruby)/i,
    namespace: 'language',
  },
  // 测试框架
  {
    pattern: /(?:test(?:ing)?\s+framework|test\s+runner)\s*[:=]?\s*(?<value>jest|vitest|mocha|pytest|bun\s*test|node[:\s]test)/i,
    namespace: 'test.framework',
  },
  // 包管理器
  {
    pattern: /(?:package\s+manager|use\s+)(?<value>npm|yarn|pnpm|bun)\b/i,
    namespace: 'packageManager',
  },
  // 命名风格：camelCase / snake_case / PascalCase / kebab-case
  {
    pattern: /(?:naming\s+(?:convention|style))\s*[:=]?\s*(?<value>camelcase|snake_case|pascalcase|kebab-case)/i,
    namespace: 'style.naming',
  },
]

/**
 * 从规则文本中提取语义 key-value 对
 *
 * 使用启发式模式匹配，从自然语言规则文本中识别出
 * 结构化的配置项。漏检优于误检——不确定时不提取。
 *
 * @param ruleText - 规则正文
 * @returns 语义 key → value 的映射
 */
export function extractSemanticPairs(ruleText: string): Map<string, string> {
  const pairs = new Map<string, string>()

  for (const { pattern, namespace } of SEMANTIC_PATTERNS) {
    // matchAll 要求正则带 g 标志
    const globalFlags = pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g'
    const matches = ruleText.matchAll(new RegExp(pattern.source, globalFlags))
    for (const match of matches) {
      const groups = match.groups
      if (!groups) continue

      // 有些模式只有 value 没有 key（如 indent: 2 → key 固定为 namespace 本身）
      const rawKey = groups['key'] ?? ''
      const rawValue = (groups['value'] ?? '').toLowerCase()

      if (!rawValue) continue

      const semanticKey = rawKey
        ? `${namespace}.${rawKey.toLowerCase()}`
        : namespace

      // 同一 key 只保留第一个匹配（规则文本靠前的优先）
      if (!pairs.has(semanticKey)) {
        pairs.set(semanticKey, rawValue)
      }
    }
  }

  return pairs
}

// ─── 冲突检测与解决 ────────────────────────────────────────────────

/**
 * 判断两个值是否构成冲突
 *
 * 对于布尔类 key，true/false 互为冲突；
 * 对于枚举类 key，不同值互为冲突；
 * 对于数值类 key，不同值互为冲突。
 *
 * @returns true 表示两值冲突
 */
function valuesConflict(_key: string, v1: string, v2: string): boolean {
  // 布尔归一化
  const normalizeBool = (v: string): string | null => {
    if (['true', 'yes', 'always', 'on', 'enabled'].includes(v)) return 'true'
    if (['false', 'no', 'never', 'off', 'disabled'].includes(v)) return 'false'
    return null
  }

  const b1 = normalizeBool(v1)
  const b2 = normalizeBool(v2)

  // 都是布尔值且不同
  if (b1 !== null && b2 !== null) return b1 !== b2

  // 一个是布尔，另一个不是（如 strict: true vs strict: moderate）→ 冲突
  if ((b1 !== null) !== (b2 !== null)) return true

  // 都是普通值，不同即冲突
  return v1 !== v2
}

/**
 * 判断冲突的解决策略
 *
 * - override：同一语义 key 的不同值，高优先级覆盖低优先级
 * - merge：不同语义 key，不冲突，共存
 * - conflict：无法自动判断（如同一 key 的两个非布尔枚举值）
 */
function determineResolution(key: string, lowValue: string, highValue: string): RuleConflict['resolution'] {
  // 布尔类 key 一定可以 override
  const boolKeys = ['strict', 'nostrict', 'noimplicitany', 'esmoduleinterop', 'strictrnullchecks']
  const keySuffix = key.includes('.') ? key.split('.').pop()! : key
  if (boolKeys.some(bk => keySuffix.includes(bk))) return 'override'

  // 数值类 key（indent, maxLineLength 等）→ override
  if (/^\d+$/.test(lowValue) && /^\d+$/.test(highValue)) return 'override'

  // 布尔归一化后可判断
  const normalizeBool = (v: string): string | null => {
    if (['true', 'yes', 'always', 'on', 'enabled'].includes(v)) return 'true'
    if (['false', 'no', 'never', 'off', 'disabled'].includes(v)) return 'false'
    return null
  }
  if (normalizeBool(lowValue) !== null && normalizeBool(highValue) !== null) return 'override'

  // 框架/语言/包管理器等互斥选择 → conflict（无法自动判断该选哪个语义）
  const exclusiveKeys = ['framework', 'language', 'packageManager', 'test.framework']
  if (exclusiveKeys.includes(key)) return 'conflict'

  // 默认 override（高优先级覆盖）
  return 'override'
}

/**
 * 冲突解决入口
 *
 * 接收带优先级的规则列表，检测语义级冲突并解决。
 * 高优先级覆盖低优先级，冲突时在合并文本末尾添加警告注释。
 *
 * @param rules - 带优先级和来源的规则列表
 * @returns 冲突检测结果
 */
export function resolveConflicts(
  rules: ReadonlyArray<{ text: string; priority: number; source: string }>,
): ConflictDetectionResult {
  // 按优先级从低到高排序
  const sorted = [...rules].sort((a, b) => a.priority - b.priority)

  // 1. 收集所有语义对，按优先级顺序，高优先级覆盖同 key 的低优先级值
  const keyToEntries = new Map<string, Array<{
    value: string
    priority: number
    source: string
  }>>()

  for (const rule of sorted) {
    const pairs = extractSemanticPairs(rule.text)
    for (const [key, value] of pairs) {
      if (!keyToEntries.has(key)) {
        keyToEntries.set(key, [])
      }
      const entries = keyToEntries.get(key)
      if (entries) {
        entries.push({
          value,
          priority: rule.priority,
          source: rule.source,
        })
      }
    }
  }

  // 2. 检测冲突：同一 key 有多个不同值
  const conflicts: RuleConflict[] = []

  for (const [key, entries] of keyToEntries) {
    if (entries.length < 2) continue

    // 找出不同值的对
    const seen = new Map<string, typeof entries[0]>()
    for (const entry of entries) {
      const existing = seen.get(entry.value)
      if (!existing) {
        seen.set(entry.value, entry)
      }
    }

    const distinctValues = Array.from(seen.entries())
    if (distinctValues.length < 2) continue

    // 取最低优先级和最高优先级的不同值
    const lowEntry = entries[0]          // 排序后第一个 = 最低优先级
    const highEntry = entries[entries.length - 1] // 最后一个 = 最高优先级

    if (!lowEntry || !highEntry) continue
    if (!valuesConflict(key, lowEntry.value, highEntry.value)) continue

    const resolution = determineResolution(key, lowEntry.value, highEntry.value)

    conflicts.push({
      key,
      lowValue: lowEntry.value,
      highValue: highEntry.value,
      resolution,
      finalValue: resolution === 'conflict'
        ? `${lowEntry.value} | ${highEntry.value}`
        : highEntry.value,
    })
  }

  // 3. 生成合并文本：过滤掉被 override 的低优先级规则段中的冲突行
  //    构建 key → 低优先级值 的映射，只过滤包含低优先级值的行
  const overrideLowValues = new Map<string, string>()
  for (const c of conflicts) {
    if (c.resolution === 'override') {
      overrideLowValues.set(c.key, c.lowValue)
    }
  }

  const sections: string[] = []
  for (const rule of sorted) {
    const filteredText = filterOverriddenLines(rule.text, overrideLowValues)
    sections.push(filteredText)
  }

  let mergedText = sections.join('\n\n')

  // 4. 添加冲突警告
  const conflictWarnings = conflicts
    .filter(c => c.resolution === 'conflict')
  if (conflictWarnings.length > 0) {
    const warningLines = conflictWarnings.map(c =>
      `⚠ "${c.key}": 低优先级="${c.lowValue}" vs 高优先级="${c.highValue}" — 无法自动解决，请手动确认`,
    )
    mergedText += `\n\n<!-- CONFLICT WARNINGS -->\n${warningLines.join('\n')}`
  }

  return {
    conflicts,
    mergedText,
    conflictCount: conflicts.length,
  }
}

/**
 * 过滤掉被 override 的语义行
 *
 * P2-15 修复：缓存 extractSemanticPairs 结果，避免每行重复调用导致 O(n²)。
 * 之前每行都调用 extractSemanticPairs，对于 n 行文本复杂度为 O(n²)，
 * 现在先对整个文本提取一次语义对，再逐行匹配。
 *
 * @param text - 规则文本
 * @param overrideLowValues - key → 低优先级值的映射
 */
function filterOverriddenLines(text: string, overrideLowValues: Map<string, string>): string {
  if (overrideLowValues.size === 0) return text

  // P2-15 修复：对整个文本只调用一次 extractSemanticPairs，缓存结果
  const allPairs = extractSemanticPairs(text)

  // 构建需要过滤的 key-value 集合
  const keysToFilter = new Map<string, string>()
  for (const [key, value] of allPairs) {
    const lowValue = overrideLowValues.get(key)
    if (lowValue !== undefined && value === lowValue) {
      keysToFilter.set(key, value)
    }
  }

  // 如果没有需要过滤的行，直接返回原文
  if (keysToFilter.size === 0) return text

  // 逐行过滤：对每行单独提取语义对，检查是否包含需要过滤的 key-value
  const lines = text.split('\n')
  const filtered = lines.filter(line => {
    const linePairs = extractSemanticPairs(line)
    for (const [key, value] of linePairs) {
      if (keysToFilter.has(key) && keysToFilter.get(key) === value) {
        return false
      }
    }
    return true
  })

  return filtered.join('\n')
}

// ─── RuleMerger 类 ────────────────────────────────────────────────

/**
 * 规则合并器
 *
 * 将多个解析后的规则按优先级合并为单一文本，
 * 支持语义级冲突检测与自动解决。
 */
export class RuleMerger {
  /**
   * 按优先级合并规则（含冲突检测）
   *
   * 排序策略：低优先级在前，高优先级在后。
   * 高优先级的内容出现在合并文本的末尾，
   * 在 LLM 的注意力机制中获得更高权重。
   *
   * 冲突检测：提取语义 key-value 对，同 key 不同 value 时
   * 高优先级覆盖低优先级，不再简单拼接。
   *
   * @param rules - 解析后的规则列表
   * @returns 合并后的规则文本
   */
  merge(rules: ParsedRule[]): string {
    if (rules.length === 0) {
      return ''
    }

    // 按优先级排序（低 → 高），高优先级在后
    const sorted = [...rules].sort((a, b) => a.priority - b.priority)

    // 构造冲突检测输入
    const conflictInput = sorted.map(rule => ({
      text: rule.body,
      priority: rule.priority,
      source: rule.filePath,
    }))

    // 执行冲突检测与解决
    const detection = resolveConflicts(conflictInput)

    // 用带优先级标签的分隔符连接各规则正文
    // 被覆盖的行已从 detection.mergedText 的对应段落中移除
    const mergedParts = detection.mergedText.split('\n\n')
    const sections: string[] = []

    for (let i = 0; i < sorted.length; i++) {
      const rule = sorted[i]
      if (!rule) continue
      const priorityLabel = RULE_PRIORITY_LABELS[rule.priority]
      const description = rule.frontmatter.description
        ? ` — ${rule.frontmatter.description}`
        : ''

      // 添加规则来源标注，便于调试
      const header = `<!-- Rule: ${rule.filePath} [${priorityLabel}${description}] -->`
      const body = mergedParts[i] ?? rule.body
      sections.push(`${header}\n${body}`)
    }

    let result = sections.join('\n\n')

    // 追加冲突警告（如果有 conflict 类型的冲突）
    const conflictWarnings = detection.conflicts
      .filter(c => c.resolution === 'conflict')
    if (conflictWarnings.length > 0) {
      const warningLines = conflictWarnings.map(c =>
        `⚠ "${c.key}": 低优先级="${c.lowValue}" vs 高优先级="${c.highValue}" — 无法自动解决，请手动确认`,
      )
      result += `\n\n<!-- CONFLICT WARNINGS -->\n${warningLines.join('\n')}`
    }

    return result
  }

  /**
   * 检测规则冲突（不合并，仅返回冲突信息）
   *
   * @param rules - 解析后的规则列表
   * @returns 冲突检测结果
   */
  detectConflicts(rules: ParsedRule[]): ConflictDetectionResult {
    if (rules.length === 0) {
      return { conflicts: [], mergedText: '', conflictCount: 0 }
    }

    const sorted = [...rules].sort((a, b) => a.priority - b.priority)
    const conflictInput = sorted.map(rule => ({
      text: rule.body,
      priority: rule.priority,
      source: rule.filePath,
    }))

    return resolveConflicts(conflictInput)
  }
}
