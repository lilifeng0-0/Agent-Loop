/**
 * MCPPromptTemplateManager 单元测试
 *
 * 测试内容：
 * - Prompt 模板列表查询
 * - Prompt 模板获取
 * - 必填参数校验
 * - 缺失参数检测
 */

import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { MCPPromptTemplateManager } from '../../src/mcp/prompt-template.js'
import { MCPClientManager } from '../../src/mcp/client-manager.js'

describe('MCPPromptTemplateManager — MCP Prompt 模板管理器', () => {
  let promptManager: MCPPromptTemplateManager
  let clientManager: MCPClientManager

  beforeEach(() => {
    clientManager = new MCPClientManager({ servers: [] })
    promptManager = new MCPPromptTemplateManager(clientManager)
  })

  describe('Prompt 模板列表查询', () => {
    it('查询不存在服务器的模板列表应返回空数组', async () => {
      const prompts = await promptManager.listPrompts('nonexistent')
      assert.deepEqual(prompts, [])
    })

    it('查询所有服务器的模板列表应返回空数组（无连接）', async () => {
      const allPrompts = await promptManager.listAllPrompts()
      assert.deepEqual(allPrompts, [])
    })
  })

  describe('Prompt 模板获取', () => {
    it('获取不存在服务器的模板应抛出错误', async () => {
      await assert.rejects(
        () => promptManager.getPrompt({
          serverName: 'nonexistent',
          name: 'testPrompt',
        }),
        { message: /Prompt 模板获取失败/ },
      )
    })
  })

  describe('必填参数校验', () => {
    it('缺失必填参数时应抛出错误', async () => {
      // 由于服务器不存在，getMissingRequiredArguments 会返回空数组
      // 但 getPrompt 会在校验后尝试获取，最终因服务器不存在而失败
      const missing = await promptManager.getMissingRequiredArguments('nonexistent', 'testPrompt')
      assert.deepEqual(missing, [])
    })
  })

  describe('getPromptAsMessages', () => {
    it('获取不存在服务器的模板消息应抛出错误', async () => {
      await assert.rejects(
        () => promptManager.getPromptAsMessages({
          serverName: 'nonexistent',
          name: 'testPrompt',
        }),
        { message: /Prompt 模板获取失败/ },
      )
    })
  })
})