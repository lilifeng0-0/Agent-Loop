/**
 * Session Resume — 从 checkpoint 加载恢复对话上下文
 *
 * 在新 session 中从 checkpoint/compaction 恢复对话上下文，
 * 注入 rebuild boundary 合成消息，让 LLM 无缝继续之前的对话。
 *
 * 恢复流程：
 * 1. 从 SQLite 加载 session 的历史消息
 * 2. 检查是否有 compaction 摘要（metadata 中标记）
 * 3. 如果有摘要：用摘要替换头部消息，保留尾部
 * 4. 如果没有摘要：保留最近 N 轮，其余用 LLM 生成摘要
 * 5. 注入 rebuild boundary 合成消息
 *
 * 参考 MiMo Code opencode 的 compaction.ts rebuild 逻辑。
 *
 * @module engine/session-resume
 */

import * as path from 'node:path'
import type { Message, MessageContent } from '../types/message.js'
import type { SqliteStore } from '../storage/sqlite-store.js'
import type { MessageRow, PartRow } from '../storage/schema.js'
import type { ContextCompactor } from './context-compactor.js'
import { TokenCounter } from './token-counter.js'
import { groupByTurns } from './utils/message-utils.js'
import { createLogger } from '../utils/logger.js'
import { SESSION_RESUME_THRESHOLDS } from '../config/thresholds.js'

const logger = createLogger('SessionResume')

// ═══════════════════════════════════════════════════════════════
// 类型
// ═══════════════════════════════════════════════════════════════

/**
 * Actor 快照 — 记录恢复时活跃的 Actor 信息
 */
export interface ActorSnapshot {
  /** Actor 标识 */
  id: string
  /** Actor 类型 */
  type: 'main' | 'fork' | 'background'
  /** Actor 当前状态 */
  status: 'idle' | 'running' | 'completed' | 'error'
  /** 关联的 Session ID */
  sessionId?: string
}

/**
 * Rebuild boundary 配置
 */
export interface RebuildConfig {
  /** 保留的最近 N 轮对话（默认 10） */
  tailTurns: number
  /** rebuild 提示词模板 */
  rebuildPromptTemplate: string
  /** token 预算上限（默认 100K） */
  maxTokenBudget: number
  /** P2-18: 最大加载消息数（默认 100），超过时只加载最近的消息 */
  maxMessages: number
}

/**
 * Rebuild 结果
 */
export interface RebuildResult {
  /** 重建后的消息列表 */
  messages: Message[]
  /** 重建摘要 */
  summary: string
  /** 保留的原始消息数 */
  preservedCount: number
  /** 是否成功 */
  success: boolean
  /** 错误信息 */
  error?: string
  /** P1 修复：SessionResume 恢复后状态不一致 — 恢复后的 AgentLoop 状态重置建议 */
  resumeState?: AgentLoopResumeState
}

/**
 * 边界计算结果
 */
export interface BoundaryResult {
  /** 头部结束位置（将被摘要替换） */
  headEnd: number
  /** 尾部开始位置（将保留） */
  tailStart: number
}

// ═══════════════════════════════════════════════════════════════
// 常量
// ═══════════════════════════════════════════════════════════════

/** 默认保留的最近对话轮数 */
const DEFAULT_TAIL_TURNS = SESSION_RESUME_THRESHOLDS.DEFAULT_TAIL_TURNS

/** 默认 token 预算上限 */
const DEFAULT_MAX_TOKEN_BUDGET = SESSION_RESUME_THRESHOLDS.DEFAULT_MAX_TOKEN_BUDGET

/** P2-18: 默认最大加载消息数（会话恢复时只加载最近的消息） */
const DEFAULT_MAX_MESSAGES = SESSION_RESUME_THRESHOLDS.DEFAULT_MAX_MESSAGES

/** 默认 rebuild 提示词模板 */
const DEFAULT_REBUILD_PROMPT_TEMPLATE = `以下是之前对话的摘要，请基于此继续对话。

## 对话摘要
{summary}

## 活跃 Actor
{actors}

---
请继续之前的任务，保持上下文一致性。`

/** compaction 标记 — 存储在 Part 的 metadata 中 */
const COMPACTION_METADATA_KEY = 'compaction'

/** rebuild boundary 消息的角色 */
const REBUILD_BOUNDARY_ROLE = 'system' as const

/** rebuild boundary 消息前缀 */
const REBUILD_BOUNDARY_PREFIX = '[会话恢复] '

