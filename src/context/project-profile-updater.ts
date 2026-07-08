/**
 * ProjectProfileUpdater — 项目画像更新器
 *
 * 根据对话历史增量或全量更新项目画像文件（Snapshot.md）。
 *
 * 更新策略：
 * - **增量更新**：只提取本轮新观察到的项目信息，追加到文件末尾（真增量）
 * - **全量/压缩更新**：读取 Snapshot.md 中所有观测记录，去重合并，以最新为准
 * - 更新操作为异步后台执行，不阻塞 Agent Loop
 * - 使用独立的 LLM 调用，不污染当前上下文
 * - LLM 失败时自动重试一次
 *
 * @module context/project-profile-updater
 */

import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import type { Message } from '../types/message'
import type { LLMClient, LLMCallConfig, LLMProvider } from '../engine/llm/types'
import { createLogger } from '../utils/logger'

const logger = createLogger('ProjectProfileUpdater')

/** 更新类型 */
export type UpdateType = 'incremental' | 'full'

/** 更新结果 */
export interface ProfileUpdateResult {
  /** 更新是否成功 */
  success: boolean
  /** 更新类型 */
  type: UpdateType | 'compress'
  /** 更新后的文件路径 */
  filePath: string
  /** 更新耗时（毫秒） */
  duration: number
  /** 错误信息 */
  error?: string
}

/** 项目画像更新器配置 */
export interface ProjectProfileUpdaterConfig {
  /** 画像文件名（默认 Snapshot.md） */
  filename?: string
  /** 最大分析消息数（默认 30） */
  maxMessages?: number
  /** LLM 最大 token 数 */
  maxTokens?: number
  /** 画像更新使用的模型（空字符串 = 使用默认模型） */
  profileModel?: string
  /** 画像更新使用的 provider（空字符串 = 使用默认 provider） */
  profileProvider?: string
}

// ─── Prompt 模板 ──────────────────────────────────────────

/** 增量更新 prompt：提取本轮对话中的新项目信息（追加到文件末尾） */
const INCREMENTAL_UPDATE_PROMPT = `你是一个项目分析专家。根据以下对话历史，提取关于此项目的新信息。

规则：
1. 只提取本轮对话中透露的**新项目信息**（技术栈、架构、约定、决策等）
2. 每条信息用 Markdown 列表项格式，简明扼要
3. 不要输出已有画像中的内容，只输出新发现
4. 如果没有新信息可提取，输出 "无新信息"
5. 直接输出信息列表，不要添加任何解释

对话历史：
---
{conversationHistory}
---

请输出本轮对话中新观察到的项目信息（Markdown 列表）：`

/** 压缩/全量更新 prompt：读取现有观测记录，去重合并，以最新为准 */
const COMPRESS_PROMPT = `你是一个项目分析专家。以下是项目画像的多轮观测记录，请执行以下操作：

1. **去重**：合并重复或相似的信息
2. **以最新为准**：如果对同一事项有不同说法，以时间靠后的记录为准
3. **归类整理**：按技术栈、架构、决策、目标等维度分类
4. **保持信息完整**：不要遗漏任何独特的信息

规则：
1. 使用 Markdown 格式，一级标题为 "项目画像"
2. 每个维度一个二级标题，每条信息用列表项
3. 输出简洁，每条不超过两行
4. 直接输出整理后的完整画像，不要添加解释

观测记录：
---
{observations}
---

请输出去重合并后的整洁项目画像：`

// ─── ProjectProfileUpdater ──────────────────────────────────

/**
 * 项目画像更新器
 *
 * 使用 LLM 分析对话历史，增量或全量更新项目画像文件。
 * 更新为异步后台操作，不阻塞主流程。
 * LLM 调用失败时自动重试一次。
 */
export class ProjectProfileUpdater {
  private readonly projectRoot: string
  private readonly filename: string
  private readonly maxMessages: number
  private readonly maxTokens: number
  private readonly profileModel?: string
  private readonly profileProvider?: string
  private updating = false

