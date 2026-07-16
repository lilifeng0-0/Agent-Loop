import fs from 'node:fs'
import path from 'node:path'

export interface ServerConfig {
  port: number
  corsOrigin: string
  nodeEnv: string
  wsMaxConnections: number
  rateLimit: number
  portWaitTimeout: number
  portPollInterval: number
  rateLimitWindowMs: number
  rateLimitCleanupIntervalMs: number
  /** 请求体大小限制（如 '1mb', '10kb'），默认 '1mb' */
  bodyLimit: string
  /** 是否信任反向代理的 X-Forwarded-For 头，默认 false */
  trustProxy: boolean
  /**
   * P1-3 修复：可信代理 IP 列表
   *
   * 仅当 trustProxy 为 true 时生效。
   * 当请求的直连 IP（req.socket.remoteAddress）在此列表中时，
   * 才从 X-Forwarded-For 头提取客户端 IP。
   * 如果列表为空，则信任所有代理的 X-Forwarded-For（不安全，仅向后兼容）。
   *
   * 生产环境应配置为已知的反向代理 IP（如 ['10.0.0.1', '172.16.0.1']）。
   */
  trustedProxies: string[]
}

export interface WebSocketConfig {
  heartbeatInterval: number
  heartbeatTimeout: number
  maxFrameSize: number
  maxMessageSize: number
  rateLimitPerSecond: number
}

export interface LLMConfig {
  provider: string
  defaultModel: string
  compactionModel: string
  baseURL: string | null
  maxTokens: number
  compactionMaxTokens: number
  compactionProvider: string | null
  generatorMaxTokens: number
  generatorTimeout: number
  classifierMaxTokens: number
  classifierTimeout: number
  diagnosticianMaxTokens: number
  diagnosticianTimeout: number
  hookPromptMaxTokens: number
  hookAgentMaxTokens: number
  evaluatorMaxTokens: number
  evaluatorTimeout: number
  requestTimeout: number
  maxRetries: number
  retryDelay: number
  confirmTimeout: number
  generalTemperature: number
  compactionTemperature: number
  generatorTemperature: number
  classifierTemperature: number
  diagnosticianTemperature: number
  evaluatorTemperature: number
}

export interface TokenConfig { maxTokens: number }

export interface PruningConfig {
  maxToolOutput: number
  softHead: number
  softTail: number
  recentTurns: number
}

export interface ResumeConfig {
  tailTurns: number
  maxTokenBudget: number
  maxMessages: number
}

export interface FeedbackConfig {
  textSimilarity: number
  editCount: number
  toolRejected: number
  maxRetries: number
  contextLost: number
  userInterrupted: number
  doomLoop: number
  taskCompleted: number
  sessionWindow: number
  positiveConfidence: number
}

/** 进化调度配置 — 借鉴 SEAGym 的 epoch/batch 协议 */
export interface EvolutionScheduleConfig {
  /** 训练 batch 大小（默认 20） */
  batchSize: number
  /** 每 epoch 的 batch 数（默认 1） */
  batchesPerEpoch: number
  /** 最大 epoch 数（默认 10） */
  maxEpochs: number
  /** 回放频率：每 N 个 batch 执行一次回放（默认 5） */
  replayFrequency: number
  /** 是否启用来源多样性检测（默认 false） */
  sourceDiversity: boolean
  /** 是否启用更新验证（默认 true） */
  enableUpdateValidation: boolean
  /** 是否启用 ID 传递评估（默认 false） */
  enableIdTransfer: boolean
  /** 是否启用 OOD 传递评估（默认 false） */
  enableOodTransfer: boolean
  /** 是否启用回放评估（默认 true） */
  enableReplay: boolean
  /** 是否启用成本追踪（默认 true） */
  enableCost: boolean
}

/** 进化评估配置 — 借鉴 SEAGym 的 assess_update 机制 */
export interface EvolutionAssessmentConfig {
  /** 最小改进阈值（超过此值视为 beneficial，默认 0.02） */
  minImprovement: number
  /** 损害容忍度（低于此值视为 harmful，默认 0.02） */
  harmTolerance: number
  /** 崩溃检测阈值（replay score 下降比例，默认 0.3） */
  collapseThreshold: number
  /** 过度约束检测阈值（默认 0.8） */
  overConstraintThreshold: number
}

