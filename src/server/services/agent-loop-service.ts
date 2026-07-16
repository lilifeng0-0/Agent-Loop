/**
 * AgentLoopService — 封装 AgentLoop，支持流式输出到 WebSocket
 *
 * 桥接层：将核心引擎的 AgentLoop 封装为可推送流式事件的服务。
 * 不重新实现业务逻辑，只调用已有的核心引擎。
 *
 * @module server/services/agent-loop-service
 */

import { AgentLoop } from '../../engine/agent-loop.js'
import type { AgentLoopConfig, AgentLoopResult } from '../../engine/agent-loop.js'
import type { ExecutionEvent } from '../../types/context.js'
import type { WsMessage, ChatStreamData, SkillStatusData, ChatDoneData, ToolCallData } from '../types.js'
import { ChatEvents } from '../types.js'
import { WebSocket } from 'ws'
import type { ConfirmManager } from '../../engine/confirm-manager.js'
import type { SkillRegistry } from '../../types/skill.js'
import type { ToolRegistry } from '../../tools/registry.js'
import type { LLMClient, LLMProvider } from '../../engine/llm/types.js'
import type { MCPClientManager } from '../../mcp/client-manager.js'
import type { Message } from '../../types/message.js'
import type { UserSettingsService } from './user-settings.js'
import { FeedbackCollector } from '../../evolution/feedback/feedback-collector.js'
import { createLLMClient } from '../../engine/llm/client-factory.js'
import { createLogger } from '../../utils/logger.js'
import { DEFAULT_MODEL, LLM_DEFAULTS, AGENT_LOOP_THRESHOLDS } from '../../config/index.js'
import { getConfig } from '../../config/loader.js'

import type { AgentRoleRegistryImpl } from '../../agent/role-loader.js'

const logger = createLogger('AgentLoopService')

/** sessionHistories 最大条目数，超过时淘汰最旧的条目 */
const MAX_SESSION_HISTORIES = 1000

/** P0 修复：最大并发 LLM 请求数（信号量容量） */
const MAX_CONCURRENT_LLM_REQUESTS = 3

/** AgentLoop 服务配置 */
export interface AgentLoopServiceConfig {
  /** 模型名称 */
  model?: string
  /** 最大迭代次数 */
  maxIterations?: number
  /** 工作目录 */
  workingDirectory?: string
  /** skills/ 目录路径 */
  skillsDir?: string
  /** 确认管理器（V2，交互式确认） */
  confirmManager?: ConfirmManager
  /** Skill 注册表（依赖注入，支持 SkillLoader 或 SkillRegistryImpl） */
  skillRegistry?: SkillRegistry
  /** 工具注册表（依赖注入） */
  toolRegistry?: ToolRegistry
  /** LLM 客户端（依赖注入） */
  llmClient?: LLMClient
  /** MCP 客户端管理器（依赖注入） */
  mcpClientManager?: MCPClientManager
  /** WebSocket 广播回调（可选，注入到 AgentLoop 推送步骤事件） */
  wsBroadcastFn?: (event: string, data: unknown) => void
  /** 执行事件回调（可选，AgentLoop cleanup 时触发，用于推模式收集日志） */
  onLogsAvailable?: (events: ExecutionEvent[]) => void
  /** 用户设置服务（可选，注入到 AgentLoop 检查开关状态） */
  userSettingsService?: UserSettingsService
  /** 默认权限模式（P0 修复：默认 'strict'，用户可通过 config.json 显式设为 'default'） */
  defaultPermissionMode?: 'strict' | 'default' | 'auto'
  /** P3-11 修复：Agent 角色注册表（依赖注入，用于角色分配和查询） */
  roleRegistry?: AgentRoleRegistryImpl
}

/**
 * AgentLoop 服务
 *
 * 封装 AgentLoop，在运行过程中通过 WebSocket 推送：
 * - 流式 token
 * - 工具调用通知
 * - Skill 执行状态
 * - 完成通知
 */
