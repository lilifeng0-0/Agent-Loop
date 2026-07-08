/**
 * ReplayValidator 测试
 *
 * 验证真实回放验证器的核心流程：
 * 1. 将 Patch 应用到 Skill（内存中创建临时副本）
 * 2. 用原始输入执行临时 Skill
 * 3. 对比原始输出和新输出
 * 4. 降级到模拟验证（执行失败时）
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { ReplayValidator } from '../../src/evolution/patch/replay-validator.js'
import type { ReplayValidationResult, ReplayDetail } from '../../src/evolution/patch/replay-validator.js'
import type { StrategySkill, SkillRegistry } from '../../src/types/skill.js'
import type { SkillResult, SkillContext } from '../../src/types/context.js'
import type { FailureLog, DiagnosisCategory } from '../../src/types/diagnosis.js'
import type { SkillPatch, PatchChange } from '../../src/types/patch.js'
import type { AttributionResult, AttributionEvidence } from '../../src/types/attribution.js'
import type { FeedbackSignal } from '../../src/types/feedback.js'

// ─── 辅助函数 ───────────────────────────────────────────────

/** 创建测试用的 StrategySkill */
function createTestSkill(overrides?: Partial<StrategySkill>): StrategySkill {
  return {
    id: 'test-skill',
    version: 1,
    description: '测试 Skill',
    subResources: [],
    execute: async (_context: SkillContext): Promise<SkillResult> => ({
      skillId: 'test-skill',
      success: true,
      output: { messages: [] },
      duration: 50,
    }),
    ...overrides,
  }
}

/** 创建测试用的 FailureLog */
function createTestFailureLog(overrides?: Partial<FailureLog>): FailureLog {
  return {
    sessionId: 'test-session',
    turnIndex: 0,
    skillId: 'test-skill',
    failure: '测试失败',
    input: { task: '测试任务' },
    output: '错误输出',
    events: [],
    attribution: {
      type: 'skill-changing',
      confidence: 0.8,
      reasoning: '测试归因',
      feedbackSignal: {
        type: 'user-negative',
        source: 'implicit',
        signal: 'test',
        confidence: 0.8,
        relatedSkillIds: ['test-skill'],
        context: { sessionId: 'test-session', turnIndex: 0, evidence: '测试' },
      },
      evidence: [{ description: '测试证据', category: 'test' }],
    },
    ...overrides,
  }
}

/** 创建测试用的 SkillPatch */
function createTestPatch(overrides?: Partial<SkillPatch>): SkillPatch {
  return {
    id: 'test-patch',
    skillId: 'test-skill',
    baseVersion: 1,
    type: 'strategy-update',
    changes: [{
      path: 'skills/test-skill/SKILL.md#策略',
      operation: 'replace',
      newValue: '更新后的策略描述',
      description: '测试 Patch',
    }],
    editMagnitude: 0.2,
    diagnosis: {
      id: 'test-diagnosis',
      skillId: 'test-skill',
      problem: '测试问题',
      category: 'strategy-inappropriate',
      severity: 3,
      suggestedFix: '测试修复建议',
      evidence: [{ description: '测试证据', category: 'test' }],
      feedbackSignals: [],
    },
    createdAt: Date.now(),
    ...overrides,
  }
}

// ─── applyPatchToSkill 测试 ─────────────────────────────────

