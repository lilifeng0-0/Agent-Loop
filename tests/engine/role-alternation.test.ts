/**
 * ensureRoleAlternation() 单元测试
 *
 * 测试内容：
 * - 连续两条 user 消息 → 合并为一条
 * - 连续两条 assistant 消息 → 合并为一条
 * - user → assistant → user → 正常不合并
 * - 空数组 → 返回空数组
 * - 单条消息 → 不变
 * - content 为 string 和 array 的混合合并
 * - VerificationAgentSkill 场景：最后一条是 user 时，验证反馈追加而非 push
 * - 纯函数：不修改原始数组
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { ensureRoleAlternation } from '../../src/engine/llm-caller.js'
import type { Message } from '../../src/types/message.js'

/** 创建 user 消息的辅助函数 */
function userMsg(text: string, timestamp?: number): Message {
  return {
    role: 'user',
    content: [{ type: 'text', text }],
    timestamp: timestamp ?? Date.now(),
  }
}

/** 创建 assistant 消息的辅助函数 */
function assistantMsg(text: string, timestamp?: number): Message {
  return {
    role: 'assistant',
    content: [{ type: 'text', text }],
    timestamp: timestamp ?? Date.now(),
  }
}

describe('ensureRoleAlternation — 消息角色交替保证', () => {
  it('连续两条 user 消息 → 合并为一条', () => {
    const messages: Message[] = [
      userMsg('第一条 user', 100),
      userMsg('第二条 user', 200),
    ]

    const result = ensureRoleAlternation(messages)

    assert.equal(result.length, 1)
    assert.equal(result[0].role, 'user')
    assert.equal(result[0].content.length, 2)
    assert.equal(result[0].content[0].type, 'text')
    assert.equal((result[0].content[0] as { text: string }).text, '第一条 user')
    assert.equal(result[0].content[1].type, 'text')
    assert.equal((result[0].content[1] as { text: string }).text, '第二条 user')
    // 保留最后一条的 timestamp
    assert.equal(result[0].timestamp, 200)
  })

  it('连续两条 assistant 消息 → 合并为一条', () => {
    const messages: Message[] = [
      assistantMsg('第一条 assistant', 100),
      assistantMsg('第二条 assistant', 200),
    ]

    const result = ensureRoleAlternation(messages)

    assert.equal(result.length, 1)
    assert.equal(result[0].role, 'assistant')
    assert.equal(result[0].content.length, 2)
    assert.equal((result[0].content[0] as { text: string }).text, '第一条 assistant')
    assert.equal((result[0].content[1] as { text: string }).text, '第二条 assistant')
    assert.equal(result[0].timestamp, 200)
  })

  it('user → assistant → user → 正常不合并', () => {
    const messages: Message[] = [
      userMsg('user1', 100),
      assistantMsg('assistant1', 200),
      userMsg('user2', 300),
    ]

    const result = ensureRoleAlternation(messages)

    assert.equal(result.length, 3)
    assert.equal(result[0].role, 'user')
    assert.equal(result[1].role, 'assistant')
    assert.equal(result[2].role, 'user')
    assert.equal((result[0].content[0] as { text: string }).text, 'user1')
    assert.equal((result[1].content[0] as { text: string }).text, 'assistant1')
    assert.equal((result[2].content[0] as { text: string }).text, 'user2')
  })

  it('空数组 → 返回空数组', () => {
    const result = ensureRoleAlternation([])
    assert.equal(result.length, 0)
    assert.ok(Array.isArray(result))
  })

  it('单条消息 → 不变', () => {
    const messages: Message[] = [userMsg('only one', 100)]

    const result = ensureRoleAlternation(messages)

    assert.equal(result.length, 1)
    assert.equal(result[0].role, 'user')
    assert.equal((result[0].content[0] as { text: string }).text, 'only one')
  })

  it('content 为 array 的混合合并', () => {
    // 两条 user 消息，各带多个 content block
    const messages: Message[] = [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'part1' },
          { type: 'text', text: 'part2' },
        ],
        timestamp: 100,
      },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'part3' },
          { type: 'text', text: 'part4' },
        ],
        timestamp: 200,
      },
    ]

    const result = ensureRoleAlternation(messages)

    assert.equal(result.length, 1)
    assert.equal(result[0].content.length, 4)
    assert.equal((result[0].content[0] as { text: string }).text, 'part1')
    assert.equal((result[0].content[1] as { text: string }).text, 'part2')
    assert.equal((result[0].content[2] as { text: string }).text, 'part3')
    assert.equal((result[0].content[3] as { text: string }).text, 'part4')
  })

  it('VerificationAgentSkill 场景：最后一条是 user 时，验证反馈追加而非 push', () => {
    // 模拟 VerificationAgentSkill 场景：
    // messages 最后一条是 user，验证反馈应追加到该消息
    const messages: Message[] = [
      assistantMsg('assistant response', 100),
      userMsg('user query', 200),
    ]

    // 模拟验证反馈追加（与 agent-loop.ts 修复逻辑一致）
    const lastMsg = messages[messages.length - 1]
    const feedbackText = '[Verification Agent] 验证未通过：缺少错误处理\n请根据反馈修复问题。'
    if (lastMsg.role === 'user') {
      lastMsg.content = [...lastMsg.content, { type: 'text' as const, text: feedbackText }]
    }

    // 确认没有产生连续 user 消息
    const result = ensureRoleAlternation(messages)
    assert.equal(result.length, 2)
    assert.equal(result[0].role, 'assistant')
    assert.equal(result[1].role, 'user')
    // 第二条 user 消息包含原始内容和验证反馈
    assert.equal(result[1].content.length, 2)
    assert.equal((result[1].content[0] as { text: string }).text, 'user query')
    assert.ok((result[1].content[1] as { text: string }).text.includes('Verification Agent'))
  })

  it('纯函数：不修改原始数组', () => {
    const original: Message[] = [
      userMsg('user1', 100),
      userMsg('user2', 200),
    ]

    // 深拷贝原始数据用于后续比较
    const originalCopy = JSON.parse(JSON.stringify(original))

    const result = ensureRoleAlternation(original)

    // 原始数组未被修改
    assert.deepEqual(original, originalCopy)
    // 返回的是新数组
    assert.notEqual(result, original)
    assert.equal(result.length, 1)
  })

  it('三条连续 user 消息 → 合并为一条', () => {
    const messages: Message[] = [
      userMsg('user1', 100),
      userMsg('user2', 200),
      userMsg('user3', 300),
    ]

    const result = ensureRoleAlternation(messages)

    assert.equal(result.length, 1)
    assert.equal(result[0].role, 'user')
    assert.equal(result[0].content.length, 3)
    assert.equal(result[0].timestamp, 300)
  })

  it('复杂交替场景：user-user-assistant-assistant-user', () => {
    const messages: Message[] = [
      userMsg('u1', 100),
      userMsg('u2', 200),
      assistantMsg('a1', 300),
      assistantMsg('a2', 400),
      userMsg('u3', 500),
    ]

    const result = ensureRoleAlternation(messages)

    assert.equal(result.length, 3)
    assert.equal(result[0].role, 'user')
    assert.equal(result[0].content.length, 2)
    assert.equal(result[1].role, 'assistant')
    assert.equal(result[1].content.length, 2)
    assert.equal(result[2].role, 'user')
    assert.equal(result[2].content.length, 1)
  })

  it('包含 tool_use content 的合并', () => {
    const messages: Message[] = [
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'let me check' },
          { type: 'tool_use', id: 'call_1', name: 'read_file', input: { path: '/foo' } },
        ],
        timestamp: 100,
      },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'another response' },
        ],
        timestamp: 200,
      },
    ]

    const result = ensureRoleAlternation(messages)

    assert.equal(result.length, 1)
    assert.equal(result[0].content.length, 3)
    assert.equal(result[0].content[0].type, 'text')
    assert.equal(result[0].content[1].type, 'tool_use')
    assert.equal(result[0].content[2].type, 'text')
  })
})