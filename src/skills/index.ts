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

export { CompressionSkill } from './compression.js'
export { ErrorRecoverySkill } from './error-recovery.js'
export type { RecoveryStrategy } from './error-recovery.js'
export { ToolExecutionSkill } from './tool-execution.js'
export { SystemPromptSkill } from './system-prompt.js'
export { PermissionSkill } from './permission.js'
export { MessagePostprocessSkill } from './message-postprocess.js'

// ─── 新 Skill 实现（使用 MarkdownStrategySkill） ─────────────

export { BlastRadiusPermissionSkill } from './blast-radius-permission.js'
export type { BlastRadiusAssessment, BlastRadiusPermissionOutput } from './blast-radius-permission.js'
export { BashClassifier } from './bash-classifier.js'
export type {
  ApprovalMode,
  ClassificationLabel,
  ClassifierApprovalEntry,
  LLMClassifierFn,
  LLMClassificationResult,
  BashClassifierConfig,
  ClassifierDecision,
} from './bash-classifier.js'

export { PermissionPersistence } from './permission-persistence.js'
export type {
  PermissionScope,
  PermissionUpdate,
  PersistedPermissionEntry,
  PermissionStore,
  PermissionPersistenceConfig,
} from './permission-persistence.js'
export { HookGovernanceSkill } from './hook-governance.js'
export type {
  HookLifecycle,
  HookGovernanceResult,
  HookGovernanceOutput,
  HookGovernanceConfig,
} from './hook-governance.js'
export { ToolRuntimePipelineSkill } from './tool-runtime-pipeline-skill.js'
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
} from './tool-runtime-pipeline-skill.js'
export { ContextHygieneSkill } from './context-hygiene.js'
export type { ContextBudget, ContextHygieneOutput } from './context-hygiene.js'
export { BehaviorInstitutionSkill } from './behavior-institution.js'
export type { BehaviorRule, BehaviorInstitutionOutput } from './behavior-institution.js'
export { VerificationAgentSkill } from './verification-agent-skill.js'
export type {
  VerificationVerdict,
  ChangeType,
  VerificationEvidence,
  VerificationResult,
  VerificationAgentOutput,
  VerificationParams,
} from './verification-agent-skill.js'

// ─── 通用 Markdown 策略执行器 ────────────────────────────────

export { MarkdownStrategySkill } from './markdown-strategy-skill.js'
export type {
  MarkdownStrategyConfig,
  ParsedStrategy,
  ConditionBranch,
  ParameterValue,
  PromptStrategyOutput,
  PromptSection,
  RulesStrategyOutput,
  RuleEntry,
} from './markdown-strategy-skill.js'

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
} from './claude-code-skills.js'

// ─── Workflow Skill 扩展类型 ─────────────────────────────────

export { WorkflowSkillInstance } from './workflow-skill.js'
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
} from './workflow-skill.js'

// ─── 动态注册模块 ────────────────────────────────────────────

/** SkillManifest 元数据清单 */
export type { SkillManifest, SkillConfigField } from './skill-manifest.js'

/** SkillId 工具函数与常量 */
export {
  isValidSkillId,
  kebabToCamel,
  camelToKebab,
  SUBTYPE_EXCEPTIONS,
  SKILL_ID_PATTERN,
  SYSTEM_RESERVED_PREFIX,
} from './skill-id-utils.js'

/** SkillRegistry 注册中心 */
export { SkillRegistryImpl } from './skill-registry.js'
export type { SkillEntry, RegistrationResult } from './skill-registry.js'

/** SkillScanner 目录扫描器 */
export { SkillScannerImpl } from './skill-scanner.js'
export type { ScannedSkill } from './skill-scanner.js'
export type { SkillSource } from './skill-scanner.js'

/** ConfigMerger 配置合并器 */
export { ConfigMergerImpl } from './config-merger.js'
export type { SkillRegistryConfig, SkillConfigOverride } from './config-merger.js'

/** FrontendConfigGenerator 前端配置生成器 */
export { FrontendConfigGeneratorImpl } from './frontend-config-gen.js'
export type {
  NodeTemplate,
  SkillConfig,
  SkillConfigFieldOutput,
} from './frontend-config-gen.js'

/** Bootstrap 启动引导 */
export { bootstrap } from './bootstrap.js'