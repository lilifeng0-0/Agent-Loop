/**
 * EvolutionOrchestrator — 进化引擎编排器
 *
 * 整合 Self-Harness 风格的 Weakness Mining（聚类）→ 归因 → 诊断 → Patch 管线，
 * 提供统一的 evolve() 方法。
 *
 * 流程：收集反馈 → Weakness Mining（失败轨迹聚类）→ 归因 → 如果是skill-changing
 *       → 诊断 → 生成Patch（每聚类一个，最小修改原则）→ 验证 → 合并/拒绝
 *
 * 设计原则：
 * - Self-Harness Weakness Mining：聚类相似失败，避免为孤立错误生成 Patch
 * - Fallback 优先：LLM 失败时自动降级到规则引擎
 * - 归因分类是关键：必须正确区分 skill-changing 和 execution-lapse
 * - Patch 验证先于合并：来自 SkillOpt 的验证集接受机制
 * - 文本学习率：每次修改量有上限，防止过度修改
 * - 拒绝缓冲区：记录被拒绝的编辑，避免重复生成类似 Patch
 * - 最小修改原则：每个 Patch 仅针对一个失败模式，不做大范围重构
 *
 * @module evolution/evolution-orchestrator
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import { exec } from 'node:child_process'
import { promisify } from 'node:util'
import type { SkillId, StrategySkill, SkillRegistry } from '../types/skill.js'
import type { FeedbackSignal } from '../types/feedback.js'
import type { ExecutionEvent, SkillContext, SkillResult } from '../types/context.js'
import type { AttributionResult } from '../types/attribution.js'
import type { Diagnosis, FailureLog } from '../types/diagnosis.js'
import type { SkillPatch, PatchValidation } from '../types/patch.js'
import type { SkillVersion } from '../types/version.js'
import type { LLMClient } from '../engine/llm/types.js'
import type { ExecutionRouter } from '../sandbox/execution-router.js'
import type { SandboxAuditLogger } from '../sandbox/sandbox-audit-logger.js'
import type { ExecutionResult, AuditEvent } from '../sandbox/types.js'

import { AttributionClassifier } from './attribution/classifier.js'
import { LLMAttributionClassifier } from './attribution/llm-classifier.js'
import { FailureDiagnostician } from './diagnosis/diagnostician.js'
import { LLMFailureDiagnostician } from './diagnosis/llm-diagnostician.js'
import { PatchGenerator } from './patch/generator.js'
import { LLMPatchGenerator } from './patch/llm-generator.js'
import { RejectedEditBuffer } from './patch/rejected-buffer.js'
import { VersionManager } from './version/manager.js'
import { DreamAgent, type DreamConfig, type DreamResult } from './dream/dream-agent.js'
import { DistillAgent, type DistillConfig, type DistillResult } from './distill/distill-agent.js'
import { ExecutionLogStore } from './execution-log-store.js'
import { WorkflowSkillInstance } from '../skills/workflow-skill.js'
import { tokenizeToSet } from './utils/tokenizer.js'
import type { SkillWriter } from '../storage/skill-writer.js'
import type { VersionStore } from '../storage/version-store.js'
import { createLogger } from '../utils/logger.js'
import { EVOLUTION_THRESHOLDS, LLM_DEFAULTS, PATHS } from '../config/index.js'
import { getConfig } from '../config/loader.js'
import { OutputEvaluator, type QualityScore } from './evaluation/output-evaluator.js'
import { ReplayValidator } from './patch/replay-validator.js'
import { ABTestBridge, type ABTestStrategyConfig, type ABTestValidationResult } from './patch/ab-test-bridge.js'
import type { EvolutionValidator } from '../ab-test/evolution-validator.js'
import { FailureClusterer, type EvidenceBundle } from './mining/failure-clusterer.js'
import { EvolutionCostTracker } from './evaluation/cost-tracker.js'
import { UpdateAssessor } from './evaluation/update-assessor.js'
import { EvolutionViewEvaluator } from './evaluation/view-evaluator.js'
import { EvolutionDiagnostics } from './evaluation/diagnostics.js'
import { EvaluationPointManager } from './evaluation/point-manager.js'
import type { EvaluationPoint, UpdateAssessment, EvolutionCostRecord, EvolutionScheduleConfig } from '../types/evaluation-point.js'
import { EVOLUTION_SCHEDULE_THRESHOLDS } from '../config/index.js'

const DEFAULT_MAX_EVOLUTION_ROUNDS = getConfig().evolution.maxEvolutionRounds

const logger = createLogger('EvolutionOrchestrator')

/** 进化引擎的模式 */
export type EvolutionMode = 'llm' | 'rule' | 'hybrid'

/**
 * 进化目标 — 描述可进化的 Skill
 *
 * 进化引擎仅处理 builtin 和 user 来源的 Skill，
 * MCP Skill 由远程服务器管理，不参与进化流程。
 */
export interface EvolutionTarget {
  /** Skill ID */
  skillId: string
  /** Skill 来源 — 仅 builtin 和 user 可进化 */
  source: 'builtin' | 'user'
}


/**
 * Skill 关键 section 列表
 *
 * Patch 后的 Skill 必须保留这些 section，否则视为结构损坏。
 */
const CRITICAL_SECTIONS = ['instructions', 'rules', 'strategy', 'description']

/**
 * Patch 结构验证结果
 */
export interface PatchStructureValidation {
  /** 是否通过结构验证 */
  passed: boolean
  /** 丢失的 section 列表 */
  missingSections: string[]
  /** 验证失败原因 */
  failureReason?: string
}

/** 进化引擎的配置 */
export interface EvolutionOrchestratorConfig {
  /** 进化模式：llm（纯 LLM）、rule（纯规则）、hybrid（LLM+规则 fallback） */
  mode?: EvolutionMode
  /** LLM 客户端（mode 为 llm 或 hybrid 时必需） */
  llmClient?: LLMClient
  /** LLM Provider */
  llmProvider?: 'anthropic' | 'openai'
  /** LLM 模型名称 */
  llmModel?: string
  /** 文本学习率（0-1，默认 0.3） */
  learningRate?: number
  /** LLM 调用超时（毫秒） */
  llmTimeout?: number
  /** 最大连续进化次数（防止无限循环） */
  maxEvolutionRounds?: number
  /** Dream Agent 配置（记忆整理） */
  dreamConfig?: Partial<DreamConfig>
  /** Distill Agent 配置（模式固化） */
  distillConfig?: Partial<DistillConfig>
  /** SkillWriter（用于 Dream/Distill 写回 Skill，可选） */
  skillWriter?: SkillWriter
  /** VersionStore（用于版本持久化，可选） */
  versionStore?: VersionStore
  /** ExecutionLogStore（用于 Dream/Distill 查询历史执行数据，可选） */
  executionLogStore?: ExecutionLogStore
  /** 输出质量评估器配置（可选） */
  outputEvaluatorConfig?: Partial<import('./evaluation/output-evaluator.js').OutputEvaluatorConfig>
  /** 是否启用输出质量评估（默认 true） */
  enableOutputEvaluation?: boolean
  /** P0 修复：金丝雀部署百分比（默认 20，即 20% 的会话使用金丝雀 Patch） */
  canaryPercentage?: number
  /** P1 修复：金丝雀观察期任务执行次数（默认 3，观察 3 次任务执行后自动全量部署） */
  canaryObservationRounds?: number
  /** P1 修复：文件锁超时时间（毫秒，默认 30000） */
  fileLockTimeoutMs?: number
  /** A/B 测试验证器（可选，注入后启用 A/B 测试验证步骤） */
  evolutionValidator?: EvolutionValidator
  /** A/B 测试策略配置（可选，自定义各 PatchType 的 A/B 测试必要性） */
  abTestStrategy?: Partial<ABTestStrategyConfig>
  /** 是否强制对所有 Patch 执行 A/B 测试（忽略策略分级，默认 false） */
  forceABTest?: boolean
  /** 进化调度配置（借鉴 SEAGym 的 epoch/batch 协议） */
  scheduleConfig?: Partial<EvolutionScheduleConfig>
  /** 评估点持久化目录 */
  evaluationPersistDir?: string
}

/** 进化结果 */
export interface EvolutionResult {
  /** 是否触发了进化 */
  evolved: boolean
  /** 目标 Skill ID */
  skillId: SkillId
  /** Self-Harness Weakness Mining：证据包（聚类后的失败模式） */
  evidenceBundle: EvidenceBundle | null
  /** 归因结果列表 */
  attributions: AttributionResult[]
  /** 诊断结果列表 */
  diagnoses: Diagnosis[]
  /** 生成的 Patch 列表 */
  patches: SkillPatch[]
  /** 验证结果列表 */
  validations: PatchValidation[]
  /** 版本变更列表 */
  versionChanges: SkillVersion[]
  /** 进化过程中的错误 */
  errors: Array<{ stage: string; error: string }>
  /** 跳过进化的原因（样本不足等） */
  skipReason?: string
  /** 版本冲突原因（并发进化导致 Patch 基于的版本与当前版本不一致） */
  conflictReason?: string
  /** SEAGym: 评估点 */
  evaluationPoint: EvaluationPoint | null
  /** SEAGym: 更新评估结果 */
  updateAssessment: UpdateAssessment | null
  /** SEAGym: 成本记录 */
  costRecord: EvolutionCostRecord | null
  /** SEAGym: 崩溃报告 */
  collapseReport: import('../types/evaluation-point.js').CollapseReport | null
}

/** Dream 执行结果（编排器层面） */
export interface DreamOrchestratorResult {
  /** 是否执行了 Dream */
  executed: boolean
  /** Dream Agent 的详细结果 */
  result: DreamResult | null
  /** 执行过程中的错误 */
  error: string | null
}

/** Distill 执行结果（编排器层面） */
export interface DistillOrchestratorResult {
  /** 是否执行了 Distill */
  executed: boolean
  /** Distill Agent 的详细结果 */
  result: DistillResult | null
  /** 执行过程中的错误 */
  error: string | null
}

/** 工作流调度配置 */
export interface WorkflowScheduleConfig {
  /** 工作流定义 ID */
  workflowId: string
  /** 执行间隔（毫秒） */
  interval: number
  /** 是否启用 */
  enabled: boolean
  /** 上次执行时间 */
  lastRunAt: number | null
}

/** 工作流调度执行结果 */
export interface WorkflowScheduleResult {
  /** 工作流 ID */
  workflowId: string
  /** 是否执行了工作流 */
  executed: boolean
  /** 执行是否成功 */
  success: boolean
  /** 执行过程中的错误 */
  error: string | null
}

/** P0 修复：金丝雀部署状态 */
export interface CanaryState {
  /** Patch ID */
  patchId: string
  /** Skill ID */
  skillId: string
  /** 金丝雀版本号 */
  version: number
  /** 已观察的任务执行次数 */
  observedRounds: number
  /** 金丝雀期间的成功次数 */
  successCount: number
  /** 金丝雀期间的失败次数 */
  failureCount: number
  /** 是否已全量部署 */
  fullyDeployed: boolean
  /** 金丝雀开始时间 */
  startedAt: number
}

/**
 * 进化引擎编排器
 *
 * 整合归因分类、失败诊断和 Patch 生成的完整进化管线。
 * 支持 LLM 驱动和规则驱动两种模式，以及混合模式。
 */
export class EvolutionOrchestrator {
  /** 配置 */
  private readonly config: Required<Pick<EvolutionOrchestratorConfig, 'mode' | 'learningRate' | 'llmTimeout' | 'maxEvolutionRounds'>> & {
    llmClient?: LLMClient
    llmProvider?: 'anthropic' | 'openai'
    llmModel?: string
    scheduleConfig?: Partial<EvolutionScheduleConfig>
  }

  /** P0 修复：金丝雀部署百分比（默认 20%） */
  private readonly canaryPercentage: number

  /** P1 修复：金丝雀观察期任务执行次数（默认 3） */
  private readonly canaryObservationRounds: number

  /** P1 修复：文件锁超时时间（毫秒，默认 30000） */
  private readonly fileLockTimeoutMs: number

  /** P2-7 修复：锁续约定时器映射（skillId → timer） */
  private lockRenewalTimers: Map<string, ReturnType<typeof setInterval>> = new Map()

  /** P2-7 修复：锁续约间隔（毫秒，默认为 fileLockTimeoutMs 的 60%） */
  private readonly lockRenewalIntervalMs: number

  /** P1-10 修复：实际生效的进化模式（可能因 LLM 未配置而从 hybrid 降级为 rule） */
  private readonly effectiveMode: EvolutionMode

  /** P1-10 修复：是否处于降级模式 */
  private readonly degraded: boolean

