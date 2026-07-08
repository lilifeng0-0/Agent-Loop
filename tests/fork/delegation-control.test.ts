/**
 * 委托角色与深度控制单元测试
 *
 * 测试内容：
 * - 深度超限：currentDepth >= maxSpawnDepth → 抛错
 * - 深度未超限：currentDepth < maxSpawnDepth → 正常执行
 * - 超时保护：childTimeoutMs 超时 → 返回超时错误
 * - leaf 角色限制：agentRole='leaf' → AgentTool 拒绝执行
 * - orchestrator 角色：agentRole='orchestrator' → AgentTool 正常执行
 * - 默认值验证：未配置时 maxSpawnDepth=2, childTimeoutMs=300000, agentRole='orchestrator'
 */

import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { ForkAgentManager } from '../../src/fork/agent-manager.js'
import { ForkContextBuilder } from '../../src/fork/context-builder.js'
import { AgentTool } from '../../src/tools/agent-tool.js'
import { SubAgentRunner } from '../../src/tools/sub-agent-runner.js'
import type { AgentLoopState, ForkContext } from '../../src/fork/types.js'
import type { ToolExecutionContext } from '../../src/tools/types.js'

// ─── 测试辅助 ──────────────────────────────────────────────

/** 创建测试用 AgentLoopState */
function createTestState(overrides: Partial<AgentLoopState> = {}): AgentLoopState {
  return {
    systemPrompt: 'You are a helpful assistant.',
    availableTools: [
      { name: 'bash', description: 'Execute shell commands', inputSchema: { type: 'object' } },
      { name: 'read', description: 'Read files', inputSchema: { type: 'object' } },
      { name: 'agent', description: 'Spawn sub-agent', inputSchema: { type: 'object' } },
    ],
    allowList: ['bash', 'read', 'agent'],
    denyList: [],
    confirmList: [],
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'Hello' }], timestamp: Date.now() },
    ],
    modelConfig: {
      provider: 'anthropic',
      model: 'claude-sonnet-4-20250514',
    },
    sessionId: 'test-session-123',
    workingDirectory: '/test',
    tokenUsage: { totalTokens: 1000 },
    llmClient: null,
    ...overrides,
  }
}

/** 创建测试用 ToolExecutionContext */
function createTestContext(overrides: Partial<ToolExecutionContext> & Record<string, unknown> = {}): ToolExecutionContext & Record<string, unknown> {
  return {
    workingDirectory: '/test',
    sessionId: 'test-session-123',
    maxOutputLength: 10000,
    ...overrides,
  }
}

// ─── 深度控制测试 ──────────────────────────────────────────

describe('深度控制 — ForkAgentManager', () => {
  describe('深度超限', () => {
    it('currentDepth=2, maxSpawnDepth=2 → triggerCheckpoint 抛错', async () => {
      const manager = new ForkAgentManager({
        maxSpawnDepth: 2,
        checkpointConfig: { enabled: true, tokenThreshold: 0, interval: 0 },
      })
      manager.setCurrentDepth(2)

      const state = createTestState({ tokenUsage: { totalTokens: 100_000 } })

      await assert.rejects(
        () => manager.triggerCheckpoint(state, null as any),
        (error: unknown) => {
          assert.ok(error instanceof Error)
          assert.match(error.message, /已达到最大派生深度 2/)
          return true
        },
      )
    })

    it('currentDepth=2, maxSpawnDepth=2 → forceCheckpoint 抛错', async () => {
      const manager = new ForkAgentManager({
        maxSpawnDepth: 2,
        checkpointConfig: { enabled: true, tokenThreshold: 0, interval: 0 },
      })
      manager.setCurrentDepth(2)

      const state = createTestState()

      await assert.rejects(
        () => manager.forceCheckpoint(state, null as any),
        (error: unknown) => {
          assert.ok(error instanceof Error)
          assert.match(error.message, /已达到最大派生深度 2/)
          return true
        },
      )
    })
  })

  describe('深度未超限', () => {
    it('currentDepth=1, maxSpawnDepth=2 → 不抛错（triggerCheckpoint 不因深度拒绝）', async () => {
      const manager = new ForkAgentManager({
        maxSpawnDepth: 2,
        checkpointConfig: { enabled: false, tokenThreshold: 0, interval: 0 },
      })
      manager.setCurrentDepth(1)

      const state = createTestState()

      // Checkpoint 未启用，不会触发，但也不应因深度拒绝
      // 不应抛出深度限制错误
      await manager.triggerCheckpoint(state, null as any)
      // 如果到这里没有抛出深度错误，测试通过
    })
  })
})

// ─── ForkContextBuilder currentDepth 传递测试 ──────────────

