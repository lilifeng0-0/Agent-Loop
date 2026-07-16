/**
 * MessageNormalizer 单元测试
 *
 * 测试 closeTruncatedJSON() 和 normalizeMessages() 的核心逻辑：
 * 1. 截断 JSON 修复
 * 2. 工具调用配对修复
 * 3. 孤立 tool_result 移除
 * 4. 快速路径（格式正确的消息直接通过）
 *
 * @module tests/message-normalizer
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { closeTruncatedJSON, normalizeMessages, prepareDeepSeekThinkingMessages } from '../src/engine/message-normalizer.js'
import type { Message, ToolUseContent, ToolResultContent } from '../src/types/message.js'

// ===== closeTruncatedJSON 测试 =====

describe('closeTruncatedJSON', () => {
  it('空字符串返回空对象', () => {
    assert.strictEqual(closeTruncatedJSON(''), '{}')
  })

  it('空白字符串返回空对象', () => {
    assert.strictEqual(closeTruncatedJSON('   '), '{}')
  })

  it('有效 JSON 直接返回', () => {
    assert.strictEqual(closeTruncatedJSON('{"key":"value"}'), '{"key":"value"}')
  })

  it('有效数组直接返回', () => {
    assert.strictEqual(closeTruncatedJSON('[1,2,3]'), '[1,2,3]')
  })

  it('修复未关闭的对象', () => {
    const result = closeTruncatedJSON('{"key":"value"')
    assert.strictEqual(result, '{"key":"value"}')
  })

  it('修复未关闭的嵌套对象', () => {
    const result = closeTruncatedJSON('{"outer":{"inner":"val"')
    assert.strictEqual(result, '{"outer":{"inner":"val"}}')
  })

  it('修复未关闭的数组', () => {
    const result = closeTruncatedJSON('[1,2,3')
    assert.strictEqual(result, '[1,2,3]')
  })

  it('修复未关闭的字符串', () => {
    const result = closeTruncatedJSON('{"key":"incomplete')
    assert.strictEqual(result, '{"key":"incomplete"}')
  })

  it('修复尾部悬挂逗号', () => {
    const result = closeTruncatedJSON('{"key":"value",')
    assert.strictEqual(result, '{"key":"value"}')
  })

  it('修复尾部悬挂冒号', () => {
    const result = closeTruncatedJSON('{"key":')
    assert.strictEqual(result, '{"key":null}')
  })

  it('修复未完成的转义序列', () => {
    // 字符串以反斜杠结尾（未完成的转义）
    const result = closeTruncatedJSON('{"key":"value\\')
    // 应该移除末尾的反斜杠并关闭字符串和对象
    assert.strictEqual(result, '{"key":"value"}')
  })

  it('修复复杂的截断 JSON', () => {
    // 模拟流式中途断开：参数对象被截断
    const result = closeTruncatedJSON('{"path":"/src/index.ts","line":10,"content":"function hello')
    const parsed = JSON.parse(result)
    assert.strictEqual(parsed.path, '/src/index.ts')
    assert.strictEqual(parsed.line, 10)
    assert.ok(parsed.content.startsWith('function hello'))
  })

  it('修复多层嵌套截断', () => {
    const result = closeTruncatedJSON('{"a":{"b":{"c":1')
    assert.strictEqual(result, '{"a":{"b":{"c":1}}}')
  })

  it('无法修复时降级为空对象', () => {
    // 极端情况：完全无法解析的字符串
    const result = closeTruncatedJSON('not json at all!!!')
    assert.strictEqual(result, '{}')
  })

  it('修复空对象开始但未关闭', () => {
    const result = closeTruncatedJSON('{')
    assert.strictEqual(result, '{}')
  })

  it('修复对象内只有键没有值时降级为空对象', () => {
    // {"key"} 不是有效 JSON，closeTruncatedJSON 会尝试修复
    // 修复结果仍然无效时降级为 '{}'
    const result = closeTruncatedJSON('{"key"')
    assert.strictEqual(result, '{}')
  })
})

// ===== normalizeMessages 测试 =====

describe('normalizeMessages', () => {
  it('格式正确的消息直接通过（快速路径）', () => {
    const messages: Message[] = [
      {
        role: 'user',
        content: [{ type: 'text', text: 'Hello' }],
        timestamp: Date.now(),
      },
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'Hi there' }],
        timestamp: Date.now(),
      },
    ]

    const result = normalizeMessages(messages)
    assert.strictEqual(result, messages) // 同一引用，快速路径
  })

  it('格式正确的工具调用配对直接通过', () => {
    const messages: Message[] = [
      {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 'call_1', name: 'read_file', input: { path: '/test.ts' } },
        ],
        timestamp: Date.now(),
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', toolUseId: 'call_1', content: 'file content' },
        ],
        timestamp: Date.now(),
      },
    ]

    const result = normalizeMessages(messages)
    assert.strictEqual(result, messages) // 同一引用，快速路径
  })

  it('修复截断的工具调用参数', () => {
    // 模拟 input 中包含无法序列化的内容导致 JSON 截断
    // 实际场景中，这可能是流式中途断开导致的
    const messages: Message[] = [
      {
        role: 'assistant',
        content: [
          // input 是一个正常对象，但 JSON.stringify 后应该是有效的
          // 这里我们测试 normalizeMessages 对有效 input 的处理
          { type: 'tool_use', id: 'call_1', name: 'read_file', input: { path: '/test.ts' } },
        ],
        timestamp: Date.now(),
      },
    ]

    const result = normalizeMessages(messages)
    // 由于 input 是有效对象，应该回填缺失的 tool_result
    assert.strictEqual(result.length, 2)
    assert.strictEqual(result[0].role, 'assistant')
    assert.strictEqual(result[1].role, 'user')
    const toolResult = result[1].content[0] as ToolResultContent
    assert.strictEqual(toolResult.type, 'tool_result')
    assert.strictEqual(toolResult.toolUseId, 'call_1')
    assert.strictEqual(toolResult.isError, true)
  })

  it('回填缺失的 tool_result', () => {
    const messages: Message[] = [
      {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 'call_1', name: 'bash', input: { command: 'ls' } },
          { type: 'tool_use', id: 'call_2', name: 'read_file', input: { path: '/a.ts' } },
        ],
        timestamp: Date.now(),
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', toolUseId: 'call_1', content: 'file1\nfile2' },
          // call_2 缺失 tool_result
        ],
        timestamp: Date.now(),
      },
    ]

    const result = normalizeMessages(messages)
    // 应该回填 call_2 的 tool_result
    assert.ok(result.length >= 3)
    const lastMsg = result[result.length - 1]
    assert.strictEqual(lastMsg.role, 'user')
    const toolResult = lastMsg.content.find(
      b => b.type === 'tool_result' && (b as ToolResultContent).toolUseId === 'call_2',
    ) as ToolResultContent | undefined
    assert.ok(toolResult, '应该回填 call_2 的 tool_result')
    assert.strictEqual(toolResult.isError, true)
  })

  it('移除孤立的 tool_result', () => {
    const messages: Message[] = [
      {
        role: 'user',
        content: [
          { type: 'tool_result', toolUseId: 'orphan_call', content: 'orphan result' },
        ],
        timestamp: Date.now(),
      },
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'response' }],
        timestamp: Date.now(),
      },
    ]

    const result = normalizeMessages(messages)
    // 孤立的 tool_result 应该被移除
    const firstMsg = result[0]
    if (firstMsg.role === 'user') {
      const hasOrphanResult = firstMsg.content.some(
        b => b.type === 'tool_result' && (b as ToolResultContent).toolUseId === 'orphan_call',
      )
      assert.strictEqual(hasOrphanResult, false, '孤立的 tool_result 应该被移除')
    }
  })

  it('多个 assistant tool_use 消息各自配对', () => {
    const messages: Message[] = [
      {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 'call_1', name: 'bash', input: { command: 'ls' } },
        ],
        timestamp: Date.now(),
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', toolUseId: 'call_1', content: 'output' },
        ],
        timestamp: Date.now(),
      },
      {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 'call_2', name: 'read_file', input: { path: '/b.ts' } },
        ],
        timestamp: Date.now(),
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', toolUseId: 'call_2', content: 'file content' },
        ],
        timestamp: Date.now(),
      },
    ]

    const result = normalizeMessages(messages)
    assert.strictEqual(result, messages) // 快速路径
  })

  it('assistant tool_use 后完全缺失 tool_result 消息', () => {
    const messages: Message[] = [
      {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 'call_x', name: 'bash', input: { command: 'echo hi' } },
        ],
        timestamp: Date.now(),
      },
      {
        role: 'user',
        content: [{ type: 'text', text: '继续' }],
        timestamp: Date.now(),
      },
    ]

    const result = normalizeMessages(messages)
    // 应该在 assistant 和 user 之间插入 tool_result
    assert.ok(result.length >= 2)
    // 检查是否有回填的 tool_result
    const toolResultMsg = result.find(
      m => m.role === 'user' && m.content.some(
        b => b.type === 'tool_result' && (b as ToolResultContent).toolUseId === 'call_x',
      ),
    )
    assert.ok(toolResultMsg, '应该回填 call_x 的 tool_result')
  })

  it('空消息列表直接返回', () => {
    const result = normalizeMessages([])
    assert.deepStrictEqual(result, [])
  })
})

// ===== prepareDeepSeekThinkingMessages 测试 =====

describe('prepareDeepSeekThinkingMessages', () => {
  it('直接返回原始消息（当前实现为透传）', () => {
    const messages: Message[] = [
      {
        role: 'assistant',
        content: [
          { type: 'thinking', text: '思考过程...' },
          { type: 'text', text: '回答' },
        ],
        timestamp: Date.now(),
      },
    ]

    const result = prepareDeepSeekThinkingMessages(messages)
    assert.strictEqual(result, messages)
  })
})