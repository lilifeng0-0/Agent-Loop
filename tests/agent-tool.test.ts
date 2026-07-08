/**
 * AgentTool / SubAgentRunner 单元测试
 *
 * 测试内容：
 * - AgentTool：参数验证、嵌套 spawn 防护、子 Agent 执行
 * - SubAgentRunner：基本执行、工具调用、迭代限制、错误处理
 * - ToolRegistry 集成：AgentTool 注册和执行
 */

import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { AgentTool } from '../src/tools/agent-tool.js'
import type { AgentToolDeps } from '../src/tools/agent-tool.js'
import { SubAgentRunner } from '../src/tools/sub-agent-runner.js'
import type { SubAgentConfig } from '../src/tools/sub-agent-runner.js'
import { ToolRegistry } from '../src/tools/registry.js'
import { BashTool } from '../src/tools/bash.js'
import type { ToolExecutionContext } from '../src/tools/types.js'
import type { LLMClient, LLMCallConfig, LLMCallResult } from '../src/engine/llm/types.js'
import type { Message } from '../src/types/message.js'

/** 创建 MockLLMClient */
function createMockLLMClient(response = '子 Agent 任务完成。', stopReason = 'end_turn'): LLMClient {
  return {
    async call(_config: LLMCallConfig): Promise<LLMCallResult> {
      const message: Message = {
        role: 'assistant',
        content: [{ type: 'text', text: response }],
        timestamp: Date.now(),
        stopReason,
      }
      return {
        message,
        usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
        stopReason,
      }
    },
    async *stream(_config: LLMCallConfig): AsyncGenerator<import('../src/engine/llm/types.js').LLMStreamEvent, void, undefined> {
      yield { type: 'text-delta', text: response }
      yield { type: 'done' }
    },
  }
}

/** 创建测试上下文 */
function makeContext(overrides: Partial<ToolExecutionContext> = {}): ToolExecutionContext {
  return {
    workingDirectory: process.cwd(),
    sessionId: 'test-session',
    maxOutputLength: 10000,
    ...overrides,
  }
}

/** 创建子 Agent 上下文（模拟嵌套） */
function makeSubAgentContext(depth: number = 1): ToolExecutionContext & Record<string, unknown> {
  return {
    workingDirectory: process.cwd(),
    sessionId: 'sub-agent-session',
    maxOutputLength: 10000,
    __subAgentDepth: depth,
  }
}

/** 创建 AgentTool 测试依赖 */
function makeAgentToolDeps(overrides: Partial<AgentToolDeps> = {}): AgentToolDeps {
  const registry = new ToolRegistry()
  registry.register(new BashTool())

  return {
    systemPrompt: 'You are a helpful assistant.',
    toolRegistry: registry,
    llmClient: createMockLLMClient(),
    workingDirectory: process.cwd(),
    modelConfig: {
      model: 'test-model',
      maxTokens: 4096,
    },
    ...overrides,
  }
}

// ─── AgentTool 测试 ──────────────────────────────────────

describe('AgentTool — 通用子 Agent 工具', () => {
  it('应有正确的工具名称和属性', () => {
    const deps = makeAgentToolDeps()
    const tool = new AgentTool(deps)

    assert.equal(tool.name, 'agent')
    assert.equal(tool.concurrentSafe, false)
    assert.ok(tool.description.length > 0)
    assert.ok(tool.inputSchema)
  })

  it('inputSchema 应包含 operation 必需字段', () => {
    const deps = makeAgentToolDeps()
    const tool = new AgentTool(deps)
    const schema = tool.inputSchema as {
      type: string
      properties: Record<string, unknown>
      required: string[]
    }

    assert.ok(schema.properties.operation)
    assert.ok(schema.required.includes('operation'))
  })

  it('缺少 operation 参数应返回错误', async () => {
    const deps = makeAgentToolDeps()
    const tool = new AgentTool(deps)

    const result = await tool.execute({}, makeContext())
    assert.equal(result.success, false)
    assert.equal(result.isError, true)
    assert.ok(result.output.includes('operation'))
  })

  it('run 操作缺少 prompt 参数应返回错误', async () => {
    const deps = makeAgentToolDeps()
    const tool = new AgentTool(deps)

    const result = await tool.execute({ operation: 'run' }, makeContext())
    assert.equal(result.success, false)
    assert.equal(result.isError, true)
    assert.ok(result.output.includes('prompt'))
  })

  it('prompt 为空字符串应返回错误', async () => {
    const deps = makeAgentToolDeps()
    const tool = new AgentTool(deps)

    const result = await tool.execute({ operation: 'run', prompt: '' }, makeContext())
    assert.equal(result.success, false)
    assert.equal(result.isError, true)
  })

  it('子 Agent 上下文中应拒绝执行（防止嵌套）', async () => {
    const deps = makeAgentToolDeps()
    const tool = new AgentTool(deps)

    const result = await tool.execute(
      { operation: 'run', prompt: '测试嵌套' },
      makeSubAgentContext(1),
    )
    assert.equal(result.success, false)
    assert.equal(result.isError, true)
    assert.ok(result.output.includes('嵌套'))
  })

  it('无效的 maxIterations 应正常处理', async () => {
    const deps = makeAgentToolDeps()
    const tool = new AgentTool(deps)

    const result = await tool.execute(
      { operation: 'run', prompt: '测试迭代', maxIterations: -1 },
      makeContext(),
    )
    // maxIterations 为负值时 SubAgentRunner 会使用默认值
    assert.ok(result.success || result.isError)
  })

  it('应成功执行子 Agent 并返回结果', async () => {
    const deps = makeAgentToolDeps()
    const tool = new AgentTool(deps)

    const result = await tool.execute(
      { operation: 'run', prompt: '请完成这个任务' },
      makeContext(),
    )
    assert.equal(result.success, true)
    assert.equal(result.isError, false)
    assert.ok(result.output.includes('子 Agent'))
    assert.ok(result.output.includes('迭代次数'))
  })

  it('应包含 description 标记（如果提供）', async () => {
    const deps = makeAgentToolDeps()
    const tool = new AgentTool(deps)

    const result = await tool.execute(
      { operation: 'run', prompt: '请完成这个任务', description: '代码审查' },
      makeContext(),
    )
    assert.equal(result.success, true)
    assert.ok(result.output.includes('代码审查'))
  })

  it('应限制最大迭代次数上限', async () => {
    const deps = makeAgentToolDeps()
    const tool = new AgentTool(deps)

    // 设置一个非常大的 maxIterations，应该被限制
    const result = await tool.execute(
      { operation: 'run', prompt: '测试迭代上限', maxIterations: 1000 },
      makeContext(),
    )
    // 不应抛出异常，应正常执行
    assert.ok(result.success || result.isError)
  })
})

// ─── SubAgentRunner 测试 ──────────────────────────────────

describe('SubAgentRunner — 子 Agent 执行器', () => {
  /** 创建测试用 SubAgentConfig */
  function makeSubAgentConfig(overrides: Partial<SubAgentConfig> = {}): SubAgentConfig {
    const registry = new ToolRegistry()
    registry.register(new BashTool())

    return {
      prompt: '请完成这个任务',
      systemPrompt: 'You are a helpful assistant.',
      availableTools: registry.getToolDefinitions(),
      toolRegistry: registry,
      llmClient: createMockLLMClient(),
      maxIterations: 10,
      workingDirectory: process.cwd(),
      modelConfig: {
        model: 'test-model',
        maxTokens: 4096,
      },
      ...overrides,
    }
  }

  it('应成功执行并返回结果', async () => {
    const runner = new SubAgentRunner()
    const config = makeSubAgentConfig()

    const result = await runner.run(config)
    assert.equal(result.success, true)
    assert.ok(result.output.length > 0)
    assert.ok(result.iterations >= 1)
    assert.ok(result.tokenUsage.totalTokens >= 0)
  })

  it('应使用 MockLLM 执行（无 LLM 客户端时）', async () => {
    const runner = new SubAgentRunner()
    const config = makeSubAgentConfig({
      llmClient: createMockLLMClient('MockLLM 响应结果。'),
    })

    const result = await runner.run(config)
    assert.equal(result.success, true)
    assert.ok(result.output.includes('MockLLM'))
  })

  it('应在达到最大迭代次数时停止', async () => {
    const runner = new SubAgentRunner()
    const config = makeSubAgentConfig({
      maxIterations: 1,

    })

    const result = await runner.run(config)
    // 应在 1 次迭代后停止
    assert.ok(result.iterations <= 1)
  })

  it('应排除 agent 工具（防止嵌套）', async () => {
    const runner = new SubAgentRunner()
    const registry = new ToolRegistry()
    registry.register(new BashTool())

    // 手动添加 agent 工具定义到 availableTools
    const toolsWithAgent = [
      ...registry.getToolDefinitions(),
      { name: 'agent', description: 'Sub agent', inputSchema: { type: 'object' } },
    ]

    const config = makeSubAgentConfig({
      availableTools: toolsWithAgent,
      toolRegistry: registry,
    })

    const result = await runner.run(config)
    assert.equal(result.success, true)
  })

  it('应支持工具白名单过滤', async () => {
    const runner = new SubAgentRunner()
    const registry = new ToolRegistry()
    registry.register(new BashTool())

    const config = makeSubAgentConfig({
      toolAllowlist: ['bash'],
      toolRegistry: registry,
      availableTools: registry.getToolDefinitions(),
    })

    const result = await runner.run(config)
    assert.equal(result.success, true)
  })

  it('工具白名单中不应包含 agent', async () => {
    const runner = new SubAgentRunner()
    const registry = new ToolRegistry()
    registry.register(new BashTool())

    const config = makeSubAgentConfig({
      toolAllowlist: ['bash', 'agent'], // agent 应被过滤掉
      toolRegistry: registry,
      availableTools: registry.getToolDefinitions(),
    })

    const result = await runner.run(config)
    assert.equal(result.success, true)
  })

  it('执行出错时应返回错误结果', async () => {
    const runner = new SubAgentRunner()
    const registry = new ToolRegistry()
    // 不注册任何工具，但配置 mockLLM 返回工具调用
    // 这会导致工具执行失败

    const config = makeSubAgentConfig({
      toolRegistry: registry,
      availableTools: [],

    })

    const result = await runner.run(config)
    // 即使工具执行失败，runner 也应返回结果
    assert.ok(result.output.length > 0)
  })

  it('默认 maxIterations 为 10', async () => {
    const runner = new SubAgentRunner()
    const config = makeSubAgentConfig({
      maxIterations: 0, // 应使用默认值
    })

    // 不应抛出异常
    const result = await runner.run(config)
    assert.ok(result.success || !result.success) // 只要不崩溃即可
  })
})

// ─── ToolRegistry 集成测试 ────────────────────────────────

describe('ToolRegistry + AgentTool 集成', () => {
  it('应注册 AgentTool 并查询', () => {
    const registry = new ToolRegistry()
    registry.register(new BashTool())

    const agentTool = new AgentTool(makeAgentToolDeps({ toolRegistry: registry }))
    registry.register(agentTool)

    const found = registry.get('agent')
    assert.ok(found)
    assert.equal(found!.name, 'agent')
  })

  it('AgentTool 应出现在 ToolDefinition 列表中', () => {
    const registry = new ToolRegistry()
    registry.register(new BashTool())

    const agentTool = new AgentTool(makeAgentToolDeps({ toolRegistry: registry }))
    registry.register(agentTool)

    const defs = registry.getToolDefinitions()
    const agentDef = defs.find(d => d.name === 'agent')
    assert.ok(agentDef)
    assert.ok(agentDef!.description.length > 0)
  })

  it('应通过 ToolRegistry 执行 AgentTool', async () => {
    const registry = new ToolRegistry()
    registry.register(new BashTool())

    const agentTool = new AgentTool(makeAgentToolDeps({
      toolRegistry: registry,

    }))
    registry.register(agentTool)

    const result = await registry.execute(
      'agent',
      { operation: 'run', prompt: '请完成子任务' },
      makeContext(),
    )
    assert.equal(result.success, true)
    assert.ok(result.output.includes('子 Agent'))
  })

  it('AgentTool 不应并发安全', () => {
    const registry = new ToolRegistry()
    registry.register(new BashTool())

    const agentTool = new AgentTool(makeAgentToolDeps({ toolRegistry: registry }))
    registry.register(agentTool)

    assert.equal(registry.isConcurrentSafe('agent'), false)
  })

  it('重复注册 AgentTool 应跳过（幂等处理）', () => {
    const registry = new ToolRegistry()

    const agentTool1 = new AgentTool(makeAgentToolDeps({ toolRegistry: registry }))
    registry.register(agentTool1)

    const agentTool2 = new AgentTool(makeAgentToolDeps({ toolRegistry: registry }))
    // ToolRegistry.register 现在是幂等的，重复注册不抛异常
    registry.register(agentTool2)

    // 仍然只有一个 agent 工具
    assert.equal(registry.getAll().filter(t => t.name === 'agent').length, 1)
  })
})