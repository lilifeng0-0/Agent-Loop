/**
 * WorkflowSchedule 定时触发 单元测试
 *
 * 测试内容：
 * - EvolutionOrchestrator.scheduleWorkflow / unscheduleWorkflow
 * - EvolutionOrchestrator.checkScheduledWorkflows 间隔检查逻辑
 * - EvolutionOrchestrator.getWorkflowSchedules
 * - EvolutionOrchestrator.registerWorkflow / unregisterWorkflow
 * - SkillComposeExecutor.shouldExecute 间隔检查
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EvolutionOrchestrator, type WorkflowScheduleConfig } from '../../src/evolution/evolution-orchestrator.js'
import { SkillComposer, SkillComposeExecutor } from '../../src/engine/skill-compose.js'
import { WorkflowSkillInstance } from '../../src/skills/workflow-skill.js'
import type { StrategySkill, SkillId } from '../../src/types/skill.js'
import type { SkillContext, SkillResult } from '../../src/types/context.js'

// ─── 辅助函数 ───────────────────────────────────────────────

/** 创建模拟 Skill */
function createMockSkill(
  id: SkillId,
  behavior: 'success' | 'fail' = 'success',
): StrategySkill {
  return {
    id,
    version: 1,
    description: `Mock ${id}`,
    subResources: [],
    async execute(_context: SkillContext): Promise<SkillResult> {
      if (behavior === 'fail') {
        return {
          skillId: id,
          success: false,
          output: null,
          duration: 10,
          error: {
            code: 'MOCK_ERROR',
            message: `Mock ${id} failed`,
            recoverable: true,
          },
        }
      }

      return {
        skillId: id,
        success: true,
        output: { from: id },
        duration: 10,
      }
    },
  }
}

/** 创建测试用 SkillContext */
function createTestContext(): SkillContext {
  return {
    messages: [],
    tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    modelConfig: { model: 'test', maxTokens: 8192 },
    tools: [],
    workingDirectory: '/test',
    sessionId: 'test-session',
    turnIndex: 0,
    logger: { log: () => {}, getEvents: () => [] },
    params: {},
  }
}

// ─── EvolutionOrchestrator WorkflowSchedule 测试 ──────────────

