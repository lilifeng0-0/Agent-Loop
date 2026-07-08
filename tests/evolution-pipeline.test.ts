/**
 * 进化管线集成测试
 *
 * 测试完整的离线进化流程：
 * 1. 构造模拟的执行日志和负反馈信号
 * 2. 对负反馈进行归因分类
 * 3. 对 skill-changing 的归因进行失败诊断
 * 4. 生成 Patch
 * 5. 验证 Patch
 * 6. 创建新版本
 * 7. 验证版本管理
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { AttributionClassifier } from '../src/evolution/attribution/classifier.js'
import { FailureDiagnostician } from '../src/evolution/diagnosis/diagnostician.js'
import { PatchGenerator } from '../src/evolution/patch/generator.js'
import { RejectedEditBuffer } from '../src/evolution/patch/rejected-buffer.js'
import { VersionManager } from '../src/evolution/version/manager.js'
import { CompressionSkill } from '../src/skills/compression.js'
import type { FeedbackSignal } from '../src/types/feedback.js'
import type { ExecutionEvent } from '../src/types/context.js'
import type { FailureLog } from '../src/types/diagnosis.js'
import type { AttributionResult } from '../src/types/attribution.js'
import type { SkillPatch, PatchValidation } from '../src/types/patch.js'
import type { SkillVersion } from '../src/types/version.js'
import type { StrategySkill } from '../src/types/skill.js'

// ─── 辅助函数 ───────────────────────────────────────────────

/** 创建 context-lost 反馈信号 */
function createContextLostSignal(): FeedbackSignal {
  return {
    type: 'context-lost',
    source: 'implicit',
    signal: 'context-lost',
    confidence: 0.9,
    relatedSkillIds: ['compression'],
    context: {
      sessionId: 'evolution-test-session',
      turnIndex: 5,
      evidence: 'LLM 表示无法回忆之前的对话内容',
      nodeOutput: '我不记得之前讨论的内容',
    },
  }
}

/** 创建 doom-loop 反馈信号 */
function createDoomLoopSignal(): FeedbackSignal {
  return {
    type: 'doom-loop',
    source: 'implicit',
    signal: 'doom-loop',
    confidence: 0.85,
    relatedSkillIds: ['tool-execution'],
    context: {
      sessionId: 'evolution-test-session',
      turnIndex: 8,
      evidence: '检测到死循环：连续 4 次相同工具调用',
      nodeInput: { maxConsecutive: 4 },
    },
  }
}

/** 创建模拟执行日志 */
function createMockLogs(): ExecutionEvent[] {
  return [
    {
      timestamp: Date.now() - 5000,
      skillId: 'compression',
      eventType: 'skill-execute-start',
      input: { params: {} },
    },
    {
      timestamp: Date.now() - 4900,
      skillId: 'compression',
      eventType: 'skill-execute-end',
      output: {
        success: true,
        stats: {
          snippedMessages: 8,
          microCompacted: 4,
        },
      },
    },
    {
      timestamp: Date.now() - 4000,
      skillId: 'tool-execution',
      eventType: 'skill-execute-start',
      input: { toolCalls: [{ id: 'call-1', name: 'Read' }] },
    },
    {
      timestamp: Date.now() - 3800,
      skillId: 'tool-execution',
      eventType: 'skill-execute-end',
      output: { success: true },
    },
    {
      timestamp: Date.now() - 3000,
      skillId: 'tool-execution',
      eventType: 'tool-execute',
      input: { name: 'Read', file_path: '/test.ts' },
    },
    {
      timestamp: Date.now() - 2800,
      skillId: 'tool-execution',
      eventType: 'tool-execute',
      input: { name: 'Read', file_path: '/test.ts' },
    },
    {
      timestamp: Date.now() - 2600,
      skillId: 'tool-execution',
      eventType: 'tool-execute',
      input: { name: 'Read', file_path: '/test.ts' },
    },
    {
      timestamp: Date.now() - 2400,
      skillId: 'tool-execution',
      eventType: 'tool-execute',
      input: { name: 'Read', file_path: '/test.ts' },
    },
  ]
}

/** 创建失败日志 */
function createFailureLog(
  skillId: string,
  failure: string,
  attribution: AttributionResult,
): FailureLog {
  return {
    sessionId: 'evolution-test-session',
    turnIndex: 5,
    skillId: skillId as FailureLog['skillId'],
    failure,
    input: { test: true },
    output: { test: false },
    events: createMockLogs(),
    attribution,
  }
}

