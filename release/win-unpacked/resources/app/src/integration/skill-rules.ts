/**
 * Skill 与 Rules 集成
 *
 * 将 Rules 加载的合并结果和 CLAUDE.md 内容传递给 SystemPromptSkill，
 * 扩展 PromptSections 新增 rules、claudeMd、designMd 字段。
 *
 * 核心原则：
 * - Rules 内容注入到 system prompt 的用户上下文部分，不覆盖基础模板
 * - Rules 与 system prompt 基础模板矛盾时，Rules 追加到用户上下文部分
 * - 通过 params 传递 V2 扩展数据，不修改现有 Skill 的 execute 方法签名
 *
 * @module integration/skill-rules
 */

import type { RulesLoadResult } from '../rules/types.js'
import type { ContextInjectionResult } from '../context/types.js'

// ─── 扩展类型定义 ─────────────────────────────────────────────

/**
 * 扩展后的 PromptSections
 *
 * 在原有 PromptSections 基础上新增三个 V2 字段：
 * - rules：Rules 合并后的规则文本
 * - claudeMd：CLAUDE.md 内容
 * - designMd：DESIGN.md 内容（条件加载）
 */
export interface ExtendedPromptSections {
  /** 角色身份 */
  identity: string
  /** 工具描述 */
  tools: string
  /** 工作空间信息 */
  workspace: string
  /** Skill 描述 */
  skills: string
  /** 记忆信息 */
  memories: string
  /** V2 新增：Rules 合并后的规则文本 */
  rules: string
  /** V2 新增：CLAUDE.md 内容 */
  claudeMd: string
  /** V2 新增：DESIGN.md 内容（条件加载） */
  designMd: string
  /** 动态调整 */
  dynamic: string
}

/**
 * Rules 元数据
 *
 * 传递给 SystemPromptSkill 的规则加载统计信息。
 */
export interface RulesMetadata {
  /** 成功加载的规则数量 */
  loadedCount: number
  /** 跳过的规则数量 */
  skippedCount: number
  /** 加载耗时（毫秒） */
  duration: number
}

/**
 * Context 元数据
 *
 * 传递给 SystemPromptSkill 的上下文文件加载统计信息。
 */
export interface ContextMetadata {
  /** CLAUDE.md 文件数量 */
  claudeMdCount: number
  /** 是否加载了 DESIGN.md */
  designMdLoaded: boolean
}

// ─── SkillRulesIntegration ────────────────────────────────────

/**
 * Skill 与 Rules 集成类
 *
 * 将 Rules 加载的合并结果和 CLAUDE.md 内容传递给 SystemPromptSkill，
 * 通过扩展 SkillContext.params 实现，不修改现有 Skill 接口。
 */
export class SkillRulesIntegration {
  /**
   * 将 Rules 注入到 SystemPromptSkill 的参数中
   *
   * 将 Rules 合并文本、CLAUDE.md 内容和相关元数据
   * 注入到 SystemPromptSkill 的 contextParams 中。
   * Rules 内容注入到用户上下文部分，不覆盖基础模板。
   *
   * @param rulesResult - Rules 加载结果
   * @param contextResult - 上下文注入结果（CLAUDE.md / DESIGN.md）
   * @param contextParams - 现有的 SkillContext.params
   * @returns 扩展后的参数对象
   */
  injectRulesToPrompt(
    rulesResult: RulesLoadResult,
    contextResult: ContextInjectionResult,
    contextParams: Record<string, unknown>,
  ): Record<string, unknown> {
    return {
      ...contextParams,
      // Rules 合并文本，注入到 system prompt 的用户上下文部分
      rules: rulesResult.mergedText,
      // CLAUDE.md 内容
      claudeMd: contextResult.injectionText,
      // Rules 元数据（加载规则数、跳过数、耗时）
      rulesMetadata: {
        loadedCount: rulesResult.loadedRules.length,
        skippedCount: rulesResult.skippedRules.length,
        duration: rulesResult.duration,
      } satisfies RulesMetadata,
      // Context 元数据
      contextMetadata: {
        claudeMdCount: contextResult.claudeMdFiles.length,
        designMdLoaded: contextResult.designMdFiles.length > 0,
      } satisfies ContextMetadata,
    }
  }

  /**
   * 扩展 PromptSections，新增 rules、claudeMd、designMd 字段
   *
   * 在原有 PromptSections 基础上追加 V2 扩展字段，
   * 将 Rules 内容追加到用户上下文部分（不覆盖基础模板），
   * Rules 与 system prompt 基础模板矛盾时以用户上下文为准。
   *
   * @param sections - 原有的 PromptSections
   * @param rulesResult - Rules 加载结果
   * @param contextResult - 上下文注入结果
   * @returns 扩展后的 ExtendedPromptSections
   */
  extendPromptSections(
    sections: Record<string, string>,
    rulesResult: RulesLoadResult,
    contextResult: ContextInjectionResult,
  ): ExtendedPromptSections {
    return {
      identity: sections.identity ?? '',
      tools: sections.tools ?? '',
      workspace: sections.workspace ?? '',
      skills: sections.skills ?? '',
      memories: sections.memories ?? '',
      // V2 新增字段：Rules 内容追加到用户上下文部分
      rules: this.formatRulesSection(rulesResult),
      // V2 新增字段：CLAUDE.md 内容
      claudeMd: this.formatClaudeMdSection(contextResult),
      // V2 新增字段：DESIGN.md 内容（条件加载）
      designMd: this.formatDesignMdSection(contextResult),
      dynamic: sections.dynamic ?? '',
    }
  }

  // ─── 私有方法 ─────────────────────────────────────────────

  /**
   * 格式化 Rules 部分
   *
   * 将 Rules 合并文本格式化为 system prompt 的一部分，
   * 追加到用户上下文部分，不覆盖基础模板。
   *
   * @param rulesResult - Rules 加载结果
   * @returns 格式化后的 Rules 文本
   */
  private formatRulesSection(rulesResult: RulesLoadResult): string {
    if (!rulesResult.mergedText.trim()) {
      return ''
    }

    const lines: string[] = ['## Project Rules', '']
    lines.push(rulesResult.mergedText)
    lines.push('')

    return lines.join('\n')
  }

  /**
   * 格式化 CLAUDE.md 部分
   *
   * 将 CLAUDE.md 内容格式化为 system prompt 的一部分。
   *
   * @param contextResult - 上下文注入结果
   * @returns 格式化后的 CLAUDE.md 文本
   */
  private formatClaudeMdSection(contextResult: ContextInjectionResult): string {
    if (contextResult.claudeMdFiles.length === 0) {
      return ''
    }

    const lines: string[] = ['## User Context (CLAUDE.md)', '']

    for (const file of contextResult.claudeMdFiles) {
      if (file.body.trim()) {
        lines.push(file.body)
        lines.push('')
      }
    }

    return lines.join('\n')
  }

  /**
   * 格式化 DESIGN.md 部分
   *
   * 将 DESIGN.md 内容格式化为 system prompt 的一部分（条件加载）。
   *
   * @param contextResult - 上下文注入结果
   * @returns 格式化后的 DESIGN.md 文本
   */
  private formatDesignMdSection(contextResult: ContextInjectionResult): string {
    if (contextResult.designMdFiles.length === 0) {
      return ''
    }

    const lines: string[] = ['## Design Context (DESIGN.md)', '']

    for (const file of contextResult.designMdFiles) {
      if (file.body.trim()) {
        lines.push(file.body)
        lines.push('')
      }
    }

    return lines.join('\n')
  }
}