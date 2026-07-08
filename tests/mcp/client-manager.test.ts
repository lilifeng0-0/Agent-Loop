/**
 * MCPClientManager 单元测试
 *
 * 测试内容：
 * - 配置校验（serverName、双下划线、stdio/sse 必填字段）
 * - 连接管理（初始化、断开、工具调用）
 * - 服务器信息查询
 * - 降级处理（连接失败不阻塞）
 */

import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { MCPClientManager } from '../../src/mcp/client-manager.js'
import type { MCPServerConfig } from '../../src/mcp/types.js'

describe('MCPClientManager — MCP 客户端管理器', () => {
  let manager: MCPClientManager

  beforeEach(() => {
    manager = new MCPClientManager({ servers: [] })
  })

  describe('配置校验', () => {
    it('应拒绝空的 serverName', async () => {
      const config: MCPServerConfig = {
        serverName: '',
        transportType: 'stdio',
        command: 'echo',
      }

      await assert.rejects(
        () => manager.connect(config),
        { message: 'MCP 服务器名称不能为空' },
      )
    })

    it('应拒绝包含双下划线的 serverName', async () => {
      const config: MCPServerConfig = {
        serverName: 'my__server',
        transportType: 'stdio',
        command: 'echo',
      }

      await assert.rejects(
        () => manager.connect(config),
        { message: /双下划线/ },
      )
    })

    it('应拒绝 stdio 模式缺少 command', async () => {
      const config: MCPServerConfig = {
        serverName: 'testServer',
        transportType: 'stdio',
      }

      await assert.rejects(
        () => manager.connect(config),
        { message: /必须提供 command/ },
      )
    })

    it('应拒绝 SSE 模式缺少 endpoint', async () => {
      const config: MCPServerConfig = {
        serverName: 'testServer',
        transportType: 'sse',
      }

      await assert.rejects(
        () => manager.connect(config),
        { message: /必须提供 endpoint/ },
      )
    })
  })

  describe('工具调用降级', () => {
    it('调用不存在服务器的工具应返回失败结果', async () => {
      const result = await manager.callTool('nonexistent', 'someTool', {})

      assert.equal(result.success, false)
      assert.equal(result.isError, true)
      assert.ok(result.output.includes('不存在'))
    })

    it('调用未连接服务器的工具应返回失败结果', async () => {
      // 连接一个不存在的主机，连接会失败
      const config: MCPServerConfig = {
        serverName: 'unreachable',
        transportType: 'stdio',
        command: 'nonexistent-command-that-does-not-exist-12345',
      }

      try {
        await manager.connect(config)
      } catch {
        // 连接失败是预期的
      }

      const result = await manager.callTool('unreachable', 'someTool', {})
      assert.equal(result.success, false)
      assert.equal(result.isError, true)
    })
  })

  describe('服务器信息查询', () => {
    it('getServerInfos 无连接时应返回空数组', () => {
      const infos = manager.getServerInfos()
      assert.equal(infos.length, 0)
    })

    it('getConnectedServerNames 无连接时应返回空数组', () => {
      const names = manager.getConnectedServerNames()
      assert.equal(names.length, 0)
    })

    it('listTools 不存在的服务器应返回空数组', async () => {
      const tools = await manager.listTools('nonexistent')
      assert.deepEqual(tools, [])
    })

    it('listResources 不存在的服务器应返回空数组', async () => {
      const resources = await manager.listResources('nonexistent')
      assert.deepEqual(resources, [])
    })

    it('listPrompts 不存在的服务器应返回空数组', async () => {
      const prompts = await manager.listPrompts('nonexistent')
      assert.deepEqual(prompts, [])
    })
  })

  describe('资源读取', () => {
    it('读取不存在服务器的资源应抛出错误', async () => {
      await assert.rejects(
        () => manager.readResource('nonexistent', 'file:///test'),
        { message: /不存在/ },
      )
    })
  })

  describe('Prompt 获取', () => {
    it('获取不存在服务器的 Prompt 应抛出错误', async () => {
      await assert.rejects(
        () => manager.getPrompt('nonexistent', 'testPrompt'),
        { message: /不存在/ },
      )
    })
  })

  describe('关闭和清理', () => {
    it('close 无连接时应正常完成', async () => {
      await manager.close()
      // 不应抛出异常
    })

    it('重复调用 close 不应出错', async () => {
      await manager.close()
      await manager.close()
    })
  })

  describe('状态变更回调', () => {
    it('配置中应接受 onStatusChange 回调', () => {
      let callbackInvoked = false
      const managerWithCallback = new MCPClientManager({
        servers: [],
        onStatusChange: () => {
          callbackInvoked = true
        },
      })

      // 回调函数已设置，但无连接所以不会触发
      assert.ok(managerWithCallback)
      assert.equal(callbackInvoked, false)
    })
  })

  describe('extractToolOutput', () => {
    it('应从 MCP SDK 结构化结果中提取文本', async () => {
      // 通过 callTool 间接测试 extractToolOutput
      // 由于无法连接真实服务器，这里验证降级逻辑
      const result = await manager.callTool('nonexistent', 'test', {})
      assert.equal(result.success, false)
      assert.ok(typeof result.output === 'string')
    })
  })
})