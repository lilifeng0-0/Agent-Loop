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
  /** 画像更新使用的模型（空 = 使用默认模型，如 "deepseek-v4-flash"） */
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
