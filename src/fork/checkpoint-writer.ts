/**
 * CheckpointWriterAgent — Checkpoint Writer Agent
 *
 * 以 Fork Agent 方式运行的后台 Agent，负责在对话过程中
 * 定期写入 checkpoint 文件（checkpoint.md、MEMORY.md、notes.md）。
 *
 * 使用 ForkContext 构建 LLM 请求，利用 KV Cache 共享降低 token 开销。
 * 支持原子写入和超时控制（2 分钟）。
 *
 * @module fork/checkpoint-writer
 */

import { writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import type { LLMClient, LLMCallConfig } from '../engine/llm/types.js'
import type { Message } from '../types/message.js'

import type {
  CheckpointArtifacts,
  ForkContext,
  StructuredCheckpoint,
} from './types.js'
import { getConfig } from '../config/loader.js'

const _forkConfig = getConfig().fork

const DEFAULT_MAX_DURATION = _forkConfig.checkpointMaxDuration

const DEFAULT_MAX_TOKENS = _forkConfig.checkpointMaxTokens

/** 文本截断长度：消息摘要 */
const MESSAGE_SUMMARY_TRUNCATE = 500

/** 列表截断长度：步骤 */
const STEPS_TRUNCATE = 20

/** 列表截断长度：决策 */
const DECISIONS_TRUNCATE = 10

/**
 * Checkpoint Writer Agent
 *
 * 后台运行的 Fork Agent，负责生成 checkpoint 产出物。
 * 使用 ForkContext 继承父 Agent 的上下文，利用 KV Cache 共享。
 */
export class CheckpointWriterAgent {
  /** Fork 上下文 */
  private forkContext: ForkContext
  /** LLM 客户端 */
  private llmClient: LLMClient
  /** 工作目录 */
  private workingDirectory: string
  /** 最大执行时间（毫秒） */
  private maxDuration: number

  constructor(
    forkContext: ForkContext,
    llmClient: LLMClient,
    workingDirectory: string,
    maxDuration: number = DEFAULT_MAX_DURATION,
  ) {
    this.forkContext = forkContext
    this.llmClient = llmClient
    this.workingDirectory = workingDirectory
    this.maxDuration = maxDuration
  }

  /**
   * 执行 Checkpoint 写入
   *
   * 使用 ForkContext 构建 LLM 请求，调用 LLM 生成 checkpoint 内容，
   * 解析产出物并原子写入文件。
   *
   * @returns Checkpoint 产出物
   * @throws 超时或 LLM 调用失败时抛出错误
   */
  async execute(): Promise<CheckpointArtifacts> {
    const startTime = Date.now()

    try {
      // 1. 构建 LLM 请求（使用 ForkContext）
      const callConfig = this.buildCallConfig()

      // 2. 调用 LLM 生成 checkpoint 内容（带超时）
      const result = await this.callLLMWithTimeout(callConfig, startTime)

      // 3. 解析产出物
      const artifacts = this.parseArtifacts(result)

      // 4. 生成结构化 Checkpoint
      artifacts.structured = this.buildStructuredCheckpoint()

      // 5. 将结构化 Checkpoint 序列化为 JSON 附加到 checkpointMd
      const structuredJson = JSON.stringify(artifacts.structured, null, 2)
      artifacts.checkpointMd += `\n\n<!-- structured-checkpoint\n${structuredJson}\n-->`

      // 6. 写入文件
      await this.writeArtifacts(artifacts)

      return artifacts
    } catch (error) {
      // 写入失败，保留上次 checkpoint
      throw error
    }
  }

  /**
   * 构建 LLM 调用配置
   *
   * 使用 ForkContext 继承父 Agent 的 system prompt、tools 和 messages。
   */
  private buildCallConfig(): LLMCallConfig {
    const systemPrompt = this.buildCheckpointSystemPrompt()
    const messages = this.forkContext.inheritedMessages

    return {
      provider: this.forkContext.model.providerID as 'anthropic' | 'openai',
      model: this.forkContext.model.modelID,
      maxTokens: DEFAULT_MAX_TOKENS,
      systemPrompt,
      messages,
      tools: Array.from(this.forkContext.tools.values()),
      stream: false,
    }
  }

  /**
   * 构建 Checkpoint 系统提示词
   *
   * 指导 LLM 生成 checkpoint.md（11 个 section）、
   * MEMORY.md（4 个 section）和 notes.md。
   */
  private buildCheckpointSystemPrompt(): string {
    return `You are a Checkpoint Writer Agent. Your task is to analyze the conversation and produce:

1. **checkpoint.md** — with the following 11 sections:
   - Session Info
   - Current Task
   - Progress Summary
   - Key Decisions
   - Files Modified
   - Errors Encountered
   - Pending Items
   - Context Window State
   - Tool Usage Summary
   - User Preferences
   - Next Steps

2. **MEMORY.md** — with the following 4 sections:
   - Project Context
   - Technical Decisions
   - User Preferences
   - Important Patterns

3. **notes.md** — temporary notes in any format

Output each file's content wrapped in markdown code blocks with the filename as the header. Use the following format:

\`\`\`checkpoint.md
# Checkpoint
... content ...
\`\`\`

\`\`\`MEMORY.md
# Memory
... content ...
\`\`\`

\`\`\`notes.md
# Notes
... content ...
\`\`\``
  }

  /**
   * 构建结构化 Checkpoint
   *
   * 从 ForkContext 的 inheritedMessages 中提取意图、约束、步骤等信息，
   * 生成 StructuredCheckpoint 对象，供 rebuild 时恢复上下文。
   */
  private buildStructuredCheckpoint(): StructuredCheckpoint {
    const messages = this.forkContext.inheritedMessages
    const timestamp = Date.now()

    // 从消息中提取信息
    const userMessages = messages.filter(m => m.role === 'user')
    const assistantMessages = messages.filter(m => m.role === 'assistant')

    // 提取当前意图（最后一条用户消息的文本内容）
    const currentIntent = this.extractTextFromMessage(
      userMessages[userMessages.length - 1],
    ) || '未知意图'

    // 提取下一步动作（最后一条助手消息的文本内容）
    const nextAction = this.extractTextFromMessage(
      assistantMessages[assistantMessages.length - 1],
    ) || '继续执行'

    // 提取约束（从 system prompt 中提取）
    const constraints = this.extractConstraints()

    // 提取任务树（简化实现）
    const taskTree = '主任务（进行中）'

    // 提取已完成步骤和待处理步骤
    const { completedSteps, pendingSteps } = this.extractSteps(messages)

    // 提取关键决策
    const decisions = this.extractDecisions(messages)

    // 提取遇到的问题
    const issues = this.extractIssues(messages)

    // 提取用户偏好
    const userPreferences = this.extractUserPreferences(messages)

    // 生成上下文摘要
    const contextSummary = this.buildContextSummary(messages)

    return {
      currentIntent,
      nextAction,
      constraints,
      taskTree,
      completedSteps,
      pendingSteps,
      decisions,
      issues,
      userPreferences,
      contextSummary,
      timestamp,
    }
  }

  /**
   * 从消息中提取文本内容
   */
  private extractTextFromMessage(message: Message | undefined): string {
    if (!message) return ''
    const textParts: string[] = []
    for (const block of message.content) {
      if (block.type === 'text') {
        textParts.push(block.text)
      }
    }
    return textParts.join('\n').slice(0, MESSAGE_SUMMARY_TRUNCATE)
  }

  /**
   * 从 ForkContext 的 system prompt 中提取约束
   */
  private extractConstraints(): string[] {
    const constraints: string[] = []
    const systemLines = this.forkContext.system

    for (const line of systemLines) {
      // 提取包含"约束"、"限制"、"必须"等关键词的行
      if (/约束|限制|必须|禁止|不允许|不能/.test(line)) {
        constraints.push(line.trim())
      }
    }

    // 从权限规则中提取约束
    const denyTools = this.forkContext.parentPermission.deny
    if (denyTools.length > 0) {
      constraints.push(`禁止使用的工具: ${denyTools.join(', ')}`)
    }

    return constraints.length > 0 ? constraints : ['无特殊约束']
  }

  /**
   * 从消息中提取已完成步骤和待处理步骤
   */
  private extractSteps(messages: Message[]): {
    completedSteps: string[]
    pendingSteps: string[]
  } {
    const completedSteps: string[] = []
    const pendingSteps: string[] = []

    for (const msg of messages) {
      if (msg.role === 'assistant') {
        for (const block of msg.content) {
          if (block.type === 'text') {
            const text = block.text
            // 提取已完成步骤（包含"完成"、"成功"、"已"等关键词的句子）
            const completedMatches = text.match(/[^。！？\n]*(?:完成|成功|已[经]?)\s*[^。！？\n]*/g)
            if (completedMatches) {
              completedSteps.push(...completedMatches.map(s => s.trim()).filter(s => s.length > 0))
            }
            // 提取待处理步骤（包含"需要"、"待"、"接下来"等关键词的句子）
            const pendingMatches = text.match(/[^。！？\n]*(?:需要|待|接下来|将要|计划)\s*[^。！？\n]*/g)
            if (pendingMatches) {
              pendingSteps.push(...pendingMatches.map(s => s.trim()).filter(s => s.length > 0))
            }
          }
        }
      }
    }

    return {
      completedSteps: completedSteps.length > 0 ? completedSteps.slice(0, STEPS_TRUNCATE) : ['（无已完成步骤记录）'],
      pendingSteps: pendingSteps.length > 0 ? pendingSteps.slice(0, STEPS_TRUNCATE) : ['（无待处理步骤记录）'],
    }
  }

  /**
   * 从消息中提取关键决策
   */
  private extractDecisions(messages: Message[]): string[] {
    const decisions: string[] = []

    for (const msg of messages) {
      if (msg.role === 'assistant') {
        for (const block of msg.content) {
          if (block.type === 'text') {
            const text = block.text
            const decisionMatches = text.match(/[^。！？\n]*(?:决定|选择|采用|使用)\s*[^。！？\n]*/g)
            if (decisionMatches) {
              decisions.push(...decisionMatches.map(s => s.trim()).filter(s => s.length > 0))
            }
          }
        }
      }
    }

    return decisions.length > 0 ? decisions.slice(0, DECISIONS_TRUNCATE) : []
  }

  /**
   * 从消息中提取遇到的问题
   */
  private extractIssues(messages: Message[]): string[] {
    const issues: string[] = []

    for (const msg of messages) {
      if (msg.role === 'assistant') {
        for (const block of msg.content) {
          if (block.type === 'text') {
            const text = block.text
            const issueMatches = text.match(/[^。！？\n]*(?:错误|失败|问题|异常|警告)\s*[^。！？\n]*/g)
            if (issueMatches) {
              issues.push(...issueMatches.map(s => s.trim()).filter(s => s.length > 0))
            }
          }
        }
      }
    }

    return issues.length > 0 ? issues.slice(0, 10) : []
  }

  /**
   * 从消息中提取用户偏好
   */
  private extractUserPreferences(messages: Message[]): string[] {
    const preferences: string[] = []

    for (const msg of messages) {
      if (msg.role === 'user') {
        for (const block of msg.content) {
          if (block.type === 'text') {
            const text = block.text
            const prefMatches = text.match(/[^。！？\n]*(?:偏好|喜欢|希望|要求|不要|避免)\s*[^。！？\n]*/g)
            if (prefMatches) {
              preferences.push(...prefMatches.map(s => s.trim()).filter(s => s.length > 0))
            }
          }
        }
      }
    }

    return preferences.length > 0 ? preferences.slice(0, 10) : []
  }

  /**
   * 构建上下文摘要
   */
  private buildContextSummary(messages: Message[]): string {
    const userCount = messages.filter(m => m.role === 'user').length
    const assistantCount = messages.filter(m => m.role === 'assistant').length
    const toolResultCount = messages.filter(m =>
      m.content.some(b => b.type === 'tool_result'),
    ).length

    return `对话轮次: 用户${userCount}条, 助手${assistantCount}条, 工具结果${toolResultCount}条。共${messages.length}条消息。`
  }

  /**
   * 调用 LLM，带超时控制
   */
  private async callLLMWithTimeout(
    callConfig: LLMCallConfig,
    startTime: number,
  ): Promise<string> {
    const remainingTime = this.maxDuration - (Date.now() - startTime)
    if (remainingTime <= 0) {
      throw new Error('Checkpoint Writer 执行超时')
    }

    let timeoutId: ReturnType<typeof setTimeout> | undefined
    const callPromise = this.llmClient.call(callConfig)
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => {
        reject(new Error(`Checkpoint Writer 执行超时（${this.maxDuration}ms）`))
      }, remainingTime)
    })

    try {
      const result = await Promise.race([callPromise, timeoutPromise])

      // 提取文本内容
      const textContent = result.message.content
        .filter(block => block.type === 'text')
        .map(block => block.type === 'text' ? block.text : '')
        .join('')

      return textContent
    } finally {
      // 成功时清理超时定时器
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId)
      }
    }
  }

  /**
   * 解析 LLM 输出为 Checkpoint 产出物
   *
   * 从 LLM 输出中提取 checkpoint.md、MEMORY.md 和 notes.md 的内容。
   */
  private parseArtifacts(llmOutput: string): CheckpointArtifacts {
    // 默认产出物
    const artifacts: CheckpointArtifacts = {
      checkpointMd: '',
      memoryMd: '',
      notesMd: '',
    }

    // 使用正则提取代码块
    const checkpointMatch = llmOutput.match(/```checkpoint\.md\n([\s\S]*?)```/)
    const memoryMatch = llmOutput.match(/```MEMORY\.md\n([\s\S]*?)```/)
    const notesMatch = llmOutput.match(/```notes\.md\n([\s\S]*?)```/)

    if (checkpointMatch?.[1]) {
      artifacts.checkpointMd = checkpointMatch[1].trim()
    }
    if (memoryMatch?.[1]) {
      artifacts.memoryMd = memoryMatch[1].trim()
    }
    if (notesMatch?.[1]) {
      artifacts.notesMd = notesMatch[1].trim()
    }

    // 如果正则提取失败，尝试简单的分隔符解析
    if (!artifacts.checkpointMd && !artifacts.memoryMd && !artifacts.notesMd) {
      const parts = llmOutput.split(/---+/)
      if (parts.length >= 3) {
        artifacts.checkpointMd = parts[0]?.trim() ?? ''
        artifacts.memoryMd = parts[1]?.trim() ?? ''
        artifacts.notesMd = parts[2]?.trim() ?? ''
      } else {
        // 全部作为 checkpoint 内容
        artifacts.checkpointMd = llmOutput.trim()
        artifacts.memoryMd = '# Memory\n\n（自动生成失败）'
        artifacts.notesMd = '# Notes\n\n（自动生成失败）'
      }
    }

    return artifacts
  }

  /**
   * 写入产出文件
   *
   * 使用原子写入：先写 .tmp 临时文件，再 rename。
   * 写入失败时保留上次成功的 checkpoint 文件。
   */
  private async writeArtifacts(artifacts: CheckpointArtifacts): Promise<void> {
    const dir = this.workingDirectory

    await this.atomicWrite(join(dir, 'checkpoint.md'), artifacts.checkpointMd)
    await this.atomicWrite(join(dir, 'MEMORY.md'), artifacts.memoryMd)
    await this.atomicWrite(join(dir, 'notes.md'), artifacts.notesMd)
  }

  /**
   * 原子写入文件
   *
   * 先写入临时文件，再 rename 为目标文件。
   * 确保文件写入的原子性，避免写入中断导致文件损坏。
   */
  private async atomicWrite(filePath: string, content: string): Promise<void> {
    const tmpPath = filePath + '.tmp'
    await writeFile(tmpPath, content, 'utf-8')
    await rename(tmpPath, filePath)
  }
}