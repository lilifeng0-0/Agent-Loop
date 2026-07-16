/**
 * 前端聊天工具函数单元测试
 *
 * 测试 computeRoundIndices()、createSessionsFromTopicSplit()、computeTotalRounds()
 *
 * 注意：由于前端模块依赖 @xyflow/react 和 zustand，无法在 Node.js 测试环境中直接导入。
 * 此处复制纯函数逻辑进行测试。理想情况下这些纯函数应提取到独立工具文件中。
 *
 * @module tests/chat-utils
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

// ===== 类型定义（与 web/src/types/index.ts 中 ChatMessage 一致） =====

type MessageRole = 'user' | 'assistant' | 'system'

interface ChatMessage {
  id: string
  role: MessageRole
  content: string
  timestamp: number
  currentNodeId?: string
  toolCalls?: Array<{ id: string; name: string; arguments: string; result?: string }>
  isStreaming?: boolean
  isCompressionSummary?: boolean
  compressionBoundary?: {
    batchId: string
    compressedAt: number
    archivedCount: number
    archivedTokens: number
  }
  roundIndex?: number
}

interface TopicGroup {
  topicName: string
  messageIds: string[]
  summary: string
}

interface TopicSplitResult {
  needsSplit: boolean
  topics: TopicGroup[]
  reason?: string
}

interface ChatSession {
  id: string
  label: string
  messages: ChatMessage[]
  isTopicSplit?: boolean
  splitFromSessionId?: string
}

// ===== 纯函数复制（与源文件逻辑一致） =====

/**
 * 为消息列表计算轮次索引
 *
 * 规则：
 * - 用户消息：roundCounter++，roundIndex = roundCounter
 * - assistant 消息：roundIndex = roundCounter（跟随前一条用户消息）
 * - system 消息：roundIndex = roundCounter（跟随前一条用户消息）
 * - 压缩摘要：roundIndex = 0（特殊标记）
 */
function computeRoundIndices(messages: ChatMessage[]): ChatMessage[] {
  let roundCounter = 0
  return messages.map((msg) => {
    if (msg.isCompressionSummary) {
      return { ...msg, roundIndex: 0 }
    }
    if (msg.role === 'user') {
      roundCounter++
      return { ...msg, roundIndex: roundCounter }
    }
    return { ...msg, roundIndex: roundCounter }
  })
}

/**
 * 根据 TopicSplitResult 创建新的 ChatSession 列表
 */
function createSessionsFromTopicSplit(
  result: TopicSplitResult,
  messages: ChatMessage[],
  sourceSessionId: string,
): ChatSession[] {
  const newSessions: ChatSession[] = []

  for (let i = 0; i < result.topics.length; i++) {
    const topic = result.topics[i]!
    const topicMessages = messages.filter((m) => topic.messageIds.includes(m.id))

    newSessions.push({
      id: `session-split-${Date.now()}-${i}`,
      label: `🔀 ${topic.topicName}`,
      messages: topicMessages,
      isTopicSplit: true,
      splitFromSessionId: sourceSessionId,
    })
  }

  return newSessions
}

/**
 * 计算消息列表的总轮次数
 */
function computeTotalRounds(messages: ChatMessage[]): number {
  let roundCount = 0
  for (const msg of messages) {
    if (msg.role === 'user' && !msg.isCompressionSummary) {
      roundCount++
    }
  }
  return roundCount
}

// ===== 测试数据 =====

/** 标准多轮消息 */
const STANDARD_MESSAGES: ChatMessage[] = [
  { id: 'msg-1', role: 'user', content: '你好', timestamp: 1000 },
  { id: 'msg-2', role: 'assistant', content: '你好！', timestamp: 2000 },
  { id: 'msg-3', role: 'user', content: '帮我写代码', timestamp: 3000 },
  { id: 'msg-4', role: 'assistant', content: '好的，什么代码？', timestamp: 4000 },
  { id: 'msg-5', role: 'user', content: '排序算法', timestamp: 5000 },
  { id: 'msg-6', role: 'assistant', content: '这是快速排序...', timestamp: 6000 },
]

// ============================================================================
// 1. computeRoundIndices() 测试
// ============================================================================