  constructor(
    projectRoot: string,
    llmClient: LLMClient | null,
    config?: ProjectProfileUpdaterConfig,
  ) {
    this.projectRoot = projectRoot
    this.filename = config?.filename ?? 'Snapshot.md'
    this.maxMessages = config?.maxMessages ?? 30
    this.maxTokens = config?.maxTokens ?? 4096
    this.profileModel = config?.profileModel
    this.profileProvider = config?.profileProvider
    void llmClient
  }

  /**
   * 触发画像更新
   *
   * @param type - 更新类型（incremental=增量追加, full=压缩合并）
   * @param messages - 当前对话消息列表
   * @param llmClient - LLM 客户端
   * @returns 更新结果
   */
  async update(
    type: UpdateType,
    messages: Message[],
    llmClient: LLMClient,
  ): Promise<ProfileUpdateResult> {
    const startTime = Date.now()
    const filePath = path.join(this.projectRoot, this.filename)

    // 防止并发更新
    if (this.updating) {
      return {
        success: false,
        type,
        filePath,
        duration: Date.now() - startTime,
        error: '另一个更新操作正在进行中',
      }
    }

    this.updating = true
    try {
      if (type === 'incremental') {
        return await this.doIncrementalUpdate(messages, llmClient, filePath, startTime)
      }
      return await this.doCompressUpdate(llmClient, filePath, startTime)
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error)
      logger.warn(`项目画像更新失败: ${errorMsg}`)
      return {
        success: false, type, filePath,
        duration: Date.now() - startTime,
        error: errorMsg,
      }
    } finally {
      this.updating = false
    }
  }

  /**
   * 强制重新生成画像（重新检索）
   *
   * 读取当前 Snapshot.md 的全部内容，让 LLM 重新整理输出。
   * 用于用户点击"重新检索"按钮时。
   */
  async regenerate(llmClient: LLMClient): Promise<ProfileUpdateResult> {
    const startTime = Date.now()
    const filePath = path.join(this.projectRoot, this.filename)

    if (this.updating) {
      return { success: false, type: 'compress', filePath, duration: Date.now() - startTime, error: '另一个更新操作正在进行中' }
    }

    this.updating = true
    try {
      const existing = await this.readFileSafe(filePath)
      if (!existing.trim()) {
        return { success: true, type: 'compress', filePath, duration: Date.now() - startTime }
      }

      const prompt = COMPRESS_PROMPT.replace('{observations}', existing)
      const result = await this.callLLMWithRetry(prompt, llmClient)

      if (!result) {
        return { success: false, type: 'compress', filePath, duration: Date.now() - startTime, error: 'LLM 未返回有效内容' }
      }

      await this.writeProfile(filePath, result)
      logger.info('项目画像重新检索完成')
      return { success: true, type: 'compress', filePath, duration: Date.now() - startTime }
    } catch (error) {
      return { success: false, type: 'compress', filePath, duration: Date.now() - startTime, error: String(error) }
    } finally {
      this.updating = false
    }
  }

  /**
   * 增量更新：提取本轮新信息，追加到文件末尾
   */
  private async doIncrementalUpdate(
    messages: Message[],
    llmClient: LLMClient,
    filePath: string,
    startTime: number,
  ): Promise<ProfileUpdateResult> {
    const historyText = this.summarizeConversation(messages)
    if (!historyText.trim()) {
      return { success: true, type: 'incremental', filePath, duration: Date.now() - startTime }
    }

    const prompt = INCREMENTAL_UPDATE_PROMPT.replace('{conversationHistory}', historyText)
    const newObservations = await this.callLLMWithRetry(prompt, llmClient)

    if (!newObservations || newObservations.trim() === '无新信息') {
      logger.info('本轮无新项目信息，跳过更新')
      return { success: true, type: 'incremental', filePath, duration: Date.now() - startTime }
    }

    const timestamp = new Date().toISOString().slice(0, 10)
    const appendContent = `\n\n### ${timestamp} 观测\n${newObservations.trim()}`
    await this.appendToProfile(filePath, appendContent)

    logger.info(`项目画像增量更新完成: 追加了 ${newObservations.split('\n').length} 行`)
    return { success: true, type: 'incremental', filePath, duration: Date.now() - startTime }
  }

  /**
   * 压缩更新：读取现有文件，去重合并后重写
   */
  private async doCompressUpdate(
    llmClient: LLMClient,
    filePath: string,
    startTime: number,
  ): Promise<ProfileUpdateResult> {
    const existing = await this.readFileSafe(filePath)
    if (!existing.trim()) {
      return { success: true, type: 'full', filePath, duration: Date.now() - startTime }
    }

    const prompt = COMPRESS_PROMPT.replace('{observations}', existing)
    const result = await this.callLLMWithRetry(prompt, llmClient)

    if (!result) {
      return { success: false, type: 'full', filePath, duration: Date.now() - startTime, error: 'LLM 未返回有效内容' }
    }

    await this.writeProfile(filePath, result)
    logger.info('项目画像压缩更新完成')
    return { success: true, type: 'full', filePath, duration: Date.now() - startTime }
  }

  /**
   * 带重试的 LLM 调用
   *
   * 首次失败后自动重试一次，应对临时性网络/服务波动。
   * 两次都失败则返回 null。
   */
  private async callLLMWithRetry(prompt: string, llmClient: LLMClient): Promise<string | null> {
    for (let attempt = 1; attempt <= 2; attempt++) {
      const result = await this.callLLM(prompt, llmClient)
      if (result !== null) return result
      if (attempt === 1) {
        logger.info('LLM 调用失败，正在重试...')
        await new Promise(r => setTimeout(r, 1000))
      }
    }
    return null
  }

  /**
   * 从对话消息中提取摘要文本
   */
  private summarizeConversation(messages: Message[]): string {
    const recentMessages = messages.slice(-this.maxMessages)
    const lines: string[] = []

    for (const msg of recentMessages) {
      if (msg.role === 'user' || msg.role === 'assistant') {
        if (Array.isArray(msg.content)) {
          for (const block of msg.content) {
            if (block.type === 'text') {
              lines.push(`[${msg.role}]: ${block.text.substring(0, 500)}`)
              break
            }
          }
        }
      }
    }

    return lines.join('\n\n')
  }

  /**
   * 读取文件内容，不存在时返回空字符串
   */
  private async readFileSafe(filePath: string): Promise<string> {
    try {
      return await fs.readFile(filePath, 'utf-8')
    } catch {
      return ''
    }
  }

  /**
   * 调用 LLM 生成内容
   */
  private async callLLM(prompt: string, llmClient: LLMClient): Promise<string | null> {
    try {
      const callConfig: LLMCallConfig = {
        provider: (this.profileProvider || 'openai') as LLMProvider,
        model: this.profileModel || 'deepseek-v4-flash',
        maxTokens: this.maxTokens,
        messages: [{ role: 'user', content: [{ type: 'text' as const, text: prompt }] }],
      }
      const result = await llmClient.call(callConfig)

      const msg = result.message
      if (Array.isArray(msg.content)) {
        const textBlocks = msg.content.filter(
          (block) => block.type === 'text',
        ) as Array<{ type: 'text'; text: string }>
        return textBlocks.map(b => b.text).join('')
      }
      return null
    } catch (error) {
      logger.warn(`LLM 调用失败: ${error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }

  /**
   * 追加内容到画像文件末尾
   */
  private async appendToProfile(filePath: string, content: string): Promise<void> {
    const dir = path.dirname(filePath)
    await fs.mkdir(dir, { recursive: true })

    let existing = ''
    try {
      existing = await fs.readFile(filePath, 'utf-8')
    } catch { /* 文件不存在 */ }

    if (!existing.trim()) {
      await fs.writeFile(filePath, `# 项目画像\n\n## 观测记录\n${content}`, 'utf-8')
    } else {
      await fs.appendFile(filePath, content, 'utf-8')
    }
  }

  /**
   * 写入画像文件
   */
  private async writeProfile(filePath: string, content: string): Promise<void> {
    const dir = path.dirname(filePath)
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(filePath, content, 'utf-8')
  }

  /**
   * 检查是否有更新正在进行
   */
  isUpdating(): boolean {
    return this.updating
  }
}