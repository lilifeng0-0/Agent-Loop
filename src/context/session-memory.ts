/**
 * SessionMemory — 会话级记忆持久化
 *
 * 在会话期间自动维护 session.md 笔记文件，记录会话中的关键信息。
 *
 * 核心机制：
 * 1. 初始化阈值：token 数达到才触发首次写入
 * 2. 更新阈值：token 增量 + tool calls 数量
 * 3. 只在无工具调用的自然断点提取
 * 4. sequential() 串行化防止并发
 * 5. 支持手动触发
 *
 * @module context/session-memory
 */

import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import type { Message } from '../types/message.js'
import { createLogger } from '../utils/logger.js'
import { SESSION_MEMORY_THRESHOLDS } from '../config/thresholds.js'

const logger = createLogger('SessionMemory')

// ═══════════════════════════════════════════════════════════════
// 类型
// ═══════════════════════════════════════════════════════════════

/** SessionMemory 配置 */
export interface SessionMemoryConfig {
  /** 初始化阈值：token 数达到此值才触发首次写入（默认 5000） */
  initTokenThreshold?: number
  /** 更新阈值：token 增量达到此值才触发更新（默认 3000） */
  updateTokenThreshold?: number
  /** 更新阈值：tool calls 数量增量达到此值才触发更新（默认 10） */
  updateToolCallThreshold?: number
  /** session.md 文件名（默认 session.md） */
  sessionFileName?: string
  /** 是否启用（默认 true） */
  enabled?: boolean
  /** 最大文件大小（字节，默认 100KB） */
  maxFileSize?: number
}

/** SessionMemory 状态 */
export interface SessionMemoryState {
  /** 当前 token 计数 */
  tokenCount: number
  /** 上次更新时的 token 计数 */
  lastUpdateTokenCount: number
  /** 当前 tool call 计数 */
  toolCallCount: number
  /** 上次更新时的 tool call 计数 */
  lastUpdateToolCallCount: number
  /** 是否已初始化 */
  initialized: boolean
  /** 更新次数 */
  updateCount: number
  /** 上次更新时间（毫秒时间戳） */
  lastUpdateTime: number
}

/** SessionMemory 更新结果 */
export interface SessionMemoryUpdateResult {
  /** 是否执行了更新 */
  updated: boolean
  /** 更新原因 */
  reason?: string
  /** 跳过原因（未更新时） */
  skipReason?: string
  /** 当前状态 */
  state: SessionMemoryState
  /** 执行耗时（毫秒） */
  duration: number
}

// ═══════════════════════════════════════════════════════════════
// 常量
// ═══════════════════════════════════════════════════════════════

/** 默认初始化 token 阈值 */
const DEFAULT_INIT_TOKEN_THRESHOLD = SESSION_MEMORY_THRESHOLDS.DEFAULT_INIT_TOKEN_THRESHOLD

/** 默认更新 token 增量阈值 */
const DEFAULT_UPDATE_TOKEN_THRESHOLD = SESSION_MEMORY_THRESHOLDS.DEFAULT_UPDATE_TOKEN_THRESHOLD

/** 默认更新 tool call 增量阈值 */
const DEFAULT_UPDATE_TOOL_CALL_THRESHOLD = SESSION_MEMORY_THRESHOLDS.DEFAULT_UPDATE_TOOL_CALL_THRESHOLD

/** 默认 session 文件名 */
const DEFAULT_SESSION_FILE_NAME = 'session.md'

/** 默认最大文件大小 */
const DEFAULT_MAX_FILE_SIZE = SESSION_MEMORY_THRESHOLDS.DEFAULT_MAX_FILE_SIZE

/** session.md 模板 */
const SESSION_TEMPLATE = `# Session Memory

> 自动维护的会话笔记，记录关键信息以支持上下文恢复。

## 当前任务

<!-- 当前正在执行的任务描述 -->

## 关键决策

<!-- 会话中做出的重要决策 -->

## 用户偏好

<!-- 用户在会话中表达的偏好 -->

## 错误与修复

<!-- 遇到的错误及解决方案 -->

## 待办事项

<!-- 需要后续处理的事项 -->
`