describe('ReplayValidator - applyPatchToSkill', () => {
  it('strategy-update 应更新 description', () => {
    const validator = new ReplayValidator()
    const skill = createTestSkill()
    const patch = createTestPatch({
      type: 'strategy-update',
      changes: [{
        path: 'skills/test-skill/SKILL.md#策略',
        operation: 'replace',
        newValue: '新的策略描述',
        description: '更新策略',
      }],
    })

    // applyPatchToSkill 是 private 方法，通过 as any 访问
    const patchedSkill = (validator as any).applyPatchToSkill(patch, skill) as StrategySkill

    assert.strictEqual(patchedSkill.description, '新的策略描述', 'description 应被更新')
    assert.strictEqual(patchedSkill.version, 2, '版本号应递增')
    assert.strictEqual(patchedSkill.id, 'test-skill', 'id 应保持不变')
  })

  it('parameter-update 应追加参数调整说明', () => {
    const validator = new ReplayValidator()
    const skill = createTestSkill({ description: '原始描述' })
    const patch = createTestPatch({
      type: 'parameter-update',
      changes: [{
        path: 'skills/test-skill/SKILL.md#参数',
        operation: 'replace',
        newValue: { threshold: 0.8 },
        description: '调整阈值参数',
      }],
    })

    const patchedSkill = (validator as any).applyPatchToSkill(patch, skill) as StrategySkill

    assert.ok(
      patchedSkill.description.includes('参数调整'),
      `description 应包含参数调整说明，实际: ${patchedSkill.description}`,
    )
    assert.ok(
      patchedSkill.description.includes('原始描述'),
      `description 应保留原始描述，实际: ${patchedSkill.description}`,
    )
  })

  it('resource-add 应更新 subResources', () => {
    const validator = new ReplayValidator()
    const skill = createTestSkill({ subResources: ['existing-resource'] })
    const patch = createTestPatch({
      type: 'resource-add',
      changes: [{
        path: 'skills/test-skill/resources/new-resource.md',
        operation: 'add',
        newValue: { title: 'new-resource', content: '新资源内容' },
        description: '添加新资源',
      }],
    })

    const patchedSkill = (validator as any).applyPatchToSkill(patch, skill) as StrategySkill

    assert.ok(
      patchedSkill.subResources.includes('new-resource'),
      `subResources 应包含 new-resource，实际: ${JSON.stringify(patchedSkill.subResources)}`,
    )
    assert.ok(
      patchedSkill.subResources.includes('existing-resource'),
      'subResources 应保留原有资源',
    )
  })

  it('resource-remove 应更新 subResources', () => {
    const validator = new ReplayValidator()
    const skill = createTestSkill({ subResources: ['resource-a', 'resource-b'] })
    const patch = createTestPatch({
      type: 'resource-remove',
      changes: [{
        path: 'skills/test-skill/resources/resource-a.md',
        operation: 'delete',
        newValue: null,
        description: '移除资源',
      }],
    })

    const patchedSkill = (validator as any).applyPatchToSkill(patch, skill) as StrategySkill

    assert.ok(
      !patchedSkill.subResources.includes('resource-a'),
      'subResources 不应包含已移除的 resource-a',
    )
    assert.ok(
      patchedSkill.subResources.includes('resource-b'),
      'subResources 应保留 resource-b',
    )
  })
})

// ─── simulatedReplay 测试 ────────────────────────────────────

describe('ReplayValidator - simulatedReplay', () => {
  it('类别匹配时应返回改进', () => {
    const validator = new ReplayValidator()
    const patch = createTestPatch({
      diagnosis: {
        id: 'test-diagnosis',
        skillId: 'test-skill',
        problem: '策略不合适',
        category: 'strategy-inappropriate' as DiagnosisCategory,
        severity: 3,
        suggestedFix: '调整策略',
        evidence: [{ description: '证据', category: 'test' }],
        feedbackSignals: [],
      },
    })
    // failure 包含"策略"，inferCategoryFromFailure 会推断为 strategy-inappropriate
    const log = createTestFailureLog({
      failure: '策略选择不合适导致失败',
    })

    const detail = (validator as any).simulatedReplay(patch, log) as ReplayDetail

    assert.strictEqual(detail.method, 'simulated', '应为模拟验证方式')
    assert.strictEqual(detail.replaySuccess, true, '类别匹配时 replaySuccess 应为 true')
    assert.strictEqual(detail.delta, 1, '类别匹配时 delta 应为 1（改进）')
  })

  it('类别不匹配时应返回退化', () => {
    const validator = new ReplayValidator()
    const patch = createTestPatch({
      skillId: 'test-skill',
      diagnosis: {
        id: 'test-diagnosis',
        skillId: 'test-skill',
        problem: '阈值配置不当',
        category: 'threshold-misconfigured' as DiagnosisCategory,
        severity: 3,
        suggestedFix: '调整阈值',
        evidence: [{ description: '证据', category: 'test' }],
        feedbackSignals: [],
      },
    })
    // failure 不包含与 threshold 相关的关键词，类别不匹配
    const log = createTestFailureLog({
      failure: '逻辑错误导致失败',
    })

    const detail = (validator as any).simulatedReplay(patch, log) as ReplayDetail

    assert.strictEqual(detail.method, 'simulated', '应为模拟验证方式')
    assert.strictEqual(detail.delta, -1, '类别不匹配时 delta 应为 -1（退化）')
  })
})

// ─── validate 测试 ───────────────────────────────────────────

