/**
 * TopicSplitService 单元测试
 *
 * 测试话题分离服务的 split()、buildPrompt()、parseResponse() 方法，
 * 覆盖正常路径、异常路径和边界条件。
 *
 * @module tests/topic-split-service
 */

import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { TopicSplitService } from '../src/server/services/topic-split-service'
import type { LLMClient, LLMCallResult } from '../src/engine/llm/types'
import type { Message } from '../src/types/message'

// ===== Mock LLM 客户端 =====

/** 创建 Mock LLM 客户端，可自定义 call() 返回值 */
function createMockLLMClient(responseText: string): LLMClient {
  return {
    call: async (): Promise<LLMCallResult> => ({
      message: {
        role: 'assistant',
        content: [{ type: 'text' as const, text: responseText }],
        timestamp: Date.now(),
      } as Message,
      usage: { inputTokens: 100, outputTokens: 200 },
      stopReason: 'end_turn',
    }),
    stream: async function* () {
      yield { type: 'text-delta' as const, text: responseText }
    },
    getModelInfo: async () => ({ maxContextTokens: 128000, maxOutputTokens: 8192 }),
  }
}

/** 创建抛出异常的 Mock LLM 客户端 */
function createErrorLLMClient(error: Error): LLMClient {
  return {
    call: async (): Promise<LLMCallResult> => { throw error },
    stream: async function* () { throw error },
    getModelInfo: async () => ({ maxContextTokens: 128000, maxOutputTokens: 8192 }),
  }
}

// ===== 测试数据 =====

/** 标准消息列表（多话题） */
const MULTI_TOPIC_MESSAGES = [
  { id: 'msg-1', role: 'user', content: '帮我重构一下用户模块的代码' },
  { id: 'msg-2', role: 'assistant', content: '好的，我来帮你重构用户模块...' },
  { id: 'msg-3', role: 'user', content: '另外，部署配置怎么改？' },
  { id: 'msg-4', role: 'assistant', content: '部署配置需要修改 docker-compose.yml...' },
]

/** 单一话题消息列表 */
const SINGLE_TOPIC_MESSAGES = [
  { id: 'msg-1', role: 'user', content: '帮我写一个排序算法' },
  { id: 'msg-2', role: 'assistant', content: '好的，这是快速排序的实现...' },
]

/** 空消息列表 */
const EMPTY_MESSAGES: Array<{ id: string; role: string; content: string }> = []

/** 单条消息 */
const SINGLE_MESSAGE = [
  { id: 'msg-1', role: 'user', content: '你好' },
]

// ============================================================================
// 1. split() 方法测试
// ============================================================================

