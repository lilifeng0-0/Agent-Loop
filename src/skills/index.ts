/**
 * Skills 模块导出
 *
 * 导出所有策略 Skill 实现（6 个基础 + 6 个新 Skill）、12 个 Claude Code 工程化核心技能的 WorkflowConfig，
 * MarkdownStrategySkill 通用策略执行器，WorkflowSkill 扩展类型，
 * 以及动态注册相关模块（SkillRegistry、SkillScanner、ConfigMerger、FrontendConfigGen、Bootstrap）。
 *
 * @module skills
 */

// ─── 基础策略 Skill（6 个） ──────────────────────────────────

export { CompressionSkill } from './compression'
export { ErrorRecoverySkill } from './error-recovery'
export type { RecoveryStrategy } from './error-recovery'
export { ToolExecutionSkill } from './tool-execution'
export { SystemPromptSkill } from './system-prompt'
export { PermissionSkill } from './permission'
export { MessagePostprocessSkill } from './message-postprocess'

// ─── 新 Skill 实现（使用 MarkdownStrategySkill） ─────────────

export { BlastRadiusPermissionSkill } from './blast-radius-permission'
export type { BlastRadiusAssessment, BlastRadiusPermissionOutput } from './blast-radius-permission'
export { BashClassifier } from './bash-classifier'
export type {
  ApprovalMode,
  ClassificationLabel,
  ClassifierApprovalEntry,
  LLMClassifierFn,
  LLMClassificationResult,
  BashClassifierConfig,
  ClassifierDecision,
} from './bash-classifier'

export { PermissionPersistence } from './permission-persistence'
export type {
  PermissionScope,
  PermissionUpdate,
  PersistedPermissionEntry,
  PermissionStore,
  PermissionPersistenceConfig,
} from './permission-persistence'
export { HookGovernanceSkill } from './hook-governance'
export type {
  HookLifecycle,
  HookGovernanceResult,
  HookGovernanceOutput,
  HookGovernanceConfig,
} from './hook-governance'
export { ToolRuntimePipelineSkill } from './tool-runtime-pipeline-skill'
export type {
  ErrorCategory,
  ResolvedTool,
  ValidationResult,
  HookDecision,
  HookPermissionBehavior,
  PermissionDecision,
  ToolExecutionResult as PipelineToolExecutionResult,
  NormalizedResult,
  ErrorClassification,
  ToolPipelineOutput,
} from './tool-runtime-pipeline-skill'
export { ContextHygieneSkill } from './context-hygiene'
export type { ContextBudget, ContextHygieneOutput } from './context-hygiene'
export { BehaviorInstitutionSkill } from './behavior-institution'
export type { BehaviorRule, BehaviorInstitutionOutput } from './behavior-institution'
export { VerificationAgentSkill } from './verification-agent-skill'
export type {
  VerificationVerdict,
  ChangeType,
  VerificationEvidence,
  VerificationResult,
  VerificationAgentOutput,
  VerificationParams,
} from './verification-agent-skill'

// ─── 通用 Markdown 策略执行器 ────────────────────────────────

export { MarkdownStrategySkill } from './markdown-strategy-skill'
export type {
  MarkdownStrategyConfig,
  ParsedStrategy,
  ConditionBranch,
  ParameterValue,
  PromptStrategyOutput,
  PromptSection,
  RulesStrategyOutput,
  RuleEntry,
} from './markdown-strategy-skill'

// ─── Claude Code 工程化核心技能 WorkflowConfig ────────────────

export {
  agentLifecycleManagementConfig,
  behaviorInstitutionalizationConfig,
  blastRadiusPermissionConfig,
  contextHygieneSystemConfig,
  hookGovernanceLayerConfig,
  mcpIntegrationPlaneConfig,
  multiAgentOrchestrationConfig,
  promptAssemblyArchitectureConfig,
  promptCacheEconomicsConfig,
  skillWorkflowPackagingConfig,
  toolRuntimePipelineConfig,
  verificationAgentConfig,
  claudeCodeSkillConfigs,
} from './claude-code-skills'

// ─── Workflow Skill 扩展类型 ─────────────────────────────────

export { WorkflowSkillInstance } from './workflow-skill'
export type {
  WorkflowStepType,
  WorkflowState,
  WorkflowStepContext,
  SkillWorkflowStep,
  ConditionWorkflowStep,
  LoopWorkflowStep,
  SubWorkflowStep,
  ComposeWorkflowStep,
  TransformWorkflowStep,
  ParallelWorkflowStep,
  WorkflowStep,
  WorkflowConfig,
  WorkflowStepRecord,
  WorkflowResult,
  WorkflowTemplates,
} from './workflow-skill'

// ─── 动态注册模块 ────────────────────────────────────────────

/** SkillManifest 元数据清单 */
export type { SkillManifest, SkillConfigField } from './skill-manifest'

/** SkillId 工具函数与常量 */
export {
  isValidSkillId,
  kebabToCamel,
  camelToKebab,
  SUBTYPE_EXCEPTIONS,
  SKILL_ID_PATTERN,
  SYSTEM_RESERVED_PREFIX,
} from './skill-id-utils'

/** SkillRegistry 注册中心 */
export { SkillRegistryImpl } from './skill-registry'
export type { SkillEntry, RegistrationResult } from './skill-registry'

/** SkillScanner 目录扫描器 */
export { SkillScannerImpl } from './skill-scanner'
export type { ScannedSkill } from './skill-scanner'
export type { SkillSource } from './skill-scanner'

/** ConfigMerger 配置合并器 */
export { ConfigMergerImpl } from './config-merger'
export type { SkillRegistryConfig, SkillConfigOverride } from './config-merger'

/** FrontendConfigGenerator 前端配置生成器 */
export { FrontendConfigGeneratorImpl } from './frontend-config-gen'
export type {
  NodeTemplate,
  SkillConfig,
  SkillConfigFieldOutput,
} from './frontend-config-gen'

/** Bootstrap 启动引导 */
export { bootstrap } from './bootstrap'