// ═══════════════════════════════════════════════════════════════
// 辅助函数
// ═══════════════════════════════════════════════════════════════

// P2-24: groupByTurns 已提取到 ./utils/message-utils.ts

/**
 * 从 SqliteStore 的 MessageRow + PartRow 还原为 Message 对象
 *
 * P1-12: 对所有 JSON.parse 调用添加 try-catch，
 * 解析失败时记录警告日志，使用降级值，
 * 不让单个 Part 的解析失败导致整个会话恢复崩溃。
 */
function reconstructMessage(messageRow: MessageRow, parts: PartRow[]): Message {
  const content: MessageContent[] = []

  for (const part of parts) {
    switch (part.type) {
      case 'text':
        if (part.text !== undefined) {
          content.push({ type: 'text', text: part.text })
        }
        break
      case 'tool':
        if (part.toolName !== undefined && part.toolCallId !== undefined && part.toolInput !== undefined) {
          // P1-12: JSON.parse 保护 — 解析失败时使用降级值
          let parsedInput: Record<string, unknown>
          try {
            parsedInput = JSON.parse(part.toolInput)
          } catch (parseError) {
            logger.warn(
              `Part toolInput JSON.parse 失败 (partId=${part.id}, toolName=${part.toolName}): ${parseError instanceof Error ? parseError.message : String(parseError)} — 使用原始字符串作为降级值`,
            )
            // 降级：将原始字符串包装为对象，保留数据不丢失
            parsedInput = { _rawInput: part.toolInput }
          }

          content.push({
            type: 'tool_use',
            id: part.toolCallId,
            name: part.toolName,
            input: parsedInput,
          })
        }
        if (part.toolOutput !== undefined && part.toolCallId !== undefined) {
          content.push({
            type: 'tool_result',
            toolUseId: part.toolCallId,
            content: part.toolOutput,
          })
        }
        break
      case 'reasoning':
        if (part.text !== undefined) {
          content.push({ type: 'thinking', text: part.text })
        }
        break
      // file 和 agent 类型暂不处理，跳过
    }
  }

  return {
    role: messageRow.role === 'user' ? 'user' : 'assistant',
    content,
    timestamp: messageRow.created,
  }
}

/**
 * 检查 Part 的 metadata 是否包含 compaction 标记
 */
function isCompactionPart(part: PartRow): boolean {
  if (!part.metadata) return false
  try {
    const meta = JSON.parse(part.metadata)
    return meta?.[COMPACTION_METADATA_KEY] === true
  } catch (error) {
    logger.error('isCompactionPart JSON.parse failed:', error)
    return false
  }
}

/**
 * 从 Part 的 metadata 中提取 compaction 摘要
 */
function extractCompactionSummary(part: PartRow): string | undefined {
  if (!part.metadata) return undefined
  try {
    const meta = JSON.parse(part.metadata)
    return meta?.summary as string | undefined
  } catch (error) {
    logger.error('extractCompactionSummary JSON.parse failed:', error)
    return undefined
  }
}

// ═══════════════════════════════════════════════════════════════
// SessionResume
// ═══════════════════════════════════════════════════════════════

/**
 * AgentLoop 恢复状态 — 恢复后需要重置的关键状态
 *
 * P1 修复：SessionResume 恢复后状态不一致 — 确保恢复后 isRunning、currentTool 等状态正确重置
 */
export interface AgentLoopResumeState {
  /** AgentLoop 是否正在运行（恢复后应为 false） */
  isRunning: boolean
  /** 当前正在执行的工具名（恢复后应为空） */
  currentTool: string | null
  /** 当前迭代次数（恢复后应为 0） */
  iterations: number
  /** 连续空响应计数（恢复后应为 0） */
  consecutiveEmptyResponses: number
  /** 连续工具执行失败计数（恢复后应为 0） */
  consecutiveToolFailures: number
}

/**
 * 创建默认的恢复状态（所有状态重置为初始值）
 *
 * P1 修复：SessionResume 恢复后状态不一致 — 提供默认重置状态
 *
 * @returns 重置后的 AgentLoop 状态
 */
export function createDefaultResumeState(): AgentLoopResumeState {
  return {
    isRunning: false,
    currentTool: null,
    iterations: 0,
    consecutiveEmptyResponses: 0,
    consecutiveToolFailures: 0,
  }
}