describe('EvolutionOrchestrator — WorkflowSchedule 定时触发', () => {
  describe('scheduleWorkflow / unscheduleWorkflow', () => {
    it('应注册工作流调度', () => {
      const orchestrator = new EvolutionOrchestrator({ mode: 'rule' })
      orchestrator.scheduleWorkflow('test-workflow', 60000)

      const schedules = orchestrator.getWorkflowSchedules()
      assert.equal(schedules.length, 1)
      assert.equal(schedules[0]!.workflowId, 'test-workflow')
      assert.equal(schedules[0]!.interval, 60000)
      assert.equal(schedules[0]!.enabled, true)
      assert.equal(schedules[0]!.lastRunAt, null)
    })

    it('应注册多个工作流调度', () => {
      const orchestrator = new EvolutionOrchestrator({ mode: 'rule' })
      orchestrator.scheduleWorkflow('workflow-a', 30000)
      orchestrator.scheduleWorkflow('workflow-b', 60000)

      const schedules = orchestrator.getWorkflowSchedules()
      assert.equal(schedules.length, 2)
    })

    it('应覆盖同 ID 的调度配置', () => {
      const orchestrator = new EvolutionOrchestrator({ mode: 'rule' })
      orchestrator.scheduleWorkflow('test-workflow', 30000)
      orchestrator.scheduleWorkflow('test-workflow', 60000)

      const schedules = orchestrator.getWorkflowSchedules()
      assert.equal(schedules.length, 1)
      assert.equal(schedules[0]!.interval, 60000)
    })

    it('应取消工作流调度', () => {
      const orchestrator = new EvolutionOrchestrator({ mode: 'rule' })
      orchestrator.scheduleWorkflow('test-workflow', 60000)
      orchestrator.unscheduleWorkflow('test-workflow')

      const schedules = orchestrator.getWorkflowSchedules()
      assert.equal(schedules.length, 0)
    })

    it('取消不存在的调度应安全通过', () => {
      const orchestrator = new EvolutionOrchestrator({ mode: 'rule' })
      // 不应抛出异常
      orchestrator.unscheduleWorkflow('non-existent')
    })
  })

  describe('getWorkflowSchedules', () => {
    it('无调度时应返回空数组', () => {
      const orchestrator = new EvolutionOrchestrator({ mode: 'rule' })
      const schedules = orchestrator.getWorkflowSchedules()
      assert.equal(schedules.length, 0)
    })

    it('应返回所有已注册的调度', () => {
      const orchestrator = new EvolutionOrchestrator({ mode: 'rule' })
      orchestrator.scheduleWorkflow('workflow-1', 10000)
      orchestrator.scheduleWorkflow('workflow-2', 20000)
      orchestrator.scheduleWorkflow('workflow-3', 30000)

      const schedules = orchestrator.getWorkflowSchedules()
      assert.equal(schedules.length, 3)

      const ids = schedules.map(s => s.workflowId).sort()
      assert.deepEqual(ids, ['workflow-1', 'workflow-2', 'workflow-3'])
    })
  })

  describe('registerWorkflow / unregisterWorkflow', () => {
    it('应注册工作流实例', () => {
      const orchestrator = new EvolutionOrchestrator({ mode: 'rule' })
      const workflow = new WorkflowSkillInstance({
        id: 'test-workflow',
        description: '测试工作流',
        steps: [],
      })

      orchestrator.registerWorkflow('test-workflow', workflow)
      // 注册后配合 scheduleWorkflow 和 checkScheduledWorkflows 使用
      orchestrator.scheduleWorkflow('test-workflow', 60000)

      const schedules = orchestrator.getWorkflowSchedules()
      assert.equal(schedules.length, 1)
    })

    it('应取消注册工作流实例', () => {
      const orchestrator = new EvolutionOrchestrator({ mode: 'rule' })
      const workflow = new WorkflowSkillInstance({
        id: 'test-workflow',
        description: '测试工作流',
        steps: [],
      })

      orchestrator.registerWorkflow('test-workflow', workflow)
      orchestrator.unregisterWorkflow('test-workflow')
      // 取消注册后不影响调度配置
      orchestrator.scheduleWorkflow('test-workflow', 60000)

      const schedules = orchestrator.getWorkflowSchedules()
      assert.equal(schedules.length, 1)
    })
  })

  describe('checkScheduledWorkflows — 间隔检查', () => {
    it('首次执行时 lastRunAt 为 null 应触发', async () => {
      const orchestrator = new EvolutionOrchestrator({ mode: 'rule' })

      let executed = false
      const workflow = new WorkflowSkillInstance({
        id: 'test-workflow',
        description: '测试工作流',
        steps: [
          {
            type: 'skill',
            skillId: 'mock-skill' as SkillId,
          },
        ],
      })

      // 使用自定义注册表覆盖 skill 查找
      const skillRegistry = new Map<SkillId, StrategySkill>()
      skillRegistry.set('mock-skill', createMockSkill('mock-skill'))
      workflow.setSkillRegistry(skillRegistry)

      orchestrator.registerWorkflow('test-workflow', workflow)
      orchestrator.scheduleWorkflow('test-workflow', 60000)

      const results = await orchestrator.checkScheduledWorkflows()

      assert.equal(results.length, 1)
      assert.equal(results[0]!.workflowId, 'test-workflow')
      assert.equal(results[0]!.executed, true)
      assert.equal(results[0]!.success, true)
    })

    it('未到间隔时间不应触发', async () => {
      const orchestrator = new EvolutionOrchestrator({ mode: 'rule' })

      const workflow = new WorkflowSkillInstance({
        id: 'test-workflow',
        description: '测试工作流',
        steps: [],
      })

      orchestrator.registerWorkflow('test-workflow', workflow)
      // 设置大间隔（1 小时），并设置 lastRunAt 为当前时间
      orchestrator.scheduleWorkflow('test-workflow', 3600000)

      // 手动设置 lastRunAt 为刚刚（模拟已经执行过）
      const schedules = orchestrator.getWorkflowSchedules()
      const schedule = schedules.find(s => s.workflowId === 'test-workflow')
      assert.ok(schedule, '应找到调度配置')
      schedule!.lastRunAt = Date.now()

      const results = await orchestrator.checkScheduledWorkflows()

      assert.equal(results.length, 1)
      assert.equal(results[0]!.executed, false)
    })

    it('到达间隔时间应触发', async () => {
      const orchestrator = new EvolutionOrchestrator({ mode: 'rule' })

      const workflow = new WorkflowSkillInstance({
        id: 'test-workflow',
        description: '测试工作流',
        steps: [],
      })

      orchestrator.registerWorkflow('test-workflow', workflow)
      orchestrator.scheduleWorkflow('test-workflow', 100) // 100ms 间隔

      // 设置 lastRunAt 为 200ms 前（已超过间隔）
      const schedules = orchestrator.getWorkflowSchedules()
      const schedule = schedules.find(s => s.workflowId === 'test-workflow')
      assert.ok(schedule, '应找到调度配置')
      schedule!.lastRunAt = Date.now() - 200

      const results = await orchestrator.checkScheduledWorkflows()

      assert.equal(results.length, 1)
      assert.equal(results[0]!.executed, true)
      assert.equal(results[0]!.success, true)
    })

    it('工作流未注册时应返回错误', async () => {
      const orchestrator = new EvolutionOrchestrator({ mode: 'rule' })
      orchestrator.scheduleWorkflow('non-existent-workflow', 60000)

      const results = await orchestrator.checkScheduledWorkflows()

      assert.equal(results.length, 1)
      assert.equal(results[0]!.executed, false)
      assert.ok(results[0]!.error)
      assert.ok(results[0]!.error!.includes('未在注册表中找到'))
    })

    it('执行后应更新 lastRunAt', async () => {
      const orchestrator = new EvolutionOrchestrator({ mode: 'rule' })

      const workflow = new WorkflowSkillInstance({
        id: 'test-workflow',
        description: '测试工作流',
        steps: [],
      })

      orchestrator.registerWorkflow('test-workflow', workflow)
      orchestrator.scheduleWorkflow('test-workflow', 100)

      // 首次执行
      await orchestrator.checkScheduledWorkflows()

      // 检查 lastRunAt 已更新
      const schedules = orchestrator.getWorkflowSchedules()
      const schedule = schedules.find(s => s.workflowId === 'test-workflow')
      assert.ok(schedule, '应找到调度配置')
      assert.ok(schedule!.lastRunAt !== null, 'lastRunAt 应已更新')
      assert.ok(
        Date.now() - schedule!.lastRunAt! < 1000,
        'lastRunAt 应为最近时间',
      )
    })

    it('工作流执行失败也应更新 lastRunAt（避免反复重试）', async () => {
      const orchestrator = new EvolutionOrchestrator({ mode: 'rule' })

      const workflow = new WorkflowSkillInstance({
        id: 'failing-workflow',
        description: '会失败的工作流',
        steps: [
          {
            type: 'skill',
            skillId: 'non-existent-skill' as SkillId,
          },
        ],
      })

      orchestrator.registerWorkflow('failing-workflow', workflow)
      orchestrator.scheduleWorkflow('failing-workflow', 100)

      // 执行（会因 skill 未找到而失败）
      const results = await orchestrator.checkScheduledWorkflows()

      assert.equal(results[0]!.executed, true)
      // 工作流步骤执行失败，但整体执行了

      // lastRunAt 应已更新
      const schedules = orchestrator.getWorkflowSchedules()
      const schedule = schedules.find(s => s.workflowId === 'failing-workflow')
      assert.ok(schedule!.lastRunAt !== null, 'lastRunAt 应已更新')
    })

    it('无调度时应返回空数组', async () => {
      const orchestrator = new EvolutionOrchestrator({ mode: 'rule' })

      const results = await orchestrator.checkScheduledWorkflows()
      assert.equal(results.length, 0)
    })

    it('应处理多个调度同时到期', async () => {
      const orchestrator = new EvolutionOrchestrator({ mode: 'rule' })

      const workflowA = new WorkflowSkillInstance({
        id: 'workflow-a',
        description: '工作流 A',
        steps: [],
      })

      const workflowB = new WorkflowSkillInstance({
        id: 'workflow-b',
        description: '工作流 B',
        steps: [],
      })

      orchestrator.registerWorkflow('workflow-a', workflowA)
      orchestrator.registerWorkflow('workflow-b', workflowB)
      orchestrator.scheduleWorkflow('workflow-a', 100)
      orchestrator.scheduleWorkflow('workflow-b', 100)

      // 设置 lastRunAt 为过去
      const schedules = orchestrator.getWorkflowSchedules()
      for (const schedule of schedules) {
        schedule.lastRunAt = Date.now() - 200
      }

      const results = await orchestrator.checkScheduledWorkflows()

      assert.equal(results.length, 2)
      assert.ok(results.every(r => r.executed))
    })
  })

  describe('复用 Dream 间隔检查模式', () => {
    it('应与 Dream 的 shouldRun() 逻辑一致：lastRunAt + interval', async () => {
      const orchestrator = new EvolutionOrchestrator({ mode: 'rule' })

      const workflow = new WorkflowSkillInstance({
        id: 'dream-like-workflow',
        description: '模拟 Dream 间隔检查的工作流',
        steps: [],
      })

      orchestrator.registerWorkflow('dream-like-workflow', workflow)
      // 设置 7 天间隔（与 Dream 默认一致）
      orchestrator.scheduleWorkflow('dream-like-workflow', 7 * 24 * 60 * 60 * 1000)

      // 首次执行（lastRunAt 为 null，应触发）
      let results = await orchestrator.checkScheduledWorkflows()
      assert.equal(results[0]!.executed, true)

      // 紧接着再次检查（应不触发，因为 lastRunAt 刚更新）
      results = await orchestrator.checkScheduledWorkflows()
      assert.equal(results[0]!.executed, false)
    })
  })
})

