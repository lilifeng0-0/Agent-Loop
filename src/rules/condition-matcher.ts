/**
 * 条件规则匹配引擎
 *
 * 根据规则 YAML frontmatter 中的 `paths` 字段和当前工作目录/操作文件路径
 * 进行 glob 匹配，决定是否加载该规则。
 *
 * 匹配逻辑：
 * - 无 paths 字段的规则无条件匹配（始终加载）
 * - paths 为字符串时，使用 minimatch 进行 glob 匹配
 * - paths 为字符串数组时，任一模式匹配即加载
 * - enabled: false 的规则不加载
 *
 * @module rules/condition-matcher
 */

import { minimatch } from 'minimatch'
import type { ParsedRule } from './types.js'

/**
 * 条件规则匹配引擎
 *
 * 判断规则是否应该在当前上下文中加载。
 */
export class RuleConditionMatcher {
  /**
   * 检查规则是否匹配当前上下文
   *
   * @param rule - 解析后的规则
   * @param cwd - 当前工作目录
   * @returns 是否匹配（是否应该加载该规则）
   */
  match(rule: ParsedRule, cwd: string): boolean {
    // enabled: false 的规则不加载
    if (rule.frontmatter.enabled === false) {
      return false
    }

    // 无 paths 字段的规则无条件匹配
    if (!rule.frontmatter.paths) {
      return true
    }

    // 规范化 paths 为数组
    const patterns = this.normalizePaths(rule.frontmatter.paths)

    // 任一模式匹配即加载
    return patterns.some(pattern => this.matchPattern(cwd, pattern))
  }

  /**
   * 检查规则是否匹配指定文件路径
   *
   * 当需要根据操作文件路径（而非工作目录）判断时使用。
   *
   * @param rule - 解析后的规则
   * @param filePath - 操作文件路径
   * @returns 是否匹配
   */
  matchFile(rule: ParsedRule, filePath: string): boolean {
    if (rule.frontmatter.enabled === false) {
      return false
    }

    if (!rule.frontmatter.paths) {
      return true
    }

    const patterns = this.normalizePaths(rule.frontmatter.paths)
    return patterns.some(pattern => this.matchPattern(filePath, pattern))
  }

  /**
   * 使用 minimatch 进行 glob 模式匹配
   *
   * @param target - 目标路径（工作目录或文件路径）
   * @param pattern - glob 模式
   * @returns 是否匹配
   */
  private matchPattern(target: string, pattern: string): boolean {
    // 使用 minimatch 进行匹配
    // dot: true 允许匹配以 . 开头的文件/目录
    // matchBase: true 允许只匹配文件名部分（当模式不包含 / 时）
    return minimatch(target, pattern, {
      dot: true,
      matchBase: true,
    })
  }

  /**
   * 将 paths 规范化为字符串数组
   *
   * @param paths - 原始 paths 值（string 或 string[]）
   * @returns 字符串数组
   */
  private normalizePaths(paths: string | string[]): string[] {
    if (Array.isArray(paths)) {
      return paths
    }
    return [paths]
  }
}