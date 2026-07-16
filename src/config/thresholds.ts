/**
 * 阈值与置信度集中配置
 *
 * 所有阈值、置信度、分页默认值等统一在此管理，
 * 优先级：环境变量 > config.json > 代码默认值。
 *
 * P2-16 修复：所有 parseInt 调用添加 radix=10。
 * P2-17 修复：改为惰性初始化，避免 import 时立即调用 getConfig()。
 *
 * @module config/thresholds
 */

import { getConfig } from './loader.js'

/** P2-17 修复：惰性获取配置，避免模块加载时副作用 */
let _cfg: ReturnType<typeof getConfig> | null = null
function getCfg() {
  if (!_cfg) {
    _cfg = getConfig()
  }
  return _cfg
}

/** Token 相关阈值 */
export const TOKEN_THRESHOLDS = {
  DEFAULT_MAX_TOKENS: parseInt(process.env.TOKEN_MAX_TOKENS ?? String(getCfg().token.maxTokens), 10),
  IMAGE_SMALL_TOKENS: 85,
  IMAGE_LARGE_TOKENS: 170,
  IMAGE_SIZE_THRESHOLD: 512,
  LOW_PRESSURE: 0.5,
  HIGH_PRESSURE: 0.8,
} as const

/** 上下文修剪阈值 */
export const PRUNING_THRESHOLDS = {
  MAX_TOOL_OUTPUT_CHARS: parseInt(process.env.PRUNE_MAX_TOOL_OUTPUT ?? String(getCfg().pruning.maxToolOutput), 10),
  SOFT_TRIM_KEEP_HEAD: parseInt(process.env.PRUNE_SOFT_HEAD ?? String(getCfg().pruning.softHead), 10),
  SOFT_TRIM_KEEP_TAIL: parseInt(process.env.PRUNE_SOFT_TAIL ?? String(getCfg().pruning.softTail), 10),
  HARD_PRUNE_KEEP_RECENT_TURNS: parseInt(process.env.PRUNE_RECENT_TURNS ?? String(getCfg().pruning.recentTurns), 10),
} as const

/** 会话恢复阈值 */
export const SESSION_RESUME_THRESHOLDS = {
  DEFAULT_TAIL_TURNS: parseInt(process.env.RESUME_TAIL_TURNS ?? String(getCfg().resume.tailTurns), 10),
  DEFAULT_MAX_TOKEN_BUDGET: parseInt(process.env.RESUME_MAX_TOKEN_BUDGET ?? String(getCfg().resume.maxTokenBudget), 10),
  DEFAULT_MAX_MESSAGES: parseInt(process.env.RESUME_MAX_MESSAGES ?? String(getCfg().resume.maxMessages), 10),
} as const

/** 反馈收集阈值 */
export const FEEDBACK_THRESHOLDS = {
  TEXT_SIMILARITY: parseFloat(process.env.FEEDBACK_TEXT_SIMILARITY ?? String(getCfg().feedback.textSimilarity)),
  EDIT_COUNT: parseInt(process.env.FEEDBACK_EDIT_COUNT ?? String(getCfg().feedback.editCount), 10),
  TOOL_REJECTED_CONFIDENCE: parseFloat(process.env.FEEDBACK_TOOL_REJECTED ?? String(getCfg().feedback.toolRejected)),
  MAX_ACCEPTABLE_RETRIES: parseInt(process.env.FEEDBACK_MAX_RETRIES ?? String(getCfg().feedback.maxRetries), 10),
  CONTEXT_LOST_CONFIDENCE: parseFloat(process.env.FEEDBACK_CONTEXT_LOST ?? String(getCfg().feedback.contextLost)),
  USER_INTERRUPTED_CONFIDENCE: parseFloat(process.env.FEEDBACK_USER_INTERRUPTED ?? String(getCfg().feedback.userInterrupted)),
  DOOM_LOOP_COUNT: parseInt(process.env.FEEDBACK_DOOM_LOOP ?? String(getCfg().feedback.doomLoop), 10),
  TASK_COMPLETED_CONFIDENCE: parseFloat(process.env.FEEDBACK_TASK_COMPLETED ?? String(getCfg().feedback.taskCompleted)),
  SESSION_TIME_WINDOW_MS: parseInt(process.env.FEEDBACK_SESSION_WINDOW ?? String(getCfg().feedback.sessionWindow), 10),
  POSITIVE_CONFIDENCE: parseFloat(process.env.FEEDBACK_POSITIVE_CONFIDENCE ?? String(getCfg().feedback.positiveConfidence)),
} as const