// ═══════════════════════════════════════════════════════════════
// SessionMemory
// ═══════════════════════════════════════════════════════════════

/**
 * SessionMemory — 会话级记忆持久化
 *
 * 在会话期间自动维护 session.md 笔记文件。
 * 使用 sequential() 串行化防止并发写入。
 */
export class SessionMemory {
  private readonly config: Required<SessionMemoryConfig>
  private readonly state: SessionMemoryState

  /** 串行化队列：确保同一时间只有一个更新操作 */
  private updateQueue: Promise<unknown> = Promise.resolve()

  /** P1-11 修复：互斥锁，防止并发 autoUpdate 调用时 updateQueue 被覆盖 */
  private queueLock = false

  /** 文件路径缓存 */
  private filePathCache: string | null = null

  constructor(config?: SessionMemoryConfig) {
    this.config = {
      initTokenThreshold: config?.initTokenThreshold ?? DEFAULT_INIT_TOKEN_THRESHOLD,
      updateTokenThreshold: config?.updateTokenThreshold ?? DEFAULT_UPDATE_TOKEN_THRESHOLD,
      updateToolCallThreshold: config?.updateToolCallThreshold ?? DEFAULT_UPDATE_TOOL_CALL_THRESHOLD,
      sessionFileName: config?.sessionFileName ?? DEFAULT_SESSION_FILE_NAME,
      enabled: config?.enabled ?? true,
      maxFileSize: config?.maxFileSize ?? DEFAULT_MAX_FILE_SIZE,
    }
    this.state = {
      tokenCount: 0,
      lastUpdateTokenCount: 0,
      toolCallCount: 0,
      lastUpdateToolCallCount: 0,
      initialized: false,
      updateCount: 0,
      lastUpdateTime: 0,
    }
  }

  // ─── 公共 API ───────────────────────────────────────────────

  /**
   * 检查是否应触发更新
   *
   * 评估当前状态是否满足更新阈值：
   * - 首次：token 数 ≥ initTokenThreshold
   * - 后续：token 增量 ≥ updateTokenThreshold 或 tool call 增量 ≥ updateToolCallThreshold
   *
   * @param tokenCount - 当前 token 计数
   * @param toolCallCount - 当前 tool call 计数
   * @returns 是否应触发更新
   */
  shouldUpdate(tokenCount: number, toolCallCount: number): boolean {
    if (!this.config.enabled) return false

    this.state.tokenCount = tokenCount
    this.state.toolCallCount = toolCallCount

    // 首次初始化
    if (!this.state.initialized) {
      return tokenCount >= this.config.initTokenThreshold
    }

    // 后续更新：token 增量或 tool call 增量
    const tokenDelta = tokenCount - this.state.lastUpdateTokenCount
    const toolCallDelta = toolCallCount - this.state.lastUpdateToolCallCount

    return tokenDelta >= this.config.updateTokenThreshold ||
           toolCallDelta >= this.config.updateToolCallThreshold
  }

  /**
   * 检查是否为自然断点
   *
   * 只在无工具调用的自然断点提取。
   * 自然断点 = 最后一条消息不是 tool_use 或 tool_result。
   *
   * @param messages - 当前消息列表
   * @returns 是否为自然断点
   */
  isNaturalBreakpoint(messages: Message[]): boolean {
    if (messages.length === 0) return true

    const lastMessage = messages[messages.length - 1]!

    // 如果最后一条消息包含 tool_use 或 tool_result，不是自然断点
    for (const block of lastMessage.content) {
      if (block.type === 'tool_use' || block.type === 'tool_result') {
        return false
      }
    }

    return true
  }