export class AgentLoopService {
  /** 配置 */
  private config: AgentLoopServiceConfig
  /** 活跃的 AgentLoop 实例（按会话 ID 索引） */
  private activeLoops: Map<string, AgentLoop> = new Map()
  /** 会话对话历史（按 sessionId 索引，带 LRU 淘汰） */
  private sessionHistories: Map<string, Message[]> = new Map()
  /** sessionHistories 的插入顺序追踪（用于 LRU 淘汰最旧的条目） */
  private sessionHistoryOrder: string[] = []
  /** 会话反馈收集器（按 sessionId 索引） */
  private feedbackCollectors: Map<string, FeedbackCollector> = new Map()

  /** P0 修复：并发 LLM 请求信号量 — 限制同时运行的 AgentLoop 数量 */
  private _concurrentLlmRequests = 0
  /** P0 修复：等待队列 — 超出并发限制的请求在此排队 */
  private _llmRequestQueue: Array<{ resolve: () => void; sessionId: string }> = []

  /** 拦截点绑定（由 agents 路由更新） */
  private _interceptionPointBindings: Record<string, string[]> = {}

  /** 管道配置状态（由 pipeline 路由更新） */
  private _pipelineConfig: {
    enableNewPipeline?: boolean
    pipelineOrder?: string[]
    skillConfigs?: Record<string, Record<string, unknown>>
    disabledSkills?: string[]
  } = {}

  /** 当前 LLM 配置信息（由 LLM 路由更新，用于状态查询） */
  private _llmConfigInfo: {
    provider?: LLMProvider
    apiKey?: string
    baseURL?: string
    model?: string
  } = {}

  constructor(config: AgentLoopServiceConfig = {}) {
    this.config = config

    // P0 修复：检测权限模式配置，'default' 模式在生产环境不安全
    const effectiveMode = config.defaultPermissionMode || 'strict'
    if (effectiveMode === 'default') {
      logger.warn(
        '⚠ 权限模式为 "default"，生产环境建议使用 "strict"。' +
        '可通过 config.json skills.defaultPermissionMode 或前端设置切换。'
      )
    }
  }

  /**
   * 动态更新 LLM 客户端
   *
   * 根据 provider 创建新的 LLM 客户端实例，替换当前的 llmClient，
   * 同时更新 model 配置。后续的 AgentLoop 运行将使用新的 LLM 客户端。
   *
   * @param config - LLM 配置参数
   * @returns 更新后的模型名称
   */
  updateLLMClient(config: {
    provider: LLMProvider
    apiKey: string
    baseURL?: string
    model?: string
  }): string {
    const { provider, apiKey, baseURL, model } = config

    // P3-8 修复：LLM 客户端切换时保留旧会话数据
    // 记录切换前的活跃会话数，用于日志和诊断
    const activeSessionCount = this.activeLoops.size
    const historySessionCount = this.sessionHistories.size

    // 使用工厂函数创建新的 LLM 客户端
    const newClient = createLLMClient(provider, apiKey, baseURL)

    // 替换当前的 LLM 客户端
    this.config.llmClient = newClient

    // 更新模型名称
    const modelName = model ?? DEFAULT_MODEL
    this.config.model = modelName

    // 保存配置信息（用于状态查询）
    this._llmConfigInfo = {
      provider,
      apiKey,
      baseURL,
      model: modelName,
    }

    // Fix 4c: 重置所有活跃 AgentLoop 的熔断器
    // LLM 配置变更后，旧配置导致的熔断器状态不应影响新配置的请求
    for (const [sessionId, loop] of this.activeLoops) {
      loop.resetCircuitBreaker()
      logger.info(`P3-8: 已重置活跃会话 ${sessionId} 的熔断器`)
    }

    // P3-8 修复：会话隔离日志
    // 切换 LLM 客户端后，旧的活跃会话将继续使用旧客户端完成当前任务，
    // 新的请求将使用新客户端。历史会话数据保留不变。
    logger.info(
      `P3-8: LLM 客户端已动态更新 — ` +
      `provider=${provider}, model=${modelName}, baseURL=${baseURL || '(默认)'}。` +
      `当前活跃会话: ${activeSessionCount}, 历史会话: ${historySessionCount}。` +
      '旧会话数据已保留，新请求将使用新客户端。'
    )

    return modelName
  }