export interface EvolutionConfig {
  mode: string
  learningRate: number
  validation: number
  splitRatio: number
  minSamples: number
  rootCause: number
  similarity: number
  rejectedSimilarity: number
  editMagnitude: number
  maxEvolutionRounds: number
  replayExecutionTimeout: number
  replayMaxConcurrency: number
  rejectedBufferSize: number
  executionLogMaxCacheSize: number
  executionLogMaxAge: number
  defaultSeverity: number
  /** Self-Harness: 失败轨迹聚类 — 最小聚类大小（默认 2） */
  clusterMinSize: number
  /** Self-Harness: 失败轨迹聚类 — 关键词相似度阈值（默认 0.4） */
  clusterSimilarity: number
  /** Self-Harness: 失败轨迹聚类 — 最大聚类数（默认 10） */
  clusterMax: number
  /** Self-Harness: 未聚类诊断过滤阈值 — 低于该值的未聚类诊断不生成 Patch（默认 2） */
  minUnclusteredDiagnoses: number
  /** 进化调度配置 */
  schedule: EvolutionScheduleConfig
  /** 进化评估配置 */
  assessment: EvolutionAssessmentConfig
}

export interface DreamConfig { maxSkills: number; sessionGate: number }

export interface DistillConfig { patternThreshold: number; minPatternLength: number }

export interface VersionConfig { lockTimeout: number; lockPollInterval: number }

export interface AgentLoopConfig { maxIterations: number; maxTotalTokens: number }

export interface MessageBusConfig { maxHistory: number; queryLimit: number }

export interface ContextConfig {
  maxTraverseDepth: number
  minSkillContentLength: number
  compactorTailTurns: number
  extractMemoriesThrottleInterval: number
  extractMemoriesMaxMessages: number
}

export interface SessionMemoryConfig {
  initToken: number
  updateToken: number
  updateToolCall: number
}

export interface StorageConfig { busyTimeout: number }

export interface QualityConfig {
  threshold: number
  structureWeight: number
  llmWeight: number
  llmMaxTokens: number
  llmTemperature: number
  llmTimeout: number
}

export interface PipelineConfig { baseURL: string; model: string }

export interface McpConfig {
  oauthRedirectUri: string
  maxReconnectAttempts: number
  maxReconnectInterval: number
  oauthCallbackPort: number
  oauthCallbackPath: string
  oauthClientUri: string
  tokenExpiryBufferSeconds: number
  oauthCallbackTimeoutMs: number
  connectTimeout: number
  maxRetries: number
  retryInterval: number
  toolDescriptionMaxLength: number
  elicitationTimeout: number
}

export interface ForkConfig {
  maxConcurrentForks: number
  maxSpawnDepth: number
  childTimeoutMs: number
  checkpointMaxDuration: number
  checkpointMaxTokens: number
  subSessionTimeoutMs: number
}

export interface ToolsConfig {
  bashTimeout: number
  readLimit: number
  webFetchTimeout: number
  webSearchMaxResults: number
  searchBackendTimeout: number
  historyQueryLimit: number
  cronTickInterval: number
  cronMaxConcurrency: number
  actorMaxConcurrent: number
  actorMaxAge: number
  actorInboxWaitTimeout: number
  skillToolContextWindowChars: number
  agentToolMaxIterations: number
  agentToolWaitTimeout: number
  subAgentMaxIterations: number
  subAgentTimeout: number
  subAgentChildTimeout: number
  subAgentMaxPreReact: number
}

export interface HooksConfig {
  agentTimeout: number
  promptTimeout: number
  commandTimeout: number
  httpTimeout: number
  /** P0-6 修复：开发模式下 Hook 执行失败时是否 fail-open（默认 false = fail-closed）
   * 仅在 server.nodeEnv === 'development' 且此配置为 true 时生效
   * 生产环境始终 fail-closed */
  failOpenOnDev?: boolean
}

