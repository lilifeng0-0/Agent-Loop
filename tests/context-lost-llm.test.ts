/**
 * extractMessagesFromLogs 和 detectContextLostLLM 单元测试
 *
 * 验证从执行日志中提取消息和 LLM 语义判断上下文丢失的功能。
 *
 * @module tests/context-lost-llm
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { extractMessagesFromLogs, detectContextLostLLM } from '../src/evolution/feedback/implicit-collector.js'
import type { ExecutionEvent } from '../src/types/context.js'
import type { Message } from '../src/types/message.js'

describe('extractMessagesFromLogs', () => {
  it('应从 message-sent 事件中提取 Message', () => {
    const message: Message = {
      role: 'user',
      content: [{ type: 'text', text: '你好' }],
    }
    const logs: ExecutionEvent[] = [
      {
        eventType: 'message-sent',
        timestamp: Date.now(),
        input: undefined,
        output: message,
        skillId: 'test',
      },
    ]
    const result = extractMessagesFromLogs(logs)
    assert.equal(result.length, 1)
    assert.equal(result[0]!.role, 'user')
  })

  it('应从 message-received 事件中提取 Message', () => {
    const message: Message = {
      role: 'assistant',
      content: [{ type: 'text', text: '你好！' }],
    }
    const logs: ExecutionEvent[] = [
      {
        eventType: 'message-received',
        timestamp: Date.now(),
        input: undefined,
        output: message,
        skillId: 'test',
      },
    ]
    const result = extractMessagesFromLogs(logs)
    assert.equal(result.length, 1)
    assert.equal(result[0]!.role, 'assistant')
  })

  it('应跳过非消息事件', () => {
    const logs: ExecutionEvent[] = [
      {
        eventType: 'tool-execute',
        timestamp: Date.now(),
        input: undefined,
        output: undefined,
        skillId: 'test',
      },
    ]
    const result = extractMessagesFromLogs(logs)
    assert.equal(result.length, 0)
  })

  it('应跳过 output 不是 Message 的事件', () => {
    const logs: ExecutionEvent[] = [
      {
        eventType: 'message-sent',
        timestamp: Date.now(),
        input: undefined,
        output: 'not a message',
        skillId: 'test',
      },
    ]
    const result = extractMessagesFromLogs(logs)
    assert.equal(result.length, 0)
  })

  it('应从多个事件中提取多条 Message', () => {
    const logs: ExecutionEvent[] = [
      {
        eventType: 'message-sent',
        timestamp: Date.now(),
        input: undefined,
        output: { role: 'user', content: [{ type: 'text', text: '你好' }] },
        skillId: 'test',
      },
      {
        eventType: 'message-received',
        timestamp: Date.now(),
        input: undefined,
        output: { role: 'assistant', content: [{ type: 'text', text: '你好！' }] },
        skillId: 'test',
      },
    ]
    const result = extractMessagesFromLogs(logs)
    assert.equal(result.length, 2)
  })
})

describe('detectContextLostLLM', () => {
  it('无用户消息时应返回 null', async () => {
    const messages: Message[] = [
      { role: 'assistant', content: [{ type: 'text', text: '你好' }] },
    ]
    // 不需要真正的 LLM 客户端，因为没有用户消息不会调用 LLM
    const result = await detectContextLostLLM(
      messages,
      'test-session',
      1,
      {} as any, // mock LLM client
      'openai' as any,
      'test-model',
    )
    assert.equal(result, null)
  })

  it('无可疑用户消息时应返回 null（不调用 LLM）', async () => {
    const messages: Message[] = [
      { role: 'user', content: [{ type: 'text', text: '请帮我写一个函数' }] },
      { role: 'assistant', content: [{ type: 'text', text: '好的，我来帮你写' }] },
    ]
    // 这些用户消息不包含可疑模式，规则预筛选应跳过 LLM
    const result = await detectContextLostLLM(
      messages,
      'test-session',
      2,
      {} as any, // mock LLM client - 不应被调用
      'openai' as any,
      'test-model',
    )
    assert.equal(result, null)
  })

  it('有可疑用户消息但 LLM 客户端失败时应返回 null（静默降级）', async () => {
    const messages: Message[] = [
      { role: 'user', content: [{ type: 'text', text: '你理解错了，我要的是另一个' }] },
      { role: 'assistant', content: [{ type: 'text', text: '好的，让我重新理解' }] },
    ]
    // Mock LLM client that throws
    const mockClient = {
      call: async () => { throw new Error('LLM unavailable') },
      stream: async function* () {},
      getModelInfo: async () => ({ maxContextTokens: 4096 }),
    }
    const result = await detectContextLostLLM(
      messages,
      'test-session',
      2,
      mockClient as any,
      'openai' as any,
      'test-model',
    )
    assert.equal(result, null) // 静默降级
  })

  it('LLM 返回 contextLost=true 时应返回 FeedbackSignal', async () => {
    const messages: Message[] = [
      { role: 'user', content: [{ type: 'text', text: '你之前说的不是这样啊' }] },
      { role: 'assistant', content: [{ type: 'text', text: '抱歉，让我重新检查' }] },
    ]
    // Mock LLM client that returns contextLost=true
    const mockClient = {
      call: async () => ({
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: '{"contextLost": true, "confidence": 0.85, "evidence": "用户表示AI之前的说法与当前矛盾"}' }],
        },
        usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
        stopReason: 'end_turn',
      }),
      stream: async function* () {},
      getModelInfo: async () => ({ maxContextTokens: 4096 }),
    }
    const result = await detectContextLostLLM(
      messages,
      'test-session',
      2,
      mockClient as any,
      'openai' as any,
      'test-model',
    )
    assert.notEqual(result, null)
    assert.equal(result!.type, 'context-lost')
    assert.equal(result!.signal, 'context-lost-llm')
    assert.ok(result!.confidence >= 0.8)
    assert.ok(result!.context.evidence.includes('LLM 语义判断'))
    assert.deepEqual(result!.relatedSkillIds, ['compression'])
  })

  it('LLM 返回 contextLost=false 时应返回 null', async () => {
    const messages: Message[] = [
      { role: 'user', content: [{ type: 'text', text: '不对，我要的是另一个方案' }] },
      { role: 'assistant', content: [{ type: 'text', text: '好的，让我换一个方案' }] },
    ]
    const mockClient = {
      call: async () => ({
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: '{"contextLost": false, "confidence": 0.2, "evidence": "用户只是提出不同偏好"}' }],
        },
        usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
        stopReason: 'end_turn',
      }),
      stream: async function* () {},
      getModelInfo: async () => ({ maxContextTokens: 4096 }),
    }
    const result = await detectContextLostLLM(
      messages,
      'test-session',
      2,
      mockClient as any,
      'openai' as any,
      'test-model',
    )
    assert.equal(result, null)
  })
})

// ─── LLM 响应解析鲁棒性测试 ──────────────────────────────────────────────
// 模拟真实 LLM 返回的各种非理想格式，验证 detectContextLostLLM 的容错能力

/** 创建 mock LLM 客户端的辅助函数 */
function createMockLLMClient(responseText: string): any {
  return {
    call: async () => ({
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: responseText }],
      },
      usage: { inputTokens: 100, outputTokens: 50 },
      stopReason: 'end_turn',
    }),
  }
}

