/**
 * EvolutionViewEvaluator 单元测试
 *
 * 验证多视角评测框架的核心功能：
 * - 启用/禁用视角配置
 * - 各视角评测逻辑
 * - 成本视角评测
 * - 回放视角评测（含遗忘检测）
 * - ID/OOD 迁移视角评测
 * - update_validation 视角评测
 *
 * @module tests/evaluation-view-evaluator
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EvolutionViewEvaluator } from '../src/evolution/evaluation/view-evaluator.js'
import type { ViewEvaluationInput } from '../src/evolution/evaluation/view-evaluator.js'
import type { EvaluationPoint, ViewEvaluation } from '../src/types/evaluation-point.js'

/** 创建最小化的 ViewEvaluationInput */
function makeInput(overrides?: Partial<ViewEvaluationInput>): ViewEvaluationInput {
  return {
    currentSkill: {
      id: 'test-skill',
      version: 1,
      description: 'A test skill',
      subResources: [],
      execute: async () => ({ success: true, output: null }),
    },
    skillRegistry: {
      get: () => null,
      load: async () => null,
      replace: async () => {},
      list: () => new Map(),
    },
    heldOutLogs: [],
    feedbackSignals: [],
    executionLogs: [],
    previousPoints: [],
    ...overrides,
  }
}

/** 创建 ViewEvaluation 的辅助函数 */
function makeViewEval(
  viewName: string,
  score: number,
): ViewEvaluation {
  return {
    viewName: viewName as ViewEvaluation['viewName'],
    score,
    successRate: score,
    numTasks: 10,
    numSuccesses: Math.round(score * 10),
    details: {},
    duration: 0,
  }
}