export interface AbTestConfig { significanceLevel: number }

export interface SkillsConfig {
  disableExternal: boolean
  disableClaudeCode: boolean
  disableCodex: boolean
  disableOpenCode: boolean
  verificationCommandTimeout: number
  toolPipelineTimeout: number
  toolPipelineMaxResultLength: number
  /** 默认权限模式（P0 修复：默认 'strict'，用户可显式设为 'default'） */
  defaultPermissionMode: 'strict' | 'default' | 'auto'
}

export interface ProjectProfileConfig {
  /** 是否启用项目画像功能（默认 true） */
  enabled: boolean
  /** 增量更新间隔（对话轮次，默认 5） */
  incrementalUpdateInterval: number
  /** 全量更新间隔（对话轮次，默认 25） */
  fullUpdateInterval: number
  /** 画像文件名（默认 Snapshot.md） */
  filename: string
  /** 画像更新使用的模型（空 = 使用默认模型，如 "agnes-2.0-flash"） */
  profileModel: string
  /** 画像更新使用的 provider（空 = 使用默认 provider） */
  profileProvider: string
}

export interface DynamicAgentConfig {
  /** 角色源仓库 URL */
  sourceUrl: string
  /** 角色更新检查间隔毫秒（默认 24 小时） */
  updateCheckInterval: number
}

/** Advisor 触发场景配置 */
export interface AdvisorTriggersConfig {
  /** 提交方案前（LLM 响应后、工具执行前）是否触发审查 */
  preCommit: boolean
  /** 任务完成前是否触发审查 */
  preComplete: boolean
  /** 遇到错误时是否触发审查 */
  onError: boolean
  /** 改变方法前是否触发审查 */
  onApproachChange: boolean
  /** 工具调用反复失败时是否触发审查 */
  onToolFailure: boolean
  /** 用户表达不满时是否触发审查 */
  onUserDissatisfaction: boolean
}

/** Advisor Skill 配置 */
export interface AdvisorConfig {
  /** 是否启用 Advisor 审查功能 */
  enabled: boolean
  /** 审查使用的模型（通常比执行模型更强） */
  reviewerModel: string
  /** 各触发场景的启用配置 */
  triggers: AdvisorTriggersConfig
  /** 每个会话最大审查次数 */
  maxAdvicePerSession: number
  /** 审查调用超时时间（毫秒） */
  timeout: number
}

/** 熔断器配置 */
export interface CircuitBreakerConfig {
  /** 连续失败次数阈值，达到后熔断（默认 5） */
  failureThreshold: number
  /** 熔断冷却期（毫秒），冷却期后进入半开状态（默认 30000） */
  resetTimeoutMs: number
  /** 半开状态下允许的试探请求数（默认 1） */
  halfOpenMaxAttempts: number
}

/** 沙箱配置 */
export interface SandboxConfig {
  /** 沙箱启动超时（毫秒，默认 15000） */
  bootTimeout: number
  /** 沙箱最大内存（MB，默认 512） */
  maxMemory: number
  /** 沙箱重建延迟（毫秒，默认 30000） */
  rebuildDelay: number
  /** 最大重建尝试次数（默认 3） */
  maxRebuildAttempts: number
  /** 文件同步排除模式列表（默认排除 node_modules, .git 等） */
  syncExcludePatterns: string[]
  /** 允许在沙箱中执行的命令列表（默认 node, npm, npx, tsc, vitest） */
  sandboxableCommands: string[]
  /** 单文件同步最大大小（字节，默认 10MB） */
  maxSyncFileSize: number
  /** 沙箱状态缓存 TTL（毫秒，默认 1000） */
  statusCacheTtl: number
}