  /**
   * BUG-005 修复：LLM 连接预热
   *
   * 在服务启动时发送一个轻量级请求预热 LLM 连接，
   * 避免首次用户请求因 LLM 冷启动（连接初始化、TLS 握手等）导致长时间等待。
   *
   * 预热请求使用极短的 maxTokens 和简单的 prompt，仅用于建立连接，
   * 不消耗有意义的 API 配额。预热失败不影响正常服务运行。
   *
   * @returns 预热是否成功
   */
  async warmup(): Promise<boolean> {
    if (!this.config.llmClient) {
      logger.info('LLM 预热跳过：未配置 LLM 客户端')
      return false
    }

    try {
      logger.info('开始 LLM 连接预热...')
      const model = this.config.model ?? DEFAULT_MODEL
      await this.config.llmClient.call({
        provider: this._llmConfigInfo.provider ?? 'openai',
        model,
        maxTokens: 5,
        temperature: 0,
        messages: [{
          role: 'user',
          content: [{ type: 'text', text: 'hi' }],
          timestamp: Date.now(),
        }],
      })
      logger.info('LLM 连接预热完成')
      return true
    } catch (error) {
      // 预热失败不影响正常服务运行，仅记录警告
      logger.warn(
        `LLM 连接预热失败（不影响正常服务）: ${error instanceof Error ? error.message : String(error)}`
      )
      return false
    }
  }

  /**
   * 获取当前 LLM 状态信息
   *
   * 返回当前 LLM 配置的概要信息，用于 REST API 查询。
   * 注意：不返回完整 API Key，由路由层做脱敏处理。
   */
  getLLMStatus(): {
    provider: string
    model: string
    baseURL: string
    apiKey: string | undefined
    isRealLLM: boolean
  } {
    const llmClient = this.config.llmClient
    const isRealLLM = !!llmClient

    // 优先使用动态配置的信息
    if (this._llmConfigInfo.provider) {
      return {
        provider: this._llmConfigInfo.provider,
        model: this._llmConfigInfo.model ?? this.config.model ?? 'unknown',
        baseURL: this._llmConfigInfo.baseURL ?? '',
        apiKey: this._llmConfigInfo.apiKey,
        isRealLLM,
      }
    }

    // 未通过 API 动态配置时，从现有配置推断
    const model = this.config.model ?? 'unknown'
    let provider = 'unknown'
    if (isRealLLM) {
      const clientClassName = llmClient!.constructor.name
      if (clientClassName === 'OpenAIClient') {
        provider = 'openai'
      } else if (clientClassName === 'AnthropicClient') {
        provider = 'anthropic'
      }
    }

    return {
      provider,
      model,
      baseURL: '',
      apiKey: undefined,
      isRealLLM,
    }
  }

  /**
   * 获取当前 LLM 客户端实例
   *
   * 供 REST API 测试端点使用。
   */
  getLLMClient(): LLMClient | undefined {
    return this.config.llmClient
  }

  /**
   * 更新拦截点绑定
   *
   * 由 agents 路由调用，将前端画布配置更新到 AgentLoopService。
   * 后续创建的 AgentLoop 将使用最新绑定。
   */
  updateInterceptionPointBindings(bindings: Record<string, string[]>): void {
    this._interceptionPointBindings = { ...bindings }
    logger.info('拦截点绑定已更新:', {
      pointCount: Object.keys(bindings).length,
      totalSkills: Object.values(bindings).reduce((sum, skills) => sum + skills.length, 0),
    })
  }

  /**
   * 应用管道配置
   *
   * 由 pipeline 路由调用，将画布配置更新到 AgentLoopService。
   * 后续创建的 AgentLoop 将使用最新配置。
   */
  applyPipelineConfig(config: {
    enableNewPipeline?: boolean
    pipelineOrder?: string[]
    skillConfigs?: Record<string, Record<string, unknown>>
    disabledSkills?: string[]
  }): void {
    this._pipelineConfig = { ...config }
    logger.info('管道配置已更新:', {
      enableNewPipeline: config.enableNewPipeline,
      pipelineOrderLength: config.pipelineOrder?.length,
      skillConfigKeys: config.skillConfigs ? Object.keys(config.skillConfigs) : [],
      disabledSkills: config.disabledSkills,
    })
  }

