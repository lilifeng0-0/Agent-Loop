/**
 * SkillId 工具函数 — ID 格式校验与命名转换
 *
 * 提供 SkillId 运行时校验、kebab-case ↔ camelCase 转换、
 * 以及前端 subType 例外映射等工具函数。
 *
 * @module skills/skill-id-utils
 */

import { SKILL_ID_PATTERN, SYSTEM_RESERVED_PREFIX } from '../types/skill.js'

// ─── ID 格式校验 ────────────────────────────────────────────

/**
 * 校验 SkillId 格式合法性
 *
 * 合法 SkillId 需满足：
 * 1. 匹配 SKILL_ID_PATTERN（小写字母/数字开头，允许连字符，最长 64 字符）
 * 2. 不以 SYSTEM_RESERVED_PREFIX（"system-"）开头
 *
 * @param id - 待校验的 SkillId 字符串
 * @returns 是否为合法的 SkillId
 *
 * @example
 * isValidSkillId('compression')     // true
 * isValidSkillId('System-Admin')    // false（系统保留前缀）
 * isValidSkillId('invalid name!')   // false（格式不合法）
 */
export function isValidSkillId(id: string): boolean {
  return SKILL_ID_PATTERN.test(id) && !id.startsWith(SYSTEM_RESERVED_PREFIX)
}

// ─── 命名转换 ──────────────────────────────────────────────

/**
 * 将 kebab-case 字符串转换为 camelCase
 *
 * 用于将 SkillId（kebab-case）转换为前端 subType（camelCase）。
 *
 * @param str - kebab-case 字符串
 * @returns camelCase 字符串
 *
 * @example
 * kebabToCamel('error-recovery')         // 'errorRecovery'
 * kebabToCamel('context-hygiene-system') // 'contextHygieneSystem'
 * kebabToCamel('compression')            // 'compression'
 */
export function kebabToCamel(str: string): string {
  return str.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())
}

/**
 * 将 camelCase 字符串转换为 kebab-case
 *
 * 用于从前端 subType 反查 SkillId。
 *
 * @param str - camelCase 字符串
 * @returns kebab-case 字符串
 *
 * @example
 * camelToKebab('errorRecovery')         // 'error-recovery'
 * camelToKebab('contextHygieneSystem')  // 'context-hygiene-system'
 * camelToKebab('compression')           // 'compression'
 */
export function camelToKebab(str: string): string {
  return str.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)
}

// ─── 例外映射 ──────────────────────────────────────────────

/**
 * SkillId → subType 例外映射表
 *
 * 某些 SkillId 的 camelCase 形式与前端已有的 subType 不一致，
 * 需要通过此映射表进行修正。
 *
 * 映射规则：
 * - compression → compress（前端使用缩写形式）
 * - message-postprocess → postProcess（前端使用简化形式）
 */
export const SUBTYPE_EXCEPTIONS: Record<string, string> = {
  compression: 'compress',
  'message-postprocess': 'postProcess',
  'tool-runtime-pipeline': 'toolRuntimePipeline',
}

// ─── subType 计算 ──────────────────────────────────────────

/**
 * 计算 Skill 的 subType（camelCase 格式）
 *
 * 优先使用 SUBTYPE_EXCEPTIONS 映射，否则使用 kebabToCamel 转换。
 * 此函数为 subType 计算的唯一入口，前后端共享逻辑。
 *
 * @param skillId - Skill ID（kebab-case 格式）
 * @returns subType 字符串（camelCase 格式）
 *
 * @example
 * computeSubType('compression')         // 'compress'（例外映射）
 * computeSubType('prompt-assembly')     // 'promptAssembly'（常规转换）
 * computeSubType('error-recovery')      // 'errorRecovery'
 */
export function computeSubType(skillId: string): string {
  return SUBTYPE_EXCEPTIONS[skillId] ?? kebabToCamel(skillId)
}

// ─── 重导出类型常量 ──────────────────────────────────────────

export { SKILL_ID_PATTERN, SYSTEM_RESERVED_PREFIX }