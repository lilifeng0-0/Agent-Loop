/**
 * EvolutionDiagnostics 单元测试
 *
 * 验证快照级诊断器的核心功能：
 * - 中间崩溃检测（replay score 突然大幅下降）
 * - 工具路径完整性检查
 * - 过度约束检测
 * - 崩溃严重程度计算
 * - 边界条件处理
 *
 * @module tests/evaluation-diagnostics
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EvolutionDiagnostics } from '../src/evolution/evaluation/diagnostics.js'
import type { EvaluationPoint, ViewEvaluation } from '../src/types/evaluation-point.js'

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

/** 创建 EvaluationPoint 的辅助函数 */
function makePoint(
  overrides: Partial<EvaluationPoint> & Pick<EvaluationPoint, 'pointId' | 'pointType' | 'epochIndex'>,
): EvaluationPoint {
  return {
    trainBatchIndex: overrides.epochIndex ?? 0,
    numTasksSeen: overrides.epochIndex * 20 ?? 0,
    createdAt: Date.now(),
    evaluations: {},
    updateAssessment: null,
    harnessDiff: null,
    cost: null,
    skillId: 'test',
    versionNumber: 1,
    ...overrides,
  }
}

describe('EvolutionDiagnostics', () => {
  // ─── 崩溃检测 ─────────────────────────────────────────────

  it('should detect no collapse with insufficient points', () => {
    const diagnostics = new EvolutionDiagnostics()
    const report = diagnostics.detectCollapse([])
    assert.equal(report.collapsed, false)
    assert.equal(report.collapseEpochIndex, null)
    assert.equal(report.severity, 0)
  })

  it('should detect no collapse with single point', () => {
    const diagnostics = new EvolutionDiagnostics()
    const points: EvaluationPoint[] = [
      makePoint({
        pointId: 'E_0', pointType: 'initial', epochIndex: 0,
        evaluations: { replay: makeViewEval('replay', 0.5) },
      }),
    ]
    const report = diagnostics.detectCollapse(points)
    assert.equal(report.collapsed, false)
  })

  it('should detect no collapse with stable scores', () => {
    const diagnostics = new EvolutionDiagnostics()
    const points: EvaluationPoint[] = [
      makePoint({
        pointId: 'E_0', pointType: 'initial', epochIndex: 0,
        evaluations: { replay: makeViewEval('replay', 0.5) },
      }),
      makePoint({
        pointId: 'E_1', pointType: 'epoch', epochIndex: 1,
        evaluations: { replay: makeViewEval('replay', 0.55) },
      }),
    ]
    const report = diagnostics.detectCollapse(points)
    assert.equal(report.collapsed, false)
  })

  it('should detect collapse when score drops sharply', () => {
    const diagnostics = new EvolutionDiagnostics({ collapseThreshold: 0.3 })
    const points: EvaluationPoint[] = [
      makePoint({
        pointId: 'E_0', pointType: 'initial', epochIndex: 0,
        evaluations: { replay: makeViewEval('replay', 0.8) },
      }),
      makePoint({
        pointId: 'E_1', pointType: 'epoch', epochIndex: 1,
        evaluations: { replay: makeViewEval('replay', 0.2) },
      }),
    ]
    const report = diagnostics.detectCollapse(points)
    assert.equal(report.collapsed, true)
    assert.equal(report.collapseEpochIndex, 1)
    assert.ok(report.severity >= 3)
    assert.equal(report.collapseType, 'score_drop')
  })

  it('should detect collapse and report recovery score', () => {
    const diagnostics = new EvolutionDiagnostics({ collapseThreshold: 0.3 })
    const points: EvaluationPoint[] = [
      makePoint({
        pointId: 'E_0', pointType: 'initial', epochIndex: 0,
        evaluations: { replay: makeViewEval('replay', 0.8) },
      }),
      makePoint({
        pointId: 'E_1', pointType: 'epoch', epochIndex: 1,
        evaluations: { replay: makeViewEval('replay', 0.2) },
      }),
      makePoint({
        pointId: 'E_2', pointType: 'epoch', epochIndex: 2,
        evaluations: { replay: makeViewEval('replay', 0.7) },
      }),
    ]
    const report = diagnostics.detectCollapse(points)
    assert.equal(report.collapsed, true)
    assert.ok(report.recoveryScore !== null)
    assert.ok(report.recoveryScore! >= 0.7)
  })

  it('should detect collapse using update_validation as fallback', () => {
    const diagnostics = new EvolutionDiagnostics({ collapseThreshold: 0.3 })
    const points: EvaluationPoint[] = [
      makePoint({
        pointId: 'E_0', pointType: 'initial', epochIndex: 0,
        evaluations: { update_validation: makeViewEval('update_validation', 0.8) },
      }),
      makePoint({
        pointId: 'E_1', pointType: 'epoch', epochIndex: 1,
        evaluations: { update_validation: makeViewEval('update_validation', 0.2) },
      }),
    ]
    const report = diagnostics.detectCollapse(points)
    assert.equal(report.collapsed, true)
  })

  it('should not detect collapse with small score changes', () => {
    const diagnostics = new EvolutionDiagnostics({ collapseThreshold: 0.3 })
    const points: EvaluationPoint[] = [
      makePoint({
        pointId: 'E_0', pointType: 'initial', epochIndex: 0,
        evaluations: { replay: makeViewEval('replay', 0.6) },
      }),
      makePoint({
        pointId: 'E_1', pointType: 'epoch', epochIndex: 1,
        evaluations: { replay: makeViewEval('replay', 0.5) },
      }),
    ]
    const report = diagnostics.detectCollapse(points)
    assert.equal(report.collapsed, false)
  })

  it('should report severity 5 for very large drops', () => {
    const diagnostics = new EvolutionDiagnostics({ collapseThreshold: 0.3 })
    const points: EvaluationPoint[] = [
      makePoint({
        pointId: 'E_0', pointType: 'initial', epochIndex: 0,
        evaluations: { replay: makeViewEval('replay', 0.9) },
      }),
      makePoint({
        pointId: 'E_1', pointType: 'epoch', epochIndex: 1,
        evaluations: { replay: makeViewEval('replay', 0.1) },
      }),
    ]
    const report = diagnostics.detectCollapse(points)
    assert.equal(report.collapsed, true)
    assert.ok(report.severity >= 4)
  })

  // ─── 过度约束检测 ─────────────────────────────────────────

  it('should detect over-constraint', () => {
    const diagnostics = new EvolutionDiagnostics()
    const points: EvaluationPoint[] = Array.from({ length: 5 }, (_, i) =>
      makePoint({
        pointId: `E_${i}`, pointType: 'epoch', epochIndex: i,
        evaluations: {
          update_validation: makeViewEval('update_validation', 0),
        },
        updateAssessment: {
          label: 'harmful',
          deltaScore: -0.1,
          minImprovement: 0.02,
          harmTolerance: 0.02,
          assessedAt: Date.now(),
        },
      }),
    )
    const report = diagnostics.detectOverConstraint(points)
    assert.equal(report.detected, true)
    assert.ok(report.indicators.length > 0)
  })

  it('should not detect over-constraint with healthy scores', () => {
    const diagnostics = new EvolutionDiagnostics()
    const points: EvaluationPoint[] = Array.from({ length: 5 }, (_, i) =>
      makePoint({
        pointId: `E_${i}`, pointType: 'epoch', epochIndex: i,
        evaluations: {
          update_validation: makeViewEval('update_validation', 0.7),
        },
        updateAssessment: {
          label: 'beneficial',
          deltaScore: 0.1,
          minImprovement: 0.02,
          harmTolerance: 0.02,
          assessedAt: Date.now(),
        },
      }),
    )
    const report = diagnostics.detectOverConstraint(points)
    assert.equal(report.detected, false)
  })

  it('should not detect over-constraint with insufficient points', () => {
    const diagnostics = new EvolutionDiagnostics()
    const report = diagnostics.detectOverConstraint([])
    assert.equal(report.detected, false)
  })

  // ─── 工具路径完整性检查 ───────────────────────────────────

  it('should check tool path integrity', () => {
    const diagnostics = new EvolutionDiagnostics()
    const skill = {
      id: 'test',
      version: 1,
      description: 'A test skill',
      subResources: ['resource1', 'resource2'],
      execute: async () => ({ success: true, output: null }),
    } as any
    const report = diagnostics.checkToolPathIntegrity(skill)
    assert.equal(report.passed, true)
    assert.ok(report.checkedPaths >= 1)
    assert.equal(report.failedPaths.length, 0)
  })

  it('should detect empty description as integrity failure', () => {
    const diagnostics = new EvolutionDiagnostics()
    const skill = {
      id: 'test',
      version: 1,
      description: '',
      subResources: [],
      execute: async () => ({ success: true, output: null }),
    } as any
    const report = diagnostics.checkToolPathIntegrity(skill)
    assert.equal(report.passed, false)
    assert.ok(report.failedPaths.length > 0)
    assert.ok(report.failedPaths.some(p => p.path === 'description'))
  })

  it('should detect whitespace-only description as integrity failure', () => {
    const diagnostics = new EvolutionDiagnostics()
    const skill = {
      id: 'test',
      version: 1,
      description: '   ',
      subResources: [],
      execute: async () => ({ success: true, output: null }),
    } as any
    const report = diagnostics.checkToolPathIntegrity(skill)
    assert.equal(report.passed, false)
  })

  it('should detect empty subResources entries as integrity failure', () => {
    const diagnostics = new EvolutionDiagnostics()
    const skill = {
      id: 'test',
      version: 1,
      description: 'A test skill',
      subResources: ['valid', '', 'also-valid'],
      execute: async () => ({ success: true, output: null }),
    } as any
    const report = diagnostics.checkToolPathIntegrity(skill)
    assert.equal(report.passed, false)
    assert.ok(report.failedPaths.some(p => p.path.startsWith('subResources.')))
  })

  it('should handle skill without subResources', () => {
    const diagnostics = new EvolutionDiagnostics()
    const skill = {
      id: 'test',
      version: 1,
      description: 'A test skill',
      execute: async () => ({ success: true, output: null }),
    } as any
    const report = diagnostics.checkToolPathIntegrity(skill)
    assert.equal(report.passed, true)
  })

  // ─── 崩溃报告描述 ─────────────────────────────────────────

  it('should include description in collapse report', () => {
    const diagnostics = new EvolutionDiagnostics({ collapseThreshold: 0.3 })
    const points: EvaluationPoint[] = [
      makePoint({
        pointId: 'E_0', pointType: 'initial', epochIndex: 0,
        evaluations: { replay: makeViewEval('replay', 0.8) },
      }),
      makePoint({
        pointId: 'E_1', pointType: 'epoch', epochIndex: 1,
        evaluations: { replay: makeViewEval('replay', 0.2) },
      }),
    ]
    const report = diagnostics.detectCollapse(points)
    assert.ok(report.description.length > 0)
  })

  it('should include pre-collapse and collapse scores in report', () => {
    const diagnostics = new EvolutionDiagnostics({ collapseThreshold: 0.3 })
    const points: EvaluationPoint[] = [
      makePoint({
        pointId: 'E_0', pointType: 'initial', epochIndex: 0,
        evaluations: { replay: makeViewEval('replay', 0.8) },
      }),
      makePoint({
        pointId: 'E_1', pointType: 'epoch', epochIndex: 1,
        evaluations: { replay: makeViewEval('replay', 0.2) },
      }),
    ]
    const report = diagnostics.detectCollapse(points)
    assert.equal(report.preCollapseScore, 0.8)
    assert.equal(report.collapseScore, 0.2)
  })
})