  /**
   * 自动更新 session.md
   *
   * 使用 sequential() 串行化，防止并发写入。
   * 只在自然断点且满足阈值条件时更新。
   *
   * @param messages - 当前消息列表
   * @param cwd - 当前工作目录
   * @param tokenCount - 当前 token 计数
   * @param toolCallCount - 当前 tool call 计数
   * @returns 更新结果
   */
  async autoUpdate(
    messages: Message[],
    cwd: string,
    tokenCount: number,
    toolCallCount: number,
  ): Promise<SessionMemoryUpdateResult> {
    const startTime = Date.now()

    if (!this.config.enabled) {
      return this.skipResult('SessionMemory 已禁用', startTime)
    }

    // 检查是否为自然断点
    if (!this.isNaturalBreakpoint(messages)) {
      return this.skipResult('非自然断点（有工具调用进行中）', startTime)
    }

    // 检查是否应更新
    if (!this.shouldUpdate(tokenCount, toolCallCount)) {
      return this.skipResult('未达到更新阈值', startTime)
    }

    // 串行化执行
    return this.sequential(() => this.doUpdate(messages, cwd, startTime))
  }

  /**
   * 手动触发更新
   *
   * 跳过阈值检查，立即更新 session.md。
   * 仍然使用串行化防止并发。
   *
   * @param messages - 当前消息列表
   * @param cwd - 当前工作目录
   * @returns 更新结果
   */
  async manualUpdate(
    messages: Message[],
    cwd: string,
  ): Promise<SessionMemoryUpdateResult> {
    const startTime = Date.now()

    if (!this.config.enabled) {
      return this.skipResult('SessionMemory 已禁用', startTime)
    }

    return this.sequential(() => this.doUpdate(messages, cwd, startTime))
  }

  /**
   * 读取 session.md 内容
   *
   * @param cwd - 当前工作目录
   * @returns session.md 内容，不存在时返回 null
   */
  async read(cwd: string): Promise<string | null> {
    const filePath = this.resolveFilePath(cwd)
    try {
      return await fs.readFile(filePath, 'utf-8')
    } catch (error) {
      logger.error('session memory read failed:', error)
      return null
    }
  }

  /**
   * 获取当前状态
   */
  getState(): SessionMemoryState {
    return { ...this.state }
  }

  /**
   * 重置状态（新会话时调用）
   */
  reset(): void {
    this.state.tokenCount = 0
    this.state.lastUpdateTokenCount = 0
    this.state.toolCallCount = 0
    this.state.lastUpdateToolCallCount = 0
    this.state.initialized = false
    this.state.updateCount = 0
    this.state.lastUpdateTime = 0
    this.filePathCache = null
  }

  // ─── 内部方法 ───────────────────────────────────────────────

  /**
   * 串行化执行
   *
   * P1-11 修复：使用互斥锁模式防止并发 autoUpdate 调用时 updateQueue 被覆盖。
   * 之前的实现在并发调用时，后续调用会覆盖 updateQueue 引用，
   * 导致前一个操作完成后 await previousQueue 可能等待错误的 Promise。
   * 现在使用锁机制确保同一时间只有一个操作在排队和执行。
   */
  private async sequential(
    fn: () => Promise<SessionMemoryUpdateResult>,
  ): Promise<SessionMemoryUpdateResult> {
    // 等待锁释放
    while (this.queueLock) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }

    // 获取锁
    this.queueLock = true