describe('TopicSplitService.split()', () => {
  describe('空消息列表', () => {
    it('消息列表为空时返回 needsSplit=false', async () => {
      const mockClient = createMockLLMClient('')
      const service = new TopicSplitService(mockClient, 'gpt-4o')

      const result = await service.split({ sessionId: 'test-session', messages: EMPTY_MESSAGES })

      assert.equal(result.needsSplit, false)
      assert.deepEqual(result.topics, [])
      assert.equal(result.reason, '消息列表为空')
    })

    it('消息列表为 undefined 时返回 needsSplit=false', async () => {
      const mockClient = createMockLLMClient('')
      const service = new TopicSplitService(mockClient, 'gpt-4o')

      const result = await service.split({
        sessionId: 'test-session',
        messages: undefined as unknown as Array<{ id: string; role: string; content: string }>,
      })

      assert.equal(result.needsSplit, false)
      assert.deepEqual(result.topics, [])
    })
  })

  describe('LLM 调用失败', () => {
    it('LLM 抛出异常时返回 needsSplit=false 和错误原因', async () => {
      const mockClient = createErrorLLMClient(new Error('Connection refused'))
      const service = new TopicSplitService(mockClient, 'gpt-4o')

      const result = await service.split({ sessionId: 'test-session', messages: MULTI_TOPIC_MESSAGES })

      assert.equal(result.needsSplit, false)
      assert.deepEqual(result.topics, [])
      assert.equal(result.reason, '分析失败，请稍后重试')
    })

    it('LLM 抛出超时异常时返回安全结果', async () => {
      const mockClient = createErrorLLMClient(new Error('Request timeout'))
      const service = new TopicSplitService(mockClient, 'gpt-4o')

      const result = await service.split({ sessionId: 'test-session', messages: MULTI_TOPIC_MESSAGES })

      assert.equal(result.needsSplit, false)
      assert.deepEqual(result.topics, [])
    })
  })

  describe('LLM 返回正常 JSON（需要分离）', () => {
    it('返回多个话题时 needsSplit=true，topics 包含正确分组', async () => {
      const llmResponse = JSON.stringify({
        needsSplit: true,
        topics: [
          { topicName: '代码重构', messageIds: ['msg-1', 'msg-2'], summary: '用户模块重构' },
          { topicName: '部署配置', messageIds: ['msg-3', 'msg-4'], summary: 'Docker 配置修改' },
        ],
      })
      const mockClient = createMockLLMClient(llmResponse)
      const service = new TopicSplitService(mockClient, 'gpt-4o')

      const result = await service.split({ sessionId: 'test-session', messages: MULTI_TOPIC_MESSAGES })

      assert.equal(result.needsSplit, true)
      assert.equal(result.topics.length, 2)
      assert.equal(result.topics[0]!.topicName, '代码重构')
      assert.deepEqual(result.topics[0]!.messageIds, ['msg-1', 'msg-2'])
      assert.equal(result.topics[1]!.topicName, '部署配置')
      assert.deepEqual(result.topics[1]!.messageIds, ['msg-3', 'msg-4'])
    })
  })

  describe('LLM 返回正常 JSON（不需要分离）', () => {
    it('needsSplit=false 时返回空 topics', async () => {
      const llmResponse = JSON.stringify({
        needsSplit: false,
        topics: [],
        reason: '话题统一，无需分离',
      })
      const mockClient = createMockLLMClient(llmResponse)
      const service = new TopicSplitService(mockClient, 'gpt-4o')

      const result = await service.split({ sessionId: 'test-session', messages: SINGLE_TOPIC_MESSAGES })

      assert.equal(result.needsSplit, false)
      assert.deepEqual(result.topics, [])
      assert.equal(result.reason, '话题统一，无需分离')
    })
  })

  describe('LLM 返回带额外文字的 JSON', () => {
    it('前后有额外文字时仍能正确解析', async () => {
      const llmResponse = `以下是分析结果：
{
  "needsSplit": true,
  "topics": [
    { "topicName": "代码重构", "messageIds": ["msg-1", "msg-2"], "summary": "重构" },
    { "topicName": "部署配置", "messageIds": ["msg-3", "msg-4"], "summary": "部署" }
  ]
}
希望对你有帮助！`
      const mockClient = createMockLLMClient(llmResponse)
      const service = new TopicSplitService(mockClient, 'gpt-4o')

      const result = await service.split({ sessionId: 'test-session', messages: MULTI_TOPIC_MESSAGES })

      assert.equal(result.needsSplit, true)
      assert.equal(result.topics.length, 2)
    })
  })

  describe('未归属消息处理', () => {
    it('未归属消息应分配到第一个话题', async () => {
      const llmResponse = JSON.stringify({
        needsSplit: true,
        topics: [
          { topicName: '代码重构', messageIds: ['msg-1'], summary: '重构' },
          { topicName: '部署配置', messageIds: ['msg-3'], summary: '部署' },
        ],
      })
      const mockClient = createMockLLMClient(llmResponse)
      const service = new TopicSplitService(mockClient, 'gpt-4o')

      const result = await service.split({ sessionId: 'test-session', messages: MULTI_TOPIC_MESSAGES })

      assert.equal(result.needsSplit, true)
      // msg-2 和 msg-4 未被归属，应分配到第一个话题
      assert.ok(result.topics[0]!.messageIds.includes('msg-2'))
      assert.ok(result.topics[0]!.messageIds.includes('msg-4'))
    })
  })

  describe('无效 messageId 过滤', () => {
    it('LLM 返回不存在的 messageId 时应被过滤', async () => {
      const llmResponse = JSON.stringify({
        needsSplit: true,
        topics: [
          { topicName: '代码重构', messageIds: ['msg-1', 'msg-nonexistent'], summary: '重构' },
          { topicName: '部署配置', messageIds: ['msg-3', 'msg-also-fake'], summary: '部署' },
        ],
      })
      const mockClient = createMockLLMClient(llmResponse)
      const service = new TopicSplitService(mockClient, 'gpt-4o')

      const result = await service.split({ sessionId: 'test-session', messages: MULTI_TOPIC_MESSAGES })

      assert.equal(result.needsSplit, true)
      // 不存在的 ID 应被过滤
      assert.ok(!result.topics[0]!.messageIds.includes('msg-nonexistent'))
      assert.ok(!result.topics[1]!.messageIds.includes('msg-also-fake'))
      // 有效 ID 应保留
      assert.ok(result.topics[0]!.messageIds.includes('msg-1'))
      assert.ok(result.topics[1]!.messageIds.includes('msg-3'))
    })
  })
})