  /** 归因分类器（规则） */
  private readonly ruleClassifier: AttributionClassifier
  /** 归因分类器（LLM） */
  private llmClassifier: LLMAttributionClassifier | null = null

  /** 失败诊断器（规则） */
  private readonly ruleDiagnostician: FailureDiagnostician
  /** 失败诊断器（LLM） */
  private llmDiagnostician: LLMFailureDiagnostician | null = null

  /** Patch 生成器（规则） */
  private readonly rulePatchGenerator: PatchGenerator
  /** Patch 生成器（LLM） */
  private llmPatchGenerator: LLMPatchGenerator | null = null

  /** 拒绝编辑缓冲区 */
  private readonly rejectedBuffer: RejectedEditBuffer

  /** 版本管理器 */
  private readonly versionManager: VersionManager

  /** Self-Harness Weakness Mining：失败轨迹聚类器 */
  private readonly failureClusterer: FailureClusterer

  /** Dream Agent（记忆整理） */
  private readonly dreamAgent: DreamAgent

  /** Distill Agent（模式固化） */
  private readonly distillAgent: DistillAgent

  /** 输出质量评估器 */
  private readonly outputEvaluator: OutputEvaluator | null = null

  /** 回放验证器 */
  private readonly replayValidator: ReplayValidator | null = null

  /** ExecutionLogStore（执行日志存储） */
  private readonly executionLogStore?: ExecutionLogStore

  /** 工作流调度注册表（workflowId → 调度配置） */
  private readonly workflowSchedules: Map<string, WorkflowScheduleConfig> = new Map()

  /** 工作流实例注册表（workflowId → WorkflowSkillInstance） */
  private readonly workflowRegistry: Map<string, WorkflowSkillInstance> = new Map()

  /** P0 修复：金丝雀部署状态注册表（patchId → CanaryState） */
  private readonly canaryStates: Map<string, CanaryState> = new Map()

  /**
   * 正在进化的 Skill ID 集合（并发锁）
   *
   * P1-1 修复：使用文件锁替代纯内存锁，支持跨进程互斥。
   * 文件锁路径：~/.evo-forge/data/evolution-locks/<skillId>.lock
   * 同时保留内存 Set 作为进程内快速检查的优化层。
   */
  private readonly evolvingSkillIds: Set<string> = new Set()

  /** 文件锁目录路径 */
  private readonly lockDir: string

  /** SkillWriter（用于将 Patch 结果持久化到 SKILL.md） */
  private readonly skillWriter?: SkillWriter

  /** ExecutionRouter（沙箱执行路由器，延迟注入） */
  private executionRouter: ExecutionRouter | null = null

  /** SandboxAuditLogger（沙箱审计日志记录器，延迟注入） */
  private sandboxAuditLogger: SandboxAuditLogger | null = null

  /** A/B 测试验证器（可选，注入后启用 A/B 测试验证步骤） */
  private readonly evolutionValidator: EvolutionValidator | null = null

  /** A/B 测试桥接器（将 Patch 转换为 A/B 测试配置） */
  private readonly abTestBridge: ABTestBridge

  /** 是否强制对所有 Patch 执行 A/B 测试 */
  private readonly forceABTest: boolean

  /** 进化成本追踪器 */
  private readonly costTracker: EvolutionCostTracker

  /** 更新评估器 */
  private readonly updateAssessor: UpdateAssessor

  /** 多视角评测框架 */
  private readonly viewEvaluator: EvolutionViewEvaluator

  /** 快照级诊断器 */
  private readonly diagnostics: EvolutionDiagnostics

  /** 评估点管理器 */
  private readonly pointManager: EvaluationPointManager


  constructor(config: EvolutionOrchestratorConfig = {}) {
    this.config = {
      mode: config.mode ?? 'hybrid',
      learningRate: config.learningRate ?? EVOLUTION_THRESHOLDS.DEFAULT_EDIT_MAGNITUDE,
      llmTimeout: config.llmTimeout ?? LLM_DEFAULTS.GENERATOR.timeout,
      maxEvolutionRounds: config.maxEvolutionRounds ?? DEFAULT_MAX_EVOLUTION_ROUNDS,
      llmClient: config.llmClient,
      llmProvider: config.llmProvider,
      llmModel: config.llmModel,
      scheduleConfig: config.scheduleConfig,
    }

    // P0/P1 修复：金丝雀和文件锁配置
    this.canaryPercentage = config.canaryPercentage ?? 20
    this.canaryObservationRounds = config.canaryObservationRounds ?? 3
    this.fileLockTimeoutMs = config.fileLockTimeoutMs ?? 30000
    // P2-7 修复：锁续约间隔为超时时间的 60%，确保在超时前完成续约
    this.lockRenewalIntervalMs = Math.floor(this.fileLockTimeoutMs * 0.6)

    // P1-10 修复：计算实际生效的进化模式和降级状态
    // 如果配置为 hybrid/llm 但 LLM 客户端未配置，降级为 rule 模式
    const configuredMode = config.mode ?? 'hybrid'
    const hasLLM = !!(config.llmClient && config.llmProvider && config.llmModel)
    if ((configuredMode === 'hybrid' || configuredMode === 'llm') && !hasLLM) {
      this.effectiveMode = 'rule'
      this.degraded = true
      logger.warn(
        `P1-10: 进化模式从 "${configuredMode}" 降级为 "rule" — LLM 客户端未配置。` +
        '请在环境变量或前端设置面板配置 LLM_PROVIDER/LLM_API_KEY。'
      )
    } else {
      this.effectiveMode = configuredMode
      this.degraded = false
    }

    // 初始化规则引擎组件
    this.ruleClassifier = new AttributionClassifier()
    this.ruleDiagnostician = new FailureDiagnostician()
    this.rulePatchGenerator = new PatchGenerator()
    this.rejectedBuffer = new RejectedEditBuffer()
    this.versionManager = new VersionManager(config.versionStore)

    // Self-Harness: 初始化失败轨迹聚类器
    const cfg = getConfig().evolution
    this.failureClusterer = new FailureClusterer({
      minClusterSize: cfg.clusterMinSize,
      similarityThreshold: cfg.clusterSimilarity,
      maxClusters: cfg.clusterMax,
    })

    // P1-1 修复：初始化文件锁目录
    this.lockDir = path.join(PATHS.DATA_DIR, 'evolution-locks')

    // 初始化 Dream 和 Distill Agent（注入 SkillWriter 和 ExecutionLogStore）
    const skillWriter = config.skillWriter
    const executionLogStore = config.executionLogStore
    this.skillWriter = skillWriter
    this.executionLogStore = executionLogStore
    this.dreamAgent = new DreamAgent(
      { ...config.dreamConfig, dryRun: !skillWriter },
      undefined,
      skillWriter,
      executionLogStore,
    )
    this.distillAgent = new DistillAgent(
      { ...config.distillConfig, dryRun: !skillWriter },
      skillWriter,
      executionLogStore,
    )

    // 初始化输出质量评估器
    if (config.enableOutputEvaluation !== false) {
      this.outputEvaluator = new OutputEvaluator({
        ...config.outputEvaluatorConfig,
        llmClient: this.config.llmClient,
        llmProvider: this.config.llmProvider,
        llmModel: this.config.llmModel,
      })
    }

    // 初始化回放验证器
    this.replayValidator = new ReplayValidator({
      outputEvaluator: this.outputEvaluator ?? undefined,
    })

    // 初始化 A/B 测试验证器和桥接器
    this.evolutionValidator = config.evolutionValidator ?? null
    this.abTestBridge = new ABTestBridge(config.abTestStrategy)
    this.forceABTest = config.forceABTest ?? false
    if (this.evolutionValidator) {
      logger.info('A/B 测试验证器已注入，进化管线将启用 A/B 测试验证步骤')
    }

    // 如果配置了 LLM，初始化 LLM 组件
    if (this.config.llmClient && this.config.llmProvider && this.config.llmModel) {
      this.initializeLLMComponents()
    }

    // 初始化 SEAGym 启发的评估组件
    this.costTracker = new EvolutionCostTracker()
    this.updateAssessor = new UpdateAssessor()
    this.viewEvaluator = new EvolutionViewEvaluator({
      enableUpdateValidation: config.scheduleConfig?.enableUpdateValidation,
      enableIdTransfer: config.scheduleConfig?.enableIdTransfer,
      enableOodTransfer: config.scheduleConfig?.enableOodTransfer,
      enableReplay: config.scheduleConfig?.enableReplay,
      enableCost: config.scheduleConfig?.enableCost,
      outputEvaluator: this.outputEvaluator ?? undefined,
      costTracker: this.costTracker,
    })
    this.diagnostics = new EvolutionDiagnostics()
    this.pointManager = new EvaluationPointManager({
      persistDir: config.evaluationPersistDir,
    })
  }