describe('computeRoundIndices()', () => {
  describe('空消息列表', () => {
    it('空列表应返回空数组', () => {
      const result = computeRoundIndices([])
      assert.deepEqual(result, [])
    })
  })

  describe('单条消息', () => {
    it('单条用户消息 roundIndex=1', () => {
      const messages: ChatMessage[] = [
        { id: 'msg-1', role: 'user', content: '你好', timestamp: 1000 },
      ]
      const result = computeRoundIndices(messages)

      assert.equal(result.length, 1)
      assert.equal(result[0]!.roundIndex, 1)
    })

    it('单条 assistant 消息 roundIndex=0', () => {
      const messages: ChatMessage[] = [
        { id: 'msg-1', role: 'assistant', content: '你好', timestamp: 1000 },
      ]
      const result = computeRoundIndices(messages)

      assert.equal(result.length, 1)
      assert.equal(result[0]!.roundIndex, 0)
    })
  })

  describe('多轮对话', () => {
    it('用户消息 roundIndex 递增', () => {
      const result = computeRoundIndices(STANDARD_MESSAGES)

      assert.equal(result[0]!.roundIndex, 1) // user
      assert.equal(result[1]!.roundIndex, 1) // assistant
      assert.equal(result[2]!.roundIndex, 2) // user
      assert.equal(result[3]!.roundIndex, 2) // assistant
      assert.equal(result[4]!.roundIndex, 3) // user
      assert.equal(result[5]!.roundIndex, 3) // assistant
    })

    it('assistant 消息跟随前一条用户消息的 roundIndex', () => {
      const result = computeRoundIndices(STANDARD_MESSAGES)

      // 第 1 轮
      assert.equal(result[0]!.roundIndex, result[1]!.roundIndex)
      // 第 2 轮
      assert.equal(result[2]!.roundIndex, result[3]!.roundIndex)
      // 第 3 轮
      assert.equal(result[4]!.roundIndex, result[5]!.roundIndex)
    })
  })

  describe('压缩摘要消息', () => {
    it('压缩摘要 roundIndex=0', () => {
      const messages: ChatMessage[] = [
        { id: 'msg-summary', role: 'system', content: '摘要内容', timestamp: 500, isCompressionSummary: true },
        { id: 'msg-1', role: 'user', content: '你好', timestamp: 1000 },
        { id: 'msg-2', role: 'assistant', content: '你好！', timestamp: 2000 },
      ]
      const result = computeRoundIndices(messages)

      assert.equal(result[0]!.roundIndex, 0) // 压缩摘要
      assert.equal(result[1]!.roundIndex, 1) // user
      assert.equal(result[2]!.roundIndex, 1) // assistant
    })

    it('多条压缩摘要均 roundIndex=0', () => {
      const messages: ChatMessage[] = [
        { id: 'msg-s1', role: 'system', content: '摘要1', timestamp: 100, isCompressionSummary: true },
        { id: 'msg-s2', role: 'system', content: '摘要2', timestamp: 200, isCompressionSummary: true },
        { id: 'msg-1', role: 'user', content: '你好', timestamp: 1000 },
      ]
      const result = computeRoundIndices(messages)

      assert.equal(result[0]!.roundIndex, 0)
      assert.equal(result[1]!.roundIndex, 0)
      assert.equal(result[2]!.roundIndex, 1)
    })
  })

  describe('system 消息', () => {
    it('system 消息跟随前一条用户消息的 roundIndex', () => {
      const messages: ChatMessage[] = [
        { id: 'msg-1', role: 'user', content: '你好', timestamp: 1000 },
        { id: 'msg-2', role: 'system', content: '系统提示', timestamp: 1500 },
        { id: 'msg-3', role: 'assistant', content: '你好！', timestamp: 2000 },
      ]
      const result = computeRoundIndices(messages)

      assert.equal(result[0]!.roundIndex, 1) // user
      assert.equal(result[1]!.roundIndex, 1) // system
      assert.equal(result[2]!.roundIndex, 1) // assistant
    })
  })

  describe('不可变性', () => {
    it('不应修改原始消息对象', () => {
      const messages: ChatMessage[] = [
        { id: 'msg-1', role: 'user', content: '你好', timestamp: 1000 },
      ]
      const originalRoundIndex = messages[0]!.roundIndex

      computeRoundIndices(messages)

      assert.equal(messages[0]!.roundIndex, originalRoundIndex)
    })

    it('应返回新数组而非修改原数组', () => {
      const messages: ChatMessage[] = [
        { id: 'msg-1', role: 'user', content: '你好', timestamp: 1000 },
      ]
      const result = computeRoundIndices(messages)

      assert.notStrictEqual(result, messages)
    })
  })
})

// ============================================================================
// 2. createSessionsFromTopicSplit() 测试
// ============================================================================

