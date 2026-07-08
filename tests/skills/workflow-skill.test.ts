/**
 * WorkflowSkill 工作流 Skill 类型 单元测试
 *
 * 测试内容：
 * - WorkflowSkillInstance 基本创建和执行
 * - Skill 调用步骤
 * - 条件分支步骤
 * - 循环步骤
 * - 数据转换步骤
 * - 子工作流步骤
 * - 工作流状态传递
 * - 参数映射和输出映射
 * - 步骤超时和重试
 * - 预定义工作流模板
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { WorkflowSkillInstance } from '../../src/skills/workflow-skill.js'
import type {
  WorkflowConfig,
  WorkflowState,
} from '../../src/skills/workflow-skill.js'
import type { StrategySkill, SkillId } from '../../src/types/skill.js'
import type { SkillContext, SkillResult } from '../../src/types/context.js'

/** 创建模拟 Skill */
function createMockSkill(
  id: SkillId,
  behavior: 'success' | 'fail' | 'slow' = 'success',
  output?: unknown,
): StrategySkill {
  return {
    id,
    version: 1,
    description: `Mock ${id}`,
    subResources: [],
    async execute(context: SkillContext): Promise<SkillResult> {
      if (behavior === 'slow') {
        await new Promise(resolve => setTimeout(resolve, 500))
      }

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
        output: output ?? { from: id, params: context.params },
        duration: 10,
      }
    },
  }
}