// ─── SkillComposeExecutor.shouldExecute 测试 ─────────────────

describe('SkillComposeExecutor — 定时执行支持', () => {
  it('lastRunAt 为 null 时应返回 true', () => {
    const composer = new SkillComposer(new Map())
    const executor = new SkillComposeExecutor(composer)

    const result = executor.shouldExecute({ lastRunAt: null, interval: 60000 })
    assert.equal(result, true)
  })

  it('未到间隔时间应返回 false', () => {
    const composer = new SkillComposer(new Map())
    const executor = new SkillComposeExecutor(composer)

    const result = executor.shouldExecute({
      lastRunAt: Date.now(),
      interval: 60000,
    })
    assert.equal(result, false)
  })

  it('到达间隔时间应返回 true', () => {
    const composer = new SkillComposer(new Map())
    const executor = new SkillComposeExecutor(composer)

    const result = executor.shouldExecute({
      lastRunAt: Date.now() - 120000,
      interval: 60000,
    })
    assert.equal(result, true)
  })

  it('刚好到达间隔时间应返回 true', () => {
    const composer = new SkillComposer(new Map())
    const executor = new SkillComposeExecutor(composer)

    const result = executor.shouldExecute({
      lastRunAt: Date.now() - 60000,
      interval: 60000,
    })
    assert.equal(result, true)
  })

  it('间隔为 0 时应始终返回 true', () => {
    const composer = new SkillComposer(new Map())
    const executor = new SkillComposeExecutor(composer)

    const result = executor.shouldExecute({
      lastRunAt: Date.now(),
      interval: 0,
    })
    assert.equal(result, true)
  })

  it('应暴露内部 SkillComposer 实例', () => {
    const registry = new Map()
    const composer = new SkillComposer(registry)
    const executor = new SkillComposeExecutor(composer)

    assert.equal(executor.getComposer(), composer)
  })
})