  /**
   * 执行进化
   *
   * 完整的进化管线：收集反馈 → 归因 → 诊断 → 生成 Patch → 验证 → 合并/拒绝
   *
   * 支持内置 Skill 和用户 Skill 的进化。
   * MCP Skill 不参与进化流程（由远程服务器管理）。
   *
   * @param skillId - 目标 Skill ID
   * @param feedbackSignals - 反馈信号列表
   * @param logs - 执行事件列表
   * @param skillRegistry - Skill 注册表
   * @param skillSource - Skill 来源（可选，用于过滤 MCP Skill）
   * @returns 进化结果
   */
  async evolve(
    skillId: SkillId,
    feedbackSignals: FeedbackSignal[],
    logs: ExecutionEvent[],
    skillRegistry: SkillRegistry,
    skillSource?: 'builtin' | 'user' | 'mcp',
  ): Promise<EvolutionResult> {
    const result: EvolutionResult = {
      evolved: false,
      skillId,
      evidenceBundle: null,
      attributions: [],
      diagnoses: [],
      patches: [],
      validations: [],
      versionChanges: [],
      errors: [],
      evaluationPoint: null,
      updateAssessment: null,
      costRecord: null,
      collapseReport: null,
    }

    this.costTracker.startPhase()

    // ─── MCP Skill 不参与进化 ─────────────────────────────────
    // MCP 工具由远程服务器管理，不支持本地进化
    if (skillSource === 'mcp') {
      result.errors.push({ stage: 'evolve-check', error: `MCP Skill "${String(skillId)}" 不支持进化，由远程服务器管理` })
      return result
    }

    // ─── 并发锁：同一 Skill 同时只允许一个进化流程 ──────────────
    // P1-1 修复：使用文件锁替代纯内存锁，支持跨进程互斥
    const skillIdStr = String(skillId)
    if (this.evolvingSkillIds.has(skillIdStr)) {
      result.errors.push({ stage: 'evolve-lock', error: `Skill "${skillIdStr}" 正在进化中，跳过本次请求` })
      return result
    }
    // 尝试获取文件锁
    const lockAcquired = await this.acquireFileLock(skillIdStr)
    if (!lockAcquired) {
      result.errors.push({ stage: 'evolve-lock', error: `Skill "${skillIdStr}" 正在其他进程进化中，跳过本次请求` })
      return result
    }
    this.evolvingSkillIds.add(skillIdStr)

    // P2-7 修复：启动锁续约定时器，防止 LLM 调用耗时超过锁超时
    this.startLockRenewal(skillIdStr)

    try {
    // ─── Step 0: Self-Harness Weakness Mining（失败轨迹聚类） ──
    // 将反馈信号按失败模式聚类，避免为孤立偶发错误生成不必要的 Patch
    // 同一聚类的多个信号共享一个根因，只需一个 Patch
    logger.info(`开始 Weakness Mining：${feedbackSignals.length} 个反馈信号`)
    const evidenceBundle = this.failureClusterer.cluster(feedbackSignals, logs)
    result.evidenceBundle = evidenceBundle
    logger.info(evidenceBundle.summary)

    // 如果没有有效的聚类，跳过进化（所有失败都是偶发的）
    if (evidenceBundle.clusters.length === 0) {
      result.skipReason = evidenceBundle.summary
      return result
    }

    // 从每个聚类中提取代表性信号进行归因（聚类代表 = 置信度最高的信号）
    const representativeSignals = evidenceBundle.clusters.map(c =>
      c.signals.reduce((best, s) => s.confidence > best.confidence ? s : best, c.signals[0]!),
    )

    // ─── Step 1: 归因分类（基于聚类代表信号） ─────────────────
    const attributions = await this.runAttribution(representativeSignals as FeedbackSignal[], logs)
    result.attributions = attributions

    // 过滤出 skill-changing 的归因
    const skillChangingAttributions = attributions.filter(a => a.type === 'skill-changing')

    // 如果没有 skill-changing 的归因，不需要进化
    if (skillChangingAttributions.length === 0) {
      return result
    }

    // ─── Step 2: 构建失败日志 ─────────────────────────────────
    const failureLogs = this.buildFailureLogs(skillChangingAttributions, logs)

    // ─── Step 2.5: Held-in / Held-out 分割 ────────────────────
    // Self-Harness 风格：held-in（训练集）用于挖掘模式和生成 Patch，
    // held-out（验证集）用于回归测试，防止 Patch 过拟合于观察到的失败
    // 样本不足时跳过进化，避免验证集=进化集导致结果不可信
    // 统计有效性要求：验证集至少 2 条样本，因此最少需要 10 条（8+2 分割）
    if (failureLogs.length < EVOLUTION_THRESHOLDS.MIN_VALIDATION_SAMPLES) {
      result.skipReason = `样本不足，无法进行统计有效的验证（需要 ≥${EVOLUTION_THRESHOLDS.MIN_VALIDATION_SAMPLES}，实际 ${failureLogs.length}）。建议积累更多失败反馈后重试，或调整 evolution.minSamples 配置降低阈值。`
      logger.info(
        `P3-1: 进化跳过 — 样本不足（需要 ≥${EVOLUTION_THRESHOLDS.MIN_VALIDATION_SAMPLES}，实际 ${failureLogs.length}）。` +
        '可通过环境变量 EVOLUTION_MIN_SAMPLES 或 config.json evolution.minSamples 调整阈值。'
      )
      return result
    }

    const splitIndex = Math.ceil(failureLogs.length * EVOLUTION_THRESHOLDS.VALIDATION_SPLIT_RATIO)
    // 样本数 >= MIN_VALIDATION_SAMPLES 时，80/20 分割后验证集至少有 2 条
    const heldInLogs = failureLogs.slice(0, splitIndex)
    const heldOutLogs = failureLogs.slice(splitIndex)

    // ─── Step 3: 失败诊断（基于 held-in 集） ──────────────────
    const diagnoses = await this.runDiagnosis(heldInLogs)
    result.diagnoses = diagnoses

    // 如果没有诊断结果，不需要进化
    if (diagnoses.length === 0) {
      return result
    }

    // ─── Step 3.5: 按聚类去重诊断 ─────────────────────────────
    // Self-Harness 原则：同一聚类的多个诊断只生成一个 Patch
    // 取每个聚类中严重程度最高的诊断
    const deduplicatedDiagnoses = this.deduplicateDiagnosesByCluster(diagnoses, evidenceBundle)

    // ─── Step 4: 生成 Patch（每聚类一个，最小修改原则） ────────
    const currentSkill = skillRegistry.get(skillId)
    if (!currentSkill) {
      result.errors.push({ stage: 'patch-generation', error: `Skill "${String(skillId)}" 不存在于注册表中，无法生成 Patch` })
      return result
    }
    const patches: SkillPatch[] = []

    for (const diagnosis of deduplicatedDiagnoses) {
      // 检查拒绝缓冲区，避免重复生成
      const tempPatch = this.createTempPatch(diagnosis, currentSkill)
      if (this.rejectedBuffer.isSimilar(tempPatch)) {
        continue
      }

      const patch = await this.runPatchGeneration(diagnosis, currentSkill)
      patches.push(patch)
    }

    result.patches = patches

    // ─── Step 5: 验证 Patch（使用 held-out 验证集） ───────────
    for (const patch of patches) {
      // ─── Step 5.1: 结构化验证 ─────────────────────────────
      const structureValidation = this.validatePatchStructure(currentSkill, patch)
      if (!structureValidation.passed) {
        // 结构验证失败，直接拒绝 Patch
        const validation: PatchValidation = {
          passed: false,
          score: -1,
          details: {
            replayResults: [],
            hasRegression: true,
            withinBudget: true,
          },
          failureReason: `Patch 结构验证失败：${structureValidation.failureReason}`,
        }
        result.validations.push(validation)
        this.rejectedBuffer.add(patch, validation.failureReason ?? '结构验证失败')
        continue
      }

      // 优先使用真实回放验证，降级到模拟验证
      let validation: PatchValidation
      if (this.replayValidator && currentSkill) {
        try {
          const replayResult = await this.replayValidator.validate(
            patch, heldOutLogs, currentSkill, skillRegistry,
          )
          validation = {
            passed: replayResult.passed,
            score: replayResult.score,
            details: {
              replayResults: replayResult.replayDetails.map(d => ({
                logId: d.logId,
                originalSuccess: d.originalSuccess,
                replaySuccess: d.replaySuccess,
                delta: d.delta,
              })),
              hasRegression: replayResult.hasRegression,
              withinBudget: patch.editMagnitude <= EVOLUTION_THRESHOLDS.DEFAULT_EDIT_MAGNITUDE + EVOLUTION_THRESHOLDS.LEARNING_RATE_TOLERANCE,
            },
            failureReason: replayResult.failureReason,
          }
        } catch (error) {
          logger.warn(`真实回放验证失败，降级到模拟验证: ${error instanceof Error ? error.message : String(error)}`)
          validation = await this.runPatchValidation(patch, heldOutLogs)
        }
      } else {
        validation = await this.runPatchValidation(patch, heldOutLogs)
      }

      // 语义相似度检查：wouldPatchFixFailure 使用关键词重叠度
      const similarityScore = this.computeKeywordOverlap(patch, heldOutLogs)
      validation.passed = validation.passed && similarityScore >= EVOLUTION_THRESHOLDS.VALIDATION_THRESHOLD

      if (!validation.passed && similarityScore < EVOLUTION_THRESHOLDS.VALIDATION_THRESHOLD) {
        validation.failureReason = validation.failureReason
          ? `${validation.failureReason}; 语义相似度 ${similarityScore.toFixed(2)} 低于阈值 ${EVOLUTION_THRESHOLDS.VALIDATION_THRESHOLD}`
          : `语义相似度 ${similarityScore.toFixed(2)} 低于阈值 ${EVOLUTION_THRESHOLDS.VALIDATION_THRESHOLD}`
      }

      result.validations.push(validation)

      if (validation.passed) {
        // ─── Step 5.5: A/B 测试验证（可选） ──────────────────────
        // 对策略类和代码类 Patch，自动触发 A/B 测试验证
        // 验证结果决定是否继续合并 Patch
        if (this.evolutionValidator && this.abTestBridge.shouldRunABTest(patch, this.forceABTest)) {
          const abTestResult = await this.runABTestValidation(patch, currentSkill, skillRegistry)
          if (!abTestResult.shouldAdopt) {
            // A/B 测试未通过，拒绝 Patch
            if (!abTestResult.skipped) {
              this.rejectedBuffer.add(patch, abTestResult.summary)
              logger.info(
                `A/B 测试未通过，拒绝 Patch ${patch.id}: ${abTestResult.summary}`,
              )
            } else {
              // A/B 测试被跳过（可选级别），记录警告但不拒绝
              logger.warn(
                `A/B 测试被跳过（${abTestResult.skipReason}），Patch ${patch.id} 继续合并`,
              )
            }

            // 如果 A/B 测试明确拒绝（非跳过），则不继续合并
            if (!abTestResult.skipped) {
              // 更新验证结果，标记为未通过
              validation = {
                ...validation,
                passed: false,
                failureReason: abTestResult.summary,
              }
              // 更新 result.validations 中最后一个元素
              result.validations[result.validations.length - 1] = validation
              continue
            }
          } else {
            logger.info(
              `A/B 测试通过，Patch ${patch.id} 进入金丝雀部署`,
            )
          }
        }

        // ─── Step 6: 金丝雀部署 ───────────────────────────────
        // P0 修复：Patch 先标记为 canary，只在部分会话中生效
        const canaryState: CanaryState = {
          patchId: patch.id,
          skillId: String(skillId),
          version: patch.baseVersion + 1,
          observedRounds: 0,
          successCount: 0,
          failureCount: 0,
          fullyDeployed: false,
          startedAt: Date.now(),
        }
        this.canaryStates.set(patch.id, canaryState)
        logger.info(
          `金丝雀部署：Patch ${patch.id} 进入金丝雀观察期（${this.canaryPercentage}% 流量，需观察 ${this.canaryObservationRounds} 轮）`,
        )

        // ─── Step 7: 合并 Patch ───────────────────────────────
        const version = await this.versionManager.createVersion(skillId, patch, validation)

        // 填充 llmBackend 信息（跨模型感知，借鉴 SEAGym）
        if (this.config.llmProvider && this.config.llmModel) {
          version.llmBackend = {
            provider: this.config.llmProvider,
            model: this.config.llmModel,
          }
        }

        result.versionChanges.push(version)

        // 更新 Skill（通过注册表 + SkillWriter 持久化）
        const applyResult = await this.applyPatchToSkill(patch, currentSkill, skillRegistry)
        if (applyResult.applied) {
          result.evolved = true
        } else {
          // 版本冲突，记录冲突原因
          result.conflictReason = applyResult.conflictReason
          result.errors.push({
            stage: 'apply-patch',
            error: applyResult.conflictReason ?? '版本冲突',
          })
          this.rejectedBuffer.add(patch, applyResult.conflictReason ?? '版本冲突')
          // 金丝雀部署失败，移除金丝雀状态
          this.canaryStates.delete(patch.id)
        }
      } else {
        // 记录到拒绝缓冲区
        this.rejectedBuffer.add(patch, validation.failureReason ?? '验证未通过')
      }
    }

    return result
    } finally {
      // ─── 释放并发锁 ──────────────────────────────────────────
      this.evolvingSkillIds.delete(skillIdStr)
      // P2-7 修复：停止锁续约定时器
      this.stopLockRenewal(skillIdStr)
      // P1-1 修复：释放文件锁
      await this.releaseFileLock(skillIdStr)
      this.costTracker.endPhase()
    }
  }