describe('createSessionsFromTopicSplit()', () => {
  const sourceMessages: ChatMessage[] = [
    { id: 'msg-1', role: 'user', content: '帮我重构代码', timestamp: 1000 },
    { id: 'msg-2', role: 'assistant', content: '好的，开始重构...', timestamp: 2000 },
    { id: 'msg-3', role: 'user', content: '部署配置怎么改？', timestamp: 3000 },
    { id: 'msg-4', role: 'assistant', content: '修改 docker-compose...', timestamp: 4000 },
  ]

  it('应根据话题分组创建对应数量的 session', () => {
    const result: TopicSplitResult = {
      needsSplit: true,
      topics: [
        { topicName: '代码重构', messageIds: ['msg-1', 'msg-2'], summary: '重构' },
        { topicName: '部署配置', messageIds: ['msg-3', 'msg-4'], summary: '部署' },
      ],
    }

    const sessions = createSessionsFromTopicSplit(result, sourceMessages, 'session-original')

    assert.equal(sessions.length, 2)
  })

  it('每个 session 的 label 应包含话题名称', () => {
    const result: TopicSplitResult = {
      needsSplit: true,
      topics: [
        { topicName: '代码重构', messageIds: ['msg-1', 'msg-2'], summary: '重构' },
        { topicName: '部署配置', messageIds: ['msg-3', 'msg-4'], summary: '部署' },
      ],
    }

    const sessions = createSessionsFromTopicSplit(result, sourceMessages, 'session-original')

    assert.ok(sessions[0]!.label.includes('代码重构'))
    assert.ok(sessions[1]!.label.includes('部署配置'))
  })

  it('每个 session 的消息应按 messageIds 筛选', () => {
    const result: TopicSplitResult = {
      needsSplit: true,
      topics: [
        { topicName: '代码重构', messageIds: ['msg-1', 'msg-2'], summary: '重构' },
        { topicName: '部署配置', messageIds: ['msg-3', 'msg-4'], summary: '部署' },
      ],
    }

    const sessions = createSessionsFromTopicSplit(result, sourceMessages, 'session-original')

    assert.equal(sessions[0]!.messages.length, 2)
    assert.equal(sessions[0]!.messages[0]!.id, 'msg-1')
    assert.equal(sessions[0]!.messages[1]!.id, 'msg-2')
    assert.equal(sessions[1]!.messages.length, 2)
    assert.equal(sessions[1]!.messages[0]!.id, 'msg-3')
    assert.equal(sessions[1]!.messages[1]!.id, 'msg-4')
  })

  it('isTopicSplit 应为 true', () => {
    const result: TopicSplitResult = {
      needsSplit: true,
      topics: [
        { topicName: '话题A', messageIds: ['msg-1'], summary: '摘要' },
        { topicName: '话题B', messageIds: ['msg-3'], summary: '摘要' },
      ],
    }

    const sessions = createSessionsFromTopicSplit(result, sourceMessages, 'session-original')

    assert.equal(sessions[0]!.isTopicSplit, true)
    assert.equal(sessions[1]!.isTopicSplit, true)
  })

  it('splitFromSessionId 应正确设置', () => {
    const result: TopicSplitResult = {
      needsSplit: true,
      topics: [
        { topicName: '话题A', messageIds: ['msg-1'], summary: '摘要' },
        { topicName: '话题B', messageIds: ['msg-3'], summary: '摘要' },
      ],
    }

    const sessions = createSessionsFromTopicSplit(result, sourceMessages, 'session-abc')

    assert.equal(sessions[0]!.splitFromSessionId, 'session-abc')
    assert.equal(sessions[1]!.splitFromSessionId, 'session-abc')
  })

  it('session id 应包含 split 标识', () => {
    const result: TopicSplitResult = {
      needsSplit: true,
      topics: [
        { topicName: '话题A', messageIds: ['msg-1'], summary: '摘要' },
      ],
    }

    const sessions = createSessionsFromTopicSplit(result, sourceMessages, 'session-original')

    assert.ok(sessions[0]!.id.startsWith('session-split-'))
  })

  it('空 topics 应返回空 session 列表', () => {
    const result: TopicSplitResult = {
      needsSplit: false,
      topics: [],
      reason: '话题统一',
    }

    const sessions = createSessionsFromTopicSplit(result, sourceMessages, 'session-original')

    assert.deepEqual(sessions, [])
  })

  it('messageIds 中不存在的 ID 应被忽略', () => {
    const result: TopicSplitResult = {
      needsSplit: true,
      topics: [
        { topicName: '话题A', messageIds: ['msg-1', 'msg-nonexistent'], summary: '摘要' },
        { topicName: '话题B', messageIds: ['msg-3'], summary: '摘要' },
      ],
    }

    const sessions = createSessionsFromTopicSplit(result, sourceMessages, 'session-original')

    // msg-nonexistent 不在 sourceMessages 中，应被过滤
    assert.equal(sessions[0]!.messages.length, 1)
    assert.equal(sessions[0]!.messages[0]!.id, 'msg-1')
  })

  it('三个话题应创建三个 session', () => {
    const threeTopicMessages: ChatMessage[] = [
      { id: 'msg-1', role: 'user', content: '话题1', timestamp: 1000 },
      { id: 'msg-2', role: 'assistant', content: '回复1', timestamp: 2000 },
      { id: 'msg-3', role: 'user', content: '话题2', timestamp: 3000 },
      { id: 'msg-4', role: 'assistant', content: '回复2', timestamp: 4000 },
      { id: 'msg-5', role: 'user', content: '话题3', timestamp: 5000 },
      { id: 'msg-6', role: 'assistant', content: '回复3', timestamp: 6000 },
    ]
    const result: TopicSplitResult = {
      needsSplit: true,
      topics: [
        { topicName: '话题1', messageIds: ['msg-1', 'msg-2'], summary: '摘要1' },
        { topicName: '话题2', messageIds: ['msg-3', 'msg-4'], summary: '摘要2' },
        { topicName: '话题3', messageIds: ['msg-5', 'msg-6'], summary: '摘要3' },
      ],
    }

    const sessions = createSessionsFromTopicSplit(result, threeTopicMessages, 'session-original')

    assert.equal(sessions.length, 3)
    assert.equal(sessions[0]!.messages.length, 2)
    assert.equal(sessions[1]!.messages.length, 2)
    assert.equal(sessions[2]!.messages.length, 2)
  })
})

