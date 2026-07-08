/**
 * MCPToolDiscovery 单元测试
 *
 * 测试内容：
 * - 工具名称前缀格式（mcp__{serverName}__{toolName}）
 * - 工具名称解析
 * - MCP 工具判断
 * - 工具 Schema 校验
 * - 工具注册和发现流程
 */

import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { MCPToolDiscovery } from '../../src/mcp/tool-discovery.js'
import { MCPClientManager } from '../../src/mcp/client-manager.js'
import { ToolRegistry } from '../../src/tools/registry.js'
import type { MCPToolDef } from '../../src/mcp/types.js'

describe('MCPToolDiscovery — MCP 工具发现注册器', () => {
  let discovery: MCPToolDiscovery
  let clientManager: MCPClientManager
  let toolRegistry: ToolRegistry

  beforeEach(() => {
    clientManager = new MCPClientManager({ servers: [] })
    toolRegistry = new ToolRegistry()
    discovery = new MCPToolDiscovery(clientManager, toolRegistry)
  })

  describe('工具名称前缀', () => {
    it('应生成 mcp__ 前缀的工具名称', () => {
      const prefixedName = discovery.getPrefixedToolName('myServer', 'myTool')
      assert.equal(prefixedName, 'mcp__myServer__myTool')
    })

    it('不同服务器和工具应生成不同的前缀名称', () => {
      const name1 = discovery.getPrefixedToolName('server1', 'tool1')
      const name2 = discovery.getPrefixedToolName('server2', 'tool2')
      assert.notEqual(name1, name2)
    })

    it('相同服务器不同工具应生成不同前缀名称', () => {
      const name1 = discovery.getPrefixedToolName('myServer', 'tool1')
      const name2 = discovery.getPrefixedToolName('myServer', 'tool2')
      assert.notEqual(name1, name2)
    })
  })

  describe('工具名称解析', () => {
    it('应正确解析 MCP 工具名称', () => {
      const result = discovery.parsePrefixedName('mcp__myServer__myTool')
      assert.deepEqual(result, { serverName: 'myServer', toolName: 'myTool' })
    })

    it('非 MCP 工具名称应返回 null', () => {
      const result = discovery.parsePrefixedName('bash')
      assert.equal(result, null)
    })

    it('只有前缀没有分隔符应返回 null', () => {
      const result = discovery.parsePrefixedName('mcp__myServer')
      assert.equal(result, null)
    })

    it('空字符串应返回 null', () => {
      const result = discovery.parsePrefixedName('')
      assert.equal(result, null)
    })
  })

  describe('MCP 工具判断', () => {
    it('mcp__ 前缀的工具名称应识别为 MCP 工具', () => {
      assert.equal(discovery.isMCPTool('mcp__server__tool'), true)
    })

    it('非 mcp__ 前缀的工具名称应识别为非 MCP 工具', () => {
      assert.equal(discovery.isMCPTool('bash'), false)
      assert.equal(discovery.isMCPTool('read'), false)
    })

    it('空字符串应识别为非 MCP 工具', () => {
      assert.equal(discovery.isMCPTool(''), false)
    })
  })

  describe('已注册工具查询', () => {
    it('初始状态应无已注册工具', () => {
      const names = discovery.getRegisteredToolNames()
      assert.equal(names.length, 0)
    })
  })

  describe('工具发现流程', () => {
    it('无已连接服务器时 discoverAndRegisterAll 应返回空数组', async () => {
      const results = await discovery.discoverAndRegisterAll()
      assert.equal(results.length, 0)
    })

    it('refreshTools 无已连接服务器时应返回空数组', async () => {
      const results = await discovery.refreshTools()
      assert.equal(results.length, 0)
    })
  })
})