/** Cache-First 缓存配置 */
export interface CacheConfig {
  /** 缓存策略模式：'balanced' | 'aggressive'，默认 'balanced' */
  mode: 'balanced' | 'aggressive'
  /** 软压缩比率（0.5 = 上下文达到窗口50%时通知但不压缩），默认 0.5 */
  softCompactRatio: number
  /** 硬压缩比率（0.8 = 上下文达到窗口80%时强制压缩），默认 0.8 */
  compactRatio: number
  /** 工具结果裁剪比率（0.6 = 上下文达到窗口60%时裁剪工具结果），默认 0.6 */
  toolResultSnipRatio: number
  /** 尾部保留 token 预算（默认 16384） */
  tailTokenBudget: number
  /** 是否启用缓存诊断（默认 true） */
  enableDiagnostics: boolean
}

export interface AppConfig {
  server: ServerConfig
  websocket: WebSocketConfig
  llm: LLMConfig
  token: TokenConfig
  pruning: PruningConfig
  resume: ResumeConfig
  feedback: FeedbackConfig
  evolution: EvolutionConfig
  dream: DreamConfig
  distill: DistillConfig
  version: VersionConfig
  agentLoop: AgentLoopConfig
  messageBus: MessageBusConfig
  context: ContextConfig
  sessionMemory: SessionMemoryConfig
  storage: StorageConfig
  quality: QualityConfig
  pipeline: PipelineConfig
  mcp: McpConfig
  fork: ForkConfig
  tools: ToolsConfig
  hooks: HooksConfig
  abTest: AbTestConfig
  skills: SkillsConfig
  projectProfile: ProjectProfileConfig
  dynamicAgent: DynamicAgentConfig
  advisor: AdvisorConfig
  circuitBreaker: CircuitBreakerConfig
  sandbox: SandboxConfig
  cache: CacheConfig
  debug: boolean
}

const CONFIG_FILE_PATH = path.resolve(process.cwd(), 'config.json')
let _cachedConfig: AppConfig | null = null

function readConfigFile(): Partial<AppConfig> {
  try {
    // P1-5 修复：同步 I/O 仅在启动时调用一次（loadConfig 有缓存），不阻塞运行时事件循环
    // 如果需要在运行时重载配置，应改用异步版本
    if (!fs.existsSync(CONFIG_FILE_PATH)) return {}
    const raw = fs.readFileSync(CONFIG_FILE_PATH, 'utf-8')
    return JSON.parse(raw) as Partial<AppConfig>
  } catch { return {} }
}

function get<T>(obj: Record<string, unknown>, key: string, defaultValue: T): T {
  const value = obj[key]
  if (value === undefined || value === null) return defaultValue
  return value as T
}

/**
 * P1-6 修复：配置值范围校验
 *
 * 对关键配置项进行值范围校验，超出范围时使用默认值。
 * 防止 config.json 中设置不合理的值（如 timeout=0, significanceLevel=1）。
 */
function clampNumber(value: unknown, min: number, max: number, defaultValue: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return defaultValue
  if (value < min || value > max) return defaultValue
  return value
}

/**
 * P1-6 修复：校验并修正 hooks 配置
 */
function validateHooksConfig(hooks: HooksConfig, defaults: HooksConfig): HooksConfig {
  return {
    agentTimeout: clampNumber(hooks.agentTimeout, 1000, 600000, defaults.agentTimeout),
    promptTimeout: clampNumber(hooks.promptTimeout, 1000, 600000, defaults.promptTimeout),
    commandTimeout: clampNumber(hooks.commandTimeout, 1000, 600000, defaults.commandTimeout),
    httpTimeout: clampNumber(hooks.httpTimeout, 1000, 600000, defaults.httpTimeout),
    failOpenOnDev: hooks.failOpenOnDev === true,
  }
}

/**
 * P1-6 修复：校验并修正 abTest 配置
 */
function validateAbTestConfig(abTest: AbTestConfig, defaults: AbTestConfig): AbTestConfig {
  return {
    significanceLevel: clampNumber(abTest.significanceLevel, 0.001, 0.2, defaults.significanceLevel),
  }
}

function getSection<T>(obj: Record<string, unknown>, section: string, defaults: T): T {
  const sectionData = obj[section]
  if (!sectionData || typeof sectionData !== 'object') return defaults
  const result = { ...defaults }
  for (const key of Object.keys(defaults as Record<string, unknown>)) {
    (result as Record<string, unknown>)[key] = get(sectionData as Record<string, unknown>, key, (defaults as Record<string, unknown>)[key])
  }
  return result
}