/** 创建超时 mock LLM 客户端 */
function createTimeoutLLMClient(delayMs: number): any {
  return {
    call: async () => {
      await new Promise(resolve => setTimeout(resolve, delayMs))
      throw new Error('LLM call timeout')
    },
  }
}

/** 所有鲁棒性测试共用的可疑用户消息（触发规则预筛选） */
const suspiciousMessages: Message[] = [
  { role: 'user', content: [{ type: 'text', text: '你之前说的不是这样啊，怎么又变了' }] },
  { role: 'assistant', content: [{ type: 'text', text: '抱歉，让我重新检查' }] },
]

describe('detectContextLostLLM — LLM 响应鲁棒性', () => {
  it('应正确解析 markdown 包裹的 JSON', async () => {
    const responseText =
      '根据分析，判断结果如下：\n\n```json\n{"contextLost": true, "confidence": 0.9, "evidence": "用户反复纠正AI的理解"}\n```'
    const mockClient = createMockLLMClient(responseText)

    const result = await detectContextLostLLM(
      suspiciousMessages,
      'test-session',
      1,
      mockClient,
      'openai' as any,
      'test-model',
    )

    assert.notEqual(result, null)
    assert.equal(result!.type, 'context-lost')
    assert.equal(result!.signal, 'context-lost-llm')
    assert.ok(result!.confidence >= 0.85)
    assert.ok(result!.context.evidence.includes('LLM 语义判断'))
  })

  it('应正确解析前后带解释文字的 JSON', async () => {
    const responseText =
      '我来分析一下这些用户消息。\n\n从用户的发言来看，AI确实丢失了上下文。判断结果：\n{"contextLost": true, "confidence": 0.85, "evidence": "用户表示AI忘记了之前的要求"}\n\n以上是我的判断。'
    const mockClient = createMockLLMClient(responseText)

    const result = await detectContextLostLLM(
      suspiciousMessages,
      'test-session',
      1,
      mockClient,
      'openai' as any,
      'test-model',
    )

    assert.notEqual(result, null)
    assert.equal(result!.type, 'context-lost')
    assert.equal(result!.signal, 'context-lost-llm')
    assert.ok(result!.confidence >= 0.8)
    assert.ok(result!.context.evidence.includes('LLM 语义判断'))
  })

  it('LLM 返回无效 JSON 时应返回 null（静默降级）', async () => {
    // JSON 不完整，缺少闭合括号
    const responseText = '{"contextLost": true, "confidence": 0.9, "evidence": "用户反复纠正'
    const mockClient = createMockLLMClient(responseText)

    const result = await detectContextLostLLM(
      suspiciousMessages,
      'test-session',
      1,
      mockClient,
      'openai' as any,
      'test-model',
    )

    assert.equal(result, null)
  })

  it('LLM 返回非 JSON 文本时应返回 null', async () => {
    const responseText = '从用户的发言来看，AI确实丢失了上下文。用户多次表达了不满。'
    const mockClient = createMockLLMClient(responseText)

    const result = await detectContextLostLLM(
      suspiciousMessages,
      'test-session',
      1,
      mockClient,
      'openai' as any,
      'test-model',
    )

    assert.equal(result, null)
  })

  it('应正确提取嵌套 JSON 中的最外层对象', async () => {
    const responseText =
      '分析结果：{"analysis": {"detail": "用户3次纠正AI"}, "contextLost": true, "confidence": 0.88, "evidence": "用户反复纠正AI的理解"}'
    const mockClient = createMockLLMClient(responseText)

    const result = await detectContextLostLLM(
      suspiciousMessages,
      'test-session',
      1,
      mockClient,
      'openai' as any,
      'test-model',
    )

    assert.notEqual(result, null)
    assert.equal(result!.type, 'context-lost')
    assert.equal(result!.signal, 'context-lost-llm')
    assert.ok(result!.confidence >= 0.85)
    assert.ok(result!.context.evidence.includes('LLM 语义判断'))
  })

  it('LLM 调用超时应返回 null（静默降级）', { timeout: 10000 }, async () => {
    const mockClient = createTimeoutLLMClient(5000)

    const result = await detectContextLostLLM(
      suspiciousMessages,
      'test-session',
      1,
      mockClient,
      'openai' as any,
      'test-model',
    )

    assert.equal(result, null)
  })

  it('应将超出范围的 confidence 限制在 [0, 1]', async () => {
    const responseText = '{"contextLost": true, "confidence": 1.5, "evidence": "测试"}'
    const mockClient = createMockLLMClient(responseText)

    const result = await detectContextLostLLM(
      suspiciousMessages,
      'test-session',
      1,
      mockClient,
      'openai' as any,
      'test-model',
    )

    assert.notEqual(result, null)
    assert.equal(result!.confidence, 1)
  })

  it('应将负数 confidence 限制在 [0, 1]', async () => {
    const responseText = '{"contextLost": true, "confidence": -0.3, "evidence": "测试"}'
    const mockClient = createMockLLMClient(responseText)

    const result = await detectContextLostLLM(
      suspiciousMessages,
      'test-session',
      1,
      mockClient,
      'openai' as any,
      'test-model',
    )

    assert.notEqual(result, null)
    assert.equal(result!.confidence, 0)
  })

  it('LLM 返回 contextLost 为字符串而非布尔值时应返回 null（类型不匹配，静默降级）', async () => {
    const responseText = '{"contextLost": "true", "confidence": 0.8, "evidence": "测试"}'
    const mockClient = createMockLLMClient(responseText)

    const result = await detectContextLostLLM(
      suspiciousMessages,
      'test-session',
      1,
      mockClient,
      'openai' as any,
      'test-model',
    )

    assert.equal(result, null)
  })

  it('LLM 返回空响应时应返回 null', async () => {
    const mockClient = {
      call: async () => ({
        message: {
          role: 'assistant',
          content: [],
        },
        usage: { inputTokens: 100, outputTokens: 50 },
        stopReason: 'end_turn',
      }),
    }

    const result = await detectContextLostLLM(
      suspiciousMessages,
      'test-session',
      1,
      mockClient as any,
      'openai' as any,
      'test-model',
    )

    assert.equal(result, null)
  })
})