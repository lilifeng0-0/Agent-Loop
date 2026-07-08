/**
 * WorkflowSkill 步骤名传递 + MarkdownSkill 元数据检测 单元测试
 *
 * 测试内容：
 * - P1: _workflowStepName 参数传递
 * - P2: MarkdownSkill 元数据输出检测（workflow-skill.ts + skill-compose.ts）
 * - 向后兼容性
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { WorkflowSkillInstance } from '../../src/skills/workflow-skill.js'
import type { WorkflowState } from '../../src/skills/workflow-skill.js'
import { SkillComposer } from '../../src/engine/skill-compose.js'
import type { StrategySkill, SkillId } from '../../src/types/skill.js'
import type { SkillContext, SkillResult } from '../../src/types/context.js'

// ─── 辅助工具 ──────────────────────────────────────────────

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

/** 创建记录接收参数的 mock Skill */
function createRecordingSkill(
  id: SkillId,
  recordedParams: Array<Record<string, unknown>>,
  output?: unknown,
): StrategySkill {
  return {
    id,
    version: 1,
    description: `Recording mock ${id}`,
    subResources: [],
    async execute(context: SkillContext): Promise<SkillResult> {
      recordedParams.push({ ...context.params })
      return {
        skillId: id,
        success: true,
        output: output ?? { from: id },
        duration: 10,
      }
    },
  }
}

/** 创建返回 MarkdownSkill 元数据输出的 mock Skill */
function createMarkdownMetadataSkill(id: SkillId): StrategySkill {
  return {
    id,
    version: 1,
    description: `Markdown metadata mock ${id}`,
    subResources: [],
    async execute(_context: SkillContext): Promise<SkillResult> {
      return {
        skillId: id,
        success: true,
        output: { action: 'loaded-from-markdown', params: { file: 'test.md' } },
        duration: 10,
      }
    },
  }
}

/** 创建返回正常输出的 mock Skill */
function createNormalOutputSkill(id: SkillId, output: unknown): StrategySkill {
  return {
    id,
    version: 1,
    description: `Normal output mock ${id}`,
    subResources: [],
    async execute(_context: SkillContext): Promise<SkillResult> {
      return {
        skillId: id,
        success: true,
        output,
        duration: 10,
      }
    },
  }
}

// ─── P1: 步骤名传递测试 ──────────────────────────────────

describe('P1: _workflowStepName 步骤名传递', () => {
  it('应将步骤名作为 _workflowStepName 传递给 Skill', async () => {
    const recordedParams: Array<Record<string, unknown>> = []
    const registry = new Map<SkillId, StrategySkill>()
    registry.set('my-skill', createRecordingSkill('my-skill', recordedParams))

    const workflow = new WorkflowSkillInstance({
      id: 'step-name-test',
      description: '步骤名传递测试',
      steps: [
        { type: 'skill', skillId: 'my-skill', name: '诊断阶段' },
      ],
    }, registry)

    const result = await workflow.execute(createTestContext())

    assert.equal(result.success, true)
    assert.equal(recordedParams.length, 1)
    assert.equal(recordedParams[0]!._workflowStepName, '诊断阶段')
  })

  it('不同步骤应传递不同的 _workflowStepName', async () => {
    const step1Params: Array<Record<string, unknown>> = []
    const step2Params: Array<Record<string, unknown>> = []
    const registry = new Map<SkillId, StrategySkill>()
    registry.set('skill-a', createRecordingSkill('skill-a', step1Params))
    registry.set('skill-b', createRecordingSkill('skill-b', step2Params))

    const workflow = new WorkflowSkillInstance({
      id: 'multi-step-name-test',
      description: '多步骤名传递测试',
      steps: [
        { type: 'skill', skillId: 'skill-a', name: '步骤一' },
        { type: 'skill', skillId: 'skill-b', name: '步骤二' },
      ],
    }, registry)

    const result = await workflow.execute(createTestContext())

    assert.equal(result.success, true)
    assert.equal(step1Params[0]!._workflowStepName, '步骤一')
    assert.equal(step2Params[0]!._workflowStepName, '步骤二')
  })

  it('步骤无名称时 _workflowStepName 应为 undefined', async () => {
    const recordedParams: Array<Record<string, unknown>> = []
    const registry = new Map<SkillId, StrategySkill>()
    registry.set('no-name-skill', createRecordingSkill('no-name-skill', recordedParams))

    const workflow = new WorkflowSkillInstance({
      id: 'no-step-name-test',
      description: '无步骤名测试',
      steps: [
        { type: 'skill', skillId: 'no-name-skill' },
      ],
    }, registry)

    const result = await workflow.execute(createTestContext())

    assert.equal(result.success, true)
    assert.equal(recordedParams.length, 1)
    // name 未定义，_workflowStepName 应为 undefined
    assert.equal(recordedParams[0]!._workflowStepName, undefined)
  })
})

// ─── P2: MarkdownSkill 元数据检测测试 ────────────────────