export function loadConfig(): AppConfig {
  if (_cachedConfig) return _cachedConfig
  const file = readConfigFile() as Record<string, unknown>
  const config: AppConfig = {
    server: getSection<ServerConfig>(file, 'server', {
      port: 3000, corsOrigin: 'http://localhost:5173,http://127.0.0.1:5173', nodeEnv: 'development',
      wsMaxConnections: 100, rateLimit: 60, portWaitTimeout: 5000, portPollInterval: 500,
      rateLimitWindowMs: 60000, rateLimitCleanupIntervalMs: 300000,
      bodyLimit: '1mb', trustProxy: false, trustedProxies: [],
    }),
    websocket: getSection<WebSocketConfig>(file, 'websocket', {
      heartbeatInterval: 30000, heartbeatTimeout: 60000, maxFrameSize: 1048576, maxMessageSize: 1048576, rateLimitPerSecond: 10,
    }),
    llm: getSection<LLMConfig>(file, 'llm', {
      provider: 'anthropic', defaultModel: 'claude-sonnet-4-20250514', compactionModel: 'claude-sonnet-4-20250514',
      baseURL: null, maxTokens: 8192, compactionMaxTokens: 4096, compactionProvider: null,
      generatorMaxTokens: 4096, generatorTimeout: 60000, classifierMaxTokens: 2048, classifierTimeout: 30000,
      diagnosticianMaxTokens: 4096, diagnosticianTimeout: 60000, hookPromptMaxTokens: 1024, hookAgentMaxTokens: 2048,
      evaluatorMaxTokens: 1024, evaluatorTimeout: 30000, requestTimeout: 120000, maxRetries: 3, retryDelay: 1000,
      confirmTimeout: 60000, generalTemperature: 0, compactionTemperature: 0, generatorTemperature: 0.4,
      classifierTemperature: 0.3, diagnosticianTemperature: 0.3, evaluatorTemperature: 0,
    }),
    token: getSection<TokenConfig>(file, 'token', { maxTokens: 200000 }),
    pruning: getSection<PruningConfig>(file, 'pruning', { maxToolOutput: 5000, softHead: 2000, softTail: 1000, recentTurns: 2 }),
    resume: getSection<ResumeConfig>(file, 'resume', { tailTurns: 10, maxTokenBudget: 100000, maxMessages: 100 }),
    feedback: getSection<FeedbackConfig>(file, 'feedback', {
      textSimilarity: 0.7, editCount: 3, toolRejected: 0.8, maxRetries: 3, contextLost: 0.9, userInterrupted: 0.7,
      doomLoop: 3, taskCompleted: 0.8, sessionWindow: 300000, positiveConfidence: 0.8,
    }),
    evolution: getSection<EvolutionConfig>(file, 'evolution', {
      mode: 'rule', learningRate: 0.3, validation: 0.6, splitRatio: 0.8, minSamples: 10, rootCause: 0.7,
      similarity: 0.8, rejectedSimilarity: 0.7, editMagnitude: 0.3, maxEvolutionRounds: 3,
      replayExecutionTimeout: 30000, replayMaxConcurrency: 3, rejectedBufferSize: 100,
      executionLogMaxCacheSize: 100000, executionLogMaxAge: 7776000000, defaultSeverity: 3,
      clusterMinSize: 2, clusterSimilarity: 0.4, clusterMax: 10, minUnclusteredDiagnoses: 2,
      schedule: {
        batchSize: 20, batchesPerEpoch: 1, maxEpochs: 10, replayFrequency: 5,
        sourceDiversity: false, enableUpdateValidation: true,
        enableIdTransfer: false, enableOodTransfer: false,
        enableReplay: true, enableCost: true,
      },
      assessment: {
        minImprovement: 0.02, harmTolerance: 0.02,
        collapseThreshold: 0.3, overConstraintThreshold: 0.8,
      },
    }),
    dream: getSection<DreamConfig>(file, 'dream', { maxSkills: 50, sessionGate: 5 }),
    distill: getSection<DistillConfig>(file, 'distill', { patternThreshold: 3, minPatternLength: 2 }),
    version: getSection<VersionConfig>(file, 'version', { lockTimeout: 5000, lockPollInterval: 100 }),
    agentLoop: getSection<AgentLoopConfig>(file, 'agentLoop', { maxIterations: 50, maxTotalTokens: 100000 }),
    messageBus: getSection<MessageBusConfig>(file, 'messageBus', { maxHistory: 1000, queryLimit: 100 }),
    context: getSection<ContextConfig>(file, 'context', {
      maxTraverseDepth: 20, minSkillContentLength: 20, compactorTailTurns: 2,
      extractMemoriesThrottleInterval: 300000, extractMemoriesMaxMessages: 50,
    }),
    sessionMemory: getSection<SessionMemoryConfig>(file, 'sessionMemory', { initToken: 5000, updateToken: 3000, updateToolCall: 10 }),
    storage: getSection<StorageConfig>(file, 'storage', { busyTimeout: 5000 }),
    quality: getSection<QualityConfig>(file, 'quality', {
      threshold: 0.5, structureWeight: 0.4, llmWeight: 0.6, llmMaxTokens: 1024, llmTemperature: 0, llmTimeout: 30000,
    }),
    pipeline: getSection<PipelineConfig>(file, 'pipeline', { baseURL: 'https://apihub.agnes-ai.com/v1', model: 'agnes-1.5-flash' }),
    mcp: getSection<McpConfig>(file, 'mcp', {
      oauthRedirectUri: 'http://127.0.0.1:19876/mcp/oauth/callback', maxReconnectAttempts: 10, maxReconnectInterval: 60000,
      oauthCallbackPort: 19876, oauthCallbackPath: '/mcp/oauth/callback', oauthClientUri: 'https://evo-forge.dev',
      tokenExpiryBufferSeconds: 60, oauthCallbackTimeoutMs: 300000, connectTimeout: 5000, maxRetries: 3,
      retryInterval: 5000, toolDescriptionMaxLength: 2000, elicitationTimeout: 60000,
    }),
    fork: getSection<ForkConfig>(file, 'fork', {
      maxConcurrentForks: 5, maxSpawnDepth: 2, childTimeoutMs: 300000,
      checkpointMaxDuration: 120000, checkpointMaxTokens: 8192, subSessionTimeoutMs: 300000,
    }),
    tools: getSection<ToolsConfig>(file, 'tools', {
      bashTimeout: 120000, readLimit: 2000, webFetchTimeout: 30000, webSearchMaxResults: 10,
      searchBackendTimeout: 15000, historyQueryLimit: 10, cronTickInterval: 1000, cronMaxConcurrency: 1,
      actorMaxConcurrent: 5, actorMaxAge: 3600000, actorInboxWaitTimeout: 30000, skillToolContextWindowChars: 200000,
      agentToolMaxIterations: 10, agentToolWaitTimeout: 600000, subAgentMaxIterations: 10,
      subAgentTimeout: 600000, subAgentChildTimeout: 300000, subAgentMaxPreReact: 3,
    }),
    hooks: validateHooksConfig(getSection<HooksConfig>(file, 'hooks', {
      agentTimeout: 60000, promptTimeout: 60000, commandTimeout: 30000, httpTimeout: 30000, failOpenOnDev: false,
    }), { agentTimeout: 60000, promptTimeout: 60000, commandTimeout: 30000, httpTimeout: 30000, failOpenOnDev: false }),
    abTest: validateAbTestConfig(getSection<AbTestConfig>(file, 'abTest', { significanceLevel: 0.05 }), { significanceLevel: 0.05 }),
    skills: getSection<SkillsConfig>(file, 'skills', {
      disableExternal: false, disableClaudeCode: false, disableCodex: false, disableOpenCode: false,
      verificationCommandTimeout: 60000, toolPipelineTimeout: 30000, toolPipelineMaxResultLength: 50000,
      defaultPermissionMode: 'strict',
    }),
    projectProfile: getSection<ProjectProfileConfig>(file, 'projectProfile', {
      enabled: true,
      incrementalUpdateInterval: 5,
      fullUpdateInterval: 25,
      filename: 'Snapshot.md',
      profileModel: '',
      profileProvider: '',
    }),
    dynamicAgent: getSection<DynamicAgentConfig>(file, 'dynamicAgent', {
      sourceUrl: 'https://github.com/msitarzewski/agency-agents',
      updateCheckInterval: 86400000,
    }),
    advisor: getSection<AdvisorConfig>(file, 'advisor', {
      enabled: true,
      reviewerModel: 'claude-sonnet-4-20250514',
      triggers: {
        preCommit: true,
        preComplete: true,
        onError: true,
        onApproachChange: true,
        onToolFailure: true,
        onUserDissatisfaction: false,
      },
      maxAdvicePerSession: 5,
      timeout: 30000,
    }),
    circuitBreaker: getSection<CircuitBreakerConfig>(file, 'circuitBreaker', {
      failureThreshold: 5,
      resetTimeoutMs: 30000,
      halfOpenMaxAttempts: 1,
    }),
    sandbox: getSection<SandboxConfig>(file, 'sandbox', {
      bootTimeout: 15000,
      maxMemory: 512,
      rebuildDelay: 30000,
      maxRebuildAttempts: 3,
      syncExcludePatterns: ['node_modules', '.git', 'dist', 'build', '.next', '.cache', '*.log'],
      sandboxableCommands: ['node', 'npm', 'npx', 'tsc', 'vitest'],
      maxSyncFileSize: 10485760,
      statusCacheTtl: 1000,
    }),
    cache: (() => {
      const cacheSection = (file['cache'] ?? {}) as Record<string, unknown>
      return {
        mode: get(cacheSection, 'mode', 'balanced') as 'balanced' | 'aggressive',
        softCompactRatio: clampNumber(get(cacheSection, 'softCompactRatio', 0.5), 0.1, 0.9, 0.5),
        compactRatio: clampNumber(get(cacheSection, 'compactRatio', 0.8), 0.3, 0.99, 0.8),
        toolResultSnipRatio: clampNumber(get(cacheSection, 'toolResultSnipRatio', 0.6), 0.2, 0.95, 0.6),
        tailTokenBudget: clampNumber(get(cacheSection, 'tailTokenBudget', 16384), 1024, 65536, 16384),
        enableDiagnostics: get(cacheSection, 'enableDiagnostics', true),
      }
    })(),
    debug: get(file, 'debug', false),
  }
  _cachedConfig = config
  return config
}