/**
 * Session Resume — 从 checkpoint 恢复对话上下文
 *
 * 核心职责：
 * 1. 从 SQLite 加载 session 的历史消息
 * 2. 检查是否有 compaction 摘要
 * 3. 如果有：用摘要替换头部消息，保留尾部
 * 4. 如果没有：保留最近 N 轮，其余用 Compactor 生成摘要
 * 5. 注入 rebuild boundary 合成消息
 *
 * 错误处理：恢复失败时返回空消息列表 + 错误信息，
 * 不会因恢复失败而阻塞新 session 的启动。
 */
export class SessionResume {
  private store: SqliteStore
  private compactor: ContextCompactor | null
  private config: RebuildConfig

  /**
   * @param store - SQLite 存储实例
   * @param compactor - 上下文压缩器（可选，无则回退到 hard-prune）
   * @param config - Rebuild 配置（可选，使用默认值）
   */
  constructor(
    store: SqliteStore,
    compactor: ContextCompactor | null = null,
    config?: Partial<RebuildConfig>,
  ) {
    this.store = store
    this.compactor = compactor
    this.config = {
      tailTurns: config?.tailTurns ?? DEFAULT_TAIL_TURNS,
      rebuildPromptTemplate: config?.rebuildPromptTemplate ?? DEFAULT_REBUILD_PROMPT_TEMPLATE,
      maxTokenBudget: config?.maxTokenBudget ?? DEFAULT_MAX_TOKEN_BUDGET,
      maxMessages: config?.maxMessages ?? DEFAULT_MAX_MESSAGES,
    }
  }

