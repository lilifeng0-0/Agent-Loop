/**
 * SkillMCPIntegration 集成测试
 *
 * 测试内容：
 * - MCP 集成初始化和降级
 * - MCP 工具定义获取
 * - MCP 服务器状态查询
 * - MCP 不可用时 Agent Loop 正常运行
 */

import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { SkillMCPIntegration } from '../../src/integration/skill-mcp.js'
import { MCPClientManager } from '../../src/mcp/client-manager.js'
import { MCPToolDiscovery } from '../../src/mcp/tool-discovery.js'
import { ToolRegistry } from '../../src/tools/registry.js'
import type { MCPServerConfig } from '../../src/mcp/types.js'

describe('SkillMCPIntegration — MCP 集成', () => {
  let mcpManager: MCPClientManager
  let toolRegistry: ToolRegistry
  let toolDiscovery: MCPToolDiscovery
  let integration: SkillMCPIntegration

  beforeEach(() => {
    const servers: MCPServerConfig[] = []
    mcpManager = new MCPClientManager({ servers })
    toolRegistry = new ToolRegistry()
    toolDiscovery = new MCPToolDiscovery(mcpManager, toolRegistry)
    integration = new SkillMCPIntegration(mcpManager, toolRegistry, toolDiscovery, { servers })
  })

  describe('初始化', () => {
    it('无 MCP 服务器时应正常初始化', async () => {
      await integration.initialize()
      assert.equal(integration.isInitialized(), true)
    })

    it('重复初始化不应出错', async () => {
      await integration.initialize()
      await integration.initialize()
      assert.equal(integration.isInitialized(), true)
    })
  })

  describe('MCP 工具定义', () => {
    it('无 MCP 工具时应返回空数组', () => {
      const tools = integration.getMCPToolDefinitions()
      assert.equal(tools.length, 0)
    })
  })

  describe('MCP 服务器状态', () => {
    it('无连接时应返回空数组', () => {
      const infos = integration.getServerInfos()
      assert.equal(infos.length, 0)
    })
  })

  describe('刷新工具', () => {
    it('未初始化时 refreshTools 不应出错', async () => {
      await integration.refreshTools()
      // 不应抛出异常
    })

    it('初始化后 refreshTools 不应出错', async () => {
      await integration.initialize()
      await integration.refreshTools()
    })
  })

  describe('关闭', () => {
    it('关闭未初始化的集成不应出错', async () => {
      await integration.close()
    })

    it('关闭已初始化的集成应正常完成', async () => {
      await integration.initialize()
      await integration.close()
      assert.equal(integration.isInitialized(), false)
    })
  })

  describe('降级测试', () => {
    it('MCP 不可用时 Agent Loop 应正常运行', async () => {
      // 使用无效的 MCP 服务器配置
      const badConfig: MCPServerConfig = {
        serverName: 'unreachable-server',
        transportType: 'stdio',
        command: 'nonexistent-command-xyz-12345',
      }

      const badManager = new MCPClientManager({ servers: [badConfig] })
      const badRegistry = new ToolRegistry()
      const badDiscovery = new MCPToolDiscovery(badManager, badRegistry)
      const badIntegration = new SkillMCPIntegration(
        badManager,
        badRegistry,
        badDiscovery,
        { servers: [badConfig] },
      )

      // 初始化应不抛出异常（降级为无 MCP 工具模式）
      await badIntegration.initialize()

      // MCP 工具列表应为空
      const tools = badIntegration.getMCPToolDefinitions()
      assert.equal(tools.length, 0)

      await badIntegration.close()
    })
  })

  describe('回调通知', () => {
    it('应接受 onToolsUpdate 回调', () => {
      let toolsUpdated = false
      const integrationWithCallback = new SkillMCPIntegration(
        mcpManager,
        toolRegistry,
        toolDiscovery,
        {
          servers: [],
          onToolsUpdate: () => { toolsUpdated = true },
        },
      )

      assert.ok(integrationWithCallback)
    })

    it('应接受 onServerStatusChange 回调', () => {
      const integrationWithCallback = new SkillMCPIntegration(
        mcpManager,
        toolRegistry,
        toolDiscovery,
        {
          servers: [],
          onServerStatusChange: () => {},
        },
      )

      assert.ok(integrationWithCallback)
    })
  })
})