export function getConfig(): AppConfig { return loadConfig() }

/**
 * 清除配置缓存，强制下次 getConfig() 调用时重新从文件加载
 *
 * 用于运行时配置更新后使缓存失效。
 */
export function clearConfigCache(): void { _cachedConfig = null }

// ─── 运行时配置安全修改 ────────────────────────────────────

/** 可通过 updateConfigValue 修改的配置键白名单 */
const UPDATABLE_CONFIG_KEYS: ReadonlySet<string> = new Set([
  'tools.bashTimeout',
  'tools.searchBackendTimeout',
  'tools.webFetchTimeout',
  'tools.readLimit',
  'skills.toolPipelineTimeout',
  'evolution.learningRate',
  'evolution.clusterMinSize',
  'evolution.clusterSimilarity',
])

/**
 * 获取配置值
 *
 * 支持点分隔的键路径访问嵌套配置值。
 *
 * @param key - 配置键路径（点分隔，如 'tools.bashTimeout'）
 * @returns 配置值，不存在则返回 undefined
 *
 * @example
 * ```ts
 * const timeout = getConfigValue('tools.bashTimeout') // 120000
 * const mode = getConfigValue('evolution.mode')       // 'rule'
 * ```
 */
export function getConfigValue(key: string): unknown {
  const config = getConfig() as unknown as Record<string, unknown>
  return getNestedConfigValue(config, key)
}

