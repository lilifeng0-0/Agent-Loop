/**
 * 路由模块导出
 *
 * @module server/routes
 */

export { createSkillsRouter } from './skills'
export { createChatRouter } from './chat'
export { createEvolveRouter } from './evolve'
export { createABTestRouter } from './ab-test'

// V2 路由
export { createMCPRouter } from './mcp'
export { createHooksRouter } from './hooks'
export { createRulesRouter } from './rules'
export { createCheckpointRouter } from './checkpoint'
export { createDreamRouter } from './dream'
export { createFilesRouter } from './files'
export { createContextRouter } from './context'
export { createLLMRouter } from './llm'

// V3 路由 — Skill 参数、工作流导出/导入、多 Agent 编排
export { createSkillParamsRouter } from './skill-params'
export { createWorkflowRouter } from './workflow'
export { createAgentsRouter, createAgentRolesRouter } from './agents'
export { createSessionsRouter } from './sessions'

// V4 路由 — 模板生成
export { createTemplatesRouter } from './templates'