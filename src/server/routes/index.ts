/**
 * 路由模块导出
 *
 * @module server/routes
 */

export { createSkillsRouter } from './skills.js'
export { createChatRouter } from './chat.js'
export { createEvolveRouter } from './evolve.js'
export { createABTestRouter } from './ab-test.js'

// V2 路由
export { createMCPRouter } from './mcp.js'
export { createHooksRouter } from './hooks.js'
export { createRulesRouter } from './rules.js'
export { createCheckpointRouter } from './checkpoint.js'
export { createDreamRouter } from './dream.js'
export { createFilesRouter } from './files.js'
export { createContextRouter } from './context.js'
export { createLLMRouter } from './llm.js'

// V3 路由 — Skill 参数、工作流导出/导入、多 Agent 编排
export { createSkillParamsRouter } from './skill-params.js'
export { createWorkflowRouter } from './workflow.js'
export { createAgentsRouter, createAgentRolesRouter } from './agents.js'
export { createSessionsRouter } from './sessions.js'

// V4 路由 — 模板生成
export { createTemplatesRouter } from './templates.js'

// 用户设置路由
export { createSettingsRouter } from './settings.js'

// V5 路由 — CLI 命令执行
export { createCliRouter } from './cli.js'

// V6 路由 — Advisor、项目画像、模型列表、管道配置
export { createAdvisorRouter } from './advisor.js'
export { createProfileRouter } from './project-profile.js'
export { createModelsRouter } from './models.js'
export { createPipelineRouter } from './pipeline.js'

// V6 路由 — 沙箱管理
export { createSandboxRouter } from './sandbox.js'