/**
 * 安全更新配置值
 *
 * 仅允许修改白名单中的配置键，修改后自动持久化到 config.json。
 * 修改后自动清除配置缓存，确保下次 getConfig() 返回最新值。
 *
 * 安全机制：
 * 1. 白名单验证：只允许修改预定义的配置键
 * 2. 原子写入：先写临时文件，再 rename 替换
 * 3. 缓存失效：修改后自动清除内存缓存
 *
 * @param key - 配置键路径（点分隔）
 * @param value - 新值
 * @returns 是否成功更新
 *
 * @example
 * ```ts
 * const success = updateConfigValue('tools.bashTimeout', 180000)
 * // success: true — 配置已更新并持久化
 *
 * const failed = updateConfigValue('server.port', 4000)
 * // failed: false — 'server.port' 不在白名单中
 * ```
 */
export function updateConfigValue(key: string, value: unknown): boolean {
  // 1. 白名单验证
  if (!UPDATABLE_CONFIG_KEYS.has(key)) {
    return false
  }

  // 2. 读取当前配置文件
  let currentConfig: Record<string, unknown>
  try {
    if (!fs.existsSync(CONFIG_FILE_PATH)) return false
    const raw = fs.readFileSync(CONFIG_FILE_PATH, 'utf-8')
    currentConfig = JSON.parse(raw) as Record<string, unknown>
  } catch {
    return false
  }

  // 3. 设置嵌套值
  setNestedConfigValue(currentConfig, key, value)

  // 4. 原子写入
  try {
    atomicWriteConfigSync(CONFIG_FILE_PATH, currentConfig)
  } catch {
    return false
  }

  // 5. 清除缓存，确保下次 getConfig() 返回最新值
  clearConfigCache()

  return true
}