describe('EvolutionViewEvaluator', () => {
  it('should return enabled views', () => {
    const evaluator = new EvolutionViewEvaluator({
      enableUpdateValidation: true,
      enableReplay: true,
      enableCost: true,
      enableIdTransfer: false,
      enableOodTransfer: false,
    })
    const views = evaluator.getEnabledViews()
    assert.deepStrictEqual(views, ['update_validation', 'replay', 'cost'])
  })

  it('should return all views when all enabled', () => {
    const evaluator = new EvolutionViewEvaluator({
      enableUpdateValidation: true,
      enableIdTransfer: true,
      enableOodTransfer: true,
      enableReplay: true,
      enableCost: true,
    })
    const views = evaluator.getEnabledViews()
    assert.equal(views.length, 5)
    assert.ok(views.includes('update_validation'))
    assert.ok(views.includes('id_transfer'))
    assert.ok(views.includes('ood_transfer'))
    assert.ok(views.includes('replay'))
    assert.ok(views.includes('cost'))
  })

  it('should return empty views when all disabled', () => {
    const evaluator = new EvolutionViewEvaluator({
      enableUpdateValidation: false,
      enableIdTransfer: false,
      enableOodTransfer: false,
      enableReplay: false,
      enableCost: false,
    })
    const views = evaluator.getEnabledViews()
    assert.equal(views.length, 0)
  })

  it('should evaluate cost view when enabled', async () => {
    const evaluator = new EvolutionViewEvaluator({
      enableUpdateValidation: false,
      enableIdTransfer: false,
      enableOodTransfer: false,
      enableReplay: false,
      enableCost: true,
    })
    const result = await evaluator.evaluateViews(makeInput())
    assert.ok(result.cost)
    assert.equal(result.cost!.viewName, 'cost')
    assert.equal(result.cost!.score, 1)
  })

  it('should not evaluate cost view when disabled', async () => {
    const evaluator = new EvolutionViewEvaluator({
      enableUpdateValidation: false,
      enableIdTransfer: false,
      enableOodTransfer: false,
      enableReplay: false,
      enableCost: false,
    })
    const result = await evaluator.evaluateViews(makeInput())
    assert.equal(result.cost, undefined)
  })

  it('should evaluate update_validation view when enabled', async () => {
    const evaluator = new EvolutionViewEvaluator({
      enableUpdateValidation: true,
      enableIdTransfer: false,
      enableOodTransfer: false,
      enableReplay: false,
      enableCost: false,
    })
    const result = await evaluator.evaluateViews(makeInput())
    assert.ok(result.update_validation)
    assert.equal(result.update_validation!.viewName, 'update_validation')
  })

  it('should evaluate replay view when enabled', async () => {
    const evaluator = new EvolutionViewEvaluator({
      enableUpdateValidation: false,
      enableIdTransfer: false,
      enableOodTransfer: false,
      enableReplay: true,
      enableCost: false,
    })
    const result = await evaluator.evaluateViews(makeInput())
    assert.ok(result.replay)
    assert.equal(result.replay!.viewName, 'replay')
  })

  it('should detect forgetting in replay view', async () => {
    const evaluator = new EvolutionViewEvaluator({
      enableUpdateValidation: false,
      enableIdTransfer: false,
      enableOodTransfer: false,
      enableReplay: true,
      enableCost: false,
    })
    const previousPoints: EvaluationPoint[] = [
      {
        pointId: 'E_0', pointType: 'initial', epochIndex: 0, trainBatchIndex: 0,
        numTasksSeen: 0, createdAt: Date.now(), evaluations: {
          replay: makeViewEval('replay', 0.8),
        }, updateAssessment: null, harnessDiff: null, cost: null, skillId: 'test', versionNumber: 1,
      },
      {
        pointId: 'E_1', pointType: 'epoch', epochIndex: 1, trainBatchIndex: 1,
        numTasksSeen: 20, createdAt: Date.now(), evaluations: {
          replay: makeViewEval('replay', 0.5),
        }, updateAssessment: null, harnessDiff: null, cost: null, skillId: 'test', versionNumber: 2,
      },
    ]
    const result = await evaluator.evaluateViews(makeInput({ previousPoints }))
    assert.ok(result.replay)
    assert.equal(result.replay!.details.hasForgetting, true)
  })

  it('should not detect forgetting when scores are stable', async () => {
    const evaluator = new EvolutionViewEvaluator({
      enableUpdateValidation: false,
      enableIdTransfer: false,
      enableOodTransfer: false,
      enableReplay: true,
      enableCost: false,
    })
    const previousPoints: EvaluationPoint[] = [
      {
        pointId: 'E_0', pointType: 'initial', epochIndex: 0, trainBatchIndex: 0,
        numTasksSeen: 0, createdAt: Date.now(), evaluations: {
          replay: makeViewEval('replay', 0.7),
        }, updateAssessment: null, harnessDiff: null, cost: null, skillId: 'test', versionNumber: 1,
      },
      {
        pointId: 'E_1', pointType: 'epoch', epochIndex: 1, trainBatchIndex: 1,
        numTasksSeen: 20, createdAt: Date.now(), evaluations: {
          replay: makeViewEval('replay', 0.8),
        }, updateAssessment: null, harnessDiff: null, cost: null, skillId: 'test', versionNumber: 2,
      },
    ]
    const result = await evaluator.evaluateViews(makeInput({ previousPoints }))
    assert.ok(result.replay)
    assert.equal(result.replay!.details.hasForgetting, false)
  })

  it('should evaluate id_transfer view when enabled', async () => {
    const evaluator = new EvolutionViewEvaluator({
      enableUpdateValidation: false,
      enableIdTransfer: true,
      enableOodTransfer: false,
      enableReplay: false,
      enableCost: false,
    })
    const result = await evaluator.evaluateViews(makeInput())
    assert.ok(result.id_transfer)
    assert.equal(result.id_transfer!.viewName, 'id_transfer')
  })

  it('should evaluate ood_transfer view when enabled', async () => {
    const evaluator = new EvolutionViewEvaluator({
      enableUpdateValidation: false,
      enableIdTransfer: false,
      enableOodTransfer: true,
      enableReplay: false,
      enableCost: false,
    })
    const result = await evaluator.evaluateViews(makeInput())
    assert.ok(result.ood_transfer)
    assert.equal(result.ood_transfer!.viewName, 'ood_transfer')
  })

  it('should use costTracker snapshot in cost view when provided', async () => {
    const { EvolutionCostTracker } = await import('../src/evolution/evaluation/cost-tracker.js')
    const costTracker = new EvolutionCostTracker()
    costTracker.recordTokenUsage(500, 200, 50)
    costTracker.recordToolCall()

    const evaluator = new EvolutionViewEvaluator({
      enableUpdateValidation: false,
      enableIdTransfer: false,
      enableOodTransfer: false,
      enableReplay: false,
      enableCost: true,
      costTracker,
    })
    const result = await evaluator.evaluateViews(makeInput())
    assert.ok(result.cost)
    const costDetails = result.cost!.details as { cost: Record<string, unknown> }
    assert.ok(costDetails.cost)
  })

  it('should return cost view without costTracker', async () => {
    const evaluator = new EvolutionViewEvaluator({
      enableUpdateValidation: false,
      enableIdTransfer: false,
      enableOodTransfer: false,
      enableReplay: false,
      enableCost: true,
    })
    const result = await evaluator.evaluateViews(makeInput())
    assert.ok(result.cost)
    assert.equal(result.cost!.details.costTrackerAvailable, false)
  })

  it('should run multiple enabled views in parallel', async () => {
    const evaluator = new EvolutionViewEvaluator({
      enableUpdateValidation: true,
      enableIdTransfer: false,
      enableOodTransfer: false,
      enableReplay: true,
      enableCost: true,
    })
    const result = await evaluator.evaluateViews(makeInput())
    assert.ok(result.update_validation)
    assert.ok(result.replay)
    assert.ok(result.cost)
  })

  it('should return empty result when no views enabled', async () => {
    const evaluator = new EvolutionViewEvaluator({
      enableUpdateValidation: false,
      enableIdTransfer: false,
      enableOodTransfer: false,
      enableReplay: false,
      enableCost: false,
    })
    const result = await evaluator.evaluateViews(makeInput())
    assert.equal(Object.keys(result).length, 0)
  })
})