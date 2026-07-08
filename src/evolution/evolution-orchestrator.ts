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
import type { SkillId, StrategySkill, SkillRegistry } from '../types/skill'
import type { FeedbackSignal } from '../types/feedback'
import type { ExecutionEvent, SkillContext, SkillResult } from '../types/context'
import type { AttributionResult } from '../types/attribution'
import type { Diagnosis, FailureLog } from '../types/diagnosis'
import type { SkillPatch, PatchValidation } from '../types/patch'
import type { SkillVersion } from '../types/version'
import type { LLMClient } from '../engine/llm/types'

import { AttributionClassifier } from './attribution/classifier'
import { LLMAttributionClassifier } from './attribution/llm-classifier'
import { FailureDiagnostician } from './diagnosis/diagnostician'
import { LLMFailureDiagnostician } from './diagnosis/llm-diagnostician'
import { PatchGenerator } from './patch/generator'
import { LLMPatchGenerator } from './patch/llm-generator'
import { RejectedEditBuffer } from './patch/rejected-buffer'
import { VersionManager } from './version/manager'
import { DreamAgent, type DreamConfig, type DreamResult } from './dream/dream-agent'
import { DistillAgent, type DistillConfig, type DistillResult } from './distill/distill-agent'
import { ExecutionLogStore } from './execution-log-store'
import { WorkflowSkillInstance } from '../skills/workflow-skill'
import { tokenizeToSet } from './utils/tokenizer'
import type { SkillWriter } from '../storage/skill-writer'
import type { VersionStore } from '../storage/version-store'
import { createLogger } from '../utils/logger'
import { EVOLUTION_THRESHOLDS, LLM_DEFAULTS, PATHS } from '../config'
import { getConfig } from '../config/loader'
import { OutputEvaluator, type QualityScore } from './evaluation/output-evaluator'
import { ReplayValidator } from './patch/replay-validator'
import { FailureClusterer, type EvidenceBundle } from './mining/failure-clusterer'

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
  outputEvaluatorConfig?: Partial<import('./evaluation/output-evaluator').OutputEvaluatorConfig>
  /** 是否启用输出质量评估（默认 true） */
  enableOutputEvaluation?: boolean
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
  }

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

  /**
   * 正在进化的 Skill ID 集合（并发锁）
   *
   * P1-1 修复：使用文件锁替代纯内存锁，支持跨进程互斥。
   * 文件锁路径：~/.skill-canvas/data/evolution-locks/<skillId>.lock
   * 同时保留内存 Set 作为进程内快速检查的优化层。
   */
  private readonly evolvingSkillIds: Set<string> = new Set()

  /** 文件锁目录路径 */
  private readonly lockDir: string

  /** SkillWriter（用于将 Patch 结果持久化到 SKILL.md） */
  private readonly skillWriter?: SkillWriter

  constructor(config: EvolutionOrchestratorConfig = {}) {
    this.config = {
      mode: config.mode ?? 'hybrid',
      learningRate: config.learningRate ?? EVOLUTION_THRESHOLDS.DEFAULT_EDIT_MAGNITUDE,
      llmTimeout: config.llmTimeout ?? LLM_DEFAULTS.GENERATOR.timeout,
      maxEvolutionRounds: config.maxEvolutionRounds ?? DEFAULT_MAX_EVOLUTION_ROUNDS,
      llmClient: config.llmClient,
      llmProvider: config.llmProvider,
      llmModel: config.llmModel,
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

    // 如果配置了 LLM，初始化 LLM 组件
    if (this.config.llmClient && this.config.llmProvider && this.config.llmModel) {
      this.initializeLLMComponents()
    }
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
    }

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
      c.signals.reduce((best, s) => s.confidence > best.confidence ? s : best, c.signals[0]),
    )

    // ─── Step 1: 归因分类（基于聚类代表信号） ─────────────────
    const attributions = await this.runAttribution(representativeSignals, logs)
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
      result.skipReason = `Insufficient samples for statistically meaningful validation (need ≥${EVOLUTION_THRESHOLDS.MIN_VALIDATION_SAMPLES}, got ${failureLogs.length})`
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
        // ─── Step 6: 合并 Patch ───────────────────────────────
        const version = await this.versionManager.createVersion(skillId, patch, validation)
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
      // P1-1 修复：释放文件锁
      await this.releaseFileLock(skillIdStr)
    }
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
   * 通过 Skill 注册表更新 Skill 实例（内存），
   * 如果有 SkillWriter，同时将修改持久化到 SKILL.md 文件。
   *
   * 版本冲突检测：替换前检查当前 Skill 的版本号是否与 Patch 基于的版本一致，
   * 如果不一致（说明已被其他进化流程修改），拒绝该 Patch 并返回冲突错误。
   */
  private async applyPatchToSkill(
    patch: SkillPatch,
    currentSkill: StrategySkill,
    skillRegistry: SkillRegistry,
  ): Promise<{ applied: boolean; conflictReason?: string }> {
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

    // 创建更新后的 Skill 实例
    const updatedSkill: StrategySkill = {
      ...currentSkill,
      version: currentSkill.version + 1,
      description: this.applyChangesToDescription(currentSkill.description, patch),
    }

    // 通过注册表替换（内存更新兜底）
    skillRegistry.replace(patch.skillId, updatedSkill)

    // 如果有 SkillWriter，将修改持久化到磁盘
    if (this.skillWriter) {
      try {
        await this.skillWriter.applyPatch(patch.skillId, patch)
      } catch (error) {
        logger.warn(
          `SkillWriter 持久化失败，内存已更新但磁盘未同步: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }
    }

    return { applied: true }
  }

  /**
   * 将 Patch 的修改应用到 Skill 描述
   *
   * 简化实现：在描述末尾追加修改说明。
   * 实际生产中应由 SkillWriter 写入 SKILL.md 文件。
   */
  private applyChangesToDescription(currentDescription: string, patch: SkillPatch): string {
    const changeDescriptions = patch.changes
      .map(c => c.description)
      .join('；')

    return `${currentDescription} [v${patch.baseVersion + 1} 更新: ${changeDescriptions}]`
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

  /** 文件锁超时时间（毫秒），超过此时间的锁视为过期 */
  private static readonly FILE_LOCK_TIMEOUT_MS = 10 * 60 * 1000 // 10 分钟

  /**
   * 获取文件锁
   *
   * 使用 lockfile 风格的文件锁实现跨进程互斥。
   * 锁文件包含 PID 和时间戳，超时的锁文件自动视为过期。
   *
   * @param skillIdStr - Skill ID 字符串
   * @returns 是否成功获取锁
   */
  private async acquireFileLock(skillIdStr: string): Promise<boolean> {
    try {
      // 确保锁目录存在
      if (!fs.existsSync(this.lockDir)) {
        await fs.promises.mkdir(this.lockDir, { recursive: true })
      }

      // 对 skillIdStr 做文件名安全处理
      const safeName = skillIdStr.replace(/[^a-zA-Z0-9_-]/g, '_')
      const lockPath = path.join(this.lockDir, `${safeName}.lock`)

      // 检查是否已有锁文件
      if (fs.existsSync(lockPath)) {
        try {
          const content = await fs.promises.readFile(lockPath, 'utf-8')
          const lockInfo = JSON.parse(content) as { pid: number; timestamp: number }
          const age = Date.now() - lockInfo.timestamp

          // 检查锁是否过期
          if (age < EvolutionOrchestrator.FILE_LOCK_TIMEOUT_MS) {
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
      }

      // 写入锁文件（包含 PID 和时间戳）
      const lockData = JSON.stringify({ pid: process.pid, timestamp: Date.now() })
      await fs.promises.writeFile(lockPath, lockData, 'utf-8')
      return true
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

      if (fs.existsSync(lockPath)) {
        await fs.promises.unlink(lockPath)
      }
    } catch (error) {
      logger.warn(
        `文件锁释放失败: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
}