/**
 * 获取嵌套配置值
 *
 * 支持点分隔的键路径，如 'tools.bashTimeout'。
 */
function getNestedConfigValue(obj: Record<string, unknown>, keyPath: string): unknown {
  const parts = keyPath.split('.')
  let current: unknown = obj
  for (const part of parts) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return undefined
    }
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

/**
 * 设置嵌套配置值
 *
 * 支持点分隔的键路径，如 'tools.bashTimeout'。
 * 如果中间层级不存在，会自动创建空对象。
 */
function setNestedConfigValue(obj: Record<string, unknown>, keyPath: string, value: unknown): void {
  const parts = keyPath.split('.')
  let current: Record<string, unknown> = obj
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i]!
    if (!(part in current) || typeof current[part] !== 'object' || current[part] === null) {
      current[part] = {}
    }
    current = current[part] as Record<string, unknown>
  }
  const lastPart = parts[parts.length - 1]!
  current[lastPart] = value
}

/**
 * 原子写入配置文件（同步版本）
 *
 * 先写临时文件，再 rename 替换，确保写入的原子性。
 * 在 Windows 上 rename 可能失败（目标文件已存在），使用先删后写策略。
 *
 * 注意：此方法仅在 updateConfigValue 中使用，是同步操作。
 * ConfigPatcher 中使用异步版本 atomicWriteConfig。
 */
function atomicWriteConfigSync(filePath: string, config: Record<string, unknown>): void {
  const dir = path.dirname(filePath)
  const tmpPath = path.join(dir, `.config-${Date.now()}.tmp`)

  // 确保目录存在
  fs.mkdirSync(dir, { recursive: true })

  // 写入临时文件
  const content = JSON.stringify(config, null, 2)
  fs.writeFileSync(tmpPath, content, 'utf-8')

  // 原子替换：Windows 上 rename 不支持覆盖已存在的文件
  try {
    fs.renameSync(tmpPath, filePath)
  } catch {
    // Windows fallback：先删除目标文件，再重命名
    try {
      fs.unlinkSync(filePath)
      fs.renameSync(tmpPath, filePath)
    } catch (fallbackError) {
      // 清理临时文件
      try {
        fs.unlinkSync(tmpPath)
      } catch {
        // 忽略清理失败
      }
      throw fallbackError
    }
  }
}
