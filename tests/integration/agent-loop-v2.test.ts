/**
 * Agent Loop V2 集成测试
 *
 * 测试内容：
 * - Agent Loop 基本运行（V1 模式）
 * - V2 扩展组件初始化
 * - MCP 不可用时降级
 * - Rules/Hooks 配置不存在时降级
 * - V2 功能未启用时按 V1 模式运行
 * - 安全不变式在 Agent Loop 中的集成
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { AgentLoop } from '../../src/engine/agent-loop.js'
import type { AgentLoopConfig, AgentLoopResult } from '../../src/engine/agent-loop.js'
import type { LLMClient, LLMCallConfig, LLMCallResult, LLMStreamEvent } from '../../src/engine/llm/types.js'
import type { Message } from '../../src/types/message.js'

// ─── Mock LLMClient ──────────────────────────────────────────

/** 创建 Mock LLMClient，返回简单的 end_turn 响应 */
function createMockLLMClient(): LLMClient {
  return {
    async call(config: LLMCallConfig): Promise<LLMCallResult> {
      // 返回一个简单的助手消息，stopReason=end_turn 使循环正常结束
      const message: Message = {
        role: 'assistant',
        content: [{ type: 'text', text: '测试响应' }],
        timestamp: Date.now(),
      }
      return {
        message,
        usage: {
          promptTokens: 10,
          completionTokens: 5,
          totalTokens: 15,
        },
        stopReason: 'end_turn',
      }
    },

    async *stream(_config: LLMCallConfig): AsyncGenerator<LLMStreamEvent, void, undefined> {
      // 流式模式：发送一个 text-delta 然后结束
      yield {
        type: 'text-delta',
        text: '测试响应',
      }
      yield {
        type: 'usage',
        usage: {
          promptTokens: 10,
          completionTokens: 5,
          totalTokens: 15,
        },
      }
      yield { type: 'done' }
    },
  }
}

describe('Agent Loop V2 集成测试', () => {
  /** 创建基本 AgentLoop 配置 */
  function createConfig(overrides: Partial<AgentLoopConfig> = {}): AgentLoopConfig {
    return {
      modelConfig: {
        model: 'test-model',
        maxTokens: 1024,
        temperature: 0,
        topP: 1,
      },
      workingDirectory: process.cwd(),
      maxIterations: 1,
      ...overrides,
    }
  }

  /** 创建带 Mock LLMClient 的 AgentLoop */
  function createLoopWithMock(overrides: Partial<AgentLoopConfig> = {}): AgentLoop {
    return new AgentLoop(createConfig(overrides), createMockLLMClient())
  }

  describe('V1 模式（无 V2 扩展）', () => {
    it('应正常启动和完成', async () => {
      const loop = createLoopWithMock()
      const result = await loop.run()

      assert.ok(result)
      assert.ok(result.messages)
      assert.ok(result.iterations >= 0)
      assert.ok(result.totalUsage)
    })

    it('应接受初始消息', async () => {
      const loop = createLoopWithMock()
      const result = await loop.run([
        {
          role: 'user',
          content: [{ type: 'text', text: 'Hello' }],
          timestamp: Date.now(),
        },
      ])

      assert.ok(result.messages.length >= 1)
    })
  })

  describe('V2 功能未启用时按 V1 模式运行', () => {
    it('无 MCP 配置时应正常运行', async () => {
      const loop = createLoopWithMock({
        mcpServers: undefined,
      })

      const result = await loop.run()
      assert.ok(result)
    })

    it('无 Hooks 配置时应正常运行', async () => {
      const loop = createLoopWithMock({
        hooksConfigPath: undefined,
      })

      const result = await loop.run()
      assert.ok(result)
    })

    it('enableRules 为 false 时应跳过 Rules', async () => {
      const loop = createLoopWithMock({
        enableRules: false,
      })

      const result = await loop.run()
      assert.ok(result)
    })

    it('enableClaudeMd 为 false 时应跳过 CLAUDE.md', async () => {
      const loop = createLoopWithMock({
        enableClaudeMd: false,
      })

      const result = await loop.run()
      assert.ok(result)
    })
  })

  describe('降级测试', () => {
    it('MCP 不可用时 Agent Loop 应正常运行', async () => {
      const loop = createLoopWithMock({
        mcpServers: [
          {
            serverName: 'unreachable',
            transportType: 'stdio',
            command: 'nonexistent-command-xyz-12345',
          },
        ],
      })

      // MCP 连接失败，但 Agent Loop 应正常运行
      const result = await loop.run()
      assert.ok(result)
    })

    it('Hooks 配置不存在时 Agent Loop 应正常运行', async () => {
      const loop = createLoopWithMock({
        hooksConfigPath: '/nonexistent/hooks.json',
      })

      const result = await loop.run()
      assert.ok(result)
    })

    it('Rules 配置不存在时 Agent Loop 应正常运行', async () => {
      const loop = createLoopWithMock({
        enableRules: true,
        workingDirectory: '/nonexistent/directory',
      })

      const result = await loop.run()
      assert.ok(result)
    })
  })

  describe('settingsDeny 安全不变式', () => {
    it('应接受 settingsDeny 配置', () => {
      const loop = createLoopWithMock({
        settingsDeny: ['dangerous-tool', 'rm'],
      })

      // 不应抛出异常
      assert.ok(loop)
    })

    it('空 settingsDeny 应正常工作', () => {
      const loop = createLoopWithMock({
        settingsDeny: [],
      })

      assert.ok(loop)
    })
  })

  describe('Checkpoint 配置', () => {
    it('应接受 Checkpoint 配置', async () => {
      const loop = createLoopWithMock({
        checkpointConfig: {
          enabled: false,
          tokenThreshold: 100_000,
          interval: 600_000,
        },
      })

      const result = await loop.run()
      assert.ok(result)
    })

    it('Checkpoint 未启用时应正常运行', async () => {
      const loop = createLoopWithMock({
        checkpointConfig: {
          enabled: false,
          tokenThreshold: 0,
          interval: 0,
        },
      })

      const result = await loop.run()
      assert.ok(result)
    })
  })

  describe('stop 方法', () => {
    it('应能停止 Agent Loop', () => {
      const loop = createLoopWithMock({ maxIterations: 100 })
      loop.stop()
      // 不应抛出异常
    })
  })

  describe('LLM 客户端未配置', () => {
    it('未配置 LLM 客户端时 run() 应抛出明确错误', async () => {
      // 不提供 LLM 客户端
      const loop = new AgentLoop(createConfig())

      await assert.rejects(
        () => loop.run(),
        (err: unknown) => {
          assert.ok(err instanceof Error)
          assert.ok(err.message.includes('LLM 客户端未配置'))
          return true
        },
      )
    })
  })

  describe('运行结果结构', () => {
    it('结果应包含所有必要字段', async () => {
      const loop = createLoopWithMock()
      const result = await loop.run()

      assert.ok('messages' in result)
      assert.ok('iterations' in result)
      assert.ok('completed' in result)
      assert.ok('stopReason' in result)
      assert.ok('logger' in result)
      assert.ok('totalUsage' in result)
    })

    it('totalUsage 应包含 token 统计', async () => {
      const loop = createLoopWithMock()
      const result = await loop.run()

      assert.ok('promptTokens' in result.totalUsage)
      assert.ok('completionTokens' in result.totalUsage)
      assert.ok('totalTokens' in result.totalUsage)
    })
  })
})