    try {
      // 将新操作加入队列
      let resolve: (value: SessionMemoryUpdateResult) => void
      const promise = new Promise<SessionMemoryUpdateResult>(r => { resolve = r })

      const previousQueue = this.updateQueue
      this.updateQueue = promise

      // 等待前一个操作完成
      await previousQueue

      try {
        const result = await fn()
        resolve!(result)
        return result
      } catch (error) {
        logger.warn('操作失败', { error: error instanceof Error ? error.message : String(error) })
        const result: SessionMemoryUpdateResult = {
          updated: false,
          skipReason: `更新失败: ${error instanceof Error ? error.message : String(error)}`,
          state: this.getState(),
          duration: 0,
        }
        resolve!(result)
        return result
      }
    } finally {
      // 释放锁
      this.queueLock = false
    }
  }

  /**
   * 执行实际更新
   */
  private async doUpdate(
    messages: Message[],
    cwd: string,
    startTime: number,
  ): Promise<SessionMemoryUpdateResult> {
    const filePath = this.resolveFilePath(cwd)

    try {
      // 1. 从消息中提取会话信息
      const sessionContent = this.extractSessionContent(messages)

      // 2. 读取现有内容（如果存在）
      let existingContent: string | null = null
      try {
        existingContent = await fs.readFile(filePath, 'utf-8')
      } catch (error) {
        // 文件不存在
        logger.error('session memory file read failed:', error)
      }

      // 3. 合并内容
      const mergedContent = this.mergeContent(existingContent, sessionContent)

      // 4. 检查文件大小限制
      const finalContent = this.truncateIfNeeded(mergedContent)

      // 5. 确保目录存在
      const dir = path.dirname(filePath)
      await fs.mkdir(dir, { recursive: true })

      // 6. 写入文件
      await fs.writeFile(filePath, finalContent, 'utf-8')

      // 7. 更新状态
      this.state.lastUpdateTokenCount = this.state.tokenCount
      this.state.lastUpdateToolCallCount = this.state.toolCallCount
      this.state.initialized = true
      this.state.updateCount++
      this.state.lastUpdateTime = Date.now()

      return {
        updated: true,
        reason: this.state.updateCount === 1 ? '初始化' : '增量更新',
        state: this.getState(),
        duration: Date.now() - startTime,
      }
    } catch (error) {
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      return {
        updated: false,
        skipReason: `写入失败: ${error instanceof Error ? error.message : String(error)}`,
        state: this.getState(),
        duration: Date.now() - startTime,
      }
    }
  }

  /**
   * 从消息中提取会话内容
   *
   * 提取关键信息分类到 session.md 的各个 section。
   */
  private extractSessionContent(messages: Message[]): SessionExtractedContent {
    const content: SessionExtractedContent = {
      tasks: [],
      decisions: [],
      preferences: [],
      errors: [],
      todos: [],
    }

    for (const message of messages) {
      for (const block of message.content) {
        if (block.type !== 'text') continue
        this.extractFromText(block.text, content)
      }
    }

    return content
  }

  /**
   * 从文本中提取信息
   */
  private extractFromText(text: string, content: SessionExtractedContent): void {
    // 提取任务描述
    const taskPatterns = [
      /(?:任务|task|目标|goal)\s*[:：]\s*(.+)/gi,
      /(?:正在|currently)\s*(?:执行|处理|working on)\s*(.+)/gi,
    ]
    for (const pattern of taskPatterns) {
      let match: RegExpExecArray | null
      while ((match = pattern.exec(text)) !== null) {
        content.tasks.push(match[1]!.trim().slice(0, 200))
      }
    }

    // 提取决策
    const decisionPatterns = [
      /(?:决定|决策|decided?|decision)\s*[:：]?\s*(.+)/gi,
    ]
    for (const pattern of decisionPatterns) {
      let match: RegExpExecArray | null
      while ((match = pattern.exec(text)) !== null) {
        content.decisions.push(match[1]!.trim().slice(0, 200))
      }
    }

    // 提取用户偏好
    const preferencePatterns = [
      /(?:用户|user)\s*(?:偏好|喜欢|prefer|likes?)\s*(.+)/gi,
    ]
    for (const pattern of preferencePatterns) {
      let match: RegExpExecArray | null
      while ((match = pattern.exec(text)) !== null) {
        content.preferences.push(match[1]!.trim().slice(0, 200))
      }
    }

    // 提取错误信息
    const errorPatterns = [
      /(?:错误|error|失败|failed)\s*[:：]?\s*(.+)/gi,
    ]
    for (const pattern of errorPatterns) {
      let match: RegExpExecArray | null
      while ((match = pattern.exec(text)) !== null) {
        content.errors.push(match[1]!.trim().slice(0, 200))
      }
    }
  }

  /**
   * 合并内容
   *
   * 将提取的内容合并到 session.md 模板中。
   */
  private mergeContent(existing: string | null, extracted: SessionExtractedContent): string {
    const base = existing ?? SESSION_TEMPLATE

    // 在对应 section 下追加内容
    let result = base

    if (extracted.tasks.length > 0) {
      const taskItems = extracted.tasks.map(t => `- ${t}`).join('\n')
      result = this.insertInSection(result, '当前任务', taskItems)
    }

    if (extracted.decisions.length > 0) {
      const decisionItems = extracted.decisions.map(d => `- ${d}`).join('\n')
      result = this.insertInSection(result, '关键决策', decisionItems)
    }

    if (extracted.preferences.length > 0) {
      const prefItems = extracted.preferences.map(p => `- ${p}`).join('\n')
      result = this.insertInSection(result, '用户偏好', prefItems)
    }

    if (extracted.errors.length > 0) {
      const errorItems = extracted.errors.map(e => `- ${e}`).join('\n')
      result = this.insertInSection(result, '错误与修复', errorItems)
    }

    return result
  }

  /**
   * 在指定 section 下插入内容
   *
   * 在 `## sectionName` 之后、下一个 `##` 之前插入内容。
   * 避免重复插入已有内容。
   */
  private insertInSection(content: string, sectionName: string, items: string): string {
    const sectionRegex = new RegExp(
      `^(##\\s+${this.escapeRegExp(sectionName)}[^\\n]*)\\n`,
      'm',
    )

    const match = sectionRegex.exec(content)
    if (!match) return content


    const insertPos = match.index + match[0].length

    // 检查是否已存在相同内容（去重）
    const existingSection = this.extractSection(content, sectionName)
    const newItems = items.split('\n').filter(item => {
      const trimmed = item.trim()
      if (!trimmed) return false
      // 简单去重：检查是否已存在相同文本
      return !existingSection.includes(trimmed)
    })

    if (newItems.length === 0) return content

    const insertText = newItems.join('\n') + '\n'
    return content.slice(0, insertPos) + insertText + content.slice(insertPos)
  }

  /**
   * 提取 section 内容
   */
  private extractSection(content: string, sectionName: string): string {
    const sectionRegex = new RegExp(
      `##\\s+${this.escapeRegExp(sectionName)}[^\\n]*\\n([\\s\\S]*?)(?=^##\\s|$(?!\\n))`,
      'm',
    )

    const match = sectionRegex.exec(content)
    return match ? match[1]! : ''
  }

  /**
   * 截断内容（如果超过最大文件大小）
   */
  private truncateIfNeeded(content: string): string {
    const byteLength = Buffer.byteLength(content, 'utf-8')
    if (byteLength <= this.config.maxFileSize) return content

    // 保留头部模板，截断尾部内容
    const ratio = this.config.maxFileSize / byteLength
    const truncated = content.substring(0, Math.floor(content.length * ratio * 0.9))
    return truncated + '\n\n[内容过长，已截断]\n'
  }

  /**
   * 解析文件路径
   */
  private resolveFilePath(cwd: string): string {
    if (this.filePathCache) return this.filePathCache
    this.filePathCache = path.join(cwd, '.evo-forge', this.config.sessionFileName)
    return this.filePathCache
  }

  /**
   * 转义正则表达式特殊字符
   */
  private escapeRegExp(str: string): string {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }

  /**
   * 创建跳过结果
   */
  private skipResult(reason: string, startTime: number): SessionMemoryUpdateResult {
    return {
      updated: false,
      skipReason: reason,
      state: this.getState(),
      duration: Date.now() - startTime,
    }
  }
}

// ═══════════════════════════════════════════════════════════════
// 内部类型
// ═══════════════════════════════════════════════════════════════

/** 从消息中提取的会话内容 */
interface SessionExtractedContent {
  /** 当前任务 */
  tasks: string[]
  /** 关键决策 */
  decisions: string[]
  /** 用户偏好 */
  preferences: string[]
  /** 错误与修复 */
  errors: string[]
  /** 待办事项 */
  todos: string[]
}