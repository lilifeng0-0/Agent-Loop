/**
 * TopicSplitService — 话题分离服务
 *
 * 调用 LLM 分析会话消息，识别不同话题，
 * 返回话题分类结果供前端创建新会话。
 *
 * @module server/services/topic-split-service
 */

import type { LLMClient, LLMProvider } from '../../engine/llm/types.js'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('TopicSplitService')

/** 话题分离请求 */
interface TopicSplitRequest {
  /** 会话 ID */
  sessionId: string
  /** 消息列表 */
  messages: Array<{ id: string; role: string; content: string }>
}

/** 单个话题的消息分组 */
interface TopicGroup {
  /** 话题名称 */
  topicName: string
  /** 归属该话题的消息 ID 列表 */
  messageIds: string[]
  /** 话题摘要 */
  summary: string
}

/** 话题分离结果 */
interface TopicSplitResult {
  /** 是否需要分离 */
  needsSplit: boolean
  /** 话题分组列表 */
  topics: TopicGroup[]
  /** 原因说明 */
  reason?: string
}

/** 话题识别 Prompt 模板 */
const TOPIC_SPLIT_PROMPT = `你是一个话题分析专家。请分析以下对话消息，识别出不同的讨论话题。

## 输入消息

{messages}

## 输出要求

请以 JSON 格式返回分析结果，格式如下：
{
  "needsSplit": boolean,
  "topics": [
    {
      "topicName": "话题名称（简洁描述，5字以内）",
      "messageIds": ["消息ID列表"],
      "summary": "话题摘要（一句话概括）"
    }
  ],
  "reason": "不需要分离时的原因说明"
}

## 规则

1. 每条消息必须且只能归属到一个话题
2. 用户消息和紧随其后的 assistant 回复属于同一话题
3. 若所有消息讨论同一主题，设置 needsSplit=false
4. 话题名称应简洁明了，如"代码重构"、"性能优化"、"部署配置"
5. 若存在压缩摘要消息，将其归属到第一个话题
6. 至少识别出 2 个话题才设置 needsSplit=true

请直接返回 JSON，不要包含任何其他文字。`

/**
 * 话题分离服务
 *
 * 封装 LLM 话题识别逻辑，构造 Prompt 并解析返回结果。
 */
export class TopicSplitService {
  /** LLM 客户端 */
  private llmClient: LLMClient
  /** 当前模型名称 */
  private model: string
  /** LLM 提供商 */
  private provider: LLMProvider

  constructor(llmClient: LLMClient, model: string, provider: LLMProvider) {
    this.llmClient = llmClient
    this.model = model
    this.provider = provider
  }

  /**
   * 执行话题分离
   *
   * @param request - 话题分离请求
   * @returns 话题分离结果
   */
  async split(request: TopicSplitRequest): Promise<TopicSplitResult> {
    const { sessionId, messages } = request

    // 校验消息列表
    if (!messages || messages.length === 0) {
      return { needsSplit: false, topics: [], reason: '消息列表为空' }
    }

    // 构造话题识别 Prompt
    const prompt = this.buildPrompt(messages)

    try {
      // 调用 LLM
      const result = await this.llmClient.call({
        provider: this.provider,
        model: this.model,
        maxTokens: 4096,
        temperature: 0.3,
        systemPrompt: '你是一个话题分析专家。请严格按照 JSON 格式返回分析结果，不要包含任何其他文字。',
        messages: [{
          role: 'user',
          content: [{ type: 'text', text: prompt }],
          timestamp: Date.now(),
        }],
      })

      // 提取 LLM 返回的文本
      let responseText = ''
      for (const block of result.message.content) {
        if (block.type === 'text') {
          responseText += block.text
        }
      }

      // 解析 JSON
      return this.parseResponse(responseText, messages)
    } catch (error) {
      logger.error(`话题分离 LLM 调用失败 (sessionId=${sessionId}):`, error)
      return {
        needsSplit: false,
        topics: [],
        reason: '分析失败，请稍后重试',
      }
    }
  }

  /**
   * 构造话题识别 Prompt
   *
   * @param messages - 消息列表
   * @returns 填充后的 Prompt
   */
  private buildPrompt(messages: Array<{ id: string; role: string; content: string }>): string {
    const messageLines = messages
      .map((m) => `${m.role}: ${m.content.slice(0, 200)}`)
      .join('\n')

    return TOPIC_SPLIT_PROMPT.replace('{messages}', messageLines)
  }

  /**
   * 解析 LLM 返回的 JSON
   *
   * @param raw - LLM 返回的原始文本
   * @param messages - 原始消息列表（用于校验 messageIds 完整性）
   * @returns 话题分离结果
   */
  private parseResponse(
    raw: string,
    messages: Array<{ id: string; role: string; content: string }>,
  ): TopicSplitResult {
    try {
      // 尝试提取 JSON 部分（LLM 可能在 JSON 前后添加额外文字）
      const jsonMatch = raw.match(/\{[\s\S]*\}/)
      if (!jsonMatch) {
        return { needsSplit: false, topics: [], reason: '分析失败，请稍后重试' }
      }

      const parsed = JSON.parse(jsonMatch[0]) as {
        needsSplit?: boolean
        topics?: Array<{ topicName?: string; messageIds?: string[]; summary?: string }>
        reason?: string
      }

      // 校验 needsSplit
      if (!parsed.needsSplit || !Array.isArray(parsed.topics) || parsed.topics.length < 2) {
        return {
          needsSplit: false,
          topics: [],
          reason: parsed.reason ?? '话题统一，无需分离',
        }
      }

      // 校验并规范化 topics
      const allMessageIds = new Set(messages.map((m) => m.id))
      const topics: TopicGroup[] = parsed.topics
        .filter((t) => t.topicName && Array.isArray(t.messageIds) && t.messageIds!.length > 0)
        .map((t) => ({
          topicName: t.topicName!.slice(0, 20),
          messageIds: t.messageIds!.filter((id: string) => allMessageIds.has(id)),
          summary: t.summary ?? t.topicName!,
        }))
        .filter((t) => t.messageIds.length > 0)

      // 校验：至少 2 个话题
      if (topics.length < 2) {
        return {
          needsSplit: false,
          topics: [],
          reason: '话题统一，无需分离',
        }
      }

      // 处理未归属消息：分配到第一个话题
      const assignedIds = new Set(topics.flatMap((t) => t.messageIds))
      const unassignedMessages = messages.filter((m) => !assignedIds.has(m.id))
      if (unassignedMessages.length > 0 && topics.length > 0) {
        topics[0]!.messageIds.push(...unassignedMessages.map((m) => m.id))
      }

      return { needsSplit: true, topics }
    } catch (error) {
      logger.warn('话题分离 JSON 解析失败:', error)
      return {
        needsSplit: false,
        topics: [],
        reason: '分析失败，请稍后重试',
      }
    }
  }
}