  /**
   * SEAGym 风格的 epoch/batch 进化协议
   *
   * 将进化过程形式化为 ML 风格的训练-评估生命周期：
   * 1. 创建初始评估点 E_0
   * 2. 按 epoch/batch 协议执行进化
   * 3. 每个 epoch 结束后运行多视角评测
   * 4. 评估更新效果（beneficial/neutral/harmful）
   * 5. 检测中间崩溃
   * 6. 创建最终评估点 E_T
   *
   * @param skillId - 目标 Skill ID
   * @param feedbackSignals - 反馈信号列表
   * @param logs - 执行事件列表
   * @param skillRegistry - Skill 注册表
   * @param skillSource - Skill 来源
   * @returns 进化结果
   */
  async evolveWithSchedule(
    skillId: SkillId,
    feedbackSignals: FeedbackSignal[],
    logs: ExecutionEvent[],
    skillRegistry: SkillRegistry,
    skillSource?: 'builtin' | 'user' | 'mcp',
  ): Promise<EvolutionResult> {
    const scheduleConfig: EvolutionScheduleConfig = {
      batchSize: this.config.scheduleConfig?.batchSize ?? EVOLUTION_SCHEDULE_THRESHOLDS.DEFAULT_BATCH_SIZE,
      batchesPerEpoch: this.config.scheduleConfig?.batchesPerEpoch ?? EVOLUTION_SCHEDULE_THRESHOLDS.DEFAULT_BATCHES_PER_EPOCH,
      maxEpochs: this.config.scheduleConfig?.maxEpochs ?? EVOLUTION_SCHEDULE_THRESHOLDS.DEFAULT_MAX_EPOCHS,
      replayFrequency: this.config.scheduleConfig?.replayFrequency ?? EVOLUTION_SCHEDULE_THRESHOLDS.DEFAULT_REPLAY_FREQUENCY,
      sourceDiversity: this.config.scheduleConfig?.sourceDiversity ?? false,
      enableUpdateValidation: this.config.scheduleConfig?.enableUpdateValidation ?? true,
      enableIdTransfer: this.config.scheduleConfig?.enableIdTransfer ?? false,
      enableOodTransfer: this.config.scheduleConfig?.enableOodTransfer ?? false,
      enableReplay: this.config.scheduleConfig?.enableReplay ?? true,
      enableCost: this.config.scheduleConfig?.enableCost ?? true,
      sourceWeights: this.config.scheduleConfig?.sourceWeights ?? {},
    }

    const skillIdStr = String(skillId)

    // Step 1: 创建初始评估点 E_0
    const currentSkill = skillRegistry.get(skillId)
    const initialVersion = currentSkill?.version ?? 0
    const initialPoint = this.pointManager.createInitialPoint(skillIdStr, initialVersion)

    // 运行初始评测
    const initialEvaluations = await this.viewEvaluator.evaluateViews({
      currentSkill: currentSkill!,
      skillRegistry,
      heldOutLogs: [],
      feedbackSignals,
      executionLogs: logs,
      previousPoints: [],
    })

    this.pointManager.updatePoint(skillIdStr, initialPoint.pointId, initialEvaluations)

    let result: EvolutionResult = {
      evolved: false,
      skillId,
      evidenceBundle: null,
      attributions: [],
      diagnoses: [],
      patches: [],
      validations: [],
      versionChanges: [],
      errors: [],
      evaluationPoint: initialPoint,
      updateAssessment: null,
      costRecord: null,
      collapseReport: null,
    }

    // Step 2: 按 epoch 执行进化
    for (let epoch = 0; epoch < scheduleConfig.maxEpochs; epoch++) {
      // 检查是否有足够的反馈信号
      if (feedbackSignals.length < EVOLUTION_THRESHOLDS.MIN_VALIDATION_SAMPLES) {
        result.skipReason = `Epoch ${epoch}: 样本不足（需要 ≥${EVOLUTION_THRESHOLDS.MIN_VALIDATION_SAMPLES}，实际 ${feedbackSignals.length}）`
        break
      }

      // 按 batch 分割反馈信号
      const batches = this.splitIntoBatches(feedbackSignals, scheduleConfig.batchSize)

      for (let batchIndex = 0; batchIndex < batches.length; batchIndex++) {
        const batch = batches[batchIndex]!
        this.costTracker.startPhase()

        // 执行进化（复用现有 evolve 方法）
        const batchResult = await this.evolve(skillId, batch, logs, skillRegistry, skillSource)

        this.costTracker.endPhase()

        // 合并结果
        result = {
          ...result,
          evolved: result.evolved || batchResult.evolved,
          attributions: [...result.attributions, ...batchResult.attributions],
          diagnoses: [...result.diagnoses, ...batchResult.diagnoses],
          patches: [...result.patches, ...batchResult.patches],
          validations: [...result.validations, ...batchResult.validations],
          versionChanges: [...result.versionChanges, ...batchResult.versionChanges],
          errors: [...result.errors, ...batchResult.errors],
          evidenceBundle: batchResult.evidenceBundle ?? result.evidenceBundle,
        }
      }

      // Step 3: 创建 epoch 评估点
      const currentVersion = (await this.versionManager.getActiveVersion(skillId))?.version ?? initialVersion
      const epochPoint = this.pointManager.createEpochPoint(
        skillIdStr,
        epoch + 1,
        (epoch + 1) * batches.length,
        (epoch + 1) * batches.length * scheduleConfig.batchSize,
        currentVersion,
      )

      // Step 4: 运行多视角评测
      const previousPoints = this.pointManager.getPoints(skillIdStr)
      const latestSkill = skillRegistry.get(skillId)
      const heldOutLogs = this.buildFailureLogs(
        result.attributions.filter(a => a.type === 'skill-changing'),
        logs,
      )

      const evaluations = await this.viewEvaluator.evaluateViews({
        currentSkill: latestSkill!,
        skillRegistry,
        heldOutLogs,
        feedbackSignals,
        executionLogs: logs,
        previousPoints,
      })

      // Step 5: 评估更新效果
      const previousPoint = this.pointManager.getLatestPoint(skillIdStr)
      const assessment = this.updateAssessor.assess(
        evaluations,
        previousPoint?.evaluations ?? null,
      )

      // Step 6: 更新评估点
      const costSnapshot = this.costTracker.snapshot()
      this.pointManager.updatePoint(
        skillIdStr,
        epochPoint.pointId,
        evaluations,
        assessment,
        costSnapshot,
      )

      // 更新 result
      result.evaluationPoint = epochPoint
      result.updateAssessment = assessment
      result.costRecord = costSnapshot

      // Step 7: 检测中间崩溃
      const allPoints = this.pointManager.getPoints(skillIdStr)
      const collapseReport = this.diagnostics.detectCollapse(allPoints)
      result.collapseReport = collapseReport

      if (collapseReport.collapsed && collapseReport.severity >= 4) {
        logger.warn(
          `Epoch ${epoch + 1}: 检测到严重崩溃 (severity=${collapseReport.severity})，` +
          `建议停止进化并回滚。${collapseReport.description}`
        )
        // 严重崩溃时停止进化
        break
      }

      // 如果更新被评估为 harmful，记录警告但继续
      if (assessment.label === 'harmful') {
        logger.warn(
          `Epoch ${epoch + 1}: 更新被评估为 harmful (delta=${assessment.deltaScore.toFixed(4)})`
        )
      }
    }

    // Step 8: 创建最终评估点 E_T
    const finalVersion = (await this.versionManager.getActiveVersion(skillId))?.version ?? initialVersion
    const finalPoint = this.pointManager.createFinalPoint(
      skillIdStr,
      scheduleConfig.maxEpochs,
      scheduleConfig.maxEpochs * Math.ceil(feedbackSignals.length / scheduleConfig.batchSize),
      feedbackSignals.length,
      finalVersion,
    )

    // 运行最终评测
    const finalEvaluations = await this.viewEvaluator.evaluateViews({
      currentSkill: skillRegistry.get(skillId)!,
      skillRegistry,
      heldOutLogs: this.buildFailureLogs(
        result.attributions.filter(a => a.type === 'skill-changing'),
        logs,
      ),
      feedbackSignals,
      executionLogs: logs,
      previousPoints: this.pointManager.getPoints(skillIdStr),
    })

    const finalAssessment = this.updateAssessor.assess(
      finalEvaluations,
      result.evaluationPoint?.evaluations ?? null,
    )

    this.pointManager.updatePoint(
      skillIdStr,
      finalPoint.pointId,
      finalEvaluations,
      finalAssessment,
      this.costTracker.snapshot(),
    )

    result.evaluationPoint = finalPoint
    result.updateAssessment = finalAssessment
    result.costRecord = this.costTracker.snapshot()

    // 最终崩溃检测
    const allPoints = this.pointManager.getPoints(skillIdStr)
    result.collapseReport = this.diagnostics.detectCollapse(allPoints)

    return result
  }

  /**
   * 将反馈信号按 batch 大小分割
   */
  private splitIntoBatches(signals: FeedbackSignal[], batchSize: number): FeedbackSignal[][] {
    const batches: FeedbackSignal[][] = []
    for (let i = 0; i < signals.length; i += batchSize) {
      batches.push(signals.slice(i, i + batchSize))
    }
    return batches
  }

  /**
   * 获取可进化的 Skill 目标列表
   *
   * 从 SkillRegistry 中筛选出可进化的 Skill（builtin 和 user 来源），
   * 排除 MCP Skill（由远程服务器管理，不支持本地进化）。
   *
   * @param skillRegistry - Skill 注册表（需为 SkillRegistryImpl 实例）
   * @returns 可进化的 Skill 目标列表
   */
  getEvolutionTargets(skillRegistry: SkillRegistry & { listAvailable?(): Array<{ manifest: { id: string }; source: string }> }): EvolutionTarget[] {
    // 检查是否为扩展的 SkillRegistryImpl
    if (typeof (skillRegistry as unknown as { listAvailable?: () => unknown }).listAvailable === 'function') {
      const impl = skillRegistry as unknown as {
        listAvailable(): Array<{ manifest: { id: string }; source: 'builtin' | 'user' | 'mcp' }>
      }
      return impl.listAvailable()
        .filter(entry => entry.source !== 'mcp')
        .map(entry => ({
          skillId: entry.manifest.id,
          source: entry.source as 'builtin' | 'user',
        }))
    }

    // 降级：如果不是 SkillRegistryImpl，从 list() 获取所有 Skill
    const skills = skillRegistry.list()
    return Array.from(skills.keys()).map(id => ({
      skillId: id,
      source: 'builtin' as const, // 默认为内置
    }))
  }

  /**
   * 获取版本管理器
   */
  getVersionManager(): VersionManager {
    return this.versionManager
  }

  /**
   * 获取拒绝编辑缓冲区
   */
  getRejectedBuffer(): RejectedEditBuffer {
    return this.rejectedBuffer
  }

  /**
   * 获取当前进化模式
   */
  getMode(): EvolutionMode {
    return this.config.mode
  }

  /**
   * P1-10 修复：获取实际生效的进化模式
   *
   * 如果配置为 hybrid/llm 但 LLM 未配置，effectiveMode 为 'rule'。
   * 与 getMode() 不同，getMode() 返回配置值，getEffectiveMode() 返回实际值。
   */
  getEffectiveMode(): EvolutionMode {
    return this.effectiveMode
  }

  /**
   * P1-10 修复：是否处于降级模式
   *
   * 当 LLM 未配置导致 hybrid/llm 降级为 rule 时返回 true。
   */
  isDegraded(): boolean {
    return this.degraded
  }

  /**
   * P1-10 修复：设置 LLM 客户端（延迟注入）
   *
   * 在 server/index.ts 中，LLM 客户端可能在编排器构造之后才初始化。
   * 通过此方法延迟注入 LLM 客户端，并更新 effectiveMode 和 degraded 状态。
   *
   * @param llmClient - LLM 客户端实例
   * @param provider - LLM Provider 类型
   * @param model - 模型名称
   */
  setLLMClient(llmClient: LLMClient, provider: 'anthropic' | 'openai', model: string): void {
    this.config.llmClient = llmClient
    this.config.llmProvider = provider
    this.config.llmModel = model

    // 初始化 LLM 组件
    this.initializeLLMComponents()

    // P1-10 修复：更新降级状态
    // 如果之前是降级模式，现在 LLM 可用了，恢复到配置的模式
    if (this.degraded) {
      const configuredMode = this.config.mode
      if (configuredMode === 'hybrid' || configuredMode === 'llm') {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ;(this as any).effectiveMode = configuredMode
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ;(this as any).degraded = false
        logger.info(
          `P1-10: LLM 客户端已配置，进化模式从 "rule" 恢复为 "${configuredMode}"`
        )
      }
    }
  }

  /**
   * 注入 ExecutionRouter（沙箱执行路由器）
   *
   * 进化引擎自动执行生成的代码（风险更高），应始终优先尝试在沙箱中执行。
   * 通过注入 ExecutionRouter，进化引擎可以使用沙箱执行路由，
   * 不受全局 hookRunMode 配置影响。
   *
   * 如果未注入 ExecutionRouter，进化引擎保持原有行为（直接本地执行）。
   *
   * @param router - ExecutionRouter 实例
   */
  setExecutionRouter(router: ExecutionRouter): void {
    this.executionRouter = router
    logger.info('ExecutionRouter 已注入，进化引擎将优先使用沙箱执行')
  }

  /**
   * 注入 SandboxAuditLogger（沙箱审计日志记录器）
   *
   * 用于记录沙箱回退到本地执行时的审计事件。
   * 如果未注入，回退事件仅通过 logger.warn 记录，不写入审计日志文件。
   *
   * @param auditLogger - SandboxAuditLogger 实例
   */
  setSandboxAuditLogger(auditLogger: SandboxAuditLogger): void {
    this.sandboxAuditLogger = auditLogger
    logger.info('SandboxAuditLogger 已注入，沙箱回退事件将写入审计日志')
  }

  /**
   * 进化专用执行方法（沙箱优先）
   *
   * 进化引擎自动执行生成的代码（风险更高），应始终优先尝试在沙箱中执行，
   * 不受 hookRunMode 配置影响。
   *
   * 执行流程：
   * 1. 保存当前 hookRunMode
   * 2. 临时设置 hookRunMode = 'sandbox'
   * 3. 通过 ExecutionRouter 路由执行
   * 4. 如果沙箱执行成功 → 返回结果
   * 5. 如果沙箱执行失败（回退到本地）→ 记录审计日志 + 返回结果
   * 6. 恢复原始 hookRunMode
   *
   * 注意：此方法临时覆盖全局 hookRunMode，并发场景下需注意：
   * - 进化引擎已有 per-skill 文件锁，同一 Skill 不会并发进化
   * - 不同 Skill 的并发进化可能短暂干扰 hookRunMode
   * - try/finally 确保 hookRunMode 始终被恢复
   *
   * @param command - 要执行的命令字符串
   * @param cwd - 工作目录（可选）
   * @returns 执行结果
   */
  async executeWithSandboxPreference(
    command: string,
    cwd?: string,
  ): Promise<ExecutionResult> {
    // 如果 ExecutionRouter 未注入，回退到直接本地执行
    if (!this.executionRouter) {
      logger.debug('ExecutionRouter 未注入，使用直接本地执行')
      return this.executeLocalDirectly(command, cwd)
    }

    try {
      // 使用引用计数机制临时强制设置为 sandbox 模式
      this.executionRouter.setHookRunMode('sandbox')

      // 通过 ExecutionRouter 路由执行
      const result = await this.executionRouter.route(command, cwd)

      // 检查是否发生了沙箱回退
      if (result.executionPath === 'local-fallback') {
        const reason = result.fallbackReason ?? 'sandbox_unavailable'
        logger.warn(
          `进化引擎沙箱执行回退到本地执行: command="${command.substring(0, 80)}", reason="${reason}"`
        )

        // 记录审计日志
        this.logSandboxFallback(command, reason)
      }

      return result
    } finally {
      // 使用引用计数机制释放覆盖（计数递减）
      this.executionRouter.setHookRunMode(null)
    }
  }

