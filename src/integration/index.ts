/**
 * V2 集成层模块导出
 *
 * 统一导出 Skill 系统增强集成的所有公共类型和类，
 * 供 Agent Loop V2 和其他外部模块使用。
 *
 * 包含三个集成模块：
 * - SkillRulesIntegration：Rules 与 SystemPromptSkill 集成
 * - SkillHooksIntegration：Hooks 与 PermissionSkill / ToolExecutionSkill 集成
 * - SkillMCPIntegration：MCP 与 ToolRegistry / ToolExecutionSkill 集成
 *
 * @module integration
 */

// ─── Skill 与 Rules 集成 ─────────────────────────────────────

export { SkillRulesIntegration } from './skill-rules.js'

export type {
  ExtendedPromptSections,
  RulesMetadata,
  ContextMetadata,
} from './skill-rules.js'

// ─── Skill 与 Hooks 集成 ─────────────────────────────────────

export { SkillHooksIntegration } from './skill-hooks.js'

export type {
  HookIntegrationResult,
  HookContextParams,
} from './skill-hooks.js'

// ─── Skill 与 MCP 集成 ──────────────────────────────────────

export { SkillMCPIntegration } from './skill-mcp.js'

export type {
  MCPToolsUpdateCallback,
  MCPServerStatusCallback,
  SkillMCPIntegrationConfig,
} from './skill-mcp.js'