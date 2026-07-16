/**
 * Rules 子系统模块导出
 *
 * 统一导出 Rules 子系统的所有公共类型和类，
 * 供外部模块（如 Agent Loop、SystemPromptSkill）使用。
 *
 * @module rules
 */

// 类型导出
export type {
  RulePriority,
  RuleFrontmatter,
  ParsedRule,
  SkippedRule,
  RulesLoadResult,
  RuleFileMetadata,
  RulesLoaderConfig,
  RuleConflict,
  ConflictDetectionResult,
} from './types.js'

// 常量导出
export {
  RULE_PRIORITY,
  RULE_PRIORITY_LABELS,
  DEFAULT_RULES_CONFIG,
} from './types.js'

// 类导出
export { RuleParser } from './parser.js'
export type { RuleParseResult } from './parser.js'
export { RuleConditionMatcher } from './condition-matcher.js'
export { IncludeResolver } from './include-resolver.js'
export { RulesLoader, sanitizeRuleContent } from './loader.js'
export type { PendingRule } from './loader.js'
export { RuleMerger, extractSemanticPairs, resolveConflicts } from './merger.js'