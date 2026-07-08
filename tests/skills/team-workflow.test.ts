/**
 * Team Workflow 模板单元测试
 *
 * 测试内容：
 * - WorkflowTemplates.teamParallel：并行分工→结果合并模板
 * - WorkflowTemplates.teamPipeline：串行分工→逐步传递模板
 * - ComposeTemplates.teamParallel：并行分工组合模板
 * - ComposeTemplates.teamPipeline：串行分工组合模板
 * - ParallelWorkflowStep 类型
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { WorkflowTemplates, WorkflowSkillInstance } from '../../src/skills/workflow-skill.js'
import type { WorkflowConfig } from '../../src/skills/workflow-skill.js'
import { ComposeTemplates } from '../../src/engine/skill-compose.js'
import type { SkillComposeConfig } from '../../src/engine/skill-compose.js'
import type { StrategySkill, SkillId } from '../../src/types/skill.js'
import type { SkillContext, SkillResult } from '../../src/types/context.js'

/** 创建模拟 Skill */
function createMockSkill(
  id: SkillId,
  output?: unknown,
): StrategySkill {
  return {
    id,
    version: 1,
    description: `Mock ${id}`,
    subResources: [],
    async execute(context: SkillContext): Promise<SkillResult> {
      return {
        skillId: id,
        success: true,
        output: output ?? { from: id, params: context.params },
        duration: 10,
      }
    },
  }
}

