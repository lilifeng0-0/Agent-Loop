/**
 * Patch 模块导出
 *
 * @module evolution/patch
 */

export { PatchGenerator } from './generator.js'
export { RejectedEditBuffer } from './rejected-buffer.js'
export { LLMPatchGenerator } from './llm-generator.js'
export type { LLMPatchGeneratorConfig } from './llm-generator.js'
export { ReplayValidator } from './replay-validator.js'
export type { ReplayValidationResult, ReplayDetail, ReplayValidatorConfig } from './replay-validator.js'
export { ConfigPatcher } from './config-patcher.js'
export type { EvolvableConfigKey, ConfigPatchResult, ConfigAuditEntry } from './config-patcher.js'
export { ParameterTuner } from './parameter-tuner.js'
export type { ParameterTuningResult } from './parameter-tuner.js'
export { ABTestBridge, DEFAULT_AB_TEST_STRATEGY } from './ab-test-bridge.js'
export type { ABTestNecessity, ABTestStrategyConfig, ABTestValidationResult } from './ab-test-bridge.js'