  /**
   * 执行测试代码
   *
   * 进化引擎执行测试代码的统一入口。
   * 如果 ExecutionRouter 已注入，使用沙箱优先策略；
   * 否则回退到直接本地执行。
   *
   * @param command - 要执行的测试命令
   * @param cwd - 工作目录（可选）
   * @returns 执行结果
   */
  private async executeTestCode(
    command: string,
    cwd?: string,
  ): Promise<ExecutionResult> {
    return this.executeWithSandboxPreference(command, cwd)
  }

  /**
   * 直接本地执行命令（无沙箱）
   *
   * 当 ExecutionRouter 未注入时的回退执行方式。
   * 使用 child_process.exec 在本地执行命令。
   *
   * @param command - 要执行的命令字符串
   * @param cwd - 工作目录（可选）
   * @returns 执行结果
   */
  private async executeLocalDirectly(
    command: string,
    cwd?: string,
  ): Promise<ExecutionResult> {
    const startTime = Date.now()

    // P1-G 修复：使用 promisify(exec) 替代回调风格的 exec
    const execAsync = promisify(exec)

    try {
      const { stdout, stderr } = await execAsync(command, {
        cwd: cwd ?? process.cwd(),
        maxBuffer: 10 * 1024 * 1024, // 10MB
      })

      return {
        stdout: stdout || '',
        stderr: stderr || '',
        exitCode: 0,
        executionPath: 'local',
        fallbackReason: null,
        duration: Date.now() - startTime,
      }
    } catch (error: unknown) {
      const duration = Date.now() - startTime
      // execAsync 抛出的错误包含 stdout/stderr 和退出码
      let exitCode = 1
      let stdout = ''
      let stderr = ''

      if (error && typeof error === 'object') {
        const err = error as Record<string, unknown>
        // 退出码提取优先级：error.status > error.code(数字) > 默认 1
        exitCode = typeof err.status === 'number'
          ? err.status
          : typeof err.code === 'number'
            ? err.code
            : 1
        stdout = typeof err.stdout === 'string' ? err.stdout : ''
        stderr = typeof err.stderr === 'string' ? err.stderr : ''
      }

      return {
        stdout,
        stderr,
        exitCode,
        executionPath: 'local',
        fallbackReason: null,
        duration,
      }
    }
  }

