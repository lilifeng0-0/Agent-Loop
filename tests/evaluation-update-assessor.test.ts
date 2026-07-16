/**
 * UpdateAssessor 单元测试
 *
 * 验证更新评估器的核心功能：
 * - 将改进标记为 beneficial
 * - 将下降标记为 harmful
 * - 将小幅变化标记为 neutral
 * - 首次评估（无对比基线）返回 neutral
 * - 无当前评估结果时返回 harmful
 * - 回退到 replay 视角评分
 * - 使用所有视角平均分数作为最终回退
 *
 * @module tests/evaluation-update-assessor
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { UpdateAssessor } from '../src/evolution/evaluation/update-assessor.js'
import type { ViewEvaluation } from '../src/types/evaluation-point.js'

/** 创建 ViewEvaluation 的辅助函数 */
function makeViewEval(
  viewName: string,
  score: number,
  overrides?: Partial<ViewEvaluation>,
): ViewEvaluation {
  return {
    viewName: viewName as ViewEvaluation['viewName'],
    score,
    successRate: score,
    numTasks: 10,
    numSuccesses: Math.round(score * 10),
    details: {},
    duration: 0,
    ...overrides,
  }
}

describe('UpdateAssessor', () => {
  it('should label improvement as beneficial', () => {
    const assessor = new UpdateAssessor({ minImprovement: 0.02 })
    const previous: Partial<Record<string, ViewEvaluation>> = {
      update_validation: makeViewEval('update_validation', 0.5),
    }
    const current: Partial<Record<string, ViewEvaluation>> = {
      update_validation: makeViewEval('update_validation', 0.6),
    }
    const result = assessor.assess(current, previous)
    assert.equal(result.label, 'beneficial')
    assert.ok(result.deltaScore >= 0.02)
  })

  it('should label decline as harmful', () => {
    const assessor = new UpdateAssessor({ harmTolerance: 0.02 })
    const previous: Partial<Record<string, ViewEvaluation>> = {
      update_validation: makeViewEval('update_validation', 0.6),
    }
    const current: Partial<Record<string, ViewEvaluation>> = {
      update_validation: makeViewEval('update_validation', 0.4),
    }
    const result = assessor.assess(current, previous)
    assert.equal(result.label, 'harmful')
    assert.ok(result.deltaScore <= -0.02)
  })

  it('should label small change as neutral', () => {
    const assessor = new UpdateAssessor({ minImprovement: 0.02, harmTolerance: 0.02 })
    const previous: Partial<Record<string, ViewEvaluation>> = {
      update_validation: makeViewEval('update_validation', 0.5),
    }
    const current: Partial<Record<string, ViewEvaluation>> = {
      update_validation: makeViewEval('update_validation', 0.51),
    }
    const result = assessor.assess(current, previous)
    assert.equal(result.label, 'neutral')
  })

  it('should return neutral for first assessment (no previous)', () => {
    const assessor = new UpdateAssessor()
    const current: Partial<Record<string, ViewEvaluation>> = {
      update_validation: makeViewEval('update_validation', 0.5),
    }
    const result = assessor.assess(current, null)
    assert.equal(result.label, 'neutral')
    assert.equal(result.deltaScore, 0)
  })

  it('should return harmful when no current evaluations', () => {
    const assessor = new UpdateAssessor()
    const previous: Partial<Record<string, ViewEvaluation>> = {
      update_validation: makeViewEval('update_validation', 0.5),
    }
    const result = assessor.assess(null, previous)
    assert.equal(result.label, 'harmful')
    assert.equal(result.deltaScore, -1)
  })

  it('should use replay score when update_validation is not available', () => {
    const assessor = new UpdateAssessor({ minImprovement: 0.02 })
    const previous: Partial<Record<string, ViewEvaluation>> = {
      replay: makeViewEval('replay', 0.4),
    }
    const current: Partial<Record<string, ViewEvaluation>> = {
      replay: makeViewEval('replay', 0.5),
    }
    const result = assessor.assess(current, previous)
    assert.equal(result.label, 'beneficial')
  })

  it('should fall back to average of all view scores', () => {
    const assessor = new UpdateAssessor({ minImprovement: 0.02 })
    const previous: Partial<Record<string, ViewEvaluation>> = {
      id_transfer: makeViewEval('id_transfer', 0.3),
      ood_transfer: makeViewEval('ood_transfer', 0.5),
    }
    const current: Partial<Record<string, ViewEvaluation>> = {
      id_transfer: makeViewEval('id_transfer', 0.5),
      ood_transfer: makeViewEval('ood_transfer', 0.7),
    }
    const result = assessor.assess(current, previous)
    // previous avg = (0.3 + 0.5) / 2 = 0.4
    // current avg = (0.5 + 0.7) / 2 = 0.6
    // delta = 0.2 >= 0.02 → beneficial
    assert.equal(result.label, 'beneficial')
    assert.ok(Math.abs(result.deltaScore - 0.2) < 0.001)
  })

  it('should include minImprovement and harmTolerance in result', () => {
    const assessor = new UpdateAssessor({ minImprovement: 0.05, harmTolerance: 0.03 })
    const result = assessor.assess(null, null)
    assert.equal(result.minImprovement, 0.05)
    assert.equal(result.harmTolerance, 0.03)
  })

  it('should include assessedAt timestamp in result', () => {
    const assessor = new UpdateAssessor()
    const before = Date.now()
    const result = assessor.assess(null, null)
    const after = Date.now()
    assert.ok(result.assessedAt >= before)
    assert.ok(result.assessedAt <= after)
  })

  it('should treat exactly minImprovement delta as beneficial', () => {
    // Use 0→0.1 to avoid floating-point precision issues (0.6-0.5 ≠ 0.1 in JS)
    const assessor = new UpdateAssessor({ minImprovement: 0.1 })
    const previous: Partial<Record<string, ViewEvaluation>> = {
      update_validation: makeViewEval('update_validation', 0),
    }
    const current: Partial<Record<string, ViewEvaluation>> = {
      update_validation: makeViewEval('update_validation', 0.1),
    }
    const result = assessor.assess(current, previous)
    assert.equal(result.label, 'beneficial')
  })

  it('should treat exactly -harmTolerance delta as harmful', () => {
    // Use 0.1→0 to avoid floating-point precision issues
    const assessor = new UpdateAssessor({ harmTolerance: 0.1 })
    const previous: Partial<Record<string, ViewEvaluation>> = {
      update_validation: makeViewEval('update_validation', 0.1),
    }
    const current: Partial<Record<string, ViewEvaluation>> = {
      update_validation: makeViewEval('update_validation', 0),
    }
    const result = assessor.assess(current, previous)
    assert.equal(result.label, 'harmful')
  })

  it('should handle zero scores in both current and previous', () => {
    const assessor = new UpdateAssessor({ minImprovement: 0.02 })
    const previous: Partial<Record<string, ViewEvaluation>> = {
      update_validation: makeViewEval('update_validation', 0),
    }
    const current: Partial<Record<string, ViewEvaluation>> = {
      update_validation: makeViewEval('update_validation', 0),
    }
    const result = assessor.assess(current, previous)
    assert.equal(result.label, 'neutral')
    assert.equal(result.deltaScore, 0)
  })
})