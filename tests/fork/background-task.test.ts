/**
 * Background Tasks 单元测试
 *
 * 测试内容：
 * - ForkAgentManager.spawnBackgroundAgent：启动后台 Agent
 * - ForkAgentManager.getBackgroundTask：查询后台任务
 * - ForkAgentManager.getAllBackgroundTasks：获取所有后台任务
 * - ForkAgentManager.waitForBackgroundTask：等待后台任务完成
 * - BackgroundTaskInfo 类型
 * - TaskOutputTool：status/result/wait 操作
 */

import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { ForkAgentManager } from '../../src/fork/agent-manager.js'
import type { BackgroundTaskInfo, ForkContext, AgentLoopState } from '../../src/fork/types.js'
import { ForkContextBuilder } from '../../src/fork/context-builder.js'
import { TaskOutputTool } from '../../src/tools/task-output.js'
import type { ToolExecutionContext } from '../../src/tools/types.js'

/** 创建测试用 AgentLoopState */
function createTestState(overrides: Partial<AgentLoopState> = {}): AgentLoopState {
  return {
    systemPrompt: 'You are a helpful assistant.',
    availableTools: [
      { name: 'bash', description: 'Execute shell commands', inputSchema: { type: 'object' } },
      { name: 'read', description: 'Read files', inputSchema: { type: 'object' } },
    ],
    allowList: ['bash', 'read'],
    denyList: ['dangerous-tool'],
    confirmList: ['write'],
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

/** 创建测试用 ForkContext */
function createTestForkContext(): ForkContext {
  const builder = new ForkContextBuilder()
  return builder.build(createTestState())
}

/** 创建测试用 ToolExecutionContext */
function makeToolContext(): ToolExecutionContext {
  return {
    workingDirectory: '/test',
    sessionId: 'test-session',
    maxOutputLength: 10000,
  }
}

// ─── BackgroundTaskInfo 类型测试 ──────────────────────────────

describe('BackgroundTaskInfo — 后台任务状态类型', () => {
  it('应有正确的字段结构', () => {
    const info: BackgroundTaskInfo = {
      taskId: 'bg-123',
      description: '测试任务',
      status: 'running',
      startedAt: Date.now(),
      completedAt: null,
      sessionId: 'sub-456',
      result: null,
      error: null,
    }

    assert.equal(info.taskId, 'bg-123')
    assert.equal(info.description, '测试任务')
    assert.equal(info.status, 'running')
    assert.ok(info.startedAt > 0)
    assert.equal(info.completedAt, null)
    assert.equal(info.sessionId, 'sub-456')
    assert.equal(info.result, null)
    assert.equal(info.error, null)
  })

  it('status 应支持四种状态', () => {
    const statuses: Array<BackgroundTaskInfo['status']> = ['running', 'completed', 'error', 'timeout']
    assert.equal(statuses.length, 4)
  })
})

// ─── ForkAgentManager Background Task 方法测试 ────────────────

describe('ForkAgentManager — Background Task 方法', () => {
  let manager: ForkAgentManager

  beforeEach(() => {
    manager = new ForkAgentManager()
  })

  describe('初始状态', () => {
    it('getAllBackgroundTasks 应返回空数组', () => {
      const tasks = manager.getAllBackgroundTasks()
      assert.deepEqual(tasks, [])
    })

    it('getBackgroundTask 应返回 undefined', () => {
      const task = manager.getBackgroundTask('nonexistent')
      assert.equal(task, undefined)
    })
  })

  describe('spawnBackgroundAgent', () => {
    it('应返回 taskId', async () => {
      const forkContext = createTestForkContext()
      // 使用 null 作为 llmClient（会触发错误，但 taskId 应正常返回）
      const taskId = await manager.spawnBackgroundAgent(
        '测试后台任务',
        forkContext,
        null as unknown as import('../../src/engine/llm/types.js').LLMClient,
      )

      assert.ok(taskId.startsWith('bg-'))
      assert.ok(taskId.length > 10)
    })

    it('应在 backgroundTasks 中注册任务', async () => {
      const forkContext = createTestForkContext()
      const taskId = await manager.spawnBackgroundAgent(
        '测试后台任务',
        forkContext,
        null as unknown as import('../../src/engine/llm/types.js').LLMClient,
      )

      const task = manager.getBackgroundTask(taskId)
      assert.ok(task)
      assert.equal(task!.taskId, taskId)
      assert.equal(task!.description, '测试后台任务')
      assert.equal(task!.status, 'running')
      assert.ok(task!.startedAt > 0)
      assert.equal(task!.completedAt, null)
      assert.equal(task!.result, null)
      assert.equal(task!.error, null)
    })

    it('多次 spawn 应生成不同的 taskId', async () => {
      const forkContext = createTestForkContext()
      const taskId1 = await manager.spawnBackgroundAgent(
        '任务1',
        forkContext,
        null as unknown as import('../../src/engine/llm/types.js').LLMClient,
      )
      const taskId2 = await manager.spawnBackgroundAgent(
        '任务2',
        forkContext,
        null as unknown as import('../../src/engine/llm/types.js').LLMClient,
      )

      assert.notEqual(taskId1, taskId2)
      assert.equal(manager.getAllBackgroundTasks().length, 2)
    })
  })

  describe('getAllBackgroundTasks', () => {
    it('应返回所有后台任务', async () => {
      const forkContext = createTestForkContext()
      await manager.spawnBackgroundAgent(
        '任务A',
        forkContext,
        null as unknown as import('../../src/engine/llm/types.js').LLMClient,
      )
      await manager.spawnBackgroundAgent(
        '任务B',
        forkContext,
        null as unknown as import('../../src/engine/llm/types.js').LLMClient,
      )

      const tasks = manager.getAllBackgroundTasks()
      assert.equal(tasks.length, 2)
    })
  })

  describe('waitForBackgroundTask', () => {
    it('任务不存在时应抛出错误', async () => {
      await assert.rejects(
        async () => manager.waitForBackgroundTask('nonexistent'),
        /不存在/,
      )
    })

    it('已完成任务应立即返回', async () => {
      const forkContext = createTestForkContext()
      const taskId = await manager.spawnBackgroundAgent(
        '测试任务',
        forkContext,
        null as unknown as import('../../src/engine/llm/types.js').LLMClient,
      )

      // 手动将任务标记为完成
      const task = manager.getBackgroundTask(taskId)
      if (task) {
        task.status = 'completed'
        task.completedAt = Date.now()
        task.result = '测试结果'
      }

      const result = await manager.waitForBackgroundTask(taskId, 1000)
      assert.equal(result.status, 'completed')
      assert.equal(result.result, '测试结果')
    })

    it('超时后应标记为 timeout', async () => {
      const forkContext = createTestForkContext()
      const taskId = await manager.spawnBackgroundAgent(
        '超时任务',
        forkContext,
        null as unknown as import('../../src/engine/llm/types.js').LLMClient,
      )

      // 任务仍在 running 状态，使用极短超时
      const result = await manager.waitForBackgroundTask(taskId, 50)
      assert.equal(result.status, 'timeout')
      assert.ok(result.error?.includes('超时'))
    })
  })
})

// ─── TaskOutputTool 测试 ──────────────────────────────────────

describe('TaskOutputTool — 后台任务输出查询工具', () => {
  let manager: ForkAgentManager
  let tool: TaskOutputTool

  beforeEach(() => {
    manager = new ForkAgentManager()
    tool = new TaskOutputTool(manager)
  })

  describe('基本属性', () => {
    it('name 应为 task_output', () => {
      assert.equal(tool.name, 'task_output')
    })

    it('concurrentSafe 应为 true', () => {
      assert.equal(tool.concurrentSafe, true)
    })

    it('inputSchema 应包含 task_id 和 action 字段', () => {
      const schema = tool.inputSchema
      assert.ok(schema.properties && 'task_id' in schema.properties)
      assert.ok(schema.properties && 'action' in schema.properties)
    })
  })

  describe('status 操作', () => {
    it('查询不存在的任务应返回错误', async () => {
      const result = await tool.execute(
        { task_id: 'nonexistent', action: 'status' },
        makeToolContext(),
      )

      assert.equal(result.success, false)
      assert.equal(result.isError, true)
      assert.ok(result.output.includes('不存在'))
    })

    it('应返回运行中任务的状态', async () => {
      const forkContext = createTestForkContext()
      const taskId = await manager.spawnBackgroundAgent(
        '状态查询任务',
        forkContext,
        null as unknown as import('../../src/engine/llm/types.js').LLMClient,
      )

      const result = await tool.execute(
        { task_id: taskId, action: 'status' },
        makeToolContext(),
      )

      assert.equal(result.success, true)
      assert.ok(result.output.includes(taskId))
      assert.ok(result.output.includes('running'))
    })

    it('缺少 task_id 应返回错误', async () => {
      const result = await tool.execute(
        { action: 'status' },
        makeToolContext(),
      )

      assert.equal(result.success, false)
      assert.equal(result.isError, true)
      assert.ok(result.output.includes('task_id'))
    })
  })

  describe('result 操作', () => {
    it('查询运行中任务的结果应提示使用 wait', async () => {
      const forkContext = createTestForkContext()
      const taskId = await manager.spawnBackgroundAgent(
        '结果查询任务',
        forkContext,
        null as unknown as import('../../src/engine/llm/types.js').LLMClient,
      )

      const result = await tool.execute(
        { task_id: taskId, action: 'result' },
        makeToolContext(),
      )

      assert.equal(result.success, false)
      assert.ok(result.output.includes('运行中') || result.output.includes('wait'))
    })

    it('应返回已完成任务的结果', async () => {
      const forkContext = createTestForkContext()
      const taskId = await manager.spawnBackgroundAgent(
        '已完成任务',
        forkContext,
        null as unknown as import('../../src/engine/llm/types.js').LLMClient,
      )

      // 手动标记为完成
      const task = manager.getBackgroundTask(taskId)
      if (task) {
        task.status = 'completed'
        task.completedAt = Date.now()
        task.result = '任务完成结果'
      }

      const result = await tool.execute(
        { task_id: taskId, action: 'result' },
        makeToolContext(),
      )

      assert.equal(result.success, true)
      assert.ok(result.output.includes('任务完成结果'))
    })

    it('应返回失败任务的错误信息', async () => {
      const forkContext = createTestForkContext()
      const taskId = await manager.spawnBackgroundAgent(
        '失败任务',
        forkContext,
        null as unknown as import('../../src/engine/llm/types.js').LLMClient,
      )

      // 手动标记为失败
      const task = manager.getBackgroundTask(taskId)
      if (task) {
        task.status = 'error'
        task.completedAt = Date.now()
        task.error = '执行出错'
      }

      const result = await tool.execute(
        { task_id: taskId, action: 'result' },
        makeToolContext(),
      )

      assert.equal(result.success, false)
      assert.ok(result.output.includes('执行出错'))
    })
  })

  describe('wait 操作', () => {
    it('等待不存在的任务应返回错误', async () => {
      const result = await tool.execute(
        { task_id: 'nonexistent', action: 'wait', timeout: 100 },
        makeToolContext(),
      )

      assert.equal(result.success, false)
      assert.ok(result.output.includes('失败') || result.output.includes('不存在'))
    })

    it('等待已完成任务应返回结果', async () => {
      const forkContext = createTestForkContext()
      const taskId = await manager.spawnBackgroundAgent(
        '等待完成测试',
        forkContext,
        null as unknown as import('../../src/engine/llm/types.js').LLMClient,
      )

      // 手动标记为完成
      const task = manager.getBackgroundTask(taskId)
      if (task) {
        task.status = 'completed'
        task.completedAt = Date.now()
        task.result = '等待获取的结果'
      }

      const result = await tool.execute(
        { task_id: taskId, action: 'wait', timeout: 1000 },
        makeToolContext(),
      )

      assert.equal(result.success, true)
      assert.ok(result.output.includes('等待获取的结果'))
    })
  })

  describe('参数验证', () => {
    it('缺少 action 应返回错误', async () => {
      const result = await tool.execute(
        { task_id: 'some-id' },
        makeToolContext(),
      )

      assert.equal(result.success, false)
      assert.equal(result.isError, true)
    })

    it('无效 action 应返回错误', async () => {
      const result = await tool.execute(
        { task_id: 'some-id', action: 'invalid' },
        makeToolContext(),
      )

      assert.equal(result.success, false)
      assert.equal(result.isError, true)
    })
  })
})