/** 创建包含模拟 Skill 的注册表 */
function createMockRegistry(): Map<SkillId, StrategySkill> {
  const registry = new Map<SkillId, StrategySkill>()
  registry.set('worker-a', createMockSkill('worker-a', { result: 'A' }))
  registry.set('worker-b', createMockSkill('worker-b', { result: 'B' }))
  registry.set('worker-c', createMockSkill('worker-c', { result: 'C' }))
  registry.set('step-1', createMockSkill('step-1', { result: '1' }))
  registry.set('step-2', createMockSkill('step-2', { result: '2' }))
  registry.set('step-3', createMockSkill('step-3', { result: '3' }))
  return registry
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

// ─── WorkflowTemplates.teamParallel 测试 ──────────────────────

describe('WorkflowTemplates.teamParallel — 并行分工模板', () => {
  it('应生成有效的 WorkflowConfig', () => {
    const config = WorkflowTemplates.teamParallel()

    assert.equal(config.id, 'team-parallel')
    assert.equal(config.description, '并行分工执行，结果合并')
    assert.ok(Array.isArray(config.steps))
    assert.ok(config.steps.length >= 3) // 拆分 + 并行 + 合并
  })

  it('应包含拆分步骤', () => {
    const config = WorkflowTemplates.teamParallel()
    const splitStep = config.steps.find(s => s.type === 'transform' && s.name === '拆分任务')

    assert.ok(splitStep, '应有拆分任务步骤')
  })

  it('应包含并行步骤', () => {
    const config = WorkflowTemplates.teamParallel()
    const parallelStep = config.steps.find(s => s.type === 'parallel')

    assert.ok(parallelStep, '应有并行步骤')
    if (parallelStep && parallelStep.type === 'parallel') {
      assert.ok(parallelStep.parallelSteps.length >= 2, '并行步骤应包含至少 2 个子步骤')
    }
  })

  it('应包含合并步骤', () => {
    const config = WorkflowTemplates.teamParallel()
    const mergeStep = config.steps.find(s => s.type === 'transform' && s.name === '合并结果')

    assert.ok(mergeStep, '应有合并结果步骤')
  })

  it('abortOnStepFailure 应为 false', () => {
    const config = WorkflowTemplates.teamParallel()
    assert.equal(config.abortOnStepFailure, false)
  })

  it('应能创建 WorkflowSkillInstance 并执行', async () => {
    const config = WorkflowTemplates.teamParallel()
    // 替换空 skillId 为有效的
    const registry = createMockRegistry()

    const workflow = new WorkflowSkillInstance({
      ...config,
      steps: [
        {
          type: 'transform',
          name: '拆分任务',
          transform: (state) => {
            state.data._split = true
            return state
          },
        },
        {
          type: 'parallel',
          name: '并行执行子任务',
          parallelSteps: [
            { type: 'skill', skillId: 'worker-a', name: '子任务 A' },
            { type: 'skill', skillId: 'worker-b', name: '子任务 B' },
            { type: 'skill', skillId: 'worker-c', name: '子任务 C' },
          ],
        },
        {
          type: 'transform',
          name: '合并结果',
          transform: (state) => {
            state.data._merged = true
            return state
          },
        },
      ],
    }, registry)

    const result = await workflow.execute(createTestContext())

    assert.equal(result.success, true)
  })
})

// ─── WorkflowTemplates.teamPipeline 测试 ──────────────────────

describe('WorkflowTemplates.teamPipeline — 串行分工模板', () => {
  it('应生成有效的 WorkflowConfig', () => {
    const config = WorkflowTemplates.teamPipeline()

    assert.equal(config.id, 'team-pipeline')
    assert.equal(config.description, '串行分工，逐步传递结果')
    assert.ok(Array.isArray(config.steps))
    assert.equal(config.steps.length, 3)
  })

  it('所有步骤应为 skill 类型', () => {
    const config = WorkflowTemplates.teamPipeline()
    const allSkill = config.steps.every(s => s.type === 'skill')

    assert.ok(allSkill, '所有步骤应为 skill 类型')
  })

  it('abortOnStepFailure 应为 true', () => {
    const config = WorkflowTemplates.teamPipeline()
    assert.equal(config.abortOnStepFailure, true)
  })

  it('应能创建 WorkflowSkillInstance 并执行', async () => {
    const registry = createMockRegistry()
    const workflow = new WorkflowSkillInstance({
      id: 'team-pipeline',
      description: '串行分工，逐步传递结果',
      steps: [
        { type: 'skill', skillId: 'step-1', name: '步骤 1', outputMapping: { 'output': 'step1Result' } },
        { type: 'skill', skillId: 'step-2', name: '步骤 2', outputMapping: { 'output': 'step2Result' } },
        { type: 'skill', skillId: 'step-3', name: '步骤 3', outputMapping: { 'output': 'step3Result' } },
      ],
      abortOnStepFailure: true,
    }, registry)

    const result = await workflow.execute(createTestContext())

    assert.equal(result.success, true)
  })
})

// ─── ComposeTemplates.teamParallel 测试 ──────────────────────

describe('ComposeTemplates.teamParallel — 并行分工组合模板', () => {
  it('应生成有效的 SkillComposeConfig', () => {
    const config = ComposeTemplates.teamParallel()

    assert.equal(config.id, 'team-parallel')
    assert.equal(config.description, '并行分工执行，结果合并')
    assert.ok(Array.isArray(config.steps))
    assert.ok(config.steps.length >= 1)
  })

  it('应包含 parallel 步骤', () => {
    const config = ComposeTemplates.teamParallel()
    const hasParallel = config.steps.some(s => s.type === 'parallel')

    assert.ok(hasParallel, '应包含 parallel 步骤')
  })

  it('errorStrategy 应为 fail-safe', () => {
    const config = ComposeTemplates.teamParallel()
    assert.equal(config.errorStrategy, 'fail-safe')
  })
})

// ─── ComposeTemplates.teamPipeline 测试 ──────────────────────

describe('ComposeTemplates.teamPipeline — 串行分工组合模板', () => {
  it('应生成有效的 SkillComposeConfig', () => {
    const config = ComposeTemplates.teamPipeline()

    assert.equal(config.id, 'team-pipeline')
    assert.equal(config.description, '串行分工，逐步传递结果')
    assert.ok(Array.isArray(config.steps))
    assert.ok(config.steps.length >= 1)
  })

  it('应包含 pipeline 步骤', () => {
    const config = ComposeTemplates.teamPipeline()
    const hasPipeline = config.steps.some(s => s.type === 'pipeline')

    assert.ok(hasPipeline, '应包含 pipeline 步骤')
  })

  it('errorStrategy 应为 fail-fast', () => {
    const config = ComposeTemplates.teamPipeline()
    assert.equal(config.errorStrategy, 'fail-fast')
  })
})

// ─── ParallelWorkflowStep 集成测试 ───────────────────────────

describe('ParallelWorkflowStep — 并行步骤集成测试', () => {
  it('并行步骤应同时执行多个 Skill', async () => {
    const registry = createMockRegistry()
    const executionOrder: string[] = []

    // 创建记录执行顺序的 Skill
    const trackingSkill = (id: SkillId): StrategySkill => ({
      id,
      version: 1,
      description: `Tracking ${id}`,
      subResources: [],
      async execute(): Promise<SkillResult> {
        executionOrder.push(id)
        return {
          skillId: id,
          success: true,
          output: { from: id },
          duration: 10,
        }
      },
    })

    registry.set('track-a', trackingSkill('track-a'))
    registry.set('track-b', trackingSkill('track-b'))

    const workflow = new WorkflowSkillInstance({
      id: 'parallel-tracking-test',
      description: '并行执行跟踪测试',
      steps: [
        {
          type: 'parallel',
          name: '并行执行',
          parallelSteps: [
            { type: 'skill', skillId: 'track-a', name: '任务 A' },
            { type: 'skill', skillId: 'track-b', name: '任务 B' },
          ],
        },
      ],
    }, registry)

    const result = await workflow.execute(createTestContext())

    assert.equal(result.success, true)
    assert.equal(executionOrder.length, 2)
    assert.ok(executionOrder.includes('track-a'))
    assert.ok(executionOrder.includes('track-b'))
  })

  it('并行步骤中一个失败应标记整体为失败', async () => {
    const registry = createMockRegistry()

    // 创建一个失败的 Skill
    const failingSkill: StrategySkill = {
      id: 'failing' as SkillId,
      version: 1,
      description: 'Failing skill',
      subResources: [],
      async execute(): Promise<SkillResult> {
        return {
          skillId: 'failing' as SkillId,
          success: false,
          output: null,
          duration: 10,
          error: {
            code: 'MOCK_ERROR',
            message: 'Intentional failure',
            recoverable: true,
          },
        }
      },
    }

    registry.set('failing' as SkillId, failingSkill)

    const workflow = new WorkflowSkillInstance({
      id: 'parallel-failure-test',
      description: '并行失败测试',
      steps: [
        {
          type: 'parallel',
          name: '并行执行',
          parallelSteps: [
            { type: 'skill', skillId: 'worker-a', name: '成功任务' },
            { type: 'skill', skillId: 'failing' as SkillId, name: '失败任务' },
          ],
        },
      ],
      abortOnStepFailure: true,
    }, registry)

    const result = await workflow.execute(createTestContext())

    assert.equal(result.success, false)
  })

  it('所有并行步骤成功应标记整体为成功', async () => {
    const registry = createMockRegistry()

    const workflow = new WorkflowSkillInstance({
      id: 'parallel-success-test',
      description: '并行成功测试',
      steps: [
        {
          type: 'parallel',
          name: '并行执行',
          parallelSteps: [
            { type: 'skill', skillId: 'worker-a', name: '任务 A' },
            { type: 'skill', skillId: 'worker-b', name: '任务 B' },
            { type: 'skill', skillId: 'worker-c', name: '任务 C' },
          ],
        },
      ],
    }, registry)

    const result = await workflow.execute(createTestContext())

    assert.equal(result.success, true)
  })
})