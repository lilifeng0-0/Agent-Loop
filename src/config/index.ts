/**
 * 配置模块统一导出
 *
 * @module config
 */

export { getConfig, loadConfig, updateConfigValue, getConfigValue } from './loader.js'
export type { AppConfig, ServerConfig, LLMConfig, WebSocketConfig, McpConfig, ProjectProfileConfig, DynamicAgentConfig, EvolutionScheduleConfig, EvolutionAssessmentConfig } from './loader.js'
export { PATHS } from './paths.js'
export { DEFAULT_PROVIDER, DEFAULT_MODEL, COMPACTION_MODEL, DEFAULT_BASE_URL, LLM_DEFAULTS, REQUEST_TIMEOUT, RETRY, DEFAULT_CONFIRM_TIMEOUT, printConfigSummary, inferModelInfo, type ModelInfo } from './llm.js'
export {
  TOKEN_THRESHOLDS,
  PRUNING_THRESHOLDS,
  SESSION_RESUME_THRESHOLDS,
  FEEDBACK_THRESHOLDS,
  EVOLUTION_THRESHOLDS,
  DREAM_THRESHOLDS,
  TOOL_THRESHOLDS,
  DISTILL_THRESHOLDS,
  PAGINATION_DEFAULTS,
  VERSION_STORE_THRESHOLDS,
  AGENT_LOOP_THRESHOLDS,
  MESSAGE_BUS_THRESHOLDS,
  CONTEXT_TRAVERSAL_THRESHOLDS,
  SESSION_MEMORY_THRESHOLDS,
  STORAGE_THRESHOLDS,
  QUALITY_THRESHOLDS,
  EVOLUTION_SCHEDULE_THRESHOLDS,
  EVOLUTION_ASSESSMENT_THRESHOLDS,
} from './thresholds.js'