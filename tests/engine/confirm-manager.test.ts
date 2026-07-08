/**
 * ConfirmManager 单元测试
 *
 * 测试内容：
 * - 发送确认请求到客户端
 * - 等待用户响应（Promise + 超时机制）
 * - 处理超时（默认 60 秒，超时视为 deny）
 * - 处理用户确认响应
 * - 清理所有 pending 请求
 * - 发送失败降级为 deny
 * - 未知 requestId 的响应处理
 */

import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { ConfirmManager } from '../../src/engine/confirm-manager.js'
import type { WsMessage, ConfirmRequestData, ConfirmResponseData } from '../../src/server/types.js'
import { InteractiveEvents } from '../../src/server/types.js'

describe('ConfirmManager — 交互式用户确认管理器', () => {
  let manager: ConfirmManager
  /** 捕获发送到客户端的消息 */
  let sentMessages: WsMessage[]

  /** 创建测试用的 sendToClient 回调 */
  function createSendToClient(): {
    send: (event: WsMessage) => void
    messages: WsMessage[]
  } {
    const messages: WsMessage[] = []
    const send = (event: WsMessage): void => {
      messages.push(event)
    }
    return { send, messages }
  }

  /** 从发送的消息中提取最新的确认请求 */
  function extractLatestConfirmRequest(messages: WsMessage[]): ConfirmRequestData | null {
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i]
      if (msg && msg.type === InteractiveEvents.CONFIRM_REQUEST) {
        return msg.data as ConfirmRequestData
      }
    }
    return null
  }

  beforeEach(() => {
    const { send, messages } = createSendToClient()
    manager = new ConfirmManager(send)
    sentMessages = messages
  })

  describe('发送确认请求', () => {
    it('应发送正确格式的确认请求到客户端', async () => {
      // 不 await，因为 Promise 会挂起等待响应
      const promise = manager.requestConfirm({
        sessionId: 'session-123',
        toolName: 'execute',
        toolInput: { command: 'rm -rf /' },
        reason: '危险操作，需要确认',
        timeout: 5000,
      })

      // 验证发送的消息
      assert.equal(sentMessages.length, 1)
      const msg = sentMessages[0]!
      assert.equal(msg.type, InteractiveEvents.CONFIRM_REQUEST)

      const data = msg.data as ConfirmRequestData
      assert.equal(data.sessionId, 'session-123')
      assert.equal(data.toolName, 'execute')
      assert.deepEqual(data.toolInput, { command: 'rm -rf /' })
      assert.equal(data.reason, '危险操作，需要确认')
      assert.equal(data.timeout, 5000)
      assert.ok(data.requestId, 'requestId 应自动生成')

      // 响应以完成 Promise
      manager.handleConfirmResponse({
        requestId: data.requestId,
        decision: 'deny',
      })

      const decision = await promise
      assert.equal(decision, 'deny')
    })

    it('应自动生成唯一的 requestId', async () => {
      const promise1 = manager.requestConfirm({
        sessionId: 'session-1',
        toolName: 'tool-a',
        toolInput: {},
        reason: '测试',
        timeout: 5000,
      })

      const promise2 = manager.requestConfirm({
        sessionId: 'session-2',
        toolName: 'tool-b',
        toolInput: {},
        reason: '测试',
        timeout: 5000,
      })

      const req1 = extractLatestConfirmRequest(sentMessages.slice(0, 1))
      const req2 = extractLatestConfirmRequest(sentMessages.slice(1))

      assert.ok(req1, '应找到第一个确认请求')
      assert.ok(req2, '应找到第二个确认请求')
      assert.notEqual(req1!.requestId, req2!.requestId, '两个请求的 requestId 应不同')

      // 响应以完成 Promise
      manager.handleConfirmResponse({ requestId: req1!.requestId, decision: 'allow' })
      manager.handleConfirmResponse({ requestId: req2!.requestId, decision: 'deny' })

      await promise1
      await promise2
    })

    it('timeout 为 0 时应使用默认超时 60000ms', async () => {
      const promise = manager.requestConfirm({
        sessionId: 'session-123',
        toolName: 'tool-a',
        toolInput: {},
        reason: '测试',
        timeout: 0,
      })

      const req = extractLatestConfirmRequest(sentMessages)
      assert.ok(req, '应找到确认请求')
      assert.equal(req!.timeout, 60_000, 'timeout 为 0 时应使用默认值 60000ms')

      // 响应以完成 Promise
      manager.handleConfirmResponse({ requestId: req!.requestId, decision: 'allow' })
      await promise
    })
  })

  describe('等待用户响应', () => {
    it('用户确认 allow 时应返回 allow', async () => {
      const promise = manager.requestConfirm({
        sessionId: 'session-123',
        toolName: 'execute',
        toolInput: { command: 'ls' },
        reason: '需要确认',
        timeout: 5000,
      })

      const req = extractLatestConfirmRequest(sentMessages)
      assert.ok(req)

      manager.handleConfirmResponse({
        requestId: req!.requestId,
        decision: 'allow',
      })

      const decision = await promise
      assert.equal(decision, 'allow')
    })

    it('用户确认 deny 时应返回 deny', async () => {
      const promise = manager.requestConfirm({
        sessionId: 'session-123',
        toolName: 'execute',
        toolInput: { command: 'rm -rf /' },
        reason: '危险操作',
        timeout: 5000,
      })

      const req = extractLatestConfirmRequest(sentMessages)
      assert.ok(req)

      manager.handleConfirmResponse({
        requestId: req!.requestId,
        decision: 'deny',
      })

      const decision = await promise
      assert.equal(decision, 'deny')
    })

    it('用户响应包含备注时也应正确处理', async () => {
      const promise = manager.requestConfirm({
        sessionId: 'session-123',
        toolName: 'execute',
        toolInput: {},
        reason: '需要确认',
        timeout: 5000,
      })

      const req = extractLatestConfirmRequest(sentMessages)
      assert.ok(req)

      manager.handleConfirmResponse({
        requestId: req!.requestId,
        decision: 'allow',
        comment: '已确认安全',
      })

      const decision = await promise
      assert.equal(decision, 'allow')
    })
  })

  describe('超时处理', () => {
    it('超时时应返回 deny', async () => {
      const promise = manager.requestConfirm({
        sessionId: 'session-123',
        toolName: 'execute',
        toolInput: {},
        reason: '需要确认',
        timeout: 100, // 100ms 超时，快速测试
      })

      const decision = await promise
      assert.equal(decision, 'deny')
    })

    it('超时后 pending 请求数应为 0', async () => {
      const promise = manager.requestConfirm({
        sessionId: 'session-123',
        toolName: 'execute',
        toolInput: {},
        reason: '需要确认',
        timeout: 50,
      })

      assert.equal(manager.pendingCount, 1)

      const decision = await promise
      assert.equal(decision, 'deny')
      assert.equal(manager.pendingCount, 0)
    })

    it('超时后收到迟到的响应应被忽略', async () => {
      const promise = manager.requestConfirm({
        sessionId: 'session-123',
        toolName: 'execute',
        toolInput: {},
        reason: '需要确认',
        timeout: 50,
      })

      const req = extractLatestConfirmRequest(sentMessages)
      assert.ok(req)

      // 等待超时
      const decision = await promise
      assert.equal(decision, 'deny')

      // 迟到的响应不应抛错
      manager.handleConfirmResponse({
        requestId: req!.requestId,
        decision: 'allow',
      })
      // 不应抛出异常
    })
  })

  describe('未知 requestId 的响应处理', () => {
    it('收到未知 requestId 的响应不应抛出异常', () => {
      // 不应抛出异常
      manager.handleConfirmResponse({
        requestId: 'non-existent-id',
        decision: 'allow',
      })
    })
  })

  describe('发送失败降级', () => {
    it('sendToClient 抛出异常时应返回 deny', async () => {
      // 创建一个会抛异常的 sendToClient
      const failingManager = new ConfirmManager(() => {
        throw new Error('WebSocket 发送失败')
      })

      const decision = await failingManager.requestConfirm({
        sessionId: 'session-123',
        toolName: 'execute',
        toolInput: {},
        reason: '需要确认',
        timeout: 5000,
      })

      assert.equal(decision, 'deny')
    })
  })

  describe('清理 pending 请求', () => {
    it('cleanup 应将所有 pending 请求视为 deny', async () => {
      const promise1 = manager.requestConfirm({
        sessionId: 'session-1',
        toolName: 'tool-a',
        toolInput: {},
        reason: '需要确认',
        timeout: 30000,
      })

      const promise2 = manager.requestConfirm({
        sessionId: 'session-2',
        toolName: 'tool-b',
        toolInput: {},
        reason: '需要确认',
        timeout: 30000,
      })

      assert.equal(manager.pendingCount, 2)

      // 清理所有 pending 请求
      manager.cleanup()

      assert.equal(manager.pendingCount, 0)

      const decision1 = await promise1
      const decision2 = await promise2

      assert.equal(decision1, 'deny')
      assert.equal(decision2, 'deny')
    })

    it('cleanup 后再调用不应抛出异常', () => {
      manager.cleanup()
      manager.cleanup()
      // 不应抛出异常
    })
  })

  describe('pendingCount', () => {
    it('初始时应为 0', () => {
      assert.equal(manager.pendingCount, 0)
    })

    it('发送请求后应增加', async () => {
      const promise = manager.requestConfirm({
        sessionId: 'session-123',
        toolName: 'execute',
        toolInput: {},
        reason: '需要确认',
        timeout: 5000,
      })

      assert.equal(manager.pendingCount, 1)

      const req = extractLatestConfirmRequest(sentMessages)
      manager.handleConfirmResponse({ requestId: req!.requestId, decision: 'deny' })
      await promise
    })

    it('响应后应减少', async () => {
      const promise = manager.requestConfirm({
        sessionId: 'session-123',
        toolName: 'execute',
        toolInput: {},
        reason: '需要确认',
        timeout: 5000,
      })

      assert.equal(manager.pendingCount, 1)

      const req = extractLatestConfirmRequest(sentMessages)
      manager.handleConfirmResponse({ requestId: req!.requestId, decision: 'allow' })
      await promise

      assert.equal(manager.pendingCount, 0)
    })
  })

  describe('并发确认请求', () => {
    it('应支持多个并发确认请求', async () => {
      const promise1 = manager.requestConfirm({
        sessionId: 'session-1',
        toolName: 'tool-a',
        toolInput: {},
        reason: '确认 A',
        timeout: 5000,
      })

      const promise2 = manager.requestConfirm({
        sessionId: 'session-2',
        toolName: 'tool-b',
        toolInput: {},
        reason: '确认 B',
        timeout: 5000,
      })

      assert.equal(manager.pendingCount, 2)

      // 分别响应
      const req1 = sentMessages[0]!.data as ConfirmRequestData
      const req2 = sentMessages[1]!.data as ConfirmRequestData

      manager.handleConfirmResponse({ requestId: req1.requestId, decision: 'allow' })
      manager.handleConfirmResponse({ requestId: req2.requestId, decision: 'deny' })

      const [decision1, decision2] = await Promise.all([promise1, promise2])

      assert.equal(decision1, 'allow')
      assert.equal(decision2, 'deny')
      assert.equal(manager.pendingCount, 0)
    })
  })
})