// ============================================================================
// 3. computeTotalRounds() 测试
// ============================================================================

describe('computeTotalRounds()', () => {
  describe('空消息列表', () => {
    it('空列表应返回 0', () => {
      assert.equal(computeTotalRounds([]), 0)
    })
  })

  describe('单条消息', () => {
    it('单条用户消息应返回 1', () => {
      const messages: ChatMessage[] = [
        { id: 'msg-1', role: 'user', content: '你好', timestamp: 1000 },
      ]
      assert.equal(computeTotalRounds(messages), 1)
    })

    it('单条 assistant 消息应返回 0', () => {
      const messages: ChatMessage[] = [
        { id: 'msg-1', role: 'assistant', content: '你好', timestamp: 1000 },
      ]
      assert.equal(computeTotalRounds(messages), 0)
    })

    it('单条 system 消息应返回 0', () => {
      const messages: ChatMessage[] = [
        { id: 'msg-1', role: 'system', content: '系统', timestamp: 1000 },
      ]
      assert.equal(computeTotalRounds(messages), 0)
    })
  })

  describe('多轮对话', () => {
    it('3 轮对话应返回 3', () => {
      assert.equal(computeTotalRounds(STANDARD_MESSAGES), 3)
    })

    it('只统计用户消息数量', () => {
      const messages: ChatMessage[] = [
        { id: 'msg-1', role: 'user', content: '你好', timestamp: 1000 },
        { id: 'msg-2', role: 'assistant', content: '你好！', timestamp: 2000 },
        { id: 'msg-3', role: 'user', content: '帮我写代码', timestamp: 3000 },
        { id: 'msg-4', role: 'assistant', content: '好的', timestamp: 4000 },
      ]
      assert.equal(computeTotalRounds(messages), 2)
    })
  })

  describe('压缩摘要', () => {
    it('压缩摘要消息不应计入轮次', () => {
      const messages: ChatMessage[] = [
        { id: 'msg-summary', role: 'system', content: '摘要', timestamp: 500, isCompressionSummary: true },
        { id: 'msg-1', role: 'user', content: '你好', timestamp: 1000 },
        { id: 'msg-2', role: 'assistant', content: '你好！', timestamp: 2000 },
      ]
      assert.equal(computeTotalRounds(messages), 1)
    })

    it('用户消息但标记为压缩摘要不应计入', () => {
      const messages: ChatMessage[] = [
        { id: 'msg-1', role: 'user', content: '旧问题', timestamp: 500, isCompressionSummary: true },
        { id: 'msg-2', role: 'user', content: '新问题', timestamp: 1000 },
      ]
      assert.equal(computeTotalRounds(messages), 1)
    })
  })

  describe('大量消息', () => {
    it('100 轮对话应返回 100', () => {
      const messages: ChatMessage[] = Array.from({ length: 200 }, (_, i) => ({
        id: `msg-${i}`,
        role: (i % 2 === 0 ? 'user' : 'assistant') as MessageRole,
        content: `消息 ${i}`,
        timestamp: i * 1000,
      }))
      assert.equal(computeTotalRounds(messages), 100)
    })
  })
})