  /**
   * 获取当前管道配置
   */
  getPipelineConfig(): typeof this._pipelineConfig {
    return this._pipelineConfig
  }

  /**
   * 更新 Skill 注册表
   *
   * 由 server/index.ts 在 bootstrap() 完成后调用，
   * 将包含用户技能的完整 SkillRegistryImpl 注入到服务中。
   * 后续创建的 AgentLoop 将使用此注册表，而非 SkillLoader 的硬编码列表。
   */
  updateSkillRegistry(skillRegistry: SkillRegistry): void {
    this.config.skillRegistry = skillRegistry
    logger.info('Skill 注册表已更新（含用户技能）')
  }

  /**
   * 运行 Agent Loop，通过 WebSocket 推送流式事件
   *
   * 使用真实引擎（AgentLoop.run()），当 LLM 客户端未配置时
   * 返回明确的错误提示。
   *
   * @param content - 用户消息内容
   * @param ws - WebSocket 连接
   * @param sessionId - 会话 ID
   * @param permissionMode - 权限模式（可选，用户选择的权限级别）
   */
  async run(content: string, ws: WebSocket, sessionId?: string, permissionMode?: 'strict' | 'default' | 'auto' | 'bypassPermissions', roleId?: string): Promise<void> {
    const sid = sessionId ?? `session-${Date.now()}`

    // 检查 LLM 客户端是否可用
    if (!this.config.llmClient) {
      // 推送错误状态
      this.send(ws, {
        type: ChatEvents.SKILL_STATUS,
        data: {
          skillId: 'agent-loop',
          status: 'error',
          description: 'LLM 未配置，请先在设置中配置模型 API Key 和端点',
        } satisfies SkillStatusData,
      })
      // 推送完成事件
      this.send(ws, {
        type: ChatEvents.DONE,
        data: {
          sessionId: sid,
          fullContent: '',
          iterations: 0,
          completed: false,
        } satisfies ChatDoneData,
      })
      return
    }

    await this.runWithRealEngine(content, ws, sid, permissionMode, roleId)
  }