// ============================================================================
// 2. buildPrompt() 间接测试（通过 split() 调用）
// ============================================================================

describe('TopicSplitService buildPrompt()', () => {
  it('Prompt 应包含消息内容', async () => {
    // 通过捕获 LLM 调用参数间接验证 buildPrompt
    let capturedPrompt = ''
    const mockClient: LLMClient = {
      call: async (config) => {
        // 提取 user message 的 content
        for (const msg of config.messages) {
          for (const block of msg.content) {
            if (block.type === 'text') {
              capturedPrompt = block.text
            }
          }
        }
        return {
          message: {
            role: 'assistant',
            content: [{ type: 'text' as const, text: '{"needsSplit":false,"topics":[],"reason":"统一"}' }],
            timestamp: Date.now(),
          } as Message,
          usage: { inputTokens: 100, outputTokens: 200 },
          stopReason: 'end_turn',
        }
      },
      stream: async function* () {},
      getModelInfo: async () => ({ maxContextTokens: 128000 }),
    }
    const service = new TopicSplitService(mockClient, 'gpt-4o')

    await service.split({ sessionId: 'test-session', messages: SINGLE_TOPIC_MESSAGES })

    // Prompt 应包含消息内容
    assert.ok(capturedPrompt.includes('帮我写一个排序算法'))
    assert.ok(capturedPrompt.includes('好的，这是快速排序的实现'))
    // Prompt 应包含角色标识
    assert.ok(capturedPrompt.includes('user:'))
    assert.ok(capturedPrompt.includes('assistant:'))
  })

  it('消息内容应被截断到 200 字符', async () => {
    let capturedPrompt = ''
    const longContent = 'A'.repeat(500)
    const mockClient: LLMClient = {
      call: async (config) => {
        for (const msg of config.messages) {
          for (const block of msg.content) {
            if (block.type === 'text') {
              capturedPrompt = block.text
            }
          }
        }
        return {
          message: {
            role: 'assistant',
            content: [{ type: 'text' as const, text: '{"needsSplit":false,"topics":[]}' }],
            timestamp: Date.now(),
          } as Message,
          usage: { inputTokens: 100, outputTokens: 200 },
          stopReason: 'end_turn',
        }
      },
      stream: async function* () {},
      getModelInfo: async () => ({ maxContextTokens: 128000 }),
    }
    const service = new TopicSplitService(mockClient, 'gpt-4o')

    await service.split({
      sessionId: 'test-session',
      messages: [{ id: 'msg-1', role: 'user', content: longContent }],
    })

    // 消息内容在 Prompt 中应被截断到 200 字符（加上 "user: " 前缀）
    const contentLine = capturedPrompt.split('\n').find(line => line.startsWith('user:'))!
    // "user: " 占 6 字符，内容部分应不超过 200 字符
    assert.ok(contentLine.length <= 206, `内容行长度 ${contentLine.length} 应 <= 206`)
  })

  it('LLM 调用应使用正确的 systemPrompt', async () => {
    let capturedSystemPrompt = ''
    const mockClient: LLMClient = {
      call: async (config) => {
        capturedSystemPrompt = config.systemPrompt ?? ''
        return {
          message: {
            role: 'assistant',
            content: [{ type: 'text' as const, text: '{"needsSplit":false,"topics":[]}' }],
            timestamp: Date.now(),
          } as Message,
          usage: { inputTokens: 100, outputTokens: 200 },
          stopReason: 'end_turn',
        }
      },
      stream: async function* () {},
      getModelInfo: async () => ({ maxContextTokens: 128000 }),
    }
    const service = new TopicSplitService(mockClient, 'gpt-4o')

    await service.split({ sessionId: 'test-session', messages: SINGLE_TOPIC_MESSAGES })

    assert.ok(capturedSystemPrompt.includes('话题分析专家'))
    assert.ok(capturedSystemPrompt.includes('JSON'))
  })
})