/** 进化阈值 */
export const EVOLUTION_THRESHOLDS = {
  VALIDATION_THRESHOLD: parseFloat(process.env.EVOLUTION_VALIDATION ?? String(getCfg().evolution.validation)),
  VALIDATION_SPLIT_RATIO: parseFloat(process.env.EVOLUTION_SPLIT_RATIO ?? String(getCfg().evolution.splitRatio)),
  MIN_VALIDATION_SAMPLES: parseInt(process.env.EVOLUTION_MIN_SAMPLES ?? String(getCfg().evolution.minSamples), 10),
  ROOT_CAUSE_CONFIDENCE: parseFloat(process.env.EVOLUTION_ROOT_CAUSE ?? String(getCfg().evolution.rootCause)),
  SIMILARITY: parseFloat(process.env.EVOLUTION_SIMILARITY ?? String(getCfg().evolution.similarity)),
  REJECTED_SIMILARITY: parseFloat(process.env.EVOLUTION_REJECTED_SIMILARITY ?? String(getCfg().evolution.rejectedSimilarity)),
  DEFAULT_EDIT_MAGNITUDE: parseFloat(process.env.EVOLUTION_EDIT_MAGNITUDE ?? String(getCfg().evolution.editMagnitude)),
  LEARNING_RATE_TOLERANCE: 0.1,
  /** Self-Harness: 失败轨迹聚类阈值 */
  CLUSTER_MIN_SIZE: parseInt(process.env.EVOLUTION_CLUSTER_MIN_SIZE ?? String(getCfg().evolution.clusterMinSize), 10),
  CLUSTER_SIMILARITY_THRESHOLD: parseFloat(process.env.EVOLUTION_CLUSTER_SIMILARITY ?? String(getCfg().evolution.clusterSimilarity)),
  CLUSTER_MAX_CLUSTERS: parseInt(process.env.EVOLUTION_CLUSTER_MAX ?? String(getCfg().evolution.clusterMax), 10),
  /** Self-Harness: 未聚类诊断过滤阈值 */
  MIN_UNCLUSTERED_DIAGNOSES: parseInt(process.env.EVOLUTION_MIN_UNCLUSTERED ?? String(getCfg().evolution.minUnclusteredDiagnoses), 10),
} as const

/** Dream 阈值 */
export const DREAM_THRESHOLDS = {
  INTERVAL_MS: 7 * 24 * 60 * 60 * 1000,
  MAX_SKILLS_PER_RUN: parseInt(process.env.DREAM_MAX_SKILLS ?? String(getCfg().dream.maxSkills), 10),
  AUTO_TIME_GATE_MS: 24 * 60 * 60 * 1000,
  AUTO_SESSION_GATE: parseInt(process.env.DREAM_SESSION_GATE ?? String(getCfg().dream.sessionGate), 10),
  LOCK_TIMEOUT_MS: 60 * 60 * 1000,
} as const

/** 工具执行阈值 */
export const TOOL_THRESHOLDS = {
  WRITE_TOOL_CONCURRENCY: 3,
} as const

/** Distill 阈值 */
export const DISTILL_THRESHOLDS = {
  PATTERN_THRESHOLD: parseInt(process.env.DISTILL_PATTERN_THRESHOLD ?? String(getCfg().distill.patternThreshold), 10),
  MIN_PATTERN_LENGTH: parseInt(process.env.DISTILL_MIN_PATTERN_LENGTH ?? String(getCfg().distill.minPatternLength), 10),
} as const

/** 分页默认值 */
export const PAGINATION_DEFAULTS = {
  DEFAULT_PAGE_SIZE: 50,
  MAX_PAGE_SIZE: 200,
  SEARCH_DEFAULT_LIMIT: 20,
} as const

/** 版本存储阈值 */
export const VERSION_STORE_THRESHOLDS = {
  LOCK_TIMEOUT: parseInt(process.env.VERSION_LOCK_TIMEOUT ?? String(getCfg().version.lockTimeout), 10),
  LOCK_POLL_INTERVAL: parseInt(process.env.VERSION_LOCK_POLL_INTERVAL ?? String(getCfg().version.lockPollInterval), 10),
} as const

/** Agent Loop 阈值 */
export const AGENT_LOOP_THRESHOLDS = {
  MAX_ITERATIONS: parseInt(process.env.AGENT_LOOP_MAX_ITERATIONS ?? String(getCfg().agentLoop.maxIterations), 10),
  MAX_TOTAL_TOKENS: parseInt(process.env.AGENT_LOOP_MAX_TOTAL_TOKENS ?? String(getCfg().agentLoop.maxTotalTokens), 10),
} as const

/** 消息总线阈值 */
export const MESSAGE_BUS_THRESHOLDS = {
  DEFAULT_MAX_HISTORY_SIZE: parseInt(process.env.MESSAGE_BUS_MAX_HISTORY ?? String(getCfg().messageBus.maxHistory), 10),
  DEFAULT_QUERY_LIMIT: parseInt(process.env.MESSAGE_BUS_QUERY_LIMIT ?? String(getCfg().messageBus.queryLimit), 10),
} as const