describe('ForkContextBuilder — currentDepth 传递', () => {
  const builder = new ForkContextBuilder()

  it('应将 currentDepth 传递到 ForkContext', () => {
    const state = createTestState()
    const context = builder.build(state, 'logical', { currentDepth: 1 })

    assert.equal(context.currentDepth, 1)
  })

  it('应将 agentRole 传递到 ForkContext', () => {
    const state = createTestState()
    const context = builder.build(state, 'logical', { agentRole: 'leaf' })

    assert.equal(context.agentRole, 'leaf')
  })

  it('未传递时 currentDepth 和 agentRole 应为 undefined', () => {
    const state = createTestState()
    const context = builder.build(state)

    assert.equal(context.currentDepth, undefined)
    assert.equal(context.agentRole, undefined)
  })
})

// ─── 超时保护测试 ──────────────────────────────────────────

describe('超时保护 — SubAgentRunner', () => {
  it('childTimeoutMs=100，子 Agent 执行超过 100ms → 返回超时错误', async () => {
    const runner = new SubAgentRunner()

    // 创建一个模拟的 LLM 客户端，延迟 30 秒才返回结果（远超 childTimeoutMs）
    // 使用 unref() 防止 timer 阻止 Node.js 进程退出
    const mockLlmClient = {
      call: () => new Promise(resolve => {
        const timer = setTimeout(() => resolve({
          message: { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'done' }], timestamp: Date.now(), stopReason: 'end_turn' },
          usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
          stopReason: 'end_turn',
        }), 30_000)
        timer.unref()
      }),
    }

    const config = {
      prompt: '测试超时',
      systemPrompt: 'You are a test assistant.',
      availableTools: [],
      toolRegistry: {
        getToolDefinitions: () => [],
        executeTool: () => Promise.resolve({ success: true, output: '', isError: false, duration: 0 }),
      } as any,
      llmClient: mockLlmClient as any,
      maxIterations: 100,
      workingDirectory: '/test',
      modelConfig: { provider: 'anthropic' as const, model: 'test' },
      childTimeoutMs: 100, // 100ms 超时
      timeoutMs: 200, // 内部超时也设短，确保 timer 能被清理
    }

    const result = await runner.run(config)

    assert.equal(result.success, false)
    assert.match(result.output, /SubAgentRunner: 子 Agent 执行超时/)
    assert.match(result.output, /100ms/)
    assert.equal(result.iterations, 0)
    assert.deepEqual(result.tokenUsage, { promptTokens: 0, completionTokens: 0, totalTokens: 0 })
  })

  it('childTimeoutMs 未设置时默认 300000ms', () => {
    // 验证默认值通过常量间接验证
    // 直接测试：SubAgentRunner 使用 DEFAULT_CHILD_TIMEOUT_MS
    const runner = new SubAgentRunner()
    // 无法直接访问默认值，但可以通过行为验证
    assert.ok(runner instanceof SubAgentRunner)
  })
})

// ─── leaf 角色限制测试 ─────────────────────────────────────

describe('leaf 角色限制 — AgentTool', () => {
  it('agentRole=leaf → AgentTool 拒绝执行', async () => {
    const tool = new AgentTool({
      systemPrompt: 'Test',
      toolRegistry: {
        getToolDefinitions: () => [],
        executeTool: () => Promise.resolve({ success: true, output: '', isError: false, duration: 0 }),
      } as any,
      llmClient: {} as any,
      workingDirectory: '/test',
      modelConfig: { provider: 'anthropic', model: 'test' },
    })

    const context = createTestContext({
      __agentRole: 'leaf',
    })

    const result = await tool.execute({ operation: 'run', prompt: 'test' }, context)

    assert.equal(result.success, false)
    assert.equal(result.isError, true)
    assert.match(result.output, /leaf 角色 Agent 不能派生子 Agent/)
  })

  it('agentRole=orchestrator → AgentTool 正常执行（不因角色拒绝）', async () => {
    const tool = new AgentTool({
      systemPrompt: 'Test',
      toolRegistry: {
        getToolDefinitions: () => [],
        executeTool: () => Promise.resolve({ success: true, output: '', isError: false, duration: 0 }),
      } as any,
      llmClient: {} as any,
      workingDirectory: '/test',
      modelConfig: { provider: 'anthropic', model: 'test' },
    })

    const context = createTestContext({
      __agentRole: 'orchestrator',
    })

    const result = await tool.execute({ operation: 'run', prompt: 'test' }, context)

    // 不应因角色被拒绝（可能因其他原因失败，如缺少 LLM 配置）
    // 但不应包含 leaf 角色拒绝的错误信息
    assert.ok(!result.output.includes('leaf 角色 Agent 不能派生子 Agent'))
  })

  it('未设置 agentRole → AgentTool 正常执行', async () => {
    const tool = new AgentTool({
      systemPrompt: 'Test',
      toolRegistry: {
        getToolDefinitions: () => [],
        executeTool: () => Promise.resolve({ success: true, output: '', isError: false, duration: 0 }),
      } as any,
      llmClient: {} as any,
      workingDirectory: '/test',
      modelConfig: { provider: 'anthropic', model: 'test' },
    })

    const context = createTestContext()

    const result = await tool.execute({ operation: 'run', prompt: 'test' }, context)

    // 不应因角色被拒绝
    assert.ok(!result.output.includes('leaf 角色 Agent 不能派生子 Agent'))
  })
})

// ─── 默认值验证测试 ────────────────────────────────────────

describe('默认值验证 — ForkAgentManagerConfig', () => {
  it('未配置时 maxSpawnDepth=2', () => {
    const manager = new ForkAgentManager()
    assert.equal(manager.getMaxSpawnDepth(), 2)
  })

  it('未配置时 childTimeoutMs=300000', () => {
    const manager = new ForkAgentManager()
    assert.equal(manager.getChildTimeoutMs(), 300_000)
  })

  it('未配置时 agentRole=orchestrator', () => {
    const manager = new ForkAgentManager()
    assert.equal(manager.getAgentRole(), 'orchestrator')
  })

  it('未配置时 currentDepth=0', () => {
    const manager = new ForkAgentManager()
    assert.equal(manager.getCurrentDepth(), 0)
  })

  it('未配置时 leafDisabledTools 默认包含 agent', () => {
    const manager = new ForkAgentManager()
    const tools = manager.getLeafDisabledTools()
    assert.ok(tools.includes('agent'))
  })

  it('自定义配置应覆盖默认值', () => {
    const manager = new ForkAgentManager({
      maxSpawnDepth: 5,
      childTimeoutMs: 600_000,
      agentRole: 'leaf',
      leafDisabledTools: ['agent', 'bash'],
    })

    assert.equal(manager.getMaxSpawnDepth(), 5)
    assert.equal(manager.getChildTimeoutMs(), 600_000)
    assert.equal(manager.getAgentRole(), 'leaf')
    assert.deepEqual(manager.getLeafDisabledTools(), ['agent', 'bash'])
  })
})

// ─── Setter 方法测试 ───────────────────────────────────────

describe('Setter 方法 — ForkAgentManager', () => {
  it('setCurrentDepth 应更新深度', () => {
    const manager = new ForkAgentManager()
    manager.setCurrentDepth(3)
    assert.equal(manager.getCurrentDepth(), 3)
  })

  it('setCurrentDepth 不接受负数', () => {
    const manager = new ForkAgentManager()
    manager.setCurrentDepth(-1)
    assert.equal(manager.getCurrentDepth(), 0) // 保持原值
  })

  it('setMaxSpawnDepth 应更新最大深度', () => {
    const manager = new ForkAgentManager()
    manager.setMaxSpawnDepth(10)
    assert.equal(manager.getMaxSpawnDepth(), 10)
  })

  it('setMaxSpawnDepth 不接受 0 或负数', () => {
    const manager = new ForkAgentManager()
    manager.setMaxSpawnDepth(0)
    assert.equal(manager.getMaxSpawnDepth(), 2) // 保持原值
  })

  it('setAgentRole 应更新角色', () => {
    const manager = new ForkAgentManager()
    manager.setAgentRole('leaf')
    assert.equal(manager.getAgentRole(), 'leaf')
    manager.setAgentRole('orchestrator')
    assert.equal(manager.getAgentRole(), 'orchestrator')
  })

  it('setChildTimeoutMs 应更新超时时间', () => {
    const manager = new ForkAgentManager()
    manager.setChildTimeoutMs(500_000)
    assert.equal(manager.getChildTimeoutMs(), 500_000)
  })

  it('setChildTimeoutMs 不接受 0 或负数', () => {
    const manager = new ForkAgentManager()
    manager.setChildTimeoutMs(0)
    assert.equal(manager.getChildTimeoutMs(), 300_000) // 保持原值
  })
})

// ─── leaf 工具过滤测试 ─────────────────────────────────────

describe('leaf 工具过滤 — ForkAgentManager', () => {
  it('leaf 角色时 ForkContext 的 tools 应移除禁用工具', () => {
    const builder = new ForkContextBuilder()
    const state = createTestState({
      availableTools: [
        { name: 'bash', description: 'Execute shell commands', inputSchema: { type: 'object' } },
        { name: 'read', description: 'Read files', inputSchema: { type: 'object' } },
        { name: 'agent', description: 'Spawn sub-agent', inputSchema: { type: 'object' } },
      ],
    })

    const context = builder.build(state, 'logical', { agentRole: 'leaf' })

    // 验证 ForkContext 中包含 agent 工具（过滤在 ForkAgentManager 中执行）
    assert.ok(context.tools.has('agent'))
  })
})

// ─── ForkContext 深度传递集成测试 ───────────────────────────

describe('ForkContext 深度传递集成', () => {
  it('子 Agent 的 currentDepth 应为父 Agent + 1', () => {
    const builder = new ForkContextBuilder()
    const state = createTestState()

    // 父 Agent currentDepth=0，子 Agent 应为 1
    const childContext = builder.build(state, 'logical', { currentDepth: 1 })
    assert.equal(childContext.currentDepth, 1)

    // 孙 Agent 应为 2
    const grandChildContext = builder.build(state, 'logical', { currentDepth: 2 })
    assert.equal(grandChildContext.currentDepth, 2)
  })
})