// ============================================================================
// 3. parseResponse() 间接测试（通过 split() 调用）
// ============================================================================

describe('TopicSplitService parseResponse()', () => {
  describe('正常 JSON 解析', () => {
    it('正确解析多话题结果', async () => {
      const llmResponse = JSON.stringify({
        needsSplit: true,
        topics: [
          { topicName: '代码重构', messageIds: ['msg-1', 'msg-2'], summary: '重构用户模块' },
          { topicName: '性能优化', messageIds: ['msg-3', 'msg-4'], summary: '优化查询性能' },
        ],
      })
      const mockClient = createMockLLMClient(llmResponse)
      const service = new TopicSplitService(mockClient, 'gpt-4o')

      const result = await service.split({ sessionId: 'test-session', messages: MULTI_TOPIC_MESSAGES })

      assert.equal(result.needsSplit, true)
      assert.equal(result.topics.length, 2)
      assert.equal(result.topics[0]!.summary, '重构用户模块')
      assert.equal(result.topics[1]!.summary, '优化查询性能')
    })

    it('topicName 应被截断到 20 字符', async () => {
      const longName = '这是一个非常非常长的话题名称超过了二十个字符的限制'
      const llmResponse = JSON.stringify({
        needsSplit: true,
        topics: [
          { topicName: longName, messageIds: ['msg-1', 'msg-2'], summary: '摘要' },
          { topicName: '短名', messageIds: ['msg-3', 'msg-4'], summary: '摘要' },
        ],
      })
      const mockClient = createMockLLMClient(llmResponse)
      const service = new TopicSplitService(mockClient, 'gpt-4o')

      const result = await service.split({ sessionId: 'test-session', messages: MULTI_TOPIC_MESSAGES })

      assert.equal(result.needsSplit, true)
      assert.ok(result.topics[0]!.topicName.length <= 20)
    })
  })

  describe('格式错误 JSON', () => {
    it('完全无效的 JSON 返回 needsSplit=false', async () => {
      const mockClient = createMockLLMClient('这不是JSON')
      const service = new TopicSplitService(mockClient, 'gpt-4o')

      const result = await service.split({ sessionId: 'test-session', messages: MULTI_TOPIC_MESSAGES })

      assert.equal(result.needsSplit, false)
      assert.deepEqual(result.topics, [])
      assert.equal(result.reason, '分析失败，请稍后重试')
    })

    it('空字符串返回 needsSplit=false', async () => {
      const mockClient = createMockLLMClient('')
      const service = new TopicSplitService(mockClient, 'gpt-4o')

      const result = await service.split({ sessionId: 'test-session', messages: MULTI_TOPIC_MESSAGES })

      assert.equal(result.needsSplit, false)
      assert.deepEqual(result.topics, [])
    })

    it('部分 JSON（缺少闭合括号）返回 needsSplit=false', async () => {
      const mockClient = createMockLLMClient('{"needsSplit": true, "topics": [')
      const service = new TopicSplitService(mockClient, 'gpt-4o')

      const result = await service.split({ sessionId: 'test-session', messages: MULTI_TOPIC_MESSAGES })

      assert.equal(result.needsSplit, false)
      assert.deepEqual(result.topics, [])
    })
  })

  describe('缺少必要字段', () => {
    it('缺少 needsSplit 字段时返回 needsSplit=false', async () => {
      const llmResponse = JSON.stringify({
        topics: [
          { topicName: '话题A', messageIds: ['msg-1'], summary: '摘要A' },
          { topicName: '话题B', messageIds: ['msg-3'], summary: '摘要B' },
        ],
      })
      const mockClient = createMockLLMClient(llmResponse)
      const service = new TopicSplitService(mockClient, 'gpt-4o')

      const result = await service.split({ sessionId: 'test-session', messages: MULTI_TOPIC_MESSAGES })

      assert.equal(result.needsSplit, false)
    })

    it('topics 不是数组时返回 needsSplit=false', async () => {
      const llmResponse = JSON.stringify({
        needsSplit: true,
        topics: 'not-an-array',
      })
      const mockClient = createMockLLMClient(llmResponse)
      const service = new TopicSplitService(mockClient, 'gpt-4o')

      const result = await service.split({ sessionId: 'test-session', messages: MULTI_TOPIC_MESSAGES })

      assert.equal(result.needsSplit, false)
    })

    it('topics 少于 2 个时返回 needsSplit=false', async () => {
      const llmResponse = JSON.stringify({
        needsSplit: true,
        topics: [
          { topicName: '唯一话题', messageIds: ['msg-1'], summary: '摘要' },
        ],
      })
      const mockClient = createMockLLMClient(llmResponse)
      const service = new TopicSplitService(mockClient, 'gpt-4o')

      const result = await service.split({ sessionId: 'test-session', messages: MULTI_TOPIC_MESSAGES })

      assert.equal(result.needsSplit, false)
      assert.equal(result.reason, '话题统一，无需分离')
    })

    it('topic 缺少 topicName 时应被过滤', async () => {
      const llmResponse = JSON.stringify({
        needsSplit: true,
        topics: [
          { messageIds: ['msg-1'], summary: '无名称话题' },
          { topicName: '有效话题', messageIds: ['msg-3'], summary: '摘要' },
        ],
      })
      const mockClient = createMockLLMClient(llmResponse)
      const service = new TopicSplitService(mockClient, 'gpt-4o')

      const result = await service.split({ sessionId: 'test-session', messages: MULTI_TOPIC_MESSAGES })

      // 过滤后只剩 1 个有效话题，不足 2 个
      assert.equal(result.needsSplit, false)
    })

    it('topic 缺少 messageIds 时应被过滤', async () => {
      const llmResponse = JSON.stringify({
        needsSplit: true,
        topics: [
          { topicName: '话题A', summary: '摘要' },
          { topicName: '话题B', messageIds: ['msg-3'], summary: '摘要' },
        ],
      })
      const mockClient = createMockLLMClient(llmResponse)
      const service = new TopicSplitService(mockClient, 'gpt-4o')

      const result = await service.split({ sessionId: 'test-session', messages: MULTI_TOPIC_MESSAGES })

      assert.equal(result.needsSplit, false)
    })

    it('topic 缺少 summary 时使用 topicName 作为摘要', async () => {
      const llmResponse = JSON.stringify({
        needsSplit: true,
        topics: [
          { topicName: '代码重构', messageIds: ['msg-1', 'msg-2'] },
          { topicName: '部署配置', messageIds: ['msg-3', 'msg-4'] },
        ],
      })
      const mockClient = createMockLLMClient(llmResponse)
      const service = new TopicSplitService(mockClient, 'gpt-4o')

      const result = await service.split({ sessionId: 'test-session', messages: MULTI_TOPIC_MESSAGES })

      assert.equal(result.needsSplit, true)
      assert.equal(result.topics[0]!.summary, '代码重构')
      assert.equal(result.topics[1]!.summary, '部署配置')
    })
  })

  describe('needsSplit=false', () => {
    it('needsSplit=false 时返回空 topics 和 reason', async () => {
      const llmResponse = JSON.stringify({
        needsSplit: false,
        topics: [],
        reason: '所有消息讨论同一主题',
      })
      const mockClient = createMockLLMClient(llmResponse)
      const service = new TopicSplitService(mockClient, 'gpt-4o')

      const result = await service.split({ sessionId: 'test-session', messages: SINGLE_TOPIC_MESSAGES })

      assert.equal(result.needsSplit, false)
      assert.deepEqual(result.topics, [])
      assert.equal(result.reason, '所有消息讨论同一主题')
    })

    it('needsSplit=false 且无 reason 时使用默认 reason', async () => {
      const llmResponse = JSON.stringify({
        needsSplit: false,
        topics: [],
      })
      const mockClient = createMockLLMClient(llmResponse)
      const service = new TopicSplitService(mockClient, 'gpt-4o')

      const result = await service.split({ sessionId: 'test-session', messages: SINGLE_TOPIC_MESSAGES })

      assert.equal(result.needsSplit, false)
      assert.equal(result.reason, '话题统一，无需分离')
    })
  })
})