/** 上下文遍历阈值 */
export const CONTEXT_TRAVERSAL_THRESHOLDS = {
  MAX_TRAVERSE_DEPTH: parseInt(process.env.CONTEXT_MAX_TRAVERSE_DEPTH ?? String(getCfg().context.maxTraverseDepth), 10),
  MIN_SKILL_CONTENT_LENGTH: parseInt(process.env.CONTEXT_MIN_SKILL_CONTENT_LENGTH ?? String(getCfg().context.minSkillContentLength), 10),
} as const

/** 会话记忆阈值 */
export const SESSION_MEMORY_THRESHOLDS = {
  DEFAULT_INIT_TOKEN_THRESHOLD: parseInt(process.env.SESSION_MEMORY_INIT_TOKEN ?? String(getCfg().sessionMemory.initToken), 10),
  DEFAULT_UPDATE_TOKEN_THRESHOLD: parseInt(process.env.SESSION_MEMORY_UPDATE_TOKEN ?? String(getCfg().sessionMemory.updateToken), 10),
  DEFAULT_UPDATE_TOOL_CALL_THRESHOLD: parseInt(process.env.SESSION_MEMORY_UPDATE_TOOL_CALL ?? String(getCfg().sessionMemory.updateToolCall), 10),
  DEFAULT_MAX_FILE_SIZE: 100 * 1024,
} as const

/** 存储阈值 */
export const STORAGE_THRESHOLDS = {
  BUSY_TIMEOUT: parseInt(process.env.STORAGE_BUSY_TIMEOUT ?? String(getCfg().storage.busyTimeout), 10),
  DB_FILENAME: 'evo-forge.db',
} as const

/** 输出质量评估阈值 */
export const QUALITY_THRESHOLDS = {
  QUALITY_THRESHOLD: parseFloat(process.env.QUALITY_THRESHOLD ?? String(getCfg().quality.threshold)),
  STRUCTURE_WEIGHT: parseFloat(process.env.QUALITY_STRUCTURE_WEIGHT ?? String(getCfg().quality.structureWeight)),
  LLM_WEIGHT: parseFloat(process.env.QUALITY_LLM_WEIGHT ?? String(getCfg().quality.llmWeight)),
  LLM_MAX_TOKENS: parseInt(process.env.QUALITY_LLM_MAX_TOKENS ?? String(getCfg().quality.llmMaxTokens), 10),
  LLM_TEMPERATURE: parseFloat(process.env.QUALITY_LLM_TEMPERATURE ?? String(getCfg().quality.llmTemperature)),
  LLM_TIMEOUT: parseInt(process.env.QUALITY_LLM_TIMEOUT ?? String(getCfg().quality.llmTimeout), 10),
} as const

/** 进化调度阈值 — 借鉴 SEAGym 的 epoch/batch 协议 */
export const EVOLUTION_SCHEDULE_THRESHOLDS = {
  /** 训练 batch 大小（默认 20，基于 SEAGym 实验结论：batch 20 在 evidence diversity、per-task analysis depth、update frequency 和 harness stability 之间较平衡） */
  DEFAULT_BATCH_SIZE: parseInt(process.env.EVOLUTION_BATCH_SIZE ?? '20', 10),
  /** 每 epoch 的 batch 数 */
  DEFAULT_BATCHES_PER_EPOCH: parseInt(process.env.EVOLUTION_BATCHES_PER_EPOCH ?? '1', 10),
  /** 最大 epoch 数 */
  DEFAULT_MAX_EPOCHS: parseInt(process.env.EVOLUTION_MAX_EPOCHS ?? '10', 10),
  /** 回放频率（每 N 个 batch 执行一次回放） */
  DEFAULT_REPLAY_FREQUENCY: parseInt(process.env.EVOLUTION_REPLAY_FREQUENCY ?? '5', 10),
} as const

/** 进化评估阈值 — 借鉴 SEAGym 的 assess_update 机制 */
export const EVOLUTION_ASSESSMENT_THRESHOLDS = {
  /** 最小改进阈值（超过此值视为 beneficial，默认 0.02） */
  MIN_IMPROVEMENT: parseFloat(process.env.EVOLUTION_MIN_IMPROVEMENT ?? '0.02'),
  /** 损害容忍度（低于此值视为 harmful，默认 0.02） */
  HARM_TOLERANCE: parseFloat(process.env.EVOLUTION_HARM_TOLERANCE ?? '0.02'),
  /** 崩溃检测阈值（replay score 下降比例，默认 0.3） */
  COLLAPSE_THRESHOLD: parseFloat(process.env.EVOLUTION_COLLAPSE_THRESHOLD ?? '0.3'),
  /** 过度约束检测阈值（默认 0.8） */
  OVER_CONSTRAINT_THRESHOLD: parseFloat(process.env.EVOLUTION_OVER_CONSTRAINT_THRESHOLD ?? '0.8'),
} as const
