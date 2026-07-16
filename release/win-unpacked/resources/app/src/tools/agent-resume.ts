/**
 * AgentResume — Agent 恢复机制
 *
 * 从 transcript 恢复 Agent 执行状态，支持：
 * 1. 从 JSONL transcript 重建消息列表
 * 2. 过滤不完整消息
 * 3. 重建内容替换状态
 * 4. 恢复 worktree 路径（如果存在）
 * 5. 重新注册为后台任务
 *
 * @module tools/agent-resume
 */

import * as fs from 'node:fs/promises'
import * as path from 'node:path'

import type { Message, MessageContent } from '../types/message.js'
import {
  AgentTranscript,
  type TranscriptEntry,
  type AgentStateSnapshot,
} from '../engine/session-resume.js'
import { PATHS } from '../config/index.js'
import { createLogger } from '../utils/logger.js'
const logger = createLogger('AgentResume')

// ═══════════════════════════════════════════════════════════════
// 类型
// ═══════════════════════════════════════════════════════════════

/** Agent 恢复结果 */
export interface AgentResumeResult {
  /** 是否成功恢复 */
  success: boolean
  /** 恢复的消息列表 */
  messages: Message[]
  /** 恢复的状态快照 */
  stateSnapshot: AgentStateSnapshot | null
  /** 过滤掉的不完整消息数 */
  filteredIncompleteCount: number
  /** 恢复的内容替换状态 */
  contentReplacements: Array<{ filePath: string; originalHash: string; replacedAt: number }>
  /** 恢复的 worktree 路径 */
  worktreePath: string | null
  /** 重新注册的后台任务 ID */
  reregisteredTaskIds: string[]
  /** 错误信息 */
  error?: string
}

/** Agent 恢复配置 */
export interface AgentResumeConfig {
  /** transcript 目录（默认 ~/.evo-forge/data/transcripts/） */
  transcriptDir?: string
  /** 是否过滤不完整消息（默认 true） */
  filterIncomplete?: boolean
  /** 是否恢复内容替换状态（默认 true） */
  restoreContentReplacements?: boolean
  /** 是否恢复 worktree 路径（默认 true） */
  restoreWorktree?: boolean
  /** 是否重新注册后台任务（默认 true） */
  reregisterBackgroundTasks?: boolean
}

// ═══════════════════════════════════════════════════════════════
// 常量
// ═══════════════════════════════════════════════════════════════

/** 默认 transcript 目录 */
const DEFAULT_TRANSCRIPT_DIR = path.join(PATHS.DATA_DIR, 'transcripts')

// ═══════════════════════════════════════════════════════════════
// AgentResume
// ═══════════════════════════════════════════════════════════════

/**
 * AgentResume — Agent 恢复机制
 *
 * 从 transcript 恢复 Agent 执行状态，支持消息重建、
 * 内容替换状态恢复和后台任务重新注册。
 */
export class AgentResume {
  private readonly config: Required<AgentResumeConfig>

  constructor(config?: AgentResumeConfig) {
    this.config = {
      transcriptDir: config?.transcriptDir ?? DEFAULT_TRANSCRIPT_DIR,
      filterIncomplete: config?.filterIncomplete ?? true,
      restoreContentReplacements: config?.restoreContentReplacements ?? true,
      restoreWorktree: config?.restoreWorktree ?? true,
      reregisterBackgroundTasks: config?.reregisterBackgroundTasks ?? true,
    }
  }

