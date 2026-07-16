/**
 * EvaluationPointManager 单元测试
 *
 * 验证评估点生命周期管理器的核心功能：
 * - 创建初始/epoch/最终评估点
 * - 按条件查询评估点
 * - 更新评估点的评测结果
 * - 清除评估点
 * - Harness diff 管理
 *
 * @module tests/evaluation-point-manager
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EvaluationPointManager } from '../src/evolution/evaluation/point-manager.js'
import type { ViewEvaluation } from '../src/types/evaluation-point.js'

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
    duration: 100,
  }
}

describe('EvaluationPointManager', () => {
  it('should create initial point E_0', () => {
    const manager = new EvaluationPointManager()
    const point = manager.createInitialPoint('test-skill', 1)
    assert.equal(point.pointId, 'E_0')
    assert.equal(point.pointType, 'initial')
    assert.equal(point.skillId, 'test-skill')
    assert.equal(point.versionNumber, 1)
    assert.equal(point.epochIndex, 0)
    assert.equal(point.trainBatchIndex, 0)
    assert.equal(point.numTasksSeen, 0)
    assert.equal(point.updateAssessment, null)
    assert.equal(point.harnessDiff, null)
    assert.equal(point.cost, null)
  })

  it('should create epoch points', () => {
    const manager = new EvaluationPointManager()
    manager.createInitialPoint('test-skill', 1)
    const epoch1 = manager.createEpochPoint('test-skill', 1, 1, 20, 2)
    assert.equal(epoch1.pointType, 'epoch')
    assert.equal(epoch1.epochIndex, 1)
    assert.equal(epoch1.numTasksSeen, 20)
    assert.equal(epoch1.versionNumber, 2)
    assert.ok(epoch1.pointId.startsWith('E_'))
    assert.notEqual(epoch1.pointId, 'E_0')
  })

  it('should create final point E_T', () => {
    const manager = new EvaluationPointManager()
    manager.createInitialPoint('test-skill', 1)
    const final = manager.createFinalPoint('test-skill', 10, 100, 200, 5)
    assert.equal(final.pointId, 'E_T')
    assert.equal(final.pointType, 'final')
    assert.equal(final.epochIndex, 10)
    assert.equal(final.trainBatchIndex, 100)
    assert.equal(final.numTasksSeen, 200)
    assert.equal(final.versionNumber, 5)
  })

  it('should get points by skillId', () => {
    const manager = new EvaluationPointManager()
    manager.createInitialPoint('skill-a', 1)
    manager.createEpochPoint('skill-a', 1, 1, 20, 2)
    manager.createInitialPoint('skill-b', 1)

    const pointsA = manager.getPoints('skill-a')
    const pointsB = manager.getPoints('skill-b')
    assert.equal(pointsA.length, 2)
    assert.equal(pointsB.length, 1)
  })

  it('should get latest point', () => {
    const manager = new EvaluationPointManager()
    manager.createInitialPoint('test-skill', 1)
    manager.createEpochPoint('test-skill', 1, 1, 20, 2)
    const latest = manager.getLatestPoint('test-skill')
    assert.ok(latest)
    assert.equal(latest.pointType, 'epoch')
  })

  it('should get latest point as initial when only one point exists', () => {
    const manager = new EvaluationPointManager()
    manager.createInitialPoint('test-skill', 1)
    const latest = manager.getLatestPoint('test-skill')
    assert.ok(latest)
    assert.equal(latest.pointType, 'initial')
  })

  it('should get points by type', () => {
    const manager = new EvaluationPointManager()
    manager.createInitialPoint('test-skill', 1)
    manager.createEpochPoint('test-skill', 1, 1, 20, 2)
    manager.createEpochPoint('test-skill', 2, 2, 40, 3)

    const epochPoints = manager.getPointsByType('test-skill', 'epoch')
    assert.equal(epochPoints.length, 2)

    const initialPoints = manager.getPointsByType('test-skill', 'initial')
    assert.equal(initialPoints.length, 1)
  })

  it('should get points by type for final', () => {
    const manager = new EvaluationPointManager()
    manager.createInitialPoint('test-skill', 1)
    manager.createFinalPoint('test-skill', 5, 50, 100, 3)

    const finalPoints = manager.getPointsByType('test-skill', 'final')
    assert.equal(finalPoints.length, 1)
    assert.equal(finalPoints[0]!.pointId, 'E_T')
  })

  it('should get point by epoch', () => {
    const manager = new EvaluationPointManager()
    manager.createInitialPoint('test-skill', 1)
    manager.createEpochPoint('test-skill', 1, 1, 20, 2)

    const point = manager.getPointByEpoch('test-skill', 1)
    assert.ok(point)
    assert.equal(point.epochIndex, 1)
  })

  it('should get initial point by epoch 0', () => {
    const manager = new EvaluationPointManager()
    manager.createInitialPoint('test-skill', 1)

    const point = manager.getPointByEpoch('test-skill', 0)
    assert.ok(point)
    assert.equal(point.epochIndex, 0)
    assert.equal(point.pointType, 'initial')
  })

  it('should return null for non-existent epoch', () => {
    const manager = new EvaluationPointManager()
    manager.createInitialPoint('test-skill', 1)

    const point = manager.getPointByEpoch('test-skill', 99)
    assert.equal(point, null)
  })

  it('should update point evaluations', () => {
    const manager = new EvaluationPointManager()
    const initial = manager.createInitialPoint('test-skill', 1)

    manager.updatePoint('test-skill', initial.pointId, {
      update_validation: makeViewEval('update_validation', 0.7),
    })

    const updated = manager.getPoints('test-skill')[0]
    assert.ok(updated?.evaluations.update_validation)
    assert.equal(updated.evaluations.update_validation.score, 0.7)
  })

  it('should update point with updateAssessment', () => {
    const manager = new EvaluationPointManager()
    const initial = manager.createInitialPoint('test-skill', 1)

    const assessment = {
      label: 'beneficial' as const,
      deltaScore: 0.1,
      minImprovement: 0.02,
      harmTolerance: 0.02,
      assessedAt: Date.now(),
    }

    manager.updatePoint('test-skill', initial.pointId, {}, assessment)

    const updated = manager.getPoints('test-skill')[0]
    assert.ok(updated?.updateAssessment)
    assert.equal(updated.updateAssessment!.label, 'beneficial')
  })

  it('should update point with cost', () => {
    const manager = new EvaluationPointManager()
    const initial = manager.createInitialPoint('test-skill', 1)

    const cost = {
      tokens: { input: 100, output: 50, cache: 0, total: 150 },
      toolCalls: 5,
      wallTimeMs: 1000,
      updateCost: { tokens: 50, wallTimeMs: 500 },
      replayCost: { tokens: 30, wallTimeMs: 300 },
      recordedAt: Date.now(),
    }

    manager.updatePoint('test-skill', initial.pointId, {}, null, cost)

    const updated = manager.getPoints('test-skill')[0]
    assert.ok(updated?.cost)
    assert.equal(updated.cost!.tokens.input, 100)
  })

  it('should return null when updating non-existent point', () => {
    const manager = new EvaluationPointManager()
    const result = manager.updatePoint('non-existent', 'E_0', {})
    assert.equal(result, null)
  })

  it('should merge evaluations on update', () => {
    const manager = new EvaluationPointManager()
    const initial = manager.createInitialPoint('test-skill', 1)

    manager.updatePoint('test-skill', initial.pointId, {
      update_validation: makeViewEval('update_validation', 0.5),
    })
    manager.updatePoint('test-skill', initial.pointId, {
      replay: makeViewEval('replay', 0.8),
    })

    const updated = manager.getPoints('test-skill')[0]
    assert.ok(updated?.evaluations.update_validation)
    assert.ok(updated?.evaluations.replay)
    assert.equal(updated.evaluations.update_validation!.score, 0.5)
    assert.equal(updated.evaluations.replay!.score, 0.8)
  })

  it('should clear points', () => {
    const manager = new EvaluationPointManager()
    manager.createInitialPoint('test-skill', 1)
    manager.createEpochPoint('test-skill', 1, 1, 20, 2)
    assert.equal(manager.getPoints('test-skill').length, 2)

    manager.clearPoints('test-skill')
    assert.equal(manager.getPoints('test-skill').length, 0)
  })

  it('should not affect other skills when clearing', () => {
    const manager = new EvaluationPointManager()
    manager.createInitialPoint('skill-a', 1)
    manager.createInitialPoint('skill-b', 1)

    manager.clearPoints('skill-a')
    assert.equal(manager.getPoints('skill-a').length, 0)
    assert.equal(manager.getPoints('skill-b').length, 1)
  })

  it('should return null for non-existent skill', () => {
    const manager = new EvaluationPointManager()
    assert.equal(manager.getLatestPoint('non-existent'), null)
  })

  it('should return empty array for non-existent skill getPoints', () => {
    const manager = new EvaluationPointManager()
    assert.deepEqual(manager.getPoints('non-existent'), [])
  })

  it('should count total points', () => {
    const manager = new EvaluationPointManager()
    manager.createInitialPoint('skill-a', 1)
    manager.createInitialPoint('skill-b', 1)
    assert.equal(manager.getTotalPointCount(), 2)
  })

  it('should count total points across multiple skills', () => {
    const manager = new EvaluationPointManager()
    manager.createInitialPoint('skill-a', 1)
    manager.createEpochPoint('skill-a', 1, 1, 20, 2)
    manager.createInitialPoint('skill-b', 1)
    assert.equal(manager.getTotalPointCount(), 3)
  })

  it('should set harness diff', () => {
    const manager = new EvaluationPointManager()
    const initial = manager.createInitialPoint('test-skill', 1)

    const diff = {
      skillId: 'test-skill',
      fromVersion: 1,
      toVersion: 2,
      changes: [
        { path: '/system-prompt', operation: 'replace' as const, description: 'Updated system prompt' },
      ],
      editMagnitude: 0.3,
    }

    manager.setHarnessDiff('test-skill', initial.pointId, diff)

    const updated = manager.getPoints('test-skill')[0]
    assert.ok(updated?.harnessDiff)
    assert.equal(updated.harnessDiff!.fromVersion, 1)
    assert.equal(updated.harnessDiff!.toVersion, 2)
    assert.equal(updated.harnessDiff!.changes.length, 1)
  })

  it('should create harness diff from patch', () => {
    const manager = new EvaluationPointManager()
    const patch = {
      skillId: 'test-skill',
      baseVersion: 1,
      changes: [
        { path: '/system-prompt', operation: 'replace' as const, description: 'Updated system prompt' },
      ],
      editMagnitude: 0.3,
    } as any

    const diff = manager.createHarnessDiffFromPatch(patch, 1)
    assert.equal(diff.skillId, 'test-skill')
    assert.equal(diff.fromVersion, 1)
    assert.equal(diff.toVersion, 2)
    assert.equal(diff.changes.length, 1)
    assert.equal(diff.editMagnitude, 0.3)
  })

  it('should return points sorted by createdAt', () => {
    const manager = new EvaluationPointManager()
    const p1 = manager.createInitialPoint('test-skill', 1)
    const p2 = manager.createEpochPoint('test-skill', 1, 1, 20, 2)
    const p3 = manager.createEpochPoint('test-skill', 2, 2, 40, 3)

    const points = manager.getPoints('test-skill')
    assert.equal(points.length, 3)
    assert.equal(points[0]!.pointId, p1.pointId)
    assert.equal(points[1]!.pointId, p2.pointId)
    assert.equal(points[2]!.pointId, p3.pointId)
  })

  it('should increment point counter for epoch points', () => {
    const manager = new EvaluationPointManager()
    manager.createInitialPoint('test-skill', 1)
    const e1 = manager.createEpochPoint('test-skill', 1, 1, 20, 2)
    const e2 = manager.createEpochPoint('test-skill', 2, 2, 40, 3)

    assert.equal(e1.pointId, 'E_1')
    assert.equal(e2.pointId, 'E_2')
  })
})