describe('P2: MarkdownSkill 元数据检测 — WorkflowSkill', () => {
  it('MarkdownSkill 元数据输出不应触发 outputMapping', async () => {
    const registry = new Map<SkillId, StrategySkill>()
    registry.set('md-skill', createMarkdownMetadataSkill('md-skill'))

    const workflow = new WorkflowSkillInstance({
      id: 'md-metadata-test',
      description: '元数据输出映射测试',
      steps: [
        {
          type: 'skill',
          skillId: 'md-skill',
          name: 'Markdown 加载',
          outputMapping: { 'action': 'detectedAction' },
        },
      ],
    }, registry)

    const result = await workflow.execute(createTestContext())

    assert.equal(result.success, true)
    const output = result.output as { finalState: WorkflowState }
    // 元数据输出不应被映射到工作流状态
    assert.equal(output.finalState.data.detectedAction, undefined)
  })

  it('正常输出应触发 outputMapping', async () => {
    const registry = new Map<SkillId, StrategySkill>()
    registry.set('normal-skill', createNormalOutputSkill('normal-skill', { result: 'hello' }))

    const workflow = new WorkflowSkillInstance({
      id: 'normal-output-test',
      description: '正常输出映射测试',
      steps: [
        {
          type: 'skill',
          skillId: 'normal-skill',
          name: '正常步骤',
          outputMapping: { 'result': 'mappedResult' },
        },
      ],
    }, registry)

    const result = await workflow.execute(createTestContext())

    assert.equal(result.success, true)
    const output = result.output as { finalState: WorkflowState }
    // 正常输出应被映射到工作流状态
    assert.equal(output.finalState.data.mappedResult, 'hello')
  })

  it('不设置 outputMapping 时 MarkdownSkill 元数据输出不报错', async () => {
    const registry = new Map<SkillId, StrategySkill>()
    registry.set('md-skill', createMarkdownMetadataSkill('md-skill'))

    const workflow = new WorkflowSkillInstance({
      id: 'md-no-mapping-test',
      description: '无映射元数据输出测试',
      steps: [
        { type: 'skill', skillId: 'md-skill', name: 'Markdown 加载' },
      ],
    }, registry)

    const result = await workflow.execute(createTestContext())

    assert.equal(result.success, true)
  })
})

describe('P2: MarkdownSkill 元数据检测 — SkillCompose pipeline', () => {
  it('管道中 MarkdownSkill 元数据输出不应注入下游 Skill 参数', async () => {
    const receivedParams: Array<Record<string, unknown>> = []
    const registry = new Map<SkillId, StrategySkill>()
    registry.set('md-skill', createMarkdownMetadataSkill('md-skill'))
    registry.set('downstream-skill', createRecordingSkill('downstream-skill', receivedParams))

    const composer = new SkillComposer(registry)
    const composedSkill = composer.compose({
      id: 'md-pipeline-test',
      description: 'Markdown 元数据管道测试',
      steps: [
        {
          type: 'pipeline',
          skillIds: ['md-skill', 'downstream-skill'],
          inputKey: '_pipelineInput',
        },
      ],
    })

    const result = await composedSkill.execute(createTestContext())

    assert.equal(result.success, true)
    assert.equal(receivedParams.length, 1)
    // 元数据输出不应作为管道输入注入
    assert.equal(receivedParams[0]!._pipelineInput, undefined)
  })

  it('管道中正常输出应注入下游 Skill 参数', async () => {
    const receivedParams: Array<Record<string, unknown>> = []
    const registry = new Map<SkillId, StrategySkill>()
    registry.set('upstream-skill', createNormalOutputSkill('upstream-skill', { data: 'useful' }))
    registry.set('downstream-skill', createRecordingSkill('downstream-skill', receivedParams))

    const composer = new SkillComposer(registry)
    const composedSkill = composer.compose({
      id: 'normal-pipeline-test',
      description: '正常输出管道测试',
      steps: [
        {
          type: 'pipeline',
          skillIds: ['upstream-skill', 'downstream-skill'],
          inputKey: '_pipelineInput',
        },
      ],
    })

    const result = await composedSkill.execute(createTestContext())

    assert.equal(result.success, true)
    assert.equal(receivedParams.length, 1)
    // 正常输出应作为管道输入注入
    assert.ok(receivedParams[0]!._pipelineInput)
    assert.deepEqual(receivedParams[0]!._pipelineInput, { data: 'useful' })
  })
})

// ─── 向后兼容测试 ──────────────────────────────────────────

describe('向后兼容性', () => {
  it('不设置步骤名时 Skill 正常执行', async () => {
    const recordedParams: Array<Record<string, unknown>> = []
    const registry = new Map<SkillId, StrategySkill>()
    registry.set('legacy-skill', createRecordingSkill('legacy-skill', recordedParams))

    const workflow = new WorkflowSkillInstance({
      id: 'legacy-workflow-test',
      description: '旧版工作流兼容测试',
      steps: [
        { type: 'skill', skillId: 'legacy-skill' },
      ],
    }, registry)

    const result = await workflow.execute(createTestContext())

    assert.equal(result.success, true)
    assert.equal(recordedParams.length, 1)
    // _workflowStepName 为 undefined，不影响 Skill 执行
    assert.equal(recordedParams[0]!._workflowStepName, undefined)
  })

  it('MarkdownSkill 元数据输出与正常 Skill 混合工作流不报错', async () => {
    const registry = new Map<SkillId, StrategySkill>()
    registry.set('md-skill', createMarkdownMetadataSkill('md-skill'))
    registry.set('normal-skill', createNormalOutputSkill('normal-skill', { value: 42 }))

    const workflow = new WorkflowSkillInstance({
      id: 'mixed-workflow-test',
      description: '混合工作流兼容测试',
      steps: [
        { type: 'skill', skillId: 'md-skill', name: '加载 Markdown' },
        {
          type: 'skill',
          skillId: 'normal-skill',
          name: '正常处理',
          outputMapping: { 'value': 'processedValue' },
        },
      ],
    }, registry)

    const result = await workflow.execute(createTestContext())

    assert.equal(result.success, true)
    const output = result.output as { finalState: WorkflowState }
    // 正常 Skill 的输出映射应正常工作
    assert.equal(output.finalState.data.processedValue, 42)
  })
})