/**
 * 服务层模块导出
 *
 * @module server/services
 */

export { AgentLoopService } from './agent-loop-service.js'
export type { AgentLoopServiceConfig } from './agent-loop-service.js'

export { EvolutionService } from './evolution-service.js'
export type { EvolutionServiceConfig } from './evolution-service.js'

export { ABTestService } from './ab-test-service.js'
export type { ABTestServiceConfig } from './ab-test-service.js'

export { TemplateGenerator } from './template-generator.js'
export type {
  TemplateGenStage,
  TemplateGenSession,
  TemplateGenerateRequest,
  TemplateGenerateResponse,
  WorkflowTemplateOutput,
  TemplateValidationResult,
  InterceptionPointId,
} from './template-generator.js'

export { UserSettingsService } from './user-settings.js'
export type { UserSettings } from './user-settings.js'