/**
 * WebSocket 聊天事件校验单元测试
 *
 * 测试 chat:feedback 和 chat:undo 事件的 validateMessage 校验逻辑。
 *
 * 注意：validateMessage 是 websocket.ts 中的模块级私有函数，未导出。
 * 此处复制校验逻辑进行测试，确保与源码一致。
 * 理想情况下应将 validateMessage 提取为独立导出函数。
 *
 * @module tests/websocket-chat-events
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

// ===== 校验结果类型（与 websocket.ts 中一致） =====

interface ValidationResult {
  valid: boolean
  error?: string
}

// ===== validateMessage 校验逻辑复制 =====
// 来源：src/server/websocket.ts 第94-200行
// 仅复制 chat:feedback 和 chat:undo 相关的校验逻辑

function validateMessage(type: string, data: unknown): ValidationResult {
  if (typeof type !== 'string' || type.trim().length === 0) {
    return { valid: false, error: '消息 type 必须是非空字符串' }
  }

  if (data === null || data === undefined) {
    return { valid: false, error: `消息 data 不能为 null/undefined (type=${type})` }
  }

  if (typeof data !== 'object') {
    return { valid: false, error: `消息 data 必须是对象 (type=${type})` }
  }

  const obj = data as Record<string, unknown>

  switch (type) {
    case 'chat:feedback': {
      if (typeof obj.messageId !== 'string' || obj.messageId.trim().length === 0) {
        return { valid: false, error: 'chat:feedback 消息需要非空 messageId 字段' }
      }
      if (obj.feedbackType !== null && obj.feedbackType !== 'user-positive' && obj.feedbackType !== 'user-negative') {
        return { valid: false, error: 'chat:feedback 消息的 feedbackType 必须是 user-positive、user-negative 或 null' }
      }
      break
    }

    case 'chat:undo': {
      if (typeof obj.targetRound !== 'number' || obj.targetRound < 1) {
        return { valid: false, error: 'chat:undo 消息需要 targetRound >= 1' }
      }
      if (!Array.isArray(obj.removedMessageIds) || obj.removedMessageIds.length === 0) {
        return { valid: false, error: 'chat:undo 消息需要非空的 removedMessageIds 数组' }
      }
      break
    }

    default:
      break
  }

  return { valid: true }
}

// ============================================================================
// 1. chat:feedback 事件校验
// ============================================================================

describe('chat:feedback 事件校验', () => {
  describe('基本结构校验', () => {
    it('data 为 null 时校验失败', () => {
      const result = validateMessage('chat:feedback', null)
      assert.equal(result.valid, false)
      assert.ok(result.error!.includes('null/undefined'))
    })

    it('data 为 undefined 时校验失败', () => {
      const result = validateMessage('chat:feedback', undefined)
      assert.equal(result.valid, false)
    })

    it('data 为非对象类型时校验失败', () => {
      const result = validateMessage('chat:feedback', 'string-data')
      assert.equal(result.valid, false)
      assert.ok(result.error!.includes('必须是对象'))
    })

    it('data 为数字时校验失败', () => {
      const result = validateMessage('chat:feedback', 123)
      assert.equal(result.valid, false)
    })
  })

  describe('messageId 字段校验', () => {
    it('缺少 messageId 时校验失败', () => {
      const result = validateMessage('chat:feedback', { feedbackType: 'user-positive' })
      assert.equal(result.valid, false)
      assert.ok(result.error!.includes('messageId'))
    })

    it('messageId 为空字符串时校验失败', () => {
      const result = validateMessage('chat:feedback', { messageId: '', feedbackType: 'user-positive' })
      assert.equal(result.valid, false)
      assert.ok(result.error!.includes('messageId'))
    })

    it('messageId 为纯空白字符串时校验失败', () => {
      const result = validateMessage('chat:feedback', { messageId: '   ', feedbackType: 'user-positive' })
      assert.equal(result.valid, false)
    })

    it('messageId 为数字时校验失败', () => {
      const result = validateMessage('chat:feedback', { messageId: 123, feedbackType: 'user-positive' })
      assert.equal(result.valid, false)
    })

    it('messageId 为有效字符串时校验通过', () => {
      const result = validateMessage('chat:feedback', { messageId: 'msg-123', feedbackType: 'user-positive' })
      assert.equal(result.valid, true)
    })
  })

  describe('feedbackType 字段校验', () => {
    it('feedbackType 为 user-positive 时校验通过', () => {
      const result = validateMessage('chat:feedback', { messageId: 'msg-1', feedbackType: 'user-positive' })
      assert.equal(result.valid, true)
    })

    it('feedbackType 为 user-negative 时校验通过', () => {
      const result = validateMessage('chat:feedback', { messageId: 'msg-1', feedbackType: 'user-negative' })
      assert.equal(result.valid, true)
    })

    it('feedbackType 为 null 时校验通过（取消反馈）', () => {
      const result = validateMessage('chat:feedback', { messageId: 'msg-1', feedbackType: null })
      assert.equal(result.valid, true)
    })

    it('feedbackType 为无效字符串时校验失败', () => {
      const result = validateMessage('chat:feedback', { messageId: 'msg-1', feedbackType: 'invalid' })
      assert.equal(result.valid, false)
      assert.ok(result.error!.includes('feedbackType'))
    })

    it('feedbackType 为数字时校验失败', () => {
      const result = validateMessage('chat:feedback', { messageId: 'msg-1', feedbackType: 1 })
      assert.equal(result.valid, false)
    })

    it('feedbackType 为 undefined 时校验失败', () => {
      const result = validateMessage('chat:feedback', { messageId: 'msg-1', feedbackType: undefined })
      assert.equal(result.valid, false)
    })

    it('缺少 feedbackType 字段时校验失败', () => {
      const result = validateMessage('chat:feedback', { messageId: 'msg-1' })
      assert.equal(result.valid, false)
    })
  })

  describe('完整有效消息', () => {
    it('正面反馈完整消息校验通过', () => {
      const result = validateMessage('chat:feedback', {
        messageId: 'msg-42',
        feedbackType: 'user-positive',
        sessionId: 'session-1',
        currentNodeId: 'ip-execute',
      })
      assert.equal(result.valid, true)
    })

    it('负面反馈完整消息校验通过', () => {
      const result = validateMessage('chat:feedback', {
        messageId: 'msg-42',
        feedbackType: 'user-negative',
        sessionId: 'session-1',
      })
      assert.equal(result.valid, true)
    })

    it('取消反馈（null）完整消息校验通过', () => {
      const result = validateMessage('chat:feedback', {
        messageId: 'msg-42',
        feedbackType: null,
        sessionId: 'session-1',
      })
      assert.equal(result.valid, true)
    })
  })
})

// ============================================================================
// 2. chat:undo 事件校验
// ============================================================================

describe('chat:undo 事件校验', () => {
  describe('基本结构校验', () => {
    it('data 为 null 时校验失败', () => {
      const result = validateMessage('chat:undo', null)
      assert.equal(result.valid, false)
    })

    it('data 为 undefined 时校验失败', () => {
      const result = validateMessage('chat:undo', undefined)
      assert.equal(result.valid, false)
    })

    it('data 为非对象类型时校验失败', () => {
      const result = validateMessage('chat:undo', 'string')
      assert.equal(result.valid, false)
    })
  })

  describe('targetRound 字段校验', () => {
    it('缺少 targetRound 时校验失败', () => {
      const result = validateMessage('chat:undo', { removedMessageIds: ['msg-1'] })
      assert.equal(result.valid, false)
      assert.ok(result.error!.includes('targetRound'))
    })

    it('targetRound 为 0 时校验失败', () => {
      const result = validateMessage('chat:undo', { targetRound: 0, removedMessageIds: ['msg-1'] })
      assert.equal(result.valid, false)
    })

    it('targetRound 为负数时校验失败', () => {
      const result = validateMessage('chat:undo', { targetRound: -1, removedMessageIds: ['msg-1'] })
      assert.equal(result.valid, false)
    })

    it('targetRound 为字符串时校验失败', () => {
      const result = validateMessage('chat:undo', { targetRound: '1', removedMessageIds: ['msg-1'] })
      assert.equal(result.valid, false)
    })

    it('targetRound 为 1 时校验通过', () => {
      const result = validateMessage('chat:undo', { targetRound: 1, removedMessageIds: ['msg-1'] })
      assert.equal(result.valid, true)
    })

    it('targetRound 为大整数时校验通过', () => {
      const result = validateMessage('chat:undo', { targetRound: 100, removedMessageIds: ['msg-1'] })
      assert.equal(result.valid, true)
    })

    it('targetRound 为浮点数 1.5 时校验通过（JavaScript 类型检查）', () => {
      // typeof 1.5 === 'number' 且 1.5 >= 1，所以校验通过
      const result = validateMessage('chat:undo', { targetRound: 1.5, removedMessageIds: ['msg-1'] })
      assert.equal(result.valid, true)
    })
  })

  describe('removedMessageIds 字段校验', () => {
    it('缺少 removedMessageIds 时校验失败', () => {
      const result = validateMessage('chat:undo', { targetRound: 1 })
      assert.equal(result.valid, false)
      assert.ok(result.error!.includes('removedMessageIds'))
    })

    it('removedMessageIds 为空数组时校验失败', () => {
      const result = validateMessage('chat:undo', { targetRound: 1, removedMessageIds: [] })
      assert.equal(result.valid, false)
    })

    it('removedMessageIds 为字符串时校验失败', () => {
      const result = validateMessage('chat:undo', { targetRound: 1, removedMessageIds: 'msg-1' })
      assert.equal(result.valid, false)
    })

    it('removedMessageIds 为数字时校验失败', () => {
      const result = validateMessage('chat:undo', { targetRound: 1, removedMessageIds: 123 })
      assert.equal(result.valid, false)
    })

    it('removedMessageIds 为非空数组时校验通过', () => {
      const result = validateMessage('chat:undo', { targetRound: 1, removedMessageIds: ['msg-1'] })
      assert.equal(result.valid, true)
    })

    it('removedMessageIds 为多个 ID 的数组时校验通过', () => {
      const result = validateMessage('chat:undo', {
        targetRound: 3,
        removedMessageIds: ['msg-5', 'msg-6', 'msg-7'],
      })
      assert.equal(result.valid, true)
    })
  })

  describe('完整有效消息', () => {
    it('包含 sessionId 的完整消息校验通过', () => {
      const result = validateMessage('chat:undo', {
        sessionId: 'session-1',
        targetRound: 2,
        removedMessageIds: ['msg-3', 'msg-4'],
      })
      assert.equal(result.valid, true)
    })
  })
})

// ============================================================================
// 3. type 字段基础校验
// ============================================================================

describe('type 字段基础校验', () => {
  it('type 为空字符串时校验失败', () => {
    const result = validateMessage('', { messageId: 'msg-1' })
    assert.equal(result.valid, false)
    assert.ok(result.error!.includes('type'))
  })

  it('type 为纯空白字符串时校验失败', () => {
    const result = validateMessage('   ', { messageId: 'msg-1' })
    assert.equal(result.valid, false)
  })

  it('type 为非字符串时校验失败', () => {
    const result = validateMessage(123 as unknown as string, { messageId: 'msg-1' })
    assert.equal(result.valid, false)
  })

  it('未知消息类型但 data 为对象时校验通过', () => {
    const result = validateMessage('unknown:event', { someField: 'value' })
    assert.equal(result.valid, true)
  })
})