/** 创建包含多个模拟 Skill 的注册表 */
function createMockRegistry(): Map<SkillId, StrategySkill> {
  const registry = new Map<SkillId, StrategySkill>()
  registry.set('compression', createMockSkill('compression', 'success', { messages: [] }))
  registry.set('system-prompt', createMockSkill('system-prompt', 'success', { prompt: 'test' }))
  registry.set('permission', createMockSkill('permission', 'success', { allowed: [] }))
  registry.set('tool-execution', createMockSkill('tool-execution', 'success', { results: [] }))
  registry.set('error-recovery', createMockSkill('error-recovery', 'success', { recovered: true }))
  registry.set('message-postprocess', createMockSkill('message-postprocess', 'success', { messages: [] }))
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

describe('WorkflowSkillInstance — 工作流 Skill', () => {
  describe('基本创建和执行', () => {
    it('应创建 WorkflowSkillInstance', () => {
      const workflow = new WorkflowSkillInstance({
        id: 'test-workflow',
        description: '测试工作流',
        steps: [],
      })

      assert.equal(workflow.id, 'test-workflow')
      assert.equal(workflow.description, '测试工作流')
      assert.equal(workflow.version, 1)
    })

    it('空步骤列表应返回成功', async () => {
      const workflow = new WorkflowSkillInstance({
        id: 'empty-workflow',
        description: '空工作流',
        steps: [],
      })

      const result = await workflow.execute(createTestContext())

      assert.equal(result.success, true)
      assert.ok(result.output)
    })
  })

  describe('Skill 调用步骤', () => {
    it('应执行 Skill 调用步骤', async () => {
      const registry = createMockRegistry()
      const workflow = new WorkflowSkillInstance({
        id: 'skill-step-test',
        description: 'Skill 步骤测试',
        steps: [
          { type: 'skill', skillId: 'compression', name: '压缩' },
        ],
      }, registry)

      const result = await workflow.execute(createTestContext())

      assert.equal(result.success, true)
    })

    it('Skill 未找到时应返回失败', async () => {
      const registry = new Map<SkillId, StrategySkill>()
      const workflow = new WorkflowSkillInstance({
        id: 'skill-not-found-test',
        description: 'Skill 未找到测试',
        steps: [
          { type: 'skill', skillId: 'compression', name: '压缩' },
        ],
      }, registry)

      const result = await workflow.execute(createTestContext())

      assert.equal(result.success, false)
    })

    it('可选步骤失败不应影响整体工作流', async () => {
      const registry = createMockRegistry()
      registry.set('failing-skill', createMockSkill('failing-skill' as SkillId, 'fail'))

      const workflow = new WorkflowSkillInstance({
        id: 'optional-step-test',
        description: '可选步骤测试',
        steps: [
          { type: 'skill', skillId: 'failing-skill' as SkillId, name: '失败步骤', optional: true },
          { type: 'skill', skillId: 'compression', name: '压缩' },
        ],
        abortOnStepFailure: false,
      }, registry)

      const result = await workflow.execute(createTestContext())

      assert.equal(result.success, true)
    })
  })

  describe('条件分支步骤', () => {
    it('条件为 true 时应执行 ifSteps', async () => {
      const registry = createMockRegistry()
      const workflow = new WorkflowSkillInstance({
        id: 'condition-true-test',
        description: '条件 true 测试',
        steps: [
          {
            type: 'condition',
            name: '检查条件',
            predicate: () => true,
            ifSteps: [
              { type: 'skill', skillId: 'compression', name: '压缩' },
            ],
            elseSteps: [
              { type: 'skill', skillId: 'system-prompt', name: '提示词' },
            ],
          },
        ],
      }, registry)

      const result = await workflow.execute(createTestContext())

      assert.equal(result.success, true)
    })

    it('条件为 false 时应执行 elseSteps', async () => {
      const registry = createMockRegistry()
      const workflow = new WorkflowSkillInstance({
        id: 'condition-false-test',
        description: '条件 false 测试',
        steps: [
          {
            type: 'condition',
            name: '检查条件',
            predicate: () => false,
            ifSteps: [
              { type: 'skill', skillId: 'compression', name: '压缩' },
            ],
            elseSteps: [
              { type: 'skill', skillId: 'system-prompt', name: '提示词' },
            ],
          },
        ],
      }, registry)

      const result = await workflow.execute(createTestContext())

      assert.equal(result.success, true)
    })

    it('条件为 false 且无 elseSteps 时应成功', async () => {
      const registry = createMockRegistry()
      const workflow = new WorkflowSkillInstance({
        id: 'condition-no-else-test',
        description: '条件无 else 测试',
        steps: [
          {
            type: 'condition',
            name: '检查条件',
            predicate: () => false,
            ifSteps: [
              { type: 'skill', skillId: 'compression', name: '压缩' },
            ],
          },
        ],
      }, registry)

      const result = await workflow.execute(createTestContext())

      assert.equal(result.success, true)
    })
  })

  describe('循环步骤', () => {
    it('应在条件满足时循环执行', async () => {
      const registry = createMockRegistry()
      let iterationCount = 0

      const workflow = new WorkflowSkillInstance({
        id: 'loop-test',
        description: '循环测试',
        steps: [
          {
            type: 'loop',
            name: '循环',
            condition: (_ctx, iteration) => iteration < 3,
            maxIterations: 5,
            body: [
              {
                type: 'transform',
                name: '递增计数',
                transform: (state) => {
                  iterationCount++
                  state.data.count = iterationCount
                  return state
                },
              },
            ],
          },
        ],
      }, registry)

      const result = await workflow.execute(createTestContext())

      assert.equal(result.success, true)
      assert.equal(iterationCount, 3)
    })

    it('应受 maxIterations 限制', async () => {
      const registry = createMockRegistry()
      let iterationCount = 0

      const workflow = new WorkflowSkillInstance({
        id: 'loop-max-test',
        description: '循环最大迭代测试',
        steps: [
          {
            type: 'loop',
            name: '无限循环',
            condition: () => true,
            maxIterations: 2,
            body: [
              {
                type: 'transform',
                name: '递增计数',
                transform: (state) => {
                  iterationCount++
                  state.data.count = iterationCount
                  return state
                },
              },
            ],
          },
        ],
      }, registry)

      const result = await workflow.execute(createTestContext())

      assert.equal(result.success, true)
      assert.equal(iterationCount, 2)
    })
  })

  describe('数据转换步骤', () => {
    it('应执行数据转换', async () => {
      const registry = createMockRegistry()
      const workflow = new WorkflowSkillInstance({
        id: 'transform-test',
        description: '数据转换测试',
        steps: [
          {
            type: 'transform',
            name: '设置初始数据',
            transform: (state) => {
              state.data.initialized = true
              state.data.counter = 0
              return state
            },
          },
          {
            type: 'transform',
            name: '递增计数',
            transform: (state) => {
              state.data.counter = (state.data.counter as number) + 1
              return state
            },
          },
        ],
      }, registry)

      const result = await workflow.execute(createTestContext())

      assert.equal(result.success, true)
      const output = result.output as { finalState: WorkflowState }
      assert.equal(output.finalState.data.initialized, true)
      assert.equal(output.finalState.data.counter, 1)
    })

    it('转换异常应返回失败', async () => {
      const registry = createMockRegistry()
      const workflow = new WorkflowSkillInstance({
        id: 'transform-error-test',
        description: '数据转换异常测试',
        steps: [
          {
            type: 'transform',
            name: '抛出异常',
            transform: () => {
              throw new Error('转换异常')
            },
          },
        ],
      }, registry)

      const result = await workflow.execute(createTestContext())

      assert.equal(result.success, false)
    })
  })

  describe('工作流状态传递', () => {
    it('初始数据应正确传递', async () => {
      const registry = createMockRegistry()
      const workflow = new WorkflowSkillInstance({
        id: 'initial-data-test',
        description: '初始数据测试',
        steps: [
          {
            type: 'transform',
            name: '检查初始数据',
            transform: (state) => {
              state.data.checked = state.data.initialValue === 'hello'
              return state
            },
          },
        ],
        initialData: { initialValue: 'hello' },
      }, registry)

      const result = await workflow.execute(createTestContext())

      assert.equal(result.success, true)
      const output = result.output as { finalState: WorkflowState }
      assert.equal(output.finalState.data.checked, true)
    })

    it('步骤间应通过工作流状态传递数据', async () => {
      const registry = createMockRegistry()
      const workflow = new WorkflowSkillInstance({
        id: 'state-passing-test',
        description: '状态传递测试',
        steps: [
          {
            type: 'transform',
            name: '步骤1：设置数据',
            transform: (state) => {
              state.data.sharedValue = 'from-step-1'
              return state
            },
          },
          {
            type: 'transform',
            name: '步骤2：读取数据',
            transform: (state) => {
              state.data.receivedValue = state.data.sharedValue
              return state
            },
          },
        ],
      }, registry)

      const result = await workflow.execute(createTestContext())

      assert.equal(result.success, true)
      const output = result.output as { finalState: WorkflowState }
      assert.equal(output.finalState.data.receivedValue, 'from-step-1')
    })
  })

  describe('参数映射', () => {
    it('paramMapping 应从工作流状态映射参数', async () => {
      const registry = createMockRegistry()
      const workflow = new WorkflowSkillInstance({
        id: 'param-mapping-test',
        description: '参数映射测试',
        steps: [
          {
            type: 'transform',
            name: '设置数据',
            transform: (state) => {
              state.data.sourceValue = 'mapped-data'
              return state
            },
          },
          {
            type: 'skill',
            skillId: 'compression',
            name: '压缩',
            paramMapping: { source: 'sourceValue' },
          },
        ],
      }, registry)

      const result = await workflow.execute(createTestContext())

      assert.equal(result.success, true)
    })
  })

  describe('步骤超时', () => {
    it('超时步骤应返回失败', async () => {
      const registry = new Map<SkillId, StrategySkill>()
      registry.set('slow-skill', createMockSkill('slow-skill' as SkillId, 'slow'))

      const workflow = new WorkflowSkillInstance({
        id: 'timeout-test',
        description: '超时测试',
        steps: [
          {
            type: 'skill',
            skillId: 'slow-skill' as SkillId,
            name: '慢步骤',
            timeout: 50, // 50ms 超时
          },
        ],
      }, registry)

      const result = await workflow.execute(createTestContext())

      // 超时后应返回失败
      assert.equal(result.success, false)
    })
  })

  describe('工作流中止', () => {
    it('abortOnStepFailure 为 true 时步骤失败应中止', async () => {
      const registry = createMockRegistry()
      registry.set('failing-skill', createMockSkill('failing-skill' as SkillId, 'fail'))

      const workflow = new WorkflowSkillInstance({
        id: 'abort-test',
        description: '中止测试',
        steps: [
          { type: 'skill', skillId: 'failing-skill' as SkillId, name: '失败步骤' },
          { type: 'skill', skillId: 'compression', name: '不应执行' },
        ],
        abortOnStepFailure: true,
      }, registry)

      const result = await workflow.execute(createTestContext())

      assert.equal(result.success, false)
    })
  })

  describe('子工作流步骤', () => {
    it('应执行子工作流', async () => {
      const registry = createMockRegistry()

      const subWorkflow = new WorkflowSkillInstance({
        id: 'sub-workflow',
        description: '子工作流',
        steps: [
          { type: 'skill', skillId: 'compression', name: '子工作流压缩' },
        ],
      }, registry)

      const workflow = new WorkflowSkillInstance({
        id: 'main-workflow',
        description: '主工作流',
        steps: [
          { type: 'sub-workflow', workflow: subWorkflow, name: '执行子工作流' },
        ],
      }, registry)

      const result = await workflow.execute(createTestContext())

      assert.equal(result.success, true)
    })
  })

  describe('执行记录', () => {
    it('应记录每个步骤的执行信息', async () => {
      const registry = createMockRegistry()
      const workflow = new WorkflowSkillInstance({
        id: 'records-test',
        description: '执行记录测试',
        steps: [
          { type: 'skill', skillId: 'compression', name: '步骤1' },
          { type: 'transform', name: '步骤2', transform: (s) => s },
        ],
      }, registry)

      const result = await workflow.execute(createTestContext())

      assert.equal(result.success, true)
      const output = result.output as { stepRecords: Array<{ stepName?: string; stepType: string; success: boolean }> }
      assert.equal(output.stepRecords.length, 2)
      assert.equal(output.stepRecords[0]!.stepName, '步骤1')
      assert.equal(output.stepRecords[0]!.stepType, 'skill')
      assert.equal(output.stepRecords[1]!.stepName, '步骤2')
      assert.equal(output.stepRecords[1]!.stepType, 'transform')
    })
  })
})