  /**
   * 使用真实引擎运行 Agent Loop
   *
   * 创建真实的 AgentLoop 实例，调用 run() 方法，
   * 通过 onToken 回调实现真正的流式 token 推送。
   * 当流式推送失败时，降级到完整结果推送作为兜底。
   */
  private async runWithRealEngine(content: string, ws: WebSocket, sid: string, permissionMode?: 'strict' | 'default' | 'auto' | 'bypassPermissions', roleId?: string): Promise<void> {
    // P0 修复：并发 LLM 请求限制 — 超出限制时排队等待
    // 根因：多个 WebSocket 连接同时触发 LLM 调用时，每个都创建独立的 AgentLoop 实例
    // （含 SkillLoader、LLMCaller、ExecutionLogger 等重量级对象），快速消耗内存和 API 配额
    if (this._concurrentLlmRequests >= MAX_CONCURRENT_LLM_REQUESTS) {
      logger.warn(
        `并发 LLM 请求数已达上限 (${MAX_CONCURRENT_LLM_REQUESTS})，` +
        `会话 ${sid} 排队等待（队列长度: ${this._llmRequestQueue.length}）`
      )
      // 推送排队状态给前端
      this.send(ws, {
        type: ChatEvents.SKILL_STATUS,
        data: {
          skillId: 'agent-loop',
          status: 'running',
          description: `请求排队中（前面有 ${this._llmRequestQueue.length} 个请求）`,
        } satisfies SkillStatusData,
      })
      // 等待信号量释放
      await new Promise<void>((resolve) => {
        this._llmRequestQueue.push({ resolve, sessionId: sid })
      })
    }

    this._concurrentLlmRequests++
    logger.info(`并发 LLM 请求数: ${this._concurrentLlmRequests}/${MAX_CONCURRENT_LLM_REQUESTS}`)

    // 流式推送状态追踪
    let streamingSucceeded = false
    let streamingFailed = false  // 是否曾经推送失败（熔断标记）
    let streamedContent = ''

    // 构建 AgentLoop 配置，注入服务器端共享依赖
    logger.info(`管道模式 enableNewPipeline = ${this._pipelineConfig.enableNewPipeline} (undefined=V3默认, false=V1经典, true=V3完整)`)
    const loopConfig: AgentLoopConfig = {
      modelConfig: {
        model: this.config.model ?? 'unknown',
        maxTokens: LLM_DEFAULTS.GENERAL.maxTokens,
      },
      maxIterations: this.config.maxIterations ?? AGENT_LOOP_THRESHOLDS.MAX_ITERATIONS,
      workingDirectory: this.config.workingDirectory ?? process.cwd(),
      skillsDir: this.config.skillsDir,
      confirmManager: this.config.confirmManager,
      provider: this._llmConfigInfo.provider,
      apiKey: this._llmConfigInfo.apiKey,
      baseURL: this._llmConfigInfo.baseURL,
      // 管道模式：从 pipeline 路由同步的配置，决定走 V1（经典）还是 V3（完整）管道
      enableNewPipeline: this._pipelineConfig.enableNewPipeline,

      // 拦截点绑定：从 agents 路由同步的前端画布配置
      interceptionPointBindings: this._interceptionPointBindings,

      // 注入服务器端共享依赖，避免每个 AgentLoop 创建独立实例
      injectedSkillLoader: this.config.skillRegistry,
      injectedToolRegistry: this.config.toolRegistry,
      injectedConfirmManager: this.config.confirmManager,
      injectedMCPClientManager: this.config.mcpClientManager,
      // 注入安全参数：使用用户选择的权限模式，未提供时默认 'strict'
      // P0 修复：默认权限模式从 'default' 改为 'strict'，生产环境未配置时权限偏严格
      // 用户可通过前端设置或 config.json skills.defaultPermissionMode 显式设为 'default'
      securityParams: {
        mode: permissionMode || this.config.defaultPermissionMode || 'strict',
      },
      // Cache-First: 从用户设置读取缓存模式，未配置时回退到 'balanced'
      cacheMode: this.config.userSettingsService?.getSettings().cache.mode ?? 'balanced',
      // 熔断器配置
      circuitBreaker: getConfig().circuitBreaker,
      // 真正的流式输出：LLM 返回 token 时通过 onToken 回调实时推送
      onToken: (token: string) => {
        // 熔断：一旦推送失败过，后续不再尝试推送
        if (streamingFailed) return
        try {
          streamingSucceeded = true
          streamedContent += token
          this.send(ws, {
            type: ChatEvents.STREAM,
            data: {
              token,
              sessionId: sid,
            } satisfies ChatStreamData,
          })
        } catch (sendError) {
          // WebSocket 推送失败，标记流式失败，后续走兜底逻辑
          logger.warn('流式 token 推送失败，将降级到完整结果推送:', sendError instanceof Error ? sendError.message : String(sendError))
          streamingSucceeded = false
          streamingFailed = true
        }
      },
      // 管道步骤状态回调：每个 Skill 执行前后推送 chat:skill_status 事件
      onSkillStatus: (skillId: string, status: 'running' | 'success' | 'error', description: string) => {
        try {
          this.send(ws, {
            type: ChatEvents.SKILL_STATUS,
            data: {
              skillId,
              status,
              description,
            } satisfies SkillStatusData,
          })
        } catch (sendError) {
          logger.warn('Skill 状态推送失败:', sendError instanceof Error ? sendError.message : String(sendError))
        }
      },
      // P0 修复：工具调用回调 — 推送 chat:tool_call 事件到前端
      onToolCall: (toolCallId: string, toolName: string, toolArgs: string, result?: string) => {
        try {
          this.send(ws, {
            type: ChatEvents.TOOL_CALL,
            data: {
              id: toolCallId,
              name: toolName,
              arguments: toolArgs,
              result,
            } satisfies ToolCallData,
          })
        } catch (sendError) {
          logger.warn('工具调用事件推送失败:', sendError instanceof Error ? sendError.message : String(sendError))
        }
      },
      // 推模式：AgentLoop cleanup 时推送执行事件到 EvolutionService
      onLogsAvailable: this.config.onLogsAvailable,
      // 注入用户设置服务，用于检查开关状态
      userSettingsService: this.config.userSettingsService,
      // 角色相关：roleId 和 roleRegistry 注入，用于 system-prompt Skill 注入角色 prompt
      roleId,
      injectedRoleRegistry: this._roleRegistry ?? undefined,
    }

    // 创建 AgentLoop 实例
    const loop = new AgentLoop(loopConfig, this.config.llmClient ?? undefined)
    // 注入 Pipeline 配置中的禁用 Skill 列表
    if (this._pipelineConfig.disabledSkills && this._pipelineConfig.disabledSkills.length > 0) {
      loop.updateDisabledSkills(this._pipelineConfig.disabledSkills)
    }
    // 注入 WebSocket 广播回调，推送 Agent Loop 步骤事件到前端画布
    if (this.config.wsBroadcastFn) {
      loop.setWsBroadcast(this.config.wsBroadcastFn)
    }
    // 注入执行路由器，使 Command 类型 Hook 的命令执行支持沙箱分流
    if (this._executionRouter) {
      loop.setExecutionRouter(this._executionRouter)
    }
    this.activeLoops.set(sid, loop)

    try {

      // 获取该会话的历史消息
      const history = this.sessionHistories.get(sid) ?? []
      logger.info(`会话 ${sid}: 历史消息数=${history.length}, 当前用户消息="${content.slice(0, 50)}..."`)

      // 构建新的用户消息
      const newUserMessage: Message = {
        role: 'user',
        content: [{ type: 'text', text: content }],
        timestamp: Date.now(),
      }

      // 合并历史 + 新消息
      const initialMessages: Message[] = [...history, newUserMessage]

      // 调用真实的 AgentLoop.run()
      const result: AgentLoopResult = await loop.run(initialMessages)

      // 更新会话历史：保存完整的对话结果（带 LRU 淘汰）
      this.setSessionHistory(sid, result.messages)
      logger.info(`会话 ${sid}: 运行完成，保存消息数=${result.messages.length}`)

      // 从结果中提取最终回复（仅提取本轮新增的 assistant 消息，排除历史消息）
      // P1-F 修复：收集所有新增 assistant 消息的文本内容，用分隔符连接
      // 多轮迭代场景中，中间轮次的文本内容不应丢失
      let fullContent = ''
      const historyMsgCount = history.length
      const newMessages = result.messages.slice(historyMsgCount)
      // 收集所有新增 assistant 消息的文本内容
      const assistantTexts: string[] = []
      for (const msg of newMessages) {
        if (msg.role === 'assistant') {
          for (const block of msg.content) {
            if (block.type === 'text') {
              assistantTexts.push(block.text)
            }
          }
        }
      }
      fullContent = assistantTexts.join('\n\n')

      // 兜底逻辑：如果流式推送未成功（例如 LLM 未使用流式模式），
      // 将完整内容拆分为 token 推送
      if (!streamingSucceeded && fullContent) {
        const tokenSize = 3
        for (let i = 0; i < fullContent.length; i += tokenSize) {
          const token = fullContent.slice(i, i + tokenSize)
          this.send(ws, {
            type: ChatEvents.STREAM,
            data: {
              token,
              sessionId: sid,
            } satisfies ChatStreamData,
          })
        }
      }

      // 推送完成事件（添加 streamed 标记，前端据此判断是否使用 fullContent 覆盖）
      this.send(ws, {
        type: ChatEvents.DONE,
        data: {
          sessionId: sid,
          fullContent,
          iterations: result.iterations,
          completed: result.completed,
          streamed: streamingSucceeded,
        } satisfies ChatDoneData,
      })
    } catch (error) {
      // 推送错误状态
      logger.warn('操作失败', { error: error instanceof Error ? error.message : String(error) })
      this.send(ws, {
        type: ChatEvents.SKILL_STATUS,
        data: {
          skillId: 'agent-loop',
          status: 'error',
          description: error instanceof Error ? error.message : String(error),
        } satisfies SkillStatusData,
      })

      // 推送完成事件（即使出错也要发送，让前端知道已结束）
      this.send(ws, {
        type: ChatEvents.DONE,
        data: {
          sessionId: sid,
          fullContent: '',
          iterations: 0,
          completed: false,
        } satisfies ChatDoneData,
      })
    } finally {
      this.activeLoops.delete(sid)
      // P0 修复：释放并发 LLM 请求信号量
      this._concurrentLlmRequests--
      logger.info(`并发 LLM 请求数: ${this._concurrentLlmRequests}/${MAX_CONCURRENT_LLM_REQUESTS}`)
      // 唤醒等待队列中的下一个请求
      if (this._llmRequestQueue.length > 0) {
        const next = this._llmRequestQueue.shift()!
        next.resolve()
        logger.info(`唤醒排队请求 (sessionId=${next.sessionId}, 剩余队列: ${this._llmRequestQueue.length})`)
      }
    }
  }

