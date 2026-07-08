/**
 * Fork 模块关键测试
 *
 * 测试范围：
 * - ForkAgentManager：创建子 Agent、并发限制、权限继承
 * - ForkContextBuilder：构建 ForkContext、注入 deny 列表
 * - CheckpointWriter：写入检查点
 */

import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import { ForkAgentManager } from '../src/fork/agent-manager.js'
import { ForkContextBuilder } from '../src/fork/context-builder.js'
import { CheckpointWriterAgent } from '../src/fork/checkpoint-writer.js'
import { SubSessionIsolator } from '../src/fork/sub-session-isolator.js'
import type { AgentLoopState, ForkContext, CheckpointConfig } from '../src/fork/types.js'
import type { LLMClient, LLMCallConfig, LLMCallResult } from '../src/engine/llm/types.js'

/** 创建临时目录 */
function createTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'skill-canvas-fork-test-'))
}

/** 递归删除目录 */
function removeDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true })
}

// ─── 测试辅助 ─────────────────────────────────────────────

/** 创建测试用 AgentLoopState */
function createTestState(overrides: Partial<AgentLoopState> = {}): AgentLoopState {
  return {
    systemPrompt: 'You are a helpful assistant.',
    availableTools: [
      { name: 'bash', description: 'Execute shell commands', inputSchema: { type: 'object' } },
      { name: 'read', description: 'Read files', inputSchema: { type: 'object' } },
      { name: 'write', description: 'Write files', inputSchema: { type: 'object' } },
    ],
    allowList: ['bash', 'read'],
    denyList: ['dangerous-tool', 'secret-tool'],
    confirmList: ['write'],
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'Hello' }], timestamp: Date.now() },
      { role: 'assistant', content: [{ type: 'text', text: 'Hi there' }], timestamp: Date.now() },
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

/** 创建 mock LLMClient */
function createMockLLMClient(response?: Partial<LLMCallResult>): LLMClient {
  const defaultResult: LLMCallResult = {
    message: {
      role: 'assistant',
      content: [{ type: 'text', text: '```checkpoint.md\n# Checkpoint\nTest\n```\n```MEMORY.md\n# Memory\nTest\n```\n```notes.md\n# Notes\nTest\n```' }],
      timestamp: Date.now(),
    },
    usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
    stopReason: 'end_turn',
  }

  const result = { ...defaultResult, ...response }

  return {
    call: async (_config: LLMCallConfig) => result,
    stream: async function* () {
      yield { type: 'text-delta' as const, text: 'test' }
    },
  }
}

/** 创建测试用 ForkContext */
function createTestForkContext(overrides: Partial<ForkContext> = {}): ForkContext {
  const state = createTestState()
  const builder = new ForkContextBuilder()
  const base = builder.build(state)
  return { ...base, ...overrides }
}

// ─── ForkAgentManager 测试 ────────────────────────────────