// ─── 测试 ───────────────────────────────────────────────────

describe('进化管线集成测试', () => {
  describe('步骤 1-2: 构造信号 + 归因分类', () => {
    it('应对 context-lost 信号正确归因为 skill-changing(compression)', () => {
      const classifier = new AttributionClassifier()
      const signal = createContextLostSignal()
      const logs = createMockLogs()

      const result = classifier.classify(signal, logs)

      assert.equal(result.type, 'skill-changing')
      assert.equal(result.targetSkillId, 'compression')
      assert.ok(result.confidence > 0)
      assert.ok(result.evidence.length > 0)
    })

    it('应对 doom-loop 信号正确归因为 skill-changing(tool-execution)', () => {
      const classifier = new AttributionClassifier()
      const signal = createDoomLoopSignal()
      const logs = createMockLogs()

      const result = classifier.classify(signal, logs)

      assert.equal(result.type, 'skill-changing')
      assert.equal(result.targetSkillId, 'tool-execution')
    })
  })

  describe('步骤 3: 失败诊断', () => {
    it('应对 skill-changing 归因生成诊断结果', () => {
      const classifier = new AttributionClassifier()
      const diagnostician = new FailureDiagnostician()

      const signal = createContextLostSignal()
      const logs = createMockLogs()
      const attribution = classifier.classify(signal, logs)

      const failureLog = createFailureLog(
        'compression',
        '压缩策略丢失了关键上下文信息，阈值配置不当',
        attribution,
      )

      const diagnosis = diagnostician.diagnose(failureLog)

      assert.ok(diagnosis, 'skill-changing 归因应生成诊断结果')
      assert.equal(diagnosis!.skillId, 'compression')
      assert.ok(diagnosis!.problem.length > 0, '应有问题描述')
      assert.ok(diagnosis!.severity >= 1 && diagnosis!.severity <= 5, '严重程度应在 1-5 范围')
      assert.ok(diagnosis!.suggestedFix.length > 0, '应有修复建议')
      assert.ok(diagnosis!.evidence.length > 0, '应有证据')
    })

    it('应对 execution-lapse 归因返回 null', () => {
      const diagnostician = new FailureDiagnostician()

      const executionLapseAttribution: AttributionResult = {
        type: 'execution-lapse',
        confidence: 0.8,
        reasoning: '执行偏差，非 Skill 问题',
        feedbackSignal: {
          type: 'task-completed',
          source: 'implicit',
          signal: 'task-completed',
          confidence: 0.8,
          relatedSkillIds: [],
          context: {
            sessionId: 'test',
            turnIndex: 1,
            evidence: '任务完成',
          },
        },
        evidence: [{
          type: 'execution-lapse',
          description: '正反馈信号',
        }],
      }

      const failureLog = createFailureLog(
        'compression',
        '执行偏差',
        executionLapseAttribution,
      )

      const diagnosis = diagnostician.diagnose(failureLog)
      assert.equal(diagnosis, null, 'execution-lapse 不应生成诊断')
    })

    it('应根据失败描述识别问题类别', () => {
      const classifier = new AttributionClassifier()
      const diagnostician = new FailureDiagnostician()

      const signal = createContextLostSignal()
      const logs = createMockLogs()
      const attribution = classifier.classify(signal, logs)

      // 测试不同失败描述的类别识别
      // 注意：由于 context-lost 信号会使 isStrategyRelated() 返回 true，
      // 非阈值类的失败描述都会被优先分类为 strategy-inappropriate
      const testCases = [
        { failure: '压缩阈值配置不当', expectedCategory: 'threshold-misconfigured' },
        { failure: '策略选择不合适', expectedCategory: 'strategy-inappropriate' },
        { failure: '缺少对长对话的处理', expectedCategory: 'strategy-inappropriate' },
        { failure: '逻辑错误导致误判', expectedCategory: 'strategy-inappropriate' },
        { failure: '性能退化超时', expectedCategory: 'strategy-inappropriate' },
      ]

      for (const { failure, expectedCategory } of testCases) {
        const failureLog = createFailureLog('compression', failure, attribution)
        const diagnosis = diagnostician.diagnose(failureLog)
        assert.ok(diagnosis, `应对 "${failure}" 生成诊断`)
        assert.equal(diagnosis!.category, expectedCategory, `"${failure}" 应分类为 ${expectedCategory}`)
      }
    })
  })

  describe('步骤 4: 生成 Patch', () => {
    it('应根据诊断结果生成 Patch', () => {
      const classifier = new AttributionClassifier()
      const diagnostician = new FailureDiagnostician()
      const patchGenerator = new PatchGenerator()
      const currentSkill = new CompressionSkill()

      const signal = createContextLostSignal()
      const logs = createMockLogs()
      const attribution = classifier.classify(signal, logs)
      const failureLog = createFailureLog(
        'compression',
        '压缩阈值配置不当',
        attribution,
      )
      const diagnosis = diagnostician.diagnose(failureLog)!

      const patch = patchGenerator.generate(diagnosis, currentSkill)

      assert.ok(patch.id, 'Patch 应有 ID')
      assert.equal(patch.skillId, 'compression')
      assert.equal(patch.baseVersion, currentSkill.version)
      assert.ok(patch.type, 'Patch 应有类型')
      assert.ok(patch.changes.length > 0, 'Patch 应有修改内容')
      assert.ok(patch.editMagnitude > 0, 'Patch 应有修改幅度')
      assert.ok(patch.editMagnitude <= 0.3, '修改幅度不应超过学习率')
      assert.equal(patch.diagnosis.id, diagnosis.id, 'Patch 应关联诊断')
    })

    it('不同诊断类别应生成不同类型的 Patch', () => {
      const patchGenerator = new PatchGenerator()
      const currentSkill = new CompressionSkill()

      const testCases = [
        { category: 'threshold-misconfigured' as const, expectedType: 'parameter-update' },
        { category: 'strategy-inappropriate' as const, expectedType: 'strategy-update' },
        { category: 'missing-coverage' as const, expectedType: 'resource-add' },
        { category: 'incorrect-logic' as const, expectedType: 'code-update' },
      ]

      for (const { category, expectedType } of testCases) {
        const diagnosis = {
          id: `test-${category}`,
          skillId: 'compression' as const,
          problem: `测试问题：${category}`,
          category,
          severity: 3,
          suggestedFix: `修复建议：${category}`,
          evidence: [],
          feedbackSignals: [],
        }

        const patch = patchGenerator.generate(diagnosis, currentSkill)
        assert.equal(patch.type, expectedType, `${category} 应生成 ${expectedType} 类型的 Patch`)
      }
    })
  })

  describe('步骤 5: 验证 Patch', () => {
    it('应验证 Patch 的有效性', () => {
      const classifier = new AttributionClassifier()
      const diagnostician = new FailureDiagnostician()
      const patchGenerator = new PatchGenerator()
      const currentSkill = new CompressionSkill()

      const signal = createContextLostSignal()
      const logs = createMockLogs()
      const attribution = classifier.classify(signal, logs)
      const failureLog = createFailureLog(
        'compression',
        '压缩阈值配置不当',
        attribution,
      )
      const diagnosis = diagnostician.diagnose(failureLog)!
      const patch = patchGenerator.generate(diagnosis, currentSkill)

      // 创建 held-out 日志（与诊断匹配的失败日志）
      const heldOutLogs: FailureLog[] = [
        createFailureLog('compression', '压缩阈值配置不当', attribution),
      ]

      const validation = patchGenerator.validate(patch, heldOutLogs)

      assert.ok(typeof validation.passed === 'boolean', '应返回布尔值')
      assert.ok(typeof validation.score === 'number', '应返回分数')
      assert.ok(validation.details, '应返回验证详情')
      assert.ok('replayResults' in validation.details, '详情应包含回放结果')
      assert.ok('hasRegression' in validation.details, '详情应包含是否有回退')
      assert.ok('withinBudget' in validation.details, '详情应包含是否在预算内')
    })

    it('匹配的 held-out 日志应产生正向验证结果', () => {
      const patchGenerator = new PatchGenerator()
      const currentSkill = new CompressionSkill()

      const diagnosis = {
        id: 'test-diagnosis',
        skillId: 'compression' as const,
        problem: '压缩阈值配置不当',
        category: 'threshold-misconfigured' as const,
        severity: 3,
        suggestedFix: '调整压缩阈值',
        evidence: [],
        feedbackSignals: [],
      }

      const patch = patchGenerator.generate(diagnosis, currentSkill)

      // 匹配的失败日志
      const matchedLog = createFailureLog(
        'compression',
        '压缩阈值配置不当',
        {
          type: 'skill-changing',
          confidence: 0.9,
          reasoning: '测试',
          feedbackSignal: createContextLostSignal(),
          targetSkillId: 'compression',
          evidence: [],
        },
      )

      const validation = patchGenerator.validate(patch, [matchedLog])
      assert.ok(validation.score > 0, '匹配的日志应产生正分数')
    })
  })

  describe('步骤 6-7: 版本管理', () => {
    it('应创建新版本并设为活跃版本', async () => {
      const versionManager = new VersionManager()

      const patch: SkillPatch = {
        id: 'test-patch-1',
        skillId: 'compression',
        baseVersion: 1,
        type: 'parameter-update',
        changes: [{
          path: 'skills/compression/SKILL.md#参数',
          operation: 'replace',
          oldValue: null,
          newValue: { action: 'adjust-threshold' },
          description: '调整压缩阈值',
        }],
        editMagnitude: 0.2,
        diagnosis: {
          id: 'test-diagnosis-1',
          skillId: 'compression',
          problem: '压缩阈值配置不当',
          category: 'threshold-misconfigured',
          severity: 3,
          suggestedFix: '调整压缩阈值',
          evidence: [],
          feedbackSignals: [],
        },
        createdAt: Date.now(),
      }

      const validation: PatchValidation = {
        passed: true,
        score: 0.8,
        details: {
          replayResults: [{ logId: 'test', originalSuccess: false, replaySuccess: true, delta: 1 }],
          hasRegression: false,
          withinBudget: true,
        },
      }

      const newVersion = await versionManager.createVersion('compression', patch, validation)

      assert.equal(newVersion.version, 1, '第一个版本号应为 1')
      assert.equal(newVersion.skillId, 'compression')
      assert.equal(newVersion.status, 'active', '验证通过的版本应为 active')
      assert.ok(newVersion.evolutionTrigger, '应有进化触发信息')
      assert.ok(newVersion.validation, '应有验证结果')
      assert.equal(newVersion.validation!.passed, true)
    })

    it('验证未通过的版本应标记为 rejected', async () => {
      const versionManager = new VersionManager()

      const patch: SkillPatch = {
        id: 'test-patch-2',
        skillId: 'compression',
        baseVersion: 1,
        type: 'parameter-update',
        changes: [],
        editMagnitude: 0.2,
        diagnosis: {
          id: 'test-diagnosis-2',
          skillId: 'compression',
          problem: '测试问题',
          category: 'threshold-misconfigured',
          severity: 3,
          suggestedFix: '测试修复',
          evidence: [],
          feedbackSignals: [],
        },
        createdAt: Date.now(),
      }

      const validation: PatchValidation = {
        passed: false,
        score: -0.5,
        details: {
          replayResults: [{ logId: 'test', originalSuccess: false, replaySuccess: false, delta: -1 }],
          hasRegression: true,
          withinBudget: true,
        },
        failureReason: '验证分数为负',
      }

      const newVersion = await versionManager.createVersion('compression', patch, validation)

      assert.equal(newVersion.status, 'rejected', '验证未通过应标记为 rejected')
    })

    it('应支持版本回滚', async () => {
      const versionManager = new VersionManager()

      // 创建 v1（通过）
      const patch1: SkillPatch = {
        id: 'patch-v1',
        skillId: 'compression',
        baseVersion: 0,
        type: 'parameter-update',
        changes: [],
        editMagnitude: 0.1,
        diagnosis: {
          id: 'diag-v1',
          skillId: 'compression',
          problem: 'v1 问题',
          category: 'threshold-misconfigured',
          severity: 2,
          suggestedFix: 'v1 修复',
          evidence: [],
          feedbackSignals: [],
        },
        createdAt: Date.now(),
      }

      await versionManager.createVersion('compression', patch1, {
        passed: true,
        score: 0.8,
        details: {
          replayResults: [],
          hasRegression: false,
          withinBudget: true,
        },
      })

      // 创建 v2（通过，取代 v1）
      const patch2: SkillPatch = {
        ...patch1,
        id: 'patch-v2',
        baseVersion: 1,
        diagnosis: {
          ...patch1.diagnosis,
          id: 'diag-v2',
        },
      }

      await versionManager.createVersion('compression', patch2, {
        passed: true,
        score: 0.9,
        details: {
          replayResults: [],
          hasRegression: false,
          withinBudget: true,
        },
      })

      // 活跃版本应为 v2
      let active = versionManager.getActiveVersion('compression')
      assert.equal(active.version, 2, '活跃版本应为 v2')

      // 回滚到 v1
      await versionManager.rollback('compression', 1)
      active = versionManager.getActiveVersion('compression')
      assert.equal(active.version, 1, '回滚后活跃版本应为 v1')
    })

    it('应支持获取所有版本', async () => {
      const versionManager = new VersionManager()

      // 创建多个版本
      for (let i = 0; i < 3; i++) {
        const patch: SkillPatch = {
          id: `patch-${i}`,
          skillId: 'compression',
          baseVersion: i,
          type: 'parameter-update',
          changes: [],
          editMagnitude: 0.1,
          diagnosis: {
            id: `diag-${i}`,
            skillId: 'compression',
            problem: `问题 ${i}`,
            category: 'threshold-misconfigured',
            severity: 2,
            suggestedFix: `修复 ${i}`,
            evidence: [],
            feedbackSignals: [],
          },
          createdAt: Date.now(),
        }

        await versionManager.createVersion('compression', patch, {
          passed: true,
          score: 0.8,
          details: {
            replayResults: [],
            hasRegression: false,
            withinBudget: true,
          },
        })
      }

      const versions = versionManager.getVersions('compression')
      assert.equal(versions.length, 3, '应有 3 个版本')
      assert.equal(versions[0]!.version, 1, '第一个版本号应为 1')
      assert.equal(versions[2]!.version, 3, '第三个版本号应为 3')
    })

    it('应支持决策历史', async () => {
      const versionManager = new VersionManager()

      const patch: SkillPatch = {
        id: 'patch-history',
        skillId: 'compression',
        baseVersion: 0,
        type: 'parameter-update',
        changes: [],
        editMagnitude: 0.1,
        diagnosis: {
          id: 'diag-history',
          skillId: 'compression',
          problem: '历史问题',
          category: 'threshold-misconfigured',
          severity: 2,
          suggestedFix: '历史修复',
          evidence: [],
          feedbackSignals: [],
        },
        createdAt: Date.now(),
      }

      await versionManager.createVersion('compression', patch, {
        passed: true,
        score: 0.8,
        details: {
          replayResults: [],
          hasRegression: false,
          withinBudget: true,
        },
      })

      const history = versionManager.getDecisionHistory('compression')
      assert.equal(history.skillId, 'compression')
      assert.ok(history.entries.length > 0, '应有决策记录')
      assert.equal(history.entries[0]!.version, 1)
      assert.ok(history.entries[0]!.diagnosis, '决策记录应包含诊断')
      assert.ok(history.entries[0]!.patch, '决策记录应包含 patch')
      assert.ok(history.entries[0]!.result, '决策记录应包含验证结果')
    })
  })

  describe('完整进化流程', () => {
    it('应完成从反馈到版本创建的完整流程', async () => {
      // 初始化所有组件
      const classifier = new AttributionClassifier()
      const diagnostician = new FailureDiagnostician()
      const patchGenerator = new PatchGenerator()
      const rejectedBuffer = new RejectedEditBuffer()
      const versionManager = new VersionManager()
      const currentSkill = new CompressionSkill()

      // 步骤 1: 构造负反馈信号
      const signal = createContextLostSignal()
      const logs = createMockLogs()

      // 步骤 2: 归因分类
      const attribution = classifier.classify(signal, logs)
      assert.equal(attribution.type, 'skill-changing', '归因应为 skill-changing')
      assert.equal(attribution.targetSkillId, 'compression')

      // 步骤 3: 失败诊断
      const failureLog = createFailureLog(
        'compression',
        '压缩策略丢失了关键上下文信息，阈值配置不当',
        attribution,
      )
      const diagnosis = diagnostician.diagnose(failureLog)
      assert.ok(diagnosis, '应生成诊断结果')
      assert.equal(diagnosis!.skillId, 'compression')

      // 步骤 4: 生成 Patch
      const patch = patchGenerator.generate(diagnosis!, currentSkill)
      assert.ok(patch.id)
      assert.equal(patch.skillId, 'compression')

      // 检查是否与之前被拒绝的 Patch 相似
      const isSimilar = rejectedBuffer.isSimilar(patch)
      assert.equal(isSimilar, false, '新 Patch 不应与空缓冲区中的条目相似')

      // 步骤 5: 验证 Patch
      const heldOutLogs = [failureLog]
      const validation = patchGenerator.validate(patch, heldOutLogs)
      assert.ok(typeof validation.passed === 'boolean')

      // 步骤 6: 创建新版本
      const newVersion = await versionManager.createVersion('compression', patch, validation)

      // 步骤 7: 验证版本管理
      if (validation.passed) {
        assert.equal(newVersion.status, 'active')
        const activeVersion = versionManager.getActiveVersion('compression')
        assert.equal(activeVersion.version, newVersion.version)
      } else {
        assert.equal(newVersion.status, 'rejected')
        // 如果验证失败，记录到拒绝缓冲区
        rejectedBuffer.add(patch, validation.failureReason ?? '验证未通过')
      }

      // 验证版本历史
      const versions = versionManager.getVersions('compression')
      assert.equal(versions.length, 1, '应有 1 个版本')
    })

    it('应处理多个反馈信号的进化流程', async () => {
      const classifier = new AttributionClassifier()
      const diagnostician = new FailureDiagnostician()
      const patchGenerator = new PatchGenerator()
      const versionManager = new VersionManager()

      const logs = createMockLogs()

      // 多个负反馈信号
      const signals = [
        createContextLostSignal(),
        createDoomLoopSignal(),
      ]

      // 批量归因
      const attributions = classifier.classifyBatch(signals, logs)

      // 只处理 skill-changing 的归因
      const skillChangingAttributions = attributions.filter(a => a.type === 'skill-changing')
      assert.ok(skillChangingAttributions.length >= 2, '应至少有 2 个 skill-changing 归因')

      // 对每个 skill-changing 归因进行诊断和生成 Patch
      for (const attribution of skillChangingAttributions) {
        const targetSkillId = attribution.targetSkillId!
        const failureLog = createFailureLog(
          targetSkillId,
          `Skill ${targetSkillId} 存在问题`,
          attribution,
        )

        const diagnosis = diagnostician.diagnose(failureLog)
        if (!diagnosis) continue

        // 为不同 Skill 创建对应的当前版本
        const currentSkill: StrategySkill = {
          id: targetSkillId,
          version: 1,
          description: `测试 Skill: ${targetSkillId}`,
          subResources: [],
          execute: () => ({ skillId: targetSkillId, success: true, output: null, duration: 0 }),
        }

        const patch = patchGenerator.generate(diagnosis, currentSkill)
        const validation = patchGenerator.validate(patch, [failureLog])

        await versionManager.createVersion(targetSkillId, patch, validation)
      }

      // 验证各 Skill 的版本
      for (const attribution of skillChangingAttributions) {
        const targetSkillId = attribution.targetSkillId!
        const versions = versionManager.getVersions(targetSkillId)
        assert.ok(versions.length > 0, `Skill ${targetSkillId} 应有版本记录`)
      }
    })
  })

  describe('拒绝编辑缓冲区', () => {
    it('应记录被拒绝的 Patch 并检测相似 Patch', () => {
      const rejectedBuffer = new RejectedEditBuffer()

      const patch: SkillPatch = {
        id: 'rejected-patch-1',
        skillId: 'compression',
        baseVersion: 1,
        type: 'parameter-update',
        changes: [{
          path: 'skills/compression/SKILL.md#参数',
          operation: 'replace',
          oldValue: null,
          newValue: { threshold: 0.6 },
          description: '调整阈值',
        }],
        editMagnitude: 0.2,
        diagnosis: {
          id: 'diag-1',
          skillId: 'compression',
          problem: '压缩阈值配置不当',
          category: 'threshold-misconfigured',
          severity: 3,
          suggestedFix: '调整阈值',
          evidence: [],
          feedbackSignals: [],
        },
        createdAt: Date.now(),
      }

      // 记录被拒绝的 Patch
      rejectedBuffer.add(patch, '验证未通过')

      // 检查相似 Patch
      const similarPatch: SkillPatch = {
        ...patch,
        id: 'similar-patch',
        baseVersion: 1,
      }

      const isSimilar = rejectedBuffer.isSimilar(similarPatch)
      assert.ok(isSimilar, '相似 Patch 应被检测到')

      // 检查不相似的 Patch
      const differentPatch: SkillPatch = {
        id: 'different-patch',
        skillId: 'tool-execution',  // 不同 Skill
        baseVersion: 1,
        type: 'code-update',
        changes: [],
        editMagnitude: 0.3,
        diagnosis: {
          id: 'diag-2',
          skillId: 'tool-execution',
          problem: '完全不同的问题',
          category: 'incorrect-logic',
          severity: 4,
          suggestedFix: '修复逻辑',
          evidence: [],
          feedbackSignals: [],
        },
        createdAt: Date.now(),
      }

      const isDifferent = rejectedBuffer.isSimilar(differentPatch)
      assert.equal(isDifferent, false, '不同 Skill 的 Patch 不应被判定为相似')
    })
  })
})