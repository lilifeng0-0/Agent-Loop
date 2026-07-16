/**
 * Rules 子系统核心类型定义
 *
 * 定义规则优先级、YAML frontmatter、解析后规则、加载结果等类型，
 * 是 Rules 子系统所有模块的基础依赖。
 *
 * @module rules/types
 */

import { SESSION_MEMORY_THRESHOLDS } from '../config/index.js'

/** 规则优先级（数值越大优先级越高，越靠近 CWD 优先级越高） */
export type RulePriority = 0 | 1 | 2 | 3

/** 规则优先级常量 */
export const RULE_PRIORITY = {
  /** 全局管理规则 */
  MANAGED: 0 as RulePriority,
  /** 用户级规则 */
  USER: 1 as RulePriority,
  /** 项目级规则 */
  PROJECT: 2 as RulePriority,
  /** 本地/CWD 级规则 */
  LOCAL: 3 as RulePriority,
}

/** 规则优先级标签（用于日志和调试） */
export const RULE_PRIORITY_LABELS: Record<RulePriority, string> = {
  0: 'Managed',
  1: 'User',
  2: 'Project',
  3: 'Local',
}

/** 规则文件 YAML frontmatter 结构 */
export interface RuleFrontmatter {
  /** 条件匹配的 glob 模式，支持字符串或字符串数组 */
  paths?: string | string[]
  /** 规则描述 */
  description?: string
  /** 是否启用，默认 true */
  enabled?: boolean
}

/** 解析后的规则 */
export interface ParsedRule {
  /** 规则文件路径 */
  filePath: string
  /** 规则优先级 */
  priority: RulePriority
  /** YAML frontmatter */
  frontmatter: RuleFrontmatter
  /** 规则正文（已展开 @include） */
  body: string
  /** 文件大小（字节） */
  size: number
  /** @include 引用的文件路径列表 */
  includes: string[]
}

/** 跳过的规则及原因 */
export interface SkippedRule {
  /** 被跳过的规则（可能不完整） */
  rule: Partial<ParsedRule>
  /** 跳过原因 */
  reason: string
}

/** 规则加载结果 */
export interface RulesLoadResult {
  /** 合并后的规则文本 */
  mergedText: string
  /** 成功加载的规则列表（按优先级排序） */
  loadedRules: ParsedRule[]
  /** 跳过的规则及原因 */
  skippedRules: SkippedRule[]
  /** 加载耗时（毫秒） */
  duration: number
  /** 规则总大小（字节） */
  totalSize: number
}

/** 规则文件元数据（用于目录扫描阶段） */
export interface RuleFileMetadata {
  /** 文件路径 */
  filePath: string
  /** 优先级 */
  priority: RulePriority
  /** 文件大小（字节） */
  size: number
  /** 最后修改时间 */
  lastModified: number
}

/** Rules 加载器配置 */
export interface RulesLoaderConfig {
  /** 工作目录 */
  workingDirectory: string
  /** 规则目录名，默认 .claude/rules（兼容 Claude Code） */
  rulesDirName?: string
  /** 单文件大小上限（字节），默认 50KB */
  maxFileSize?: number
  /** 总规则大小上限（字节），默认 100KB */
  maxTotalSize?: number
}

/** 默认配置常量 */
export const DEFAULT_RULES_CONFIG: Required<RulesLoaderConfig> = {
  workingDirectory: '',
  rulesDirName: '.claude/rules',
  maxFileSize: 50 * 1024,       // 50KB
  maxTotalSize: SESSION_MEMORY_THRESHOLDS.DEFAULT_MAX_FILE_SIZE,
}

/** 规则冲突 */
export interface RuleConflict {
  /** 冲突的语义 key */
  key: string
  /** 低优先级规则的值 */
  lowValue: string
  /** 高优先级规则的值 */
  highValue: string
  /** 解决策略：override=高优先级覆盖 / merge=两者共存 / conflict=无法自动解决 */
  resolution: 'override' | 'merge' | 'conflict'
  /** 最终值 */
  finalValue: string
}

/** 冲突检测结果 */
export interface ConflictDetectionResult {
  /** 检测到的冲突列表 */
  conflicts: RuleConflict[]
  /** 合并后的规则文本 */
  mergedText: string
  /** 冲突数量 */
  conflictCount: number
}