// ============================================================================
// 4. 边界条件测试
// ============================================================================

describe('TopicSplitService 边界条件', () => {
  it('单条消息应返回 needsSplit=false', async () => {
    const llmResponse = JSON.stringify({
      needsSplit: false,
      topics: [],
      reason: '消息太少，无需分离',
    })
    const mockClient = createMockLLMClient(llmResponse)
    const service = new TopicSplitService(mockClient, 'gpt-4o')

    const result = await service.split({ sessionId: 'test-session', messages: SINGLE_MESSAGE })

    assert.equal(result.needsSplit, false)
  })

  it('大量消息时应正常处理', async () => {
    // 构造 100 条消息
    const manyMessages = Array.from({ length: 100 }, (_, i) => ({
      id: `msg-${i}`,
      role: i % 2 === 0 ? 'user' as const : 'assistant' as const,
      content: `消息内容 ${i}`,
    }))

    const llmResponse = JSON.stringify({
      needsSplit: true,
      topics: [
        { topicName: '话题A', messageIds: manyMessages.filter((_, i) => i < 50).map(m => m.id), summary: '前半部分' },
        { topicName: '话题B', messageIds: manyMessages.filter((_, i) => i >= 50).map(m => m.id), summary: '后半部分' },
      ],
    })
    const mockClient = createMockLLMClient(llmResponse)
    const service = new TopicSplitService(mockClient, 'gpt-4o')

    const result = await service.split({ sessionId: 'test-session', messages: manyMessages })

    assert.equal(result.needsSplit, true)
    assert.equal(result.topics.length, 2)
    assert.equal(result.topics[0]!.messageIds.length, 50)
    assert.equal(result.topics[1]!.messageIds.length, 50)
  })

  it('所有 messageIds 无效时返回 needsSplit=false', async () => {
    const llmResponse = JSON.stringify({
      needsSplit: true,
      topics: [
        { topicName: '话题A', messageIds: ['fake-1', 'fake-2'], summary: '摘要' },
        { topicName: '话题B', messageIds: ['fake-3', 'fake-4'], summary: '摘要' },
      ],
    })
    const mockClient = createMockLLMClient(llmResponse)
    const service = new TopicSplitService(mockClient, 'gpt-4o')

    const result = await service.split({ sessionId: 'test-session', messages: MULTI_TOPIC_MESSAGES })

    // 所有 messageId 被过滤后，topics 为空，不足 2 个
    assert.equal(result.needsSplit, false)
  })

  it('LLM 返回多个 text block 时应拼接', async () => {
    const mockClient: LLMClient = {
      call: async (): Promise<LLMCallResult> => ({
        message: {
          role: 'assistant',
          content: [
            { type: 'text' as const, text: '{"needsSplit":' },
            { type: 'text' as const, text: 'true,"topics":[' },
            { type: 'text' as const, text: '{"topicName":"A","messageIds":["msg-1","msg-2"],"summary":"a"},' },
            { type: 'text' as const, text: '{"topicName":"B","messageIds":["msg-3","msg-4"],"summary":"b"}' },
            { type: 'text' as const, text: ']}' },
          ],
          timestamp: Date.now(),
        } as Message,
        usage: { inputTokens: 100, outputTokens: 200 },
        stopReason: 'end_turn',
      }),
      stream: async function* () {},
      getModelInfo: async () => ({ maxContextTokens: 128000 }),
    }
    const service = new TopicSplitService(mockClient, 'gpt-4o')

    const result = await service.split({ sessionId: 'test-session', messages: MULTI_TOPIC_MESSAGES })

    assert.equal(result.needsSplit, true)
    assert.equal(result.topics.length, 2)
  })
})