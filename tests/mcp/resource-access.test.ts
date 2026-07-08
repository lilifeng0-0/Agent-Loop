/**
 * MCPResourceAccess 单元测试
 *
 * 测试内容：
 * - 资源读取降级（服务器不存在/未连接）
 * - 资源列表查询
 * - 资源订阅/取消订阅
 * - 资源变更通知
 */

import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { MCPResourceAccess } from '../../src/mcp/resource-access.js'
import { MCPClientManager } from '../../src/mcp/client-manager.js'

describe('MCPResourceAccess — MCP 资源访问器', () => {
  let resourceAccess: MCPResourceAccess
  let clientManager: MCPClientManager

  beforeEach(() => {
    clientManager = new MCPClientManager({ servers: [] })
    resourceAccess = new MCPResourceAccess(clientManager)
  })

  describe('资源读取', () => {
    it('读取不存在服务器的资源应返回错误信息', async () => {
      const result = await resourceAccess.readResource('nonexistent', 'file:///test')

      assert.equal(result.uri, 'file:///test')
      assert.ok(result.text?.includes('不存在'))
    })

    it('读取未连接服务器的资源应返回错误信息', async () => {
      const result = await resourceAccess.readResource('nonexistent', 'file:///test')
      assert.ok(result.text?.includes('错误'))
    })
  })

  describe('资源列表查询', () => {
    it('查询不存在服务器的资源列表应返回空数组', async () => {
      const resources = await resourceAccess.listResources('nonexistent')
      assert.deepEqual(resources, [])
    })

    it('查询所有服务器的资源列表应返回空数组（无连接）', async () => {
      const allResources = await resourceAccess.listAllResources()
      assert.deepEqual(allResources, [])
    })
  })

  describe('资源订阅', () => {
    it('应能订阅资源变更', () => {
      let notified = false
      resourceAccess.subscribe('file:///test', () => {
        notified = true
      })

      resourceAccess.notifyResourceChange('file:///test')
      assert.equal(notified, true)
    })

    it('应能取消指定回调的订阅', () => {
      let count = 0
      const callback = () => { count++ }

      resourceAccess.subscribe('file:///test', callback)
      resourceAccess.unsubscribe('file:///test', callback)

      resourceAccess.notifyResourceChange('file:///test')
      assert.equal(count, 0)
    })

    it('不指定回调时应移除所有订阅', () => {
      let count1 = 0
      let count2 = 0

      resourceAccess.subscribe('file:///test', () => { count1++ })
      resourceAccess.subscribe('file:///test', () => { count2++ })
      resourceAccess.unsubscribe('file:///test')

      resourceAccess.notifyResourceChange('file:///test')
      assert.equal(count1, 0)
      assert.equal(count2, 0)
    })

    it('通知未订阅的资源应无效果', () => {
      // 不应抛出异常
      resourceAccess.notifyResourceChange('file:///nonexistent')
    })

    it('订阅回调抛出异常不应影响其他回调', () => {
      let count = 0

      resourceAccess.subscribe('file:///test', () => {
        throw new Error('回调异常')
      })
      resourceAccess.subscribe('file:///test', () => {
        count++
      })

      resourceAccess.notifyResourceChange('file:///test')
      assert.equal(count, 1)
    })
  })

  describe('清理订阅', () => {
    it('clearSubscriptions 应移除所有订阅', () => {
      let count = 0
      resourceAccess.subscribe('file:///a', () => { count++ })
      resourceAccess.subscribe('file:///b', () => { count++ })

      resourceAccess.clearSubscriptions()

      resourceAccess.notifyResourceChange('file:///a')
      resourceAccess.notifyResourceChange('file:///b')
      assert.equal(count, 0)
    })
  })
})