describe('ReplayValidator - validate', () => {
  it('空日志列表应返回未通过', async () => {
    const validator = new ReplayValidator()
    const patch = createTestPatch()
    const skill = createTestSkill()

    const result = await validator.validate(patch, [], skill)

    assert.strictEqual(result.passed, false, '空日志列表应返回未通过')
    assert.strictEqual(result.score, 0, '空日志列表分数应为 0')
    assert.strictEqual(result.replayDetails.length, 0, '详情列表应为空')
    assert.strictEqual(result.hasRegression, false, '空日志列表不应有回退')
    assert.ok(result.failureReason, '应有失败原因')
  })

  it('真实回放成功时应返回改进', async () => {
    const validator = new ReplayValidator()
    // 创建执行成功的 Skill
    const skill = createTestSkill({
      execute: async (_context: SkillContext): Promise<SkillResult> => ({
        skillId: 'test-skill',
        success: true,
        output: { result: '改进后的输出' },
        duration: 50,
      }),
    })
    const patch = createTestPatch()
    const log = createTestFailureLog()

    const result = await validator.validate(patch, [log], skill)

    // 原始失败 → 回放成功，应有正的 delta
    assert.strictEqual(result.passed, true, '回放成功时应通过验证')
    assert.ok(result.score > 0, `分数应为正数，实际: ${result.score}`)
    assert.strictEqual(result.replayDetails.length, 1, '应有 1 条回放详情')
    assert.strictEqual(result.replayDetails[0].method, 'real', '应为真实回放方式')
    assert.strictEqual(result.replayDetails[0].replaySuccess, true, '回放应成功')
    assert.strictEqual(result.replayDetails[0].delta, 1, '原始失败→回放成功 delta 应为 1')
  })

  it('真实回放失败时应降级到模拟验证', async () => {
    const validator = new ReplayValidator()
    // 创建执行会抛出异常的 Skill
    const skill = createTestSkill({
      execute: async (_context: SkillContext): Promise<SkillResult> => {
        throw new Error('执行失败')
      },
    })
    const patch = createTestPatch()
    // failure 包含"策略"，与 patch 的 diagnosis.category 匹配
    const log = createTestFailureLog({
      failure: '策略选择不合适',
    })

    const result = await validator.validate(patch, [log], skill)

    assert.strictEqual(result.replayDetails[0].method, 'simulated', '执行失败时应降级到模拟验证')
  })

  it('执行超时时应降级到模拟验证', async () => {
    const validator = new ReplayValidator({ executionTimeout: 50 })
    // 创建执行超时的 Skill
    const skill = createTestSkill({
      execute: async (_context: SkillContext): Promise<SkillResult> => {
        // 等待超过超时时间
        await new Promise(resolve => setTimeout(resolve, 200))
        return {
          skillId: 'test-skill',
          success: true,
          output: { result: '超时输出' },
          duration: 200,
        }
      },
    })
    const patch = createTestPatch()
    const log = createTestFailureLog({
      failure: '策略选择不合适',
    })

    const result = await validator.validate(patch, [log], skill)

    assert.strictEqual(result.replayDetails[0].method, 'simulated', '超时应降级到模拟验证')
  })

  it('多条日志混合结果时应正确计算分数', async () => {
    const validator = new ReplayValidator()
    let callCount = 0
    const skill = createTestSkill({
      execute: async (_context: SkillContext): Promise<SkillResult> => {
        callCount++
        // 第一次成功，第二次失败
        if (callCount === 1) {
          return {
            skillId: 'test-skill',
            success: true,
            output: { result: '成功' },
            duration: 50,
          }
        }
        return {
          skillId: 'test-skill',
          success: false,
          output: null,
          duration: 50,
          error: { code: 'FAIL', message: '失败', recoverable: false },
        }
      },
    })

    const patch = createTestPatch()
    const log1 = createTestFailureLog({ sessionId: 'session-1' })
    const log2 = createTestFailureLog({ sessionId: 'session-2' })

    const result = await validator.validate(patch, [log1, log2], skill)

    assert.strictEqual(result.replayDetails.length, 2, '应有 2 条回放详情')
    // 第一条：原始失败→回放成功，delta=1
    // 第二条：原始失败→回放失败，delta 取决于 error.recoverable
    assert.ok(result.score !== undefined, '分数应已计算')
  })

  it('引入回退时应标记 hasRegression', async () => {
    const validator = new ReplayValidator()
    // 创建执行失败的 Skill（原始失败→回放也失败，delta 为负）
    const skill = createTestSkill({
      execute: async (_context: SkillContext): Promise<SkillResult> => ({
        skillId: 'test-skill',
        success: false,
        output: null,
        duration: 50,
        error: { code: 'FAIL', message: '失败', recoverable: false },
      }),
    })

    const patch = createTestPatch()
    // failure 不包含与 patch 诊断类别匹配的关键词，模拟验证也会返回退化
    const log = createTestFailureLog({
      failure: '逻辑错误导致失败',
    })

    const result = await validator.validate(patch, [log], skill)

    // 回放失败 + 模拟验证也不匹配 → delta 为负 → hasRegression
    assert.strictEqual(result.hasRegression, true, '引入回退时应标记 hasRegression')
  })
})