  /**
   * 从 checkpoint 恢复 session
   *
   * 流程：
   * 1. 从 SQLite 加载 session 的消息和 parts
   * 2. 还原为 Message 对象列表
   * 3. 检查是否有 compaction 摘要
   * 4. 根据摘要或保留策略重建消息列表
   * 5. 注入 rebuild boundary 合成消息
   *
   * @param sessionId - 要恢复的 Session ID
   * @returns Rebuild 结果
   */
  async resumeFromCheckpoint(sessionId: string): Promise<RebuildResult> {
    try {
      // 1. 验证 session 存在
      const session = this.store.getSession(sessionId)
      if (!session) {
        return {
          messages: [],
          summary: '',
          preservedCount: 0,
          success: false,
          error: `Session 不存在 (id=${sessionId})`,
        }
      }

      // 2. 加载消息和 parts
      // P2-18: 使用分页加载，避免长会话返回大量数据
      const totalResult = this.store.listMessages(sessionId, { limit: 0, offset: 0 })
      const totalMessages = totalResult.total

      let messageRows: MessageRow[]
      if (totalMessages > this.config.maxMessages) {
        // 消息过多，只加载最近的消息
        const offset = totalMessages - this.config.maxMessages
        const pagedResult = this.store.listMessages(sessionId, {
          limit: this.config.maxMessages,
          offset,
        })
        messageRows = pagedResult.messages
      } else {
        const pagedResult = this.store.listMessages(sessionId, {
          limit: this.config.maxMessages,
          offset: 0,
        })
        messageRows = pagedResult.messages
      }

      if (messageRows.length === 0) {
        return {
          messages: [],
          summary: '',
          preservedCount: 0,
          success: true,
          // P1 修复：SessionResume 恢复后状态不一致 — 返回重置状态
          resumeState: createDefaultResumeState(),
        }
      }

      // P2-17: 使用批量查询替代逐条查询，解决 N+1 性能问题
      const messageIds = messageRows.map(m => m.id)
      const partsByMessage = this.store.getPartsForMessages(messageIds)

      // 3. 还原为 Message 对象
      const messages: Message[] = []
      let existingSummary: string | undefined

      for (const msgRow of messageRows) {
        const parts = partsByMessage.get(msgRow.id) ?? []

        // 检查是否有 compaction 标记的 Part
        const compactionPart = parts.find(p => isCompactionPart(p))
        if (compactionPart) {
          existingSummary = extractCompactionSummary(compactionPart)
          // 跳过 compaction 标记的消息本身，摘要将在 rebuild boundary 中注入
          continue
        }

        // 跳过空内容的消息
        const reconstructed = reconstructMessage(msgRow, parts)
        if (reconstructed.content.length > 0) {
          messages.push(reconstructed)
        }
      }

      // 4. 如果已有 compaction 摘要，直接使用
      if (existingSummary) {
        return this.resumeFromCompaction(sessionId, existingSummary, messages)
      }

      // 5. 没有摘要，计算边界并生成摘要
      const boundary = this.computeBoundary(messages, this.config.maxTokenBudget)

      // 如果所有消息都在预算内，无需压缩
      if (boundary.headEnd === 0) {
        const boundaryMessage = this.buildRebuildBoundary(
          '（新会话，无需恢复摘要）',
        )
        return {
          messages: [boundaryMessage, ...messages],
          summary: '',
          preservedCount: messages.length,
          success: true,
          // P1 修复：SessionResume 恢复后状态不一致 — 返回重置状态
          resumeState: createDefaultResumeState(),
        }
      }

      // 分割头部和尾部
      const headMessages = messages.slice(0, boundary.headEnd)
      const tailMessages = messages.slice(boundary.tailStart)

      // 尝试用 Compactor 生成摘要
      let summary: string
      if (this.compactor) {
        try {
          const compactionResult = await this.compactor.compact(headMessages)
          summary = compactionResult.summary
        } catch (error) {
          // Compactor 失败，回退到 hard-prune
          logger.warn(
            'Compactor 摘要生成失败，回退到 hard-prune:',
            error instanceof Error ? error.message : String(error),
          )
          summary = '[恢复失败，历史消息已丢弃]'
        }
      } else {
        // 无 Compactor，使用简单文本拼接作为摘要
        summary = this.buildFallbackSummary(headMessages)
      }

      // 6. 注入 rebuild boundary
      const boundaryMessage = this.buildRebuildBoundary(summary)
      const rebuiltMessages = [boundaryMessage, ...tailMessages]

      return {
        messages: rebuiltMessages,
        summary,
        preservedCount: tailMessages.length,
        success: true,
        // P1 修复：SessionResume 恢复后状态不一致 — 返回重置状态
        resumeState: createDefaultResumeState(),
      }
    } catch (error) {
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      return {
        messages: [],
        summary: '',
        preservedCount: 0,
        success: false,
        error: `Session 恢复失败: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  }

  /**
   * 从 compaction 摘要恢复
   *
   * 当已有 compaction 摘要时，直接用摘要替换头部消息，
   * 保留尾部消息，注入 rebuild boundary。
   *
   * @param sessionId - Session ID（用于日志）
   * @param summary - 已有的 compaction 摘要
   * @param recentMessages - 最近的尾部消息
   * @returns Rebuild 结果
   */
  resumeFromCompaction(
    sessionId: string,
    summary: string,
    recentMessages: Message[],
  ): RebuildResult {
    try {
      // 注入 rebuild boundary
      const boundaryMessage = this.buildRebuildBoundary(summary)
      const rebuiltMessages = [boundaryMessage, ...recentMessages]

      return {
        messages: rebuiltMessages,
        summary,
        preservedCount: recentMessages.length,
        success: true,
        // P1 修复：SessionResume 恢复后状态不一致 — 返回重置状态
        resumeState: createDefaultResumeState(),
      }
    } catch (error) {
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      return {
        messages: [],
        summary: '',
        preservedCount: 0,
        success: false,
        error: `从 Compaction 恢复失败 (session=${sessionId}): ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  }

  /**
   * 构建 rebuild boundary 合成消息
   *
   * 生成一条 system 消息，包含：
   * - 对话摘要
   * - 活跃 Actor 列表
   * - "以下是之前对话的摘要，请基于此继续" 提示
   *
   * @param summary - 对话摘要
   * @param activeActors - 活跃 Actor 列表（可选）
   * @returns rebuild boundary 合成消息
   */
  buildRebuildBoundary(summary: string, activeActors?: ActorSnapshot[]): Message {
    // 格式化 Actor 列表
    const actorsText = activeActors && activeActors.length > 0
      ? activeActors
          .map(actor => `- ${actor.id} (${actor.type}, ${actor.status})${actor.sessionId ? ` → ${actor.sessionId}` : ''}`)
          .join('\n')
      : '无活跃 Actor'

    // 替换模板变量
    const text = this.config.rebuildPromptTemplate
      .replace('{summary}', summary)
      .replace('{actors}', actorsText)

    return {
      role: REBUILD_BOUNDARY_ROLE,
      content: [{
        type: 'text',
        text: REBUILD_BOUNDARY_PREFIX + text,
      }],
      timestamp: Date.now(),
    }
  }

  /**
   * 计算保留边界（基于 token 预算）
   *
   * 从尾部向前计算，保留在 token 预算内的消息。
   * 头部消息将被摘要替换。
   *
   * 算法：
   * 1. 从尾部向前累加 token，直到达到预算
   * 2. 按轮（turn）粒度分割，确保不切断一轮对话
   * 3. 返回头部结束位置和尾部开始位置
   *
   * @param messages - 消息列表
   * @param maxTokens - token 预算上限
   * @returns 边界计算结果
   */
  computeBoundary(messages: Message[], maxTokens: number): BoundaryResult {
    if (messages.length === 0) {
      return { headEnd: 0, tailStart: 0 }
    }

    // 按轮分组
    const turns = groupByTurns(messages)

    // 如果轮数不足 tailTurns，全部保留
    if (turns.length <= this.config.tailTurns) {
      return { headEnd: 0, tailStart: 0 }
    }

    // 从尾部向前累加 token，保留在预算内的轮
    let tokenBudget = 0
    let keepTurnIndex = turns.length // 默认全部保留

    for (let i = turns.length - 1; i >= 0; i--) {
      const turn = turns[i]
      if (!turn) continue
      const turnTokens = TokenCounter.estimateMessages(turn)
      if (tokenBudget + turnTokens > maxTokens) {
        // 超出预算，此轮不保留
        keepTurnIndex = i + 1
        break
      }
      tokenBudget += turnTokens

      // 至少保留 tailTurns 轮
      if (turns.length - i >= this.config.tailTurns) {
        keepTurnIndex = i
        break
      }
    }

    // 计算消息级别的索引
    let headEnd = 0
    for (let i = 0; i < keepTurnIndex; i++) {
      const turn = turns[i]
      if (!turn) continue
      headEnd += turn.length
    }

    const tailStart = headEnd

    return { headEnd, tailStart }
  }

  /**
   * 构建回退摘要（无 Compactor 时的简单摘要）
   *
   * 从头部消息中提取关键信息，生成简单的文本摘要。
   *
   * @param headMessages - 头部消息列表
   * @returns 简单文本摘要
   */
  private buildFallbackSummary(headMessages: Message[]): string {
    const userMessages = headMessages.filter(m => m.role === 'user')
    const assistantMessages = headMessages.filter(m => m.role === 'assistant')

    // 提取用户消息的关键文本
    const userTexts: string[] = []
    for (const msg of userMessages) {
      for (const block of msg.content) {
        if (block.type === 'text' && block.text.trim()) {
          userTexts.push(block.text.trim().slice(0, 200))
        }
      }
    }

    // 提取助手消息的关键文本
    const assistantTexts: string[] = []
    for (const msg of assistantMessages) {
      for (const block of msg.content) {
        if (block.type === 'text' && block.text.trim()) {
          assistantTexts.push(block.text.trim().slice(0, 200))
        }
      }
    }

    const parts: string[] = []
    parts.push(`对话共 ${headMessages.length} 条消息（用户 ${userMessages.length} 条，助手 ${assistantMessages.length} 条）。`)

    if (userTexts.length > 0) {
      parts.push('用户关键请求：')
      for (const text of userTexts.slice(0, 5)) {
        parts.push(`- ${text}`)
      }
    }

    if (assistantTexts.length > 0) {
      parts.push('助手关键回复：')
      for (const text of assistantTexts.slice(0, 3)) {
        parts.push(`- ${text}`)
      }
    }

    return parts.join('\n')
  }
}

// ═══════════════════════════════════════════════════════════════
// Agent Transcript 持久化（A12）
// ═══════════════════════════════════════════════════════════════

/**
 * Agent Transcript 条目
 *
 * JSONL 格式的 transcript 条目，记录 Agent 执行过程中的每一步。
 */
export interface TranscriptEntry {
  /** 条目类型 */
  type: 'message' | 'tool_call' | 'tool_result' | 'thinking' | 'state_snapshot'
  /** 时间戳（毫秒） */
  timestamp: number
  /** 消息 UUID */
  uuid: string
  /** 数据载荷 */
  payload: unknown
}

/**
 * Agent 状态快照
 *
 * 记录 Agent 在某个时刻的完整执行状态，用于恢复。
 */
export interface AgentStateSnapshot {
  /** Agent ID */
  agentId: string
  /** Agent 类型 */
  agentType: string
  /** 会话 ID */
  sessionId: string
  /** 工作目录 */
  workingDirectory: string
  /** 内容替换状态（如 edit 操作的 pending 状态） */
  contentReplacements: Array<{ filePath: string; originalHash: string; replacedAt: number }>
  /** worktree 路径（如果存在） */
  worktreePath: string | null
  /** 后台任务 ID 列表 */
  backgroundTaskIds: string[]
  /** 快照时间戳 */
  snapshotTimestamp: number
}

/**
 * Agent Transcript 持久化
 *
 * 将 Agent 的执行过程以 JSONL 格式持久化到磁盘，
 * 用于 Agent 恢复时重建执行状态。
 *
 * JSONL 格式：每行一个 JSON 对象（TranscriptEntry），
 * 便于追加写入和流式读取。
 */
export class AgentTranscript {
  private filePath: string


  /**
   * @param transcriptDir - transcript 文件目录
   * @param agentId - Agent 标识
   */
  constructor(
    transcriptDir: string,
    agentId: string,
  ) {
    // P1-7: 路径遍历防护 — 使用 path.basename() 确保 agentId 不包含目录分隔符
    // 防止攻击者通过 agentId 包含 "../" 等路径遍历字符读写任意文件
    const safeAgentId = path.basename(agentId)
    if (safeAgentId !== agentId) {
      logger.warn(`AgentTranscript: agentId 包含路径分隔符，已清洗: "${agentId}" → "${safeAgentId}"`)
    }
    this.filePath = path.join(transcriptDir, `${safeAgentId}.jsonl`)
  }

  /**
   * 追加 transcript 条目
   *
   * 以 JSONL 格式追加一行到 transcript 文件。
   *
   * @param entry - transcript 条目
   */
  async append(entry: TranscriptEntry): Promise<void> {
    const line = JSON.stringify(entry) + '\n'
    await fsPromises.appendFile(this.filePath, line, 'utf-8')
  }

  /**
   * 批量追加 transcript 条目
   *
   * @param entries - transcript 条目数组
   */
  async appendBatch(entries: TranscriptEntry[]): Promise<void> {
    if (entries.length === 0) return
    const lines = entries.map(e => JSON.stringify(e)).join('\n') + '\n'
    await fsPromises.appendFile(this.filePath, lines, 'utf-8')
  }

  /**
   * 读取所有 transcript 条目
   *
   * 从 JSONL 文件中逐行读取并解析。
   *
   * @returns transcript 条目数组
   */
  async readAll(): Promise<TranscriptEntry[]> {
    const entries: TranscriptEntry[] = []
    try {
      const content = await fsPromises.readFile(this.filePath, 'utf-8')
      for (const line of content.split('\n')) {
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
          entries.push(JSON.parse(trimmed) as TranscriptEntry)
        } catch (error) {
          // 跳过解析失败的行
          logger.error('transcript line parse failed:', error)
        }
      }
    } catch (error) {
      // 文件不存在，返回空数组
      logger.error('transcript readAll failed:', error)
    }
    return entries
  }

  /**
   * 读取指定范围的消息
   *
   * @param afterUuid - 起始 UUID（不包含），为空时从头开始
   * @param limit - 最大条目数
   * @returns transcript 条目数组
   */
  async readRange(afterUuid: string, limit: number = 100): Promise<TranscriptEntry[]> {
    const all = await this.readAll()

    if (!afterUuid) {
      return all.slice(0, limit)
    }

    const startIndex = all.findIndex(e => e.uuid === afterUuid)
    if (startIndex === -1) {
      return all.slice(0, limit)
    }

    return all.slice(startIndex + 1, startIndex + 1 + limit)
  }

  /**
   * 获取 transcript 文件路径
   */
  getFilePath(): string {
    return this.filePath
  }

  /**
   * 获取 transcript 条目数
   */
  async count(): Promise<number> {
    try {
      const content = await fsPromises.readFile(this.filePath, 'utf-8')
      return content.split('\n').filter(l => l.trim().length > 0).length
    } catch (error) {
      logger.error('transcript count failed:', error)
      return 0
    }
  }

  /**
   * 删除 transcript 文件
   */
  async delete(): Promise<void> {
    try {
      await fsPromises.unlink(this.filePath)
    } catch (error) {
      // 文件不存在，忽略
      logger.error('transcript delete failed:', error)
    }
  }
}

// 需要的额外 import
import * as fsPromises from 'node:fs/promises'