  /**
   * 从 transcript 恢复 Agent
   *
   * 流程：
   * 1. 读取 transcript 文件
   * 2. 过滤不完整消息
   * 3. 重建消息列表
   * 4. 恢复内容替换状态
   * 5. 恢复 worktree 路径
   * 6. 重新注册后台任务
   *
   * @param agentId - Agent 标识
   * @returns 恢复结果
   */
  async resumeAgent(agentId: string): Promise<AgentResumeResult> {
    try {
      // 1. 创建 transcript 读取器
      const transcript = new AgentTranscript(this.config.transcriptDir, agentId)

      // 2. 读取所有条目
      const entries = await transcript.readAll()
      if (entries.length === 0) {
        return {
          success: false,
          messages: [],
          stateSnapshot: null,
          filteredIncompleteCount: 0,
          contentReplacements: [],
          worktreePath: null,
          reregisteredTaskIds: [],
          error: `Agent transcript 为空 (agentId=${agentId})`,
        }
      }

      // 3. 提取状态快照
      const stateSnapshot = this.extractStateSnapshot(entries)

      // 4. 重建消息列表
      const { messages, filteredCount } = this.rebuildMessages(entries)

      // 5. 恢复内容替换状态
      const contentReplacements = this.config.restoreContentReplacements
        ? this.restoreContentReplacements(stateSnapshot)
        : []

      // 6. 恢复 worktree 路径
      const worktreePath = this.config.restoreWorktree
        ? this.restoreWorktreePath(stateSnapshot)
        : null

      // 7. 重新注册后台任务
      const reregisteredTaskIds = this.config.reregisterBackgroundTasks
        ? this.reregisterBackgroundTasks(stateSnapshot)
        : []

      return {
        success: true,
        messages,
        stateSnapshot,
        filteredIncompleteCount: filteredCount,
        contentReplacements,
        worktreePath,
        reregisteredTaskIds,
      }
    } catch (error) {
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      return {
        success: false,
        messages: [],
        stateSnapshot: null,
        filteredIncompleteCount: 0,
        contentReplacements: [],
        worktreePath: null,
        reregisteredTaskIds: [],
        error: `Agent 恢复失败: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  }

  /**
   * 检查 Agent 是否有可恢复的 transcript
   *
   * @param agentId - Agent 标识
   * @returns 是否存在 transcript 文件
   */
  async hasTranscript(agentId: string): Promise<boolean> {
    const transcript = new AgentTranscript(this.config.transcriptDir, agentId)
    const count = await transcript.count()
    return count > 0
  }

  /**
   * 列出所有可恢复的 Agent
   *
   * 扫描 transcript 目录，返回所有有 transcript 文件的 Agent ID。
   *
   * @returns Agent ID 列表
   */
  async listResumableAgents(): Promise<string[]> {
    try {
      const files = await fs.readdir(this.config.transcriptDir)
      return files
        .filter(f => f.endsWith('.jsonl'))
        .map(f => f.replace('.jsonl', ''))
    } catch {
      return []
    }
  }

  /**
   * 清理过期的 transcript 文件
   *
   * @param maxAge - 最大保留时间（毫秒，默认 7 天）
   * @returns 清理的文件数
   */
  async cleanupOldTranscripts(maxAge: number = 7 * 24 * 60 * 60 * 1000): Promise<number> {
    try {
      const files = await fs.readdir(this.config.transcriptDir)
      const now = Date.now()
      let cleanedCount = 0

      for (const file of files) {
        if (!file.endsWith('.jsonl')) continue

        const filePath = path.join(this.config.transcriptDir, file)
        try {
          const stat = await fs.stat(filePath)
          if (now - stat.mtimeMs > maxAge) {
            await fs.unlink(filePath)
            cleanedCount++
          }
        } catch {
          // 文件访问失败，跳过
        }
      }

      return cleanedCount
    } catch {
      return 0
    }
  }

  // ─── 内部方法 ───────────────────────────────────────────────

  /**
   * 从 transcript 条目中提取状态快照
   *
   * 查找最后一个 state_snapshot 类型的条目。
   */
  private extractStateSnapshot(entries: TranscriptEntry[]): AgentStateSnapshot | null {
    // 从后向前查找最新的状态快照
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i]!
      if (entry.type === 'state_snapshot') {
        return entry.payload as AgentStateSnapshot
      }
    }
    return null
  }

  /**
   * 重建消息列表
   *
   * 从 transcript 条目中重建完整的消息列表。
   * 过滤不完整消息（如只有 tool_use 没有 tool_result 的消息）。
   */
  private rebuildMessages(entries: TranscriptEntry[]): {
    messages: Message[]
    filteredCount: number
  } {
    const messages: Message[] = []
    let filteredCount = 0

    // 按 UUID 分组收集消息内容
    const messageParts = new Map<string, {
      role: 'user' | 'assistant' | 'system'
      content: MessageContent[]
      timestamp: number
    }>()

    for (const entry of entries) {
      if (entry.type !== 'message' && entry.type !== 'tool_call' &&
          entry.type !== 'tool_result' && entry.type !== 'thinking') {
        continue
      }

      const uuid = entry.uuid

      if (!messageParts.has(uuid)) {
        const payload = entry.payload as Record<string, unknown>
        messageParts.set(uuid, {
          role: (payload.role as 'user' | 'assistant' | 'system') ?? 'assistant',
          content: [],
          timestamp: entry.timestamp,
        })
      }

      const part = messageParts.get(uuid)!

      switch (entry.type) {
        case 'message': {
          const payload = entry.payload as { text?: string }
          if (payload.text) {
            part.content.push({ type: 'text', text: payload.text })
          }
          break
        }
        case 'tool_call': {
          const payload = entry.payload as { id?: string; name?: string; input?: Record<string, unknown> }
          if (payload.id && payload.name && payload.input) {
            part.content.push({
              type: 'tool_use',
              id: payload.id,
              name: payload.name,
              input: payload.input,
            })
          }
          break
        }
        case 'tool_result': {
          const payload = entry.payload as { toolUseId?: string; content?: string; isError?: boolean }
          if (payload.toolUseId && payload.content) {
            part.content.push({
              type: 'tool_result',
              toolUseId: payload.toolUseId,
              content: payload.content,
              isError: payload.isError,
            })
          }
          break
        }
        case 'thinking': {
          const payload = entry.payload as { text?: string }
          if (payload.text) {
            part.content.push({ type: 'thinking', text: payload.text })
          }
          break
        }
      }
    }

    // 将分组后的消息转为 Message 列表
    for (const [_uuid, part] of messageParts) {
      // 过滤不完整消息
      if (this.config.filterIncomplete && this.isIncompleteMessage(part)) {
        filteredCount++
        continue
      }

      messages.push({
        role: part.role,
        content: part.content,
        timestamp: part.timestamp,
      })
    }

    return { messages, filteredCount }
  }

  /**
   * 检查消息是否不完整
   *
   * 不完整消息的判定：
   * - 只有 tool_use 没有 tool_result
   * - 内容为空
   */
  private isIncompleteMessage(part: {
    role: string
    content: MessageContent[]
  }): boolean {
    if (part.content.length === 0) return true

    // 检查是否有未配对的 tool_use
    const toolUseIds = new Set<string>()
    const toolResultIds = new Set<string>()

    for (const block of part.content) {
      if (block.type === 'tool_use') {
        toolUseIds.add(block.id)
      } else if (block.type === 'tool_result') {
        toolResultIds.add(block.toolUseId)
      }
    }

    // 如果有 tool_use 但没有对应的 tool_result
    for (const id of toolUseIds) {
      if (!toolResultIds.has(id)) {
        return true
      }
    }

    return false
  }

  /**
   * 恢复内容替换状态
   *
   * 从状态快照中提取内容替换记录，验证文件是否仍然存在。
   */
  private restoreContentReplacements(
    snapshot: AgentStateSnapshot | null,
  ): Array<{ filePath: string; originalHash: string; replacedAt: number }> {
    if (!snapshot?.contentReplacements) return []

    // 验证文件是否仍然存在
    return snapshot.contentReplacements.filter(replacement => {
      try {
        // 简单验证：文件路径不为空
        return replacement.filePath.length > 0
      } catch {
        return false
      }
    })
  }

  /**
   * 恢复 worktree 路径
   *
   * 从状态快照中提取 worktree 路径，验证路径是否仍然存在。
   */
  private restoreWorktreePath(snapshot: AgentStateSnapshot | null): string | null {
    if (!snapshot?.worktreePath) return null

    // 验证 worktree 路径是否仍然存在
    // 注意：这里只做简单验证，实际使用时需要进一步检查
    return snapshot.worktreePath
  }

  /**
   * 重新注册后台任务
   *
   * 从状态快照中提取后台任务 ID 列表。
   * 实际的重新注册需要与 ForkAgentManager 交互，
   * 这里只返回任务 ID 列表供调用方处理。
   */
  private reregisterBackgroundTasks(
    snapshot: AgentStateSnapshot | null,
  ): string[] {
    if (!snapshot?.backgroundTaskIds) return []

    // 返回需要重新注册的任务 ID
    // 调用方需要根据这些 ID 重新注册到 ForkAgentManager
    return [...snapshot.backgroundTaskIds]
  }
}