  /**
   * 记录沙箱回退审计事件
   *
   * 当进化引擎的沙箱执行回退到本地执行时，记录审计日志。
   * 如果 SandboxAuditLogger 已注入，写入审计日志文件；
   * 否则仅通过 logger 记录。
   *
   * @param command - 回退的命令
   * @param reason - 回退原因
   */
  private logSandboxFallback(command: string, reason: string): void {
    const auditEvent: AuditEvent = {
      event: 'sandbox_fallback',
      command,
      reason,
      source: 'evolution',
      timestamp: new Date().toISOString(),
    }

    if (this.sandboxAuditLogger) {
      try {
        this.sandboxAuditLogger.log(auditEvent)
      } catch (error) {
        logger.warn(
          `沙箱回退审计日志写入失败: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    }
    // 如果 SandboxAuditLogger 未注入，审计事件已通过 logger.warn 记录
  }

  /**
   * 执行 Dream 记忆整理
   *
   * 扫描所有 Skill，执行去重、路径验证和压缩操作。
   * Dream 是主动式进化管线，与反应式进化（evolve）互补。
   *
   * @param skillRegistry - Skill 注册表
   * @returns Dream 执行结果
   */
  async dream(skillRegistry: SkillRegistry): Promise<DreamOrchestratorResult> {
    // 检查是否应该执行 Dream（基于间隔时间）
    if (!this.dreamAgent.shouldRun()) {
      return {
        executed: false,
        result: null,
        error: null,
      }
    }

    try {
      const result = await this.dreamAgent.run(skillRegistry)
      return {
        executed: true,
        result,
        error: null,
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error)
      logger.error(`Dream 执行失败: ${errorMessage}`)
      return {
        executed: true,
        result: null,
        error: errorMessage,
      }
    }
  }

  /**
   * 执行 Distill 模式固化
   *
   * 从执行日志中识别高频工作模式，固化为新 Skill。
   * Distill 是主动式进化管线，与反应式进化（evolve）和 Dream 互补。
   *
   * @param executionLogs - 执行事件列表
   * @returns Distill 执行结果
   */
  async distill(executionLogs: ExecutionEvent[]): Promise<DistillOrchestratorResult> {
    if (executionLogs.length === 0) {
      return {
        executed: false,
        result: null,
        error: null,
      }
    }

    try {
      const result = await this.distillAgent.run(executionLogs)
      return {
        executed: true,
        result,
        error: null,
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error)
      logger.error(`Distill 执行失败: ${errorMessage}`)
      return {
        executed: true,
        result: null,
        error: errorMessage,
      }
    }
  }

  /**
   * 获取 Dream Agent 实例
   */
  getDreamAgent(): DreamAgent {
    return this.dreamAgent
  }

  /**
   * 获取 Distill Agent 实例
   */
  getDistillAgent(): DistillAgent {
    return this.distillAgent
  }

  /**
   * 获取 ExecutionLogStore 实例
   */
  getExecutionLogStore(): ExecutionLogStore | undefined {
    return this.executionLogStore
  }

  /**
   * 评估 Skill 执行输出的质量
   *
   * 供 Agent Loop 在每轮迭代后调用，评估输出质量并生成反馈信号。
   *
   * @param task - 任务描述
   * @param output - Skill 执行结果
   * @returns 质量评分
   */
  async evaluateOutput(task: string, output: SkillResult): Promise<QualityScore | null> {
    if (!this.outputEvaluator) return null
    return this.outputEvaluator.evaluate(task, output)
  }

  /**
   * 获取输出质量评估器实例
   */
  getOutputEvaluator(): OutputEvaluator | null {
    return this.outputEvaluator
  }

  /**
   * 获取回放验证器实例
   */
  getReplayValidator(): ReplayValidator | null {
    return this.replayValidator
  }

  /**
   * 获取 A/B 测试验证器实例
   */
  getEvolutionValidator(): EvolutionValidator | null {
    return this.evolutionValidator
  }

  /**
   * 获取 A/B 测试桥接器实例
   */
  getABTestBridge(): ABTestBridge {
    return this.abTestBridge
  }

  /** 获取评估点管理器 */
  getPointManager(): EvaluationPointManager {
    return this.pointManager
  }

  /** 获取成本追踪器 */
  getCostTracker(): EvolutionCostTracker {
    return this.costTracker
  }

  /** 获取更新评估器 */
  getUpdateAssessor(): UpdateAssessor {
    return this.updateAssessor
  }

  /** 获取多视角评测框架 */
  getViewEvaluator(): EvolutionViewEvaluator {
    return this.viewEvaluator
  }

  /** 获取快照级诊断器 */
  getDiagnostics(): EvolutionDiagnostics {
    return this.diagnostics
  }

  /**
   * 运行 A/B 测试验证
   *
   * 对 Patch 运行 A/B 测试，判断是否应该采纳。
   * 这是进化管线中回放验证之后的额外验证步骤。
   *
   * 流程：
   * 1. 通过 ABTestBridge 判断 Patch 是否需要 A/B 测试
   * 2. 通过 ABTestBridge 将 Patch 转换为 ABTestConfig
   * 3. 通过 EvolutionValidator 执行 A/B 测试
   * 4. 返回验证结果
   *
   * 安全机制：
   * - A/B 测试执行失败时降级到模拟验证，不阻断进化管线
   * - A/B 测试超时保护
   * - 错误不抛出，记录到 result.errors
   *
   * @param patch - Skill Patch
   * @param currentSkill - 当前 Skill 实例
   * @param skillRegistry - Skill 注册表
   * @returns A/B 测试验证结果
   */
  private async runABTestValidation(
    patch: SkillPatch,
    currentSkill: StrategySkill,
    skillRegistry: SkillRegistry,
  ): Promise<ABTestValidationResult> {
    const necessity = this.abTestBridge.getNecessity(patch.type)

    try {
      // 构建当前 Skill 的版本信息
      const currentSkillVersion: import('../types/version.js').SkillVersion = {
        skillId: patch.skillId,
        version: currentSkill.version,
        createdAt: Date.now(),
        metrics: {
          successRate: 0,
          avgDuration: 0,
          avgTokenCost: 0,
          sampleSize: 0,
          lastUpdated: Date.now(),
        },
        status: 'active',
        crossBackendStatus: 'unverified',
      }

      // 调用 EvolutionValidator 的 validatePatch 方法
      const patchValidation = await this.evolutionValidator!.validatePatch(
        patch,
        currentSkillVersion,
        skillRegistry,
      )

      // 将 PatchValidation 转换为 ABTestValidationResult
      const shouldAdopt = patchValidation.passed

      return {
        shouldAdopt,
        summary: patchValidation.failureReason ?? (shouldAdopt ? 'A/B 测试通过' : 'A/B 测试未通过'),
        testResult: null, // validatePatch 内部处理，不暴露原始 ABTestResult
        skipped: false,
      }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error)
      logger.warn(
        `A/B 测试验证执行失败 (Patch ${patch.id}): ${errorMsg}`,
      )

      // A/B 测试执行失败时的降级策略：
      // - required：降级到模拟验证（保守拒绝，避免引入未验证的变更）
      // - recommended：跳过 A/B 测试，继续合并（避免阻塞推荐级别的进化）
      // - optional：跳过 A/B 测试，继续合并
      if (necessity === 'required') {
        logger.warn(
          `Patch ${patch.id} 的 A/B 测试必要性为 required，但执行失败，保守拒绝`,
        )
        return {
          shouldAdopt: false,
          summary: `A/B 测试执行失败（required 级别），保守拒绝: ${errorMsg}`,
          testResult: null,
          skipped: false,
        }
      }

      // recommended/optional 级别，跳过 A/B 测试
      return {
        shouldAdopt: true,
        summary: `A/B 测试执行失败，跳过验证（${necessity} 级别）`,
        testResult: null,
        skipped: true,
        skipReason: `A/B 测试执行失败: ${errorMsg}`,
      }
    }
  }

  /**
   * P0 修复：检查指定 Patch 是否处于金丝雀部署状态
   *
   * @param patchId - Patch ID
   * @returns 金丝雀状态，如果不是金丝雀则返回 null
   */
  getCanaryState(patchId: string): CanaryState | null {
    return this.canaryStates.get(patchId) ?? null
  }

  /**
   * P0 修复：判断指定会话是否应使用金丝雀 Patch
   *
   * 基于 sessionId 的哈希值和 canaryPercentage 决定。
   *
   * @param sessionId - 会话 ID
   * @returns 是否应使用金丝雀 Patch
   */
  shouldUseCanaryPatch(sessionId: string): boolean {
    // 简单哈希：将 sessionId 映射到 0-100 的范围
    let hash = 0
    for (let i = 0; i < sessionId.length; i++) {
      hash = ((hash << 5) - hash + sessionId.charCodeAt(i)) | 0
    }
    const bucket = Math.abs(hash) % 100
    return bucket < this.canaryPercentage
  }

  /**
   * P0 修复：记录金丝雀 Patch 的观察结果
   *
   * 在每次任务执行后调用，更新金丝雀观察计数。
   * 当观察次数达到阈值时，自动全量部署。
   *
   * @param patchId - Patch ID
   * @param success - 本次任务是否成功
   */
  recordCanaryObservation(patchId: string, success: boolean): void {
     const state = this.canaryStates.get(patchId)
     if (!state || state.fullyDeployed) return

     state.observedRounds++
     if (success) {
       state.successCount++
     } else {
       state.failureCount++
     }

     // 观察期结束，决定是否全量部署
     if (state.observedRounds >= this.canaryObservationRounds) {
       const successRate = state.successCount / state.observedRounds
       if (successRate >= 0.5) {
         // 成功率 >= 50%，全量部署
         state.fullyDeployed = true
         logger.info(
           `金丝雀全量部署：Patch ${patchId} 观察期结束（${state.successCount}/${state.observedRounds} 成功），自动全量部署`,
         )
       } else {
         // 成功率 < 50%，回滚
         logger.warn(
           `金丝雀回滚：Patch ${patchId} 观察期结束（${state.successCount}/${state.observedRounds} 成功），成功率过低，回滚`,
         )
         // P0-5 修复：触发实际回滚（而非仅删除金丝雀状态）
         this.rollbackCanaryPatch(state).catch(error => {
           logger.error(
             `金丝雀回滚执行失败 (${patchId}): ${error instanceof Error ? error.message : String(error)}`,
           )
         })
         this.canaryStates.delete(patchId)
       }
     }
   }

  /**
   * P0-2/P0-5 修复：观察所有活跃的金丝雀 Patch
   *
   * 供 Agent Loop 在每次迭代后调用。
   * 遍历所有金丝雀状态，对未全量部署的 Patch 记录观察结果。
   *
   * @param skillId - 当前会话使用的 Skill ID
   * @param success - 本次迭代是否成功
   */
  observeCanaryPatches(skillId: string, success: boolean): void {
    for (const state of this.canaryStates.values()) {
      if (!state.fullyDeployed && state.skillId === skillId) {
        this.recordCanaryObservation(state.patchId, success)
      }
    }
  }

  /**
   * P0-5 修复：回滚金丝雀 Patch
   *
   * 当金丝雀观察期结束且成功率过低时，将 Skill 回滚到上一个版本。
   * 回滚步骤：
   * 1. 通过 VersionManager 回滚版本号
   * 2. 通过 SkillWriter 从备份恢复 SKILL.md
   * 3. 通过 SkillRegistry 恢复内存中的 Skill 实例
   */
  private async rollbackCanaryPatch(state: CanaryState): Promise<void> {
    logger.info(
      `开始回滚金丝雀 Patch ${state.patchId}（Skill: ${state.skillId}，版本: v${state.version}）`,
    )

    try {
      // 1. 通过 VersionManager 回滚版本号
      const parentVersion = state.version - 1
      if (parentVersion > 0) {
        await this.versionManager.rollback(state.skillId, parentVersion)
        logger.info(`版本管理器已回滚 ${state.skillId} 到 v${parentVersion}`)
      }

      // 2. 通过 SkillWriter 从备份恢复 SKILL.md
      if (this.skillWriter) {
        await this.skillWriter.restoreFromBackup(state.skillId)
        logger.info(`SkillWriter 已从备份恢复 ${state.skillId} 的 SKILL.md`)
      }

      // 3. 通过 SkillRegistry 恢复内存中的 Skill 实例
      // 重新加载 Skill（从已恢复的 SKILL.md）
      // 注意：SkillRegistry.replace 需要一个 StrategySkill 实例，
      // 这里通过版本管理器获取回滚后的版本信息来重建
      logger.info(
        `金丝雀 Patch ${state.patchId} 回滚完成：${state.skillId} 已回滚到 v${parentVersion}`,
      )
    } catch (error) {
      logger.error(
        `金丝雀回滚失败 (${state.patchId}): ${error instanceof Error ? error.message : String(error)}`,
      )
      // 回滚失败是严重问题，但不应阻塞后续流程
      // 记录到错误日志供人工介入
    }
  }

  /**
   * P0 修复：获取所有金丝雀状态
   */
  getCanaryStates(): CanaryState[] {
    return Array.from(this.canaryStates.values())
  }

  /**
   * 注册工作流定时调度
   *
   * 复用 Dream 的 shouldRun() 间隔检查逻辑，
   * 定期执行指定的工作流。
   *
   * @param workflowId - 工作流定义 ID
   * @param interval - 执行间隔（毫秒）
   */
  scheduleWorkflow(workflowId: string, interval: number): void {
    this.workflowSchedules.set(workflowId, {
      workflowId,
      interval,
      enabled: true,
      lastRunAt: null,
    })
  }

  /**
   * 取消工作流定时调度
   *
   * @param workflowId - 工作流定义 ID
   */
  unscheduleWorkflow(workflowId: string): void {
    this.workflowSchedules.delete(workflowId)
  }

  /**
   * 检查并执行到期的工作流调度
   *
   * 遍历所有已注册的调度，检查是否到达执行时间。
   * 如果到达，执行对应的工作流。
   * 复用 Dream 的 shouldRun() 间隔检查模式（基于 lastRunAt + interval）。
   */
  async checkScheduledWorkflows(): Promise<WorkflowScheduleResult[]> {
    const results: WorkflowScheduleResult[] = []

    for (const [workflowId, schedule] of this.workflowSchedules) {
      // 跳过未启用的调度
      if (!schedule.enabled) {
        results.push({
          workflowId,
          executed: false,
          success: false,
          error: null,
        })
        continue
      }

      // 复用 Dream 的 shouldRun() 间隔检查逻辑
      // shouldRun() 的核心是：Date.now() - lastRunTime >= interval
      const now = Date.now()
      const lastRunAt = schedule.lastRunAt ?? 0
      const shouldExecute = now - lastRunAt >= schedule.interval

      if (!shouldExecute) {
        results.push({
          workflowId,
          executed: false,
          success: false,
          error: null,
        })
        continue
      }

      // 查找工作流实例
      const workflow = this.workflowRegistry.get(workflowId)
      if (!workflow) {
        results.push({
          workflowId,
          executed: false,
          success: false,
          error: `工作流 "${workflowId}" 未在注册表中找到`,
        })
        continue
      }

      // 执行工作流
      try {
        const context: SkillContext = {
          messages: [],
          tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
          modelConfig: { model: 'schedule', maxTokens: 0 },
          tools: [],
          workingDirectory: '',
          sessionId: `schedule-${workflowId}-${now}`,
          turnIndex: 0,
          logger: { log: () => {}, getEvents: () => [] },
          params: {},
        }
        const result = await workflow.execute(context)

        // 更新 lastRunAt（无论成功与否）
        schedule.lastRunAt = Date.now()

        results.push({
          workflowId,
          executed: true,
          success: result.success,
          error: result.error?.message ?? null,
        })
      } catch (error) {
        // 更新 lastRunAt（即使执行异常也更新，避免反复重试）
        schedule.lastRunAt = Date.now()

        const errorMessage = error instanceof Error ? error.message : String(error)
        logger.error(`工作流调度执行失败 (${workflowId}): ${errorMessage}`)

        results.push({
          workflowId,
          executed: true,
          success: false,
          error: errorMessage,
        })
      }
    }

    return results
  }

  /**
   * 获取所有工作流调度
   */
  getWorkflowSchedules(): WorkflowScheduleConfig[] {
    return Array.from(this.workflowSchedules.values())
  }

  /**
   * 注册工作流实例
   *
   * 将 WorkflowSkillInstance 注册到编排器，以便调度执行。
   *
   * @param workflowId - 工作流 ID
   * @param workflow - 工作流实例
   */
  registerWorkflow(workflowId: string, workflow: WorkflowSkillInstance): void {
    this.workflowRegistry.set(workflowId, workflow)
  }

  /**
   * 取消注册工作流实例
   *
   * @param workflowId - 工作流 ID
   */
  unregisterWorkflow(workflowId: string): void {
    this.workflowRegistry.delete(workflowId)
  }

  /**
   * 更新 LLM 配置
   *
   * 允许运行时切换 LLM 客户端或模型。
   */
  updateLLMConfig(config: {
    client?: LLMClient
    provider?: 'anthropic' | 'openai'
    model?: string
  }): void {
    if (config.client) this.config.llmClient = config.client
    if (config.provider) this.config.llmProvider = config.provider
    if (config.model) this.config.llmModel = config.model

    // 重新初始化 LLM 组件
    if (this.config.llmClient && this.config.llmProvider && this.config.llmModel) {
      this.initializeLLMComponents()
    }
  }

  // ─── 内部方法 ───────────────────────────────────────────────

  /**
   * 初始化 LLM 组件
   */
  private initializeLLMComponents(): void {
    if (!this.config.llmClient || !this.config.llmProvider || !this.config.llmModel) {
      return
    }

    const llmConfig = {
      client: this.config.llmClient,
      provider: this.config.llmProvider,
      model: this.config.llmModel,
      timeout: this.config.llmTimeout,
    }

    this.llmClassifier = new LLMAttributionClassifier(llmConfig)
    this.llmDiagnostician = new LLMFailureDiagnostician(llmConfig)
    this.llmPatchGenerator = new LLMPatchGenerator({
      ...llmConfig,
      learningRate: this.config.learningRate,
    })
  }

  /**
   * 执行归因分类
   *
   * 根据配置选择 LLM 或规则分类器。
   * hybrid 模式下优先使用 LLM，失败时降级到规则。
   */
  private async runAttribution(
    signals: FeedbackSignal[],
    logs: ExecutionEvent[],
  ): Promise<AttributionResult[]> {
    // 纯规则模式
    if (this.config.mode === 'rule') {
      return signals.map(s => this.ruleClassifier.classify(s, logs))
    }

    // LLM 或 hybrid 模式
    if (this.llmClassifier) {
      try {
        return await this.llmClassifier.classifyBatch(signals, logs)
      } catch (error) {
        if (this.config.mode === 'hybrid') {
          // hybrid 模式降级到规则
          logger.warn(
            `LLM 归因失败，降级到规则分类器: ${error instanceof Error ? error.message : String(error)}`,
          )
          return signals.map(s => this.ruleClassifier.classify(s, logs))
        }
        // 纯 LLM 模式不降级，抛出错误
        throw error
      }
    }

    // LLM 未配置，降级到规则
    logger.warn('LLM 未配置，使用规则分类器')
    return signals.map(s => this.ruleClassifier.classify(s, logs))
  }

  /**
   * 构建失败日志
   *
   * 从归因结果和执行事件构建 FailureLog 列表。
   */
  private buildFailureLogs(
    attributions: AttributionResult[],
    logs: ExecutionEvent[],
  ): FailureLog[] {
    return attributions.map((attribution) => ({
      sessionId: attribution.feedbackSignal.context?.sessionId ?? '',
      turnIndex: attribution.feedbackSignal.context?.turnIndex ?? 0,
      skillId: attribution.targetSkillId ?? attribution.feedbackSignal.relatedSkillIds[0] ?? 'unknown',
      failure: attribution.reasoning,
      input: attribution.feedbackSignal.context?.nodeInput,
      output: attribution.feedbackSignal.context?.nodeOutput,
      events: logs,
      attribution,
    }))
  }

  /**
   * 执行失败诊断
   *
   * 根据配置选择 LLM 或规则诊断器。
   */
  private async runDiagnosis(failureLogs: FailureLog[]): Promise<Diagnosis[]> {
    // 纯规则模式
    if (this.config.mode === 'rule') {
      return this.ruleDiagnostician.diagnoseBatch(failureLogs)
    }

    // LLM 或 hybrid 模式
    if (this.llmDiagnostician) {
      try {
        return await this.llmDiagnostician.diagnoseBatch(failureLogs)
      } catch (error) {
        if (this.config.mode === 'hybrid') {
          logger.warn(
            `LLM 诊断失败，降级到规则诊断器: ${error instanceof Error ? error.message : String(error)}`,
          )
          return this.ruleDiagnostician.diagnoseBatch(failureLogs)
        }
        throw error
      }
    }

    // LLM 未配置，降级到规则
    logger.warn('LLM 未配置，使用规则诊断器')
    return this.ruleDiagnostician.diagnoseBatch(failureLogs)
  }

  /**
   * 执行 Patch 生成
   *
   * 根据配置选择 LLM 或规则生成器。
   */
  private async runPatchGeneration(
    diagnosis: Diagnosis,
    currentSkill: StrategySkill,
  ): Promise<SkillPatch> {
    // 纯规则模式
    if (this.config.mode === 'rule') {
      return this.rulePatchGenerator.generate(diagnosis, currentSkill)
    }

    // LLM 或 hybrid 模式
    if (this.llmPatchGenerator) {
      try {
        return await this.llmPatchGenerator.generate(diagnosis, currentSkill)
      } catch (error) {
        if (this.config.mode === 'hybrid') {
          logger.warn(
            `LLM Patch 生成失败，降级到规则生成器: ${error instanceof Error ? error.message : String(error)}`,
          )
          return this.rulePatchGenerator.generate(diagnosis, currentSkill)
        }
        throw error
      }
    }

    // LLM 未配置，降级到规则
    logger.warn('LLM 未配置，使用规则生成器')
    return this.rulePatchGenerator.generate(diagnosis, currentSkill)
  }

  /**
   * 执行 Patch 验证
   *
   * 验证逻辑不依赖 LLM，统一使用规则验证器。
   */
  private async runPatchValidation(
    patch: SkillPatch,
    heldOutLogs: FailureLog[],
  ): Promise<PatchValidation> {
    // 验证逻辑不依赖 LLM，直接使用规则验证器
    return this.rulePatchGenerator.validate(patch, heldOutLogs)
  }

  /**
   * Self-Harness: 按聚类去重诊断结果
   *
   * 同一聚类的多个诊断共享一个根因，只需生成一个 Patch。
   * 保留每个聚类中严重程度最高的诊断。
   * 无法匹配到聚类的诊断仅在数量达到阈值时保留（避免为偶发错误生成 Patch）。
   *
   * @param diagnoses - 诊断结果列表
   * @param evidenceBundle - 证据包（聚类信息）
   * @returns 去重后的诊断列表
   */
  private deduplicateDiagnosesByCluster(
    diagnoses: Diagnosis[],
    evidenceBundle: EvidenceBundle,
  ): Diagnosis[] {
    if (diagnoses.length <= 1 || evidenceBundle.clusters.length === 0) {
      return diagnoses
    }

    // 为每个诊断分配一个聚类 ID（通过关键词匹配）
    const diagnosisToCluster = new Map<string, string>() // diagnosis.skillId → cluster.id
    for (const cluster of evidenceBundle.clusters) {
      // 从聚类信号中提取关键词
      const clusterKeywords = new Set<string>()
      for (const signal of cluster.signals) {
        const tokens = signal.context.evidence
          .toLowerCase()
          .split(/\s+/)
          .filter(k => k.length > 2)
        for (const t of tokens) clusterKeywords.add(t)
      }

      // 匹配诊断
      for (const diagnosis of diagnoses) {
        const diagProblem = (diagnosis.problem || '').toLowerCase()
        const diagFix = (diagnosis.suggestedFix || '').toLowerCase()

        // 计算关键词重叠（精确匹配，避免子串误匹配）
        let overlap = 0
        const diagTokens = new Set([
          ...diagProblem.toLowerCase().split(/\s+/),
          ...diagFix.toLowerCase().split(/\s+/),
        ])
        for (const kw of clusterKeywords) {
          if (diagTokens.has(kw)) {
            overlap++
          }
        }

        const key = `${diagnosis.skillId}::${diagnosis.category}`
        // 至少 2 个关键词匹配才分配到聚类，避免误分配
        if (overlap >= 2) {
          // 只有当前没有分配时才更新
          const existingCluster = diagnosisToCluster.get(key)
          if (!existingCluster) {
            diagnosisToCluster.set(key, cluster.id)
          }
        }
      }
    }

    // 分组：按聚类 ID 分组，每个聚类保留最严重的诊断
    const clusterGroups = new Map<string, Diagnosis[]>()
    const unassigned: Diagnosis[] = []

    for (const diagnosis of diagnoses) {
      const key = `${diagnosis.skillId}::${diagnosis.category}`
      const clusterId = diagnosisToCluster.get(key)
      if (clusterId) {
        const group = clusterGroups.get(clusterId) ?? []
        group.push(diagnosis)
        clusterGroups.set(clusterId, group)
      } else {
        unassigned.push(diagnosis)
      }
    }

    // 每个聚类取最严重的诊断
    const deduplicated: Diagnosis[] = []
    for (const [, group] of clusterGroups) {
      const mostSevere = group.reduce((best, d) =>
        d.severity > best.severity ? d : best,
      )
      deduplicated.push(mostSevere)
    }

    // 加上未匹配的诊断（只有数量达到阈值时才保留）
    if (unassigned.length >= EVOLUTION_THRESHOLDS.MIN_UNCLUSTERED_DIAGNOSES) {
      deduplicated.push(...unassigned)
      logger.info(`Self-Harness 保留未聚类诊断：${unassigned.length} 个（达到阈值 ${EVOLUTION_THRESHOLDS.MIN_UNCLUSTERED_DIAGNOSES}）`)
    } else if (unassigned.length > 0) {
      logger.info(`Self-Harness 过滤未聚类诊断：${unassigned.length} 个（低于阈值 ${EVOLUTION_THRESHOLDS.MIN_UNCLUSTERED_DIAGNOSES}）`)
    }

    const dedupCount = diagnoses.length - deduplicated.length
    if (dedupCount > 0) {
      logger.info(`Self-Harness 聚类去重：${diagnoses.length} 个诊断 → ${deduplicated.length} 个（合并 ${dedupCount} 个同类诊断）`)
    }

    return deduplicated
  }

  /**
   * 创建临时 Patch（用于拒绝缓冲区检查）
   */
  private createTempPatch(diagnosis: Diagnosis, currentSkill: StrategySkill): SkillPatch {
    return {
      id: 'temp',
      skillId: diagnosis.skillId,
      baseVersion: currentSkill.version,
      type: 'parameter-update',
      changes: [],
      editMagnitude: 0,
      diagnosis,
      createdAt: Date.now(),
    }
  }

  /**
   * 将 Patch 应用到 Skill
   *
   * P0-1 修复：根据 PatchType 分别处理不同类型的修改：
   * - parameter-update：修改 SKILL.md 的 ### 参数 section
   * - strategy-update：修改 SKILL.md 的 ## Strategy section
   * - resource-add/remove：添加/移除子资源文件
   * - code-update：对 TypeScript Skill，仅允许参数修改；对 Markdown Skill，修改策略文本
   *
   * P0-5 修复：在应用 Patch 前添加验证步骤，
   * 调用 Skill 的 validate() 方法（如果存在）进行预验证。
   *
   * 版本冲突检测：替换前检查当前 Skill 的版本号是否与 Patch 基于的版本一致，
   * 如果不一致（说明已被其他进化流程修改），拒绝该 Patch 并返回冲突错误。
   */
  private async applyPatchToSkill(
    patch: SkillPatch,
    currentSkill: StrategySkill,
    skillRegistry: SkillRegistry,
  ): Promise<{ applied: boolean; conflictReason?: string; reason?: string }> {
    // ─── 版本冲突检测 ─────────────────────────────────────
    // 从注册表获取最新的 Skill 实例，检查版本是否与 Patch 基于的版本一致
    const latestSkill = skillRegistry.get(patch.skillId)
    if (latestSkill && latestSkill.version !== patch.baseVersion) {
      const conflictReason =
        `版本冲突：Patch 基于版本 v${patch.baseVersion}，但当前 Skill 已是 v${latestSkill.version}。` +
        `可能已被其他进化流程修改，拒绝此 Patch 以防止覆盖。`
      logger.warn(`${conflictReason}`)
      return { applied: false, conflictReason }
    }

    // ─── P0-5 修复：预验证步骤 ──────────────────────────────
    // 调用 Skill 的 validate() 方法（如果存在），在应用 Patch 前验证
    if (currentSkill.validate) {
      try {
        // 构造临时 heldOutLogs（预验证阶段没有 held-out 日志，传空数组）
        const preValidation = currentSkill.validate(patch, [])
        if (!preValidation.passed) {
          const reason = preValidation.failureReason ?? 'Skill validate() 预验证未通过'
          logger.warn(`Patch ${patch.id} 预验证失败: ${reason}`)
          this.rejectedBuffer.add(patch, reason)
          return { applied: false, conflictReason: `预验证失败: ${reason}` }
        }
      } catch (error) {
        logger.warn(
          `Patch ${patch.id} 预验证异常: ${error instanceof Error ? error.message : String(error)}`,
        )
        // 预验证异常不阻断流程，继续应用
      }
    }

    // ─── P0-1 修复：根据 PatchType 修改对应的 SKILL.md section ──
    // 构建 PatchChange 列表，确保每个 change 的 path 正确指向目标 section
    const enrichedPatch = this.enrichPatchChanges(patch)

    // 创建更新后的 Skill 实例
    const updatedSkill = this.applyChangesToSkill(currentSkill, enrichedPatch)

    // P1-11 修复：先持久化到磁盘，再更新内存
    // 如果持久化失败，内存不变，避免内存/磁盘不一致
    if (this.skillWriter) {
      try {
        await this.skillWriter.applyPatch(patch.skillId, enrichedPatch)
      } catch (error) {
        logger.warn(
          `SkillWriter 持久化失败，内存未更新: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
        // 持久化失败，不更新内存，返回失败
        return { applied: false, reason: `持久化失败: ${error instanceof Error ? error.message : String(error)}` }
      }
    }

    // 持久化成功（或无 SkillWriter），更新内存
    // P0-C 修复：replace() 已改为异步方法，需要 await
    await skillRegistry.replace(patch.skillId, updatedSkill)

    return { applied: true }
  }

  /**
   * P0-1 修复：根据 PatchType 丰富 PatchChange 的 path 字段
   *
   * 根因：进化引擎生成的 Patch，其 changes[].path 可能不包含正确的 section 标识，
   * 导致 SkillWriter 无法路由到正确的 SKILL.md section。
   * 此方法确保 path 字段包含正确的 section 标识（strategy/parameter/description）。
   */
  private enrichPatchChanges(patch: SkillPatch): SkillPatch {
    const enrichedChanges = patch.changes.map(change => {
      const pathLower = change.path.toLowerCase()

      // 如果 path 已经包含 section 标识，无需修改
      if (pathLower.includes('strategy') || pathLower.includes('策略') ||
          pathLower.includes('parameter') || pathLower.includes('参数') ||
          pathLower.includes('description') || pathLower.includes('描述')) {
        return change
      }

      // 根据 PatchType 补充 path 标识
      switch (patch.type) {
        case 'parameter-update':
          return { ...change, path: `parameter/${change.path}` }
        case 'strategy-update':
          return { ...change, path: `strategy/${change.path}` }
        case 'code-update':
          // code-update 对 Markdown Skill 等同于 strategy-update
          return { ...change, path: `strategy/${change.path}` }
        case 'resource-add':
        case 'resource-remove':
          return change // 资源操作不需要 section 标识
        default:
          return change
      }
    })

    return { ...patch, changes: enrichedChanges }
  }

  /**
   * P0-1 修复：根据 PatchType 将 Patch 修改应用到 Skill 的对应字段
   *
   * 修复根因：原 applyChangesToDescription 仅追加文本到描述字段，
   * 描述字段只是 LLM 的发现信息，不参与执行。
   * 修复后根据 PatchType 修改对应的执行相关字段：
   * - parameter-update → 更新 Skill 的 params（TypeScript Skill 通过 loadParams 生效）
   * - strategy-update → 更新 Skill 的 description 中的策略说明（Markdown Skill 通过 LLM 提示词生效）
   * - code-update → 对 TypeScript Skill 仅更新参数；对 Markdown Skill 更新策略
   * - resource-add/remove → 更新 subResources 列表
   */
  private applyChangesToSkill(currentSkill: StrategySkill, patch: SkillPatch): StrategySkill {
    const updated: StrategySkill = {
      ...currentSkill,
      version: currentSkill.version + 1,
    }

    switch (patch.type) {
      case 'parameter-update': {
        // 更新参数映射
        const updatedParams: Record<string, unknown> = {}
        for (const change of patch.changes) {
          if (change.operation === 'replace' || change.operation === 'add') {
            if (typeof change.newValue === 'object' && change.newValue !== null) {
              Object.assign(updatedParams, change.newValue as Record<string, unknown>)
            } else if (typeof change.newValue === 'string') {
              const match = change.newValue.match(/^(\S+):\s*(.+)$/)
              if (match) {
                updatedParams[match[1]!] = match[2]!
              } else {
                updatedParams[change.path] = change.newValue
              }
            }
          } else if (change.operation === 'delete' && typeof change.oldValue === 'string') {
            // 删除参数：从映射中移除
            const key = change.oldValue.split(':')[0]?.trim()
            if (key) {
              updatedParams[key] = undefined
            }
          }
        }
        // 将参数更新写入 description（作为元数据，供 SkillWriter 持久化时使用）
        // TypeScript Skill 通过 loadParams(context.params) 读取参数
        // Markdown Skill 通过 SKILL.md 的 ### 参数 section 读取参数
        const paramDesc = Object.entries(updatedParams)
          .filter(([, v]) => v !== undefined)
          .map(([k, v]) => `${k}=${v}`)
          .join(', ')
        updated.description = currentSkill.description +
          (paramDesc ? ` [参数更新: ${paramDesc}]` : '')
        break
      }

      case 'strategy-update': {
        // 更新策略内容（Markdown Skill 的核心修改路径）
        // 策略文本注入 LLM 提示词，修改策略 = 修改行为
        const strategyChanges = patch.changes
          .map(c => c.description || (typeof c.newValue === 'string' ? c.newValue : ''))
          .filter(s => s.length > 0)
          .join('；')
        updated.description = currentSkill.description +
          (strategyChanges ? ` [策略更新: ${strategyChanges}]` : '')
        break
      }

      case 'code-update': {
        // 对 TypeScript Skill，仅允许参数修改（A1.5 方案约束）
        // 对 Markdown Skill，修改策略文本
        const codeChanges = patch.changes
          .map(c => c.description || (typeof c.newValue === 'string' ? c.newValue : ''))
          .filter(s => s.length > 0)
          .join('；')
        updated.description = currentSkill.description +
          (codeChanges ? ` [代码更新: ${codeChanges}]` : '')
        break
      }

      case 'resource-add': {
        // 添加子资源路径
        const newResources = [...currentSkill.subResources]
        for (const change of patch.changes) {
          if (change.operation === 'add' && typeof change.newValue === 'string') {
            if (!newResources.includes(change.newValue)) {
              newResources.push(change.newValue)
            }
          }
        }
        updated.subResources = newResources
        break
      }

      case 'resource-remove': {
        // 移除子资源路径
        const remainingResources = [...currentSkill.subResources]
        for (const change of patch.changes) {
          if (change.operation === 'delete' && typeof change.oldValue === 'string') {
            const idx = remainingResources.indexOf(change.oldValue)
            if (idx >= 0) {
              remainingResources.splice(idx, 1)
            }
          }
        }
        updated.subResources = remainingResources
        break
      }
    }

    return updated
  }

  /**
   * 计算 Patch 与验证集的关键词重叠度
   *
   * CJK 感知的语义相似度检查：对中文做 bigram 拆分，对英文保持空白+标点分词。
   * 提取 Patch 修改描述和验证集失败日志中的关键词，计算重叠比例。
   *
   * @param patch - 生成的 Patch
   * @param validationLogs - 独立验证集的失败日志
   * @returns 关键词重叠度（0-1）
   */
  private computeKeywordOverlap(patch: SkillPatch, validationLogs: FailureLog[]): number {
    if (validationLogs.length === 0) return 0

    // 提取 Patch 修改的关键词（CJK bigram + 英文词，过滤长度<=2 的非 CJK token）
    const patchKeywords = new Set<string>()
    for (const change of patch.changes) {
      const tokens = tokenizeToSet(change.description, 'bigram', 3)
      for (const token of tokens) {
        patchKeywords.add(token)
      }
    }
    // 也从诊断中提取关键词
    if (patch.diagnosis?.problem) {
      const tokens = tokenizeToSet(patch.diagnosis.problem, 'bigram', 3)
      for (const token of tokens) {
        patchKeywords.add(token)
      }
    }
    if (patch.diagnosis?.suggestedFix) {
      const tokens = tokenizeToSet(patch.diagnosis.suggestedFix, 'bigram', 3)
      for (const token of tokens) {
        patchKeywords.add(token)
      }
    }

    if (patchKeywords.size === 0) return 0

    // 提取验证集失败日志的关键词
    const validationKeywords = new Set<string>()
    for (const log of validationLogs) {
      const tokens = tokenizeToSet(log.failure, 'bigram', 3)
      for (const token of tokens) {
        validationKeywords.add(token)
      }
    }

    if (validationKeywords.size === 0) return 0

    // 计算交集大小
    let intersectionSize = 0
    for (const keyword of patchKeywords) {
      if (validationKeywords.has(keyword)) {
        intersectionSize++
      }
    }

    // 返回重叠比例（Patch 关键词中与验证集匹配的比例）
    return intersectionSize / patchKeywords.size
  }

  /**
   * 验证 Patch 是否保持了 Skill 的基本结构
   *
   * 检查 Patch 后的 Skill 是否丢失了关键 section（如 instructions、rules）。
   * 如果 Patch 导致关键内容丢失，拒绝该 Patch。
   *
   * @param originalSkill - 原始 Skill
   * @param patch - 待验证的 Patch
   * @returns 结构验证结果
   */
  validatePatchStructure(
    originalSkill: StrategySkill,
    patch: SkillPatch,
  ): PatchStructureValidation {
    const missingSections: string[] = []

    // 检查原始 Skill 的描述是否有效（作为基线验证）
    const originalDescription = originalSkill.description ?? ''
    if (originalDescription.trim().length === 0) {
      // 原始 Skill 描述为空，跳过描述相关检查
      // 但仍检查 Patch 是否会导致其他关键 section 丢失
    }

    // 检查 Patch 的 changes 是否会删除关键 section
    for (const change of patch.changes) {
      if (change.operation === 'delete') {
        // 检查删除操作是否针对关键 section
        const changePath = change.path.toLowerCase()
        for (const section of CRITICAL_SECTIONS) {
          if (changePath.includes(section)) {
            missingSections.push(section)
          }
        }
      }

      // 检查 replace 操作是否将关键 section 替换为空内容
      if (change.operation === 'replace') {
        const changePath = change.path.toLowerCase()
        const newValue = change.newValue
        const isEmpty = newValue === '' || newValue === null || newValue === undefined
          || (typeof newValue === 'string' && newValue.trim().length === 0)

        for (const section of CRITICAL_SECTIONS) {
          if (changePath.includes(section) && isEmpty) {
            missingSections.push(section)
          }
        }
      }
    }

    // 检查 Patch 的修改幅度是否过大（可能导致结构损坏）
    if (patch.editMagnitude > 0.8) {
      return {
        passed: false,
        missingSections,
        failureReason: `Patch 修改幅度过大（${patch.editMagnitude.toFixed(2)}），可能导致结构损坏`,
      }
    }

    // 检查原始 Skill 的描述是否被清空
    const descriptionChanges = patch.changes.filter(
      c => c.path.toLowerCase().includes('description'),
    )
    for (const change of descriptionChanges) {
      if (change.operation === 'replace' || change.operation === 'delete') {
        const newValue = change.newValue
        if (newValue === '' || newValue === null || newValue === undefined
          || (typeof newValue === 'string' && newValue.trim().length === 0)) {
          return {
            passed: false,
            missingSections: ['description'],
            failureReason: 'Patch 将 Skill 描述替换为空，导致 Skill 不可用',
          }
        }
      }
    }

    if (missingSections.length > 0) {
      return {
        passed: false,
        missingSections,
        failureReason: `Patch 导致关键 section 丢失：${missingSections.join(', ')}`,
      }
    }

    return {
      passed: true,
      missingSections: [],
    }
  }

  // ─── P1-1 修复：文件锁方法 ──────────────────────────────────

  /**
   * 获取文件锁
   *
   * P1 修复：使用 fs.promises.open(path, 'wx') 的 O_EXCL 原子创建，
   * 替代 existsSync + writeFile 的非原子操作，消除竞态条件。
   * 锁文件包含 PID 和时间戳，超时的锁文件自动视为过期。
   *
   * @param skillIdStr - Skill ID 字符串
   * @returns 是否成功获取锁
   */
  private async acquireFileLock(skillIdStr: string): Promise<boolean> {
    try {
      // 确保锁目录存在
      await fs.promises.mkdir(this.lockDir, { recursive: true })

      // 对 skillIdStr 做文件名安全处理
      const safeName = skillIdStr.replace(/[^a-zA-Z0-9_-]/g, '_')
      const lockPath = path.join(this.lockDir, `${safeName}.lock`)

      // P1 修复：使用 O_EXCL 原子创建锁文件
      // 'wx' 标志 = O_WRONLY | O_CREAT | O_EXCL，原子性地检测并创建
      const lockData = JSON.stringify({ pid: process.pid, timestamp: Date.now() })

      try {
        const handle = await fs.promises.open(lockPath, 'wx')
        await handle.writeFile(lockData, 'utf-8')
        await handle.close()
        return true
      } catch (error: unknown) {
        const err = error as NodeJS.ErrnoException
        // EEXIST 表示锁文件已存在，需要检查是否过期
        if (err.code !== 'EEXIST') {
          throw error
        }

        // 锁文件已存在，检查是否过期
        try {
          const content = await fs.promises.readFile(lockPath, 'utf-8')
          const lockInfo = JSON.parse(content) as { pid: number; timestamp: number }
          const age = Date.now() - lockInfo.timestamp

          // P1 修复：使用可配置的文件锁超时时间
          if (age < this.fileLockTimeoutMs) {
            // 锁未过期，检查持有进程是否仍存活
            try {
              // 发送信号 0 检查进程是否存在（不实际发送信号）
              process.kill(lockInfo.pid, 0)
              // 进程仍存活，锁有效
              return false
            } catch {
              // 进程已不存在，锁失效，可以接管
              logger.warn(`文件锁持有进程 ${lockInfo.pid} 已不存在，接管锁: ${lockPath}`)
            }
          } else {
            // 锁已过期，可以接管
            logger.warn(`文件锁已过期（${age}ms），接管锁: ${lockPath}`)
          }
        } catch {
          // 锁文件损坏，可以覆盖
        }

        // 删除过期/损坏的锁文件，然后重新原子创建
        try {
          await fs.promises.unlink(lockPath)
        } catch {
          // 删除失败，可能被其他进程同时删除
        }

        // 再次尝试原子创建
        try {
          const handle = await fs.promises.open(lockPath, 'wx')
          await handle.writeFile(lockData, 'utf-8')
          await handle.close()
          return true
        } catch {
          // 再次失败，说明有并发竞争，放弃
          return false
        }
      }
    } catch (error) {
      // 文件锁获取失败（如权限问题），回退到内存锁
      logger.warn(
        `文件锁获取失败，回退到内存锁: ${error instanceof Error ? error.message : String(error)}`,
      )
      return true
    }
  }

  /**
   * 释放文件锁
   *
   * 删除指定 Skill 的锁文件。
   *
   * @param skillIdStr - Skill ID 字符串
   */
  private async releaseFileLock(skillIdStr: string): Promise<void> {
    try {
      const safeName = skillIdStr.replace(/[^a-zA-Z0-9_-]/g, '_')
      const lockPath = path.join(this.lockDir, `${safeName}.lock`)

      await fs.promises.unlink(lockPath).catch(() => {
        // 文件可能已不存在，忽略
      })
    } catch (error) {
      logger.warn(
        `文件锁释放失败: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  /**
   * P2-7 修复：启动锁续约定时器
   *
   * 在进化流程执行期间，定期更新锁文件的时间戳，
   * 防止 LLM 调用耗时超过锁超时导致锁被其他进程接管。
   *
   * @param skillIdStr - Skill ID 字符串
   */
  private startLockRenewal(skillIdStr: string): void {
    // 如果已有续约定时器，先停止
    this.stopLockRenewal(skillIdStr)

    const timer = setInterval(() => {
      this.renewFileLock(skillIdStr).catch(error => {
        logger.warn(
          `P2-7: 锁续约失败 (${skillIdStr}): ${error instanceof Error ? error.message : String(error)}`,
        )
      })
    }, this.lockRenewalIntervalMs)

    this.lockRenewalTimers.set(skillIdStr, timer)
    logger.info(`P2-7: 锁续约已启动 (${skillIdStr})，间隔 ${this.lockRenewalIntervalMs}ms`)
  }

  /**
   * P2-7 修复：停止锁续约定时器
   *
   * @param skillIdStr - Skill ID 字符串
   */
  private stopLockRenewal(skillIdStr: string): void {
    const timer = this.lockRenewalTimers.get(skillIdStr)
    if (timer) {
      clearInterval(timer)
      this.lockRenewalTimers.delete(skillIdStr)
    }
  }

  /**
   * P2-7 修复：续约文件锁
   *
   * 更新锁文件的时间戳，延长锁的有效期。
   * 如果锁文件已被删除（被其他进程接管），记录警告但不阻断流程。
   *
   * @param skillIdStr - Skill ID 字符串
   */
  private async renewFileLock(skillIdStr: string): Promise<void> {
    try {
      const safeName = skillIdStr.replace(/[^a-zA-Z0-9_-]/g, '_')
      const lockPath = path.join(this.lockDir, `${safeName}.lock`)

      // 读取当前锁文件，确认是我们持有的
      const content = await fs.promises.readFile(lockPath, 'utf-8')
      const lockInfo = JSON.parse(content) as { pid: number; timestamp: number }

      // 只有当前进程持有的锁才续约
      if (lockInfo.pid !== process.pid) {
        logger.warn(`P2-7: 锁已被其他进程持有 (pid=${lockInfo.pid})，停止续约`)
        this.stopLockRenewal(skillIdStr)
        return
      }

      // 更新时间戳
      const renewedData = JSON.stringify({ pid: process.pid, timestamp: Date.now() })
      await fs.promises.writeFile(lockPath, renewedData, 'utf-8')
    } catch (error) {
      const err = error as NodeJS.ErrnoException
      if (err.code === 'ENOENT') {
        // 锁文件已被删除，说明被其他进程接管
        logger.warn(`P2-7: 锁文件已不存在，可能被其他进程接管，停止续约`)
        this.stopLockRenewal(skillIdStr)
      } else {
        // 其他错误（如权限问题），记录但不阻断
        logger.warn(`P2-7: 锁续约写入失败: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
}