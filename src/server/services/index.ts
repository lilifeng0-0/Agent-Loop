/**
 * 服务层模块导出
 *
 * @module server/services
 */

export { AgentLoopService } from './agent-loop-service'
export type { AgentLoopServiceConfig } from './agent-loop-service'

export { EvolutionService } from './evolution-service'
export type { EvolutionServiceConfig } from './evolution-service'

export { ABTestService } from './ab-test-service'
export type { ABTestServiceConfig } from './ab-test-service'

export { TemplateGenerator } from './template-generator'
export type {
  TemplateGenStage,
  TemplateGenSession,
  TemplateGenerateRequest,
  TemplateGenerateResponse,
  WorkflowTemplateOutput,
  TemplateValidationResult,
  InterceptionPointId,
} from './template-generator'