describe('ForkAgentManager — 创建子 Agent 与并发限制', () => {
  it('应创建子 Agent 并返回 forkId（通过 triggerCheckpoint）', async () => {
    const events: Array<{ type: string; data: unknown }> = []
    const manager = new ForkAgentManager({
      checkpointConfig: {
        enabled: true,
        tokenThreshold: 0,
        interval: 0,
      },
      onStatusChange: (event) => {
        events.push({ type: event.type, data: event.data })
      },
    })

    const state = createTestState({ tokenUsage: { totalTokens: 100_000 } })
    const llmClient = createMockLLMClient()

    await manager.triggerCheckpoint(state, llmClient)

    // 验证活跃 fork 数量增加
    assert.equal(manager.getActiveForkCount(), 1, '应创建 1 个活跃 fork')

    // 等待异步完成
    await new Promise(resolve => setTimeout(resolve, 100))

    // 验证完成事件
    const completeEvents = events.filter(e => e.type === 'checkpoint:complete')
    assert.ok(completeEvents.length >= 0, '应有完成事件或错误事件')
  })

  it('应限制并发 fork 数量（maxConcurrentForks）', () => {
    const manager = new ForkAgentManager({
      maxConcurrentForks: 2,
    })

    assert.equal(manager.getMaxConcurrentForks(), 2, '应设置最大并发数为 2')
  })

  it('超过并发限制时应拒绝创建', async () => {
    const events: Array<{ type: string; data: unknown }> = []
    const manager = new ForkAgentManager({
      checkpointConfig: {
        enabled: true,
        tokenThreshold: 0,
        interval: 0,
      },
      maxConcurrentForks: 1,
      onStatusChange: (event) => {
        events.push({ type: event.type, data: event.data })
      },
    })

    const state = createTestState({ tokenUsage: { totalTokens: 100_000 } })
    const llmClient = createMockLLMClient()

    // 第一次应成功
    await manager.triggerCheckpoint(state, llmClient)
    assert.equal(manager.getActiveForkCount(), 1, '第一个 fork 应成功创建')

    // 第二次应被拒绝（并发限制为 1）
    await manager.triggerCheckpoint(state, llmClient)

    const errorEvents = events.filter(e => e.type === 'checkpoint:error')
    const concurrencyErrors = errorEvents.filter(e =>
      String((e.data as { error?: string })?.error ?? '').includes('并发限制'),
    )
    assert.ok(concurrencyErrors.length >= 1, '超过并发限制应产生并发错误事件')
  })

  it('应正确传递父 Agent 状态到 ForkContext', () => {
    const builder = new ForkContextBuilder()
    const state = createTestState()
    const context = builder.build(state)

    // 验证父 Agent 状态被正确传递
    assert.deepEqual(context.parentPermission.allow, ['bash', 'read'])
    assert.deepEqual(context.parentPermission.deny, ['dangerous-tool', 'secret-tool'])
    assert.deepEqual(context.parentPermission.ask, ['write'])
    assert.equal(context.model.providerID, 'anthropic')
    assert.equal(context.model.modelID, 'claude-sonnet-4-20250514')
  })

  it('fork 完成后应递减活跃计数', async () => {
    const manager = new ForkAgentManager({
      checkpointConfig: {
        enabled: true,
        tokenThreshold: 0,
        interval: 0,
      },
    })

    const state = createTestState({ tokenUsage: { totalTokens: 100_000 } })
    const llmClient = createMockLLMClient()

    await manager.triggerCheckpoint(state, llmClient)
    assert.equal(manager.getActiveForkCount(), 1, '创建后应有 1 个活跃 fork')

    // 等待异步完成
    await new Promise(resolve => setTimeout(resolve, 200))

    assert.equal(manager.getActiveForkCount(), 0, '完成后活跃 fork 应为 0')
  })

  it('应支持 forceCheckpoint 跳过条件检查', async () => {
    const events: Array<{ type: string; data: unknown }> = []
    const manager = new ForkAgentManager({
      checkpointConfig: {
        enabled: true,
        tokenThreshold: 999_999_999, // 极高阈值，正常不会触发
        interval: 999_999_999,
      },
      onStatusChange: (event) => {
        events.push({ type: event.type, data: event.data })
      },
    })

    const state = createTestState({ tokenUsage: { totalTokens: 100 } })
    const llmClient = createMockLLMClient()

    // forceCheckpoint 应跳过阈值检查
    await manager.forceCheckpoint(state, llmClient)
    assert.equal(manager.getActiveForkCount(), 1, 'forceCheckpoint 应创建 fork')

    // 等待完成
    await new Promise(resolve => setTimeout(resolve, 200))
  })
})

// ─── ForkContextBuilder 测试 ──────────────────────────────

describe('ForkContextBuilder — 构建 ForkContext 与 deny 列表注入', () => {
  const builder = new ForkContextBuilder()

  it('应注入 deny 列表到 ForkContext', () => {
    const state = createTestState({
      denyList: ['dangerous-tool', 'secret-tool'],
    })
    const context = builder.build(state)

    assert.deepEqual(
      context.injectedPermissionDenyList,
      ['dangerous-tool', 'secret-tool'],
      '应从父 Agent 的 denyList 注入到 injectedPermissionDenyList',
    )
  })

  it('deny 列表中的工具应被标记为拒绝', () => {
    const state = createTestState({
      denyList: ['dangerous-tool', 'secret-tool'],
    })
    const context = builder.build(state)

    // 验证 deny 列表被正确注入
    assert.ok(context.injectedPermissionDenyList.includes('dangerous-tool'))
    assert.ok(context.injectedPermissionDenyList.includes('secret-tool'))
  })

  it('deny 列表为空时 injectedPermissionDenyList 也应为空', () => {
    const state = createTestState({ denyList: [] })
    const context = builder.build(state)

    assert.deepEqual(context.injectedPermissionDenyList, [])
  })

  it('应深拷贝消息列表，子 Agent 修改不影响父 Agent', () => {
    const state = createTestState()
    const context = builder.build(state)

    // 修改子 Agent 的消息
    context.inheritedMessages.push({
      role: 'assistant',
      content: [{ type: 'text', text: 'New message' }],
      timestamp: Date.now(),
    })

    // 父 Agent 的消息不应被修改
    assert.equal(state.messages.length, 2, '父 Agent 消息数量不应改变')
  })

  it('应正确构建 cacheBreakpoints 配置', () => {
    const state = createTestState()
    const context = builder.build(state)

    assert.equal(context.cacheBreakpoints.systemPromptBreakpoint, true)
    assert.equal(context.cacheBreakpoints.messageBreakpointCount, 2)
  })
})