  /**

   * 停止指定会话的 Agent Loop
   */
  stop(sessionId: string): void {
    const loop = this.activeLoops.get(sessionId)
    if (loop) {
      loop.stop()
      this.activeLoops.delete(sessionId)
    }
    // P0 修复：如果该会话正在排队等待，从队列中移除
    // 防止已停止的会话被唤醒后继续执行
    const queueIndex = this._llmRequestQueue.findIndex(item => item.sessionId === sessionId)
    if (queueIndex !== -1) {
      this._llmRequestQueue.splice(queueIndex, 1)
      logger.info(`从等待队列中移除已停止的会话 (sessionId=${sessionId})`)
    }
    // 清理会话历史
    this.deleteSessionHistory(sessionId)
  }

  /**
   * 清除指定会话的对话历史
   *
   * 供前端调用，在用户主动清除会话上下文时使用。
   */
  clearSessionHistory(sessionId: string): void {
    this.deleteSessionHistory(sessionId)
  }

  /**

   * 设置会话历史（带 LRU 淘汰）
   *
   * 当 sessionHistories 条目数超过 MAX_SESSION_HISTORIES 时，
   * 删除最旧的条目以防止内存持续增长。
   *
   * @param sessionId - 会话 ID
   * @param messages - 消息列表
   */
  private setSessionHistory(sessionId: string, messages: Message[]): void {
    // 如果是新 key，先加入顺序追踪
    if (!this.sessionHistories.has(sessionId)) {
      this.sessionHistoryOrder.push(sessionId)
    }

    this.sessionHistories.set(sessionId, messages)

    // LRU 淘汰：超过最大条目数时删除最旧的条目
    while (this.sessionHistories.size > MAX_SESSION_HISTORIES && this.sessionHistoryOrder.length > 0) {
      const oldestKey = this.sessionHistoryOrder.shift()!
      // 不淘汰活跃的 AgentLoop 会话
      if (this.activeLoops.has(oldestKey)) {
        this.sessionHistoryOrder.push(oldestKey)
        continue
      }
      this.sessionHistories.delete(oldestKey)
      logger.info(`LRU 淘汰会话历史: ${oldestKey}, 当前条目数: ${this.sessionHistories.size}`)
    }
  }

  /**
   * 删除会话历史
   *
   * @param sessionId - 会话 ID
   */
  private deleteSessionHistory(sessionId: string): void {
    this.sessionHistories.delete(sessionId)
    // 从顺序追踪中移除
    const idx = this.sessionHistoryOrder.indexOf(sessionId)
    if (idx !== -1) {
      this.sessionHistoryOrder.splice(idx, 1)
    }
    // 清理对应的 FeedbackCollector
    this.feedbackCollectors.delete(sessionId)
  }

  /**
   * 获取指定会话的消息列表
   *
   * 供 WebSocket chat:compact 事件使用，获取当前会话的完整消息列表
   * 以便执行上下文压缩。
   *
   * @param sessionId - 会话 ID
   * @returns 消息列表（可能为空数组）
   */
  getSessionMessages(sessionId: string): Message[] {
    return this.sessionHistories.get(sessionId) ?? []
  }

  /**
   * 更新指定会话的消息列表
   *
   * 供 WebSocket chat:compact 事件使用，压缩完成后更新会话消息。
   * 内部调用 setSessionHistory 以保持 LRU 淘汰逻辑。
   *
   * @param sessionId - 会话 ID
   * @param messages - 压缩后的消息列表
   */
  updateSessionMessages(sessionId: string, messages: Message[]): void {
    this.setSessionHistory(sessionId, messages)
    logger.info(`会话 ${sessionId}: 消息列表已更新（可能由压缩操作触发），消息数=${messages.length}`)
  }

  /**
   * 获取指定会话的反馈收集器
   *
   * 每个会话有独立的 FeedbackCollector 实例，
   * 用于收集用户赞/踩反馈信号，供进化引擎使用。
   *
   * @param sessionId - 会话 ID
   * @returns FeedbackCollector 实例
   */
  getFeedbackCollector(sessionId: string): FeedbackCollector {
    let collector = this.feedbackCollectors.get(sessionId)
    if (!collector) {
      collector = new FeedbackCollector()
      this.feedbackCollectors.set(sessionId, collector)
    }
    return collector
  }

  /**
   * 收集所有活跃会话的执行事件（用于进化反馈）
   *
   * 遍历所有活跃的 AgentLoop，汇总它们的 ExecutionLogger 事件。
   * 如果没有任何活跃会话，返回空数组。
   *
   * @returns 所有活跃会话的执行事件列表
   */
  collectExecutionEvents(): ExecutionEvent[] {
    const allEvents: ExecutionEvent[] = []
    for (const loop of this.activeLoops.values()) {
      const events = loop.getExecutionEvents()
      allEvents.push(...events)
    }
    if (allEvents.length > 0) {
      logger.info(`从 ${this.activeLoops.size} 个活跃会话收集到 ${allEvents.length} 条执行事件`)
    }
    return allEvents
  }

  /**
   * 发送 WebSocket 消息
   */
  private send(ws: WebSocket, message: WsMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify(message))
      } catch (err) {
        // 客户端断开连接时 ws.send() 可能抛出 ECONNABORTED，静默处理
        logger.debug(`发送失败（客户端可能已断开）: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }

  // ─── P3-11 修复：roleRegistry 注入 ──────────────────────────────

  /** Agent 角色注册表（延迟注入，由 server/index.ts 在初始化后设置） */
  private _roleRegistry: AgentRoleRegistryImpl | null = null

  /** 执行路由器（延迟注入，由 server/index.ts 在沙箱子系统初始化后设置） */
  private _executionRouter: import('../../sandbox/execution-router.js').ExecutionRouter | null = null

  /**
   * P3-11 修复：更新 Agent 角色注册表
   *
   * roleRegistry 在 WsServer 创建之后才初始化，
   * 需要延迟注入到 AgentLoopService。
   *
   * @param registry - Agent 角色注册表实例
   */
  updateRoleRegistry(registry: AgentRoleRegistryImpl): void {
    this._roleRegistry = registry
    logger.info('P3-11: roleRegistry 已注入到 AgentLoopService')
  }

  /**
   * P3-11 修复：获取 Agent 角色注册表
   *
   * @returns Agent 角色注册表实例，未注入时返回 null
   */
  getRoleRegistry(): AgentRoleRegistryImpl | null {
    return this._roleRegistry
  }

  /**
   * 设置执行路由器
   *
   * 将 ExecutionRouter 注入到所有活跃的 AgentLoop 实例，
   * 使 Command 类型 Hook 的命令执行支持沙箱分流。
   * 后续创建的 AgentLoop 也会自动注入。
   *
   * @param router - 执行路由器实例，传入 null 关闭沙箱分流
   */
  setExecutionRouter(router: import('../../sandbox/execution-router.js').ExecutionRouter | null): void {
    this._executionRouter = router
    // 注入到所有活跃的 AgentLoop 实例
    for (const loop of this.activeLoops.values()) {
      loop.setExecutionRouter(router)
    }
    if (router) {
      logger.info('ExecutionRouter 已注入到 AgentLoopService，所有活跃 AgentLoop 已更新')
    } else {
      logger.info('ExecutionRouter 已从 AgentLoopService 移除')
    }
  }

  /**
   * 获取执行路由器
   *
   * @returns ExecutionRouter 实例，未注入时返回 null
   */
  getExecutionRouter(): import('../../sandbox/execution-router.js').ExecutionRouter | null {
    return this._executionRouter
  }

}