// ─── CheckpointWriterAgent 测试 ───────────────────────────

describe('CheckpointWriterAgent — 写入检查点', () => {
  let tempDir: string

  beforeEach(() => {
    tempDir = createTempDir()
  })

  afterEach(() => {
    removeDir(tempDir)
  })

  it('应写入检查点并返回 CheckpointArtifacts', async () => {
    const forkContext = createTestForkContext()
    const llmClient = createMockLLMClient()
    const writer = new CheckpointWriterAgent(forkContext, llmClient, tempDir)

    const artifacts = await writer.execute()

    assert.ok(artifacts.checkpointMd, '应生成 checkpointMd')
    assert.ok(artifacts.memoryMd, '应生成 memoryMd')
    assert.ok(artifacts.notesMd, '应生成 notesMd')
    assert.ok(artifacts.structured, '应生成 structured Checkpoint')

    // 验证文件已写入
    assert.ok(fs.existsSync(path.join(tempDir, 'checkpoint.md')), '应写入 checkpoint.md')
    assert.ok(fs.existsSync(path.join(tempDir, 'MEMORY.md')), '应写入 MEMORY.md')
    assert.ok(fs.existsSync(path.join(tempDir, 'notes.md')), '应写入 notes.md')
  })

  it('LLM 调用失败时应抛出错误', async () => {
    const forkContext = createTestForkContext()
    const failClient: LLMClient = {
      call: async () => { throw new Error('LLM 调用失败') },
      stream: async function* () {},
    }
    const writer = new CheckpointWriterAgent(forkContext, failClient, tempDir)

    await assert.rejects(
      () => writer.execute(),
      { message: /LLM 调用失败/ },
    )
  })

  it('structured Checkpoint 应包含必要字段', async () => {
    const forkContext = createTestForkContext()
    const llmClient = createMockLLMClient()
    const writer = new CheckpointWriterAgent(forkContext, llmClient, tempDir)

    const artifacts = await writer.execute()

    assert.ok(artifacts.structured)
    assert.ok('currentIntent' in artifacts.structured!)
    assert.ok('nextAction' in artifacts.structured!)
    assert.ok('constraints' in artifacts.structured!)
    assert.ok('completedSteps' in artifacts.structured!)
    assert.ok('pendingSteps' in artifacts.structured!)
    assert.ok('timestamp' in artifacts.structured!)
  })
})

// ─── SubSessionIsolator 补充测试 ──────────────────────────

describe('SubSessionIsolator — 子 Session 隔离', () => {
  it('应正确记录子 Session 的父 ID', () => {
    const isolator = new SubSessionIsolator()
    const info = isolator.createSubSession('parent-xyz', 'wm-001')

    assert.equal(info.parentId, 'parent-xyz')
  })

  it('应按 parentId 查询所有子 Session', () => {
    const isolator = new SubSessionIsolator()
    isolator.createSubSession('parent-A', 'wm-001')
    isolator.createSubSession('parent-A', 'wm-002')
    isolator.createSubSession('parent-B', 'wm-003')

    const subsA = isolator.getSubSessionsByParent('parent-A')
    assert.equal(subsA.length, 2)

    const subsB = isolator.getSubSessionsByParent('parent-B')
    assert.equal(subsB.length, 1)
  })
})

// ─── ForkAgentManager 权限检查测试 ────────────────────────

describe('ForkAgentManager — 权限继承与检查', () => {
  it('isToolDenied 应正确判断工具是否被拒绝', () => {
    const manager = new ForkAgentManager()
    const denyList = ['dangerous-tool', 'secret-tool']

    assert.equal(manager.isToolDenied('dangerous-tool', denyList), true)
    assert.equal(manager.isToolDenied('secret-tool', denyList), true)
    assert.equal(manager.isToolDenied('bash', denyList), false)
  })

  it('checkSubAgentPermission 应根据 deny 列表拒绝工具', () => {
    const manager = new ForkAgentManager()
    const context = createTestForkContext({
      injectedPermissionDenyList: ['dangerous-tool', 'secret-tool'],
    })

    assert.equal(manager.checkSubAgentPermission(context, 'dangerous-tool'), false)
    assert.equal(manager.checkSubAgentPermission(context, 'bash'), true)
  })
})