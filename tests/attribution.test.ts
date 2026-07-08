/**
 * 归因分类器集成测试
 *
 * 验证 AttributionClassifier 的核心归因逻辑：
 * - context-lost → 总是 skill-changing(compression)
 * - doom-loop → 总是 skill-changing(tool-execution)
 * - 正反馈 → 总是 execution-lapse
 * - repeat-question + 压缩丢失信息 → skill-changing(compression)
 * - repeat-question + 压缩未丢失信息 → execution-lapse
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { AttributionClassifier } from '../src/evolution/attribution/classifier.js'
import type { FeedbackSignal } from '../src/types/feedback.js'
import type { ExecutionEvent } from '../src/types/context.js'

/** 创建基础反馈信号的辅助函数 */
function makeSignal(overrides: Partial<FeedbackSignal> & Pick<FeedbackSignal, 'type'>): FeedbackSignal {
  return {
    source: 'implicit',
    signal: overrides.type,
    confidence: 0.8,
    relatedSkillIds: [],
    context: {
      sessionId: 'test-session',
      turnIndex: 1,
      evidence: `测试证据：${overrides.type}`,
    },
    ...overrides,
  }
}

/** 创建空执行日志 */
function emptyLogs(): ExecutionEvent[] {
  return []
}

/** 创建包含压缩信息丢失的执行日志 */
function compressionLossLogs(): ExecutionEvent[] {
  return [
    {
      timestamp: Date.now() - 1000,
      skillId: 'compression',
      eventType: 'skill-execute-end',
      output: {
        success: true,
        stats: {
          snippedMessages: 10,  // 裁剪了大量消息 → 丢失信息
          microCompacted: 5,
        },
      },
    },
  ]
}

/** 创建不包含压缩信息丢失的执行日志 */
function noCompressionLossLogs(): ExecutionEvent[] {
  return [
    {
      timestamp: Date.now() - 1000,
      skillId: 'compression',
      eventType: 'skill-execute-end',
      output: {
        success: true,
        stats: {
          snippedMessages: 2,   // 只裁剪了少量消息
          microCompacted: 1,
        },
      },
    },
  ]
}

describe('AttributionClassifier — 归因分类器', () => {
  const classifier = new AttributionClassifier()

  describe('context-lost → 总是 skill-changing(compression)', () => {
    it('应将 context-lost 信号归因为 skill-changing，目标为 compression', () => {
      const signal = makeSignal({ type: 'context-lost' })
      const result = classifier.classify(signal, emptyLogs())

      assert.equal(result.type, 'skill-changing', 'context-lost 应归因为 skill-changing')
      assert.equal(result.targetSkillId, 'compression', '目标 Skill 应为 compression')
      assert.ok(result.confidence > 0, '置信度应大于 0')
      assert.ok(result.reasoning.includes('压缩'), '推理应提及压缩')
      assert.ok(result.suggestedFix, '应提供修复建议')
    })

    it('即使没有执行日志，context-lost 仍归因为 skill-changing', () => {
      const signal = makeSignal({ type: 'context-lost' })
      const result = classifier.classify(signal, [])

      assert.equal(result.type, 'skill-changing')
      assert.equal(result.targetSkillId, 'compression')
    })

    it('context-lost 的证据应包含 compression skillId', () => {
      const signal = makeSignal({ type: 'context-lost' })
      const result = classifier.classify(signal, emptyLogs())

      assert.ok(result.evidence.length > 0, '应有证据')
      const hasCompressionEvidence = result.evidence.some(
        e => e.skillId === 'compression',
      )
      assert.ok(hasCompressionEvidence, '证据应包含 compression skillId')
    })
  })

  describe('doom-loop → 总是 skill-changing(tool-execution)', () => {
    it('应将 doom-loop 信号归因为 skill-changing，目标为 tool-execution', () => {
      const signal = makeSignal({ type: 'doom-loop' })
      const result = classifier.classify(signal, emptyLogs())

      assert.equal(result.type, 'skill-changing', 'doom-loop 应归因为 skill-changing')
      assert.equal(result.targetSkillId, 'tool-execution', '目标 Skill 应为 tool-execution')
      assert.ok(result.reasoning.includes('死循环'), '推理应提及死循环')
    })

    it('即使有执行日志，doom-loop 仍归因为 skill-changing(tool-execution)', () => {
      const signal = makeSignal({ type: 'doom-loop' })
      const logs: ExecutionEvent[] = [
        {
          timestamp: Date.now(),
          skillId: 'tool-execution',
          eventType: 'tool-execute',
          input: { name: 'Read' },
        },
      ]
      const result = classifier.classify(signal, logs)

      assert.equal(result.type, 'skill-changing')
      assert.equal(result.targetSkillId, 'tool-execution')
    })

    it('doom-loop 的证据应包含 tool-execution skillId', () => {
      const signal = makeSignal({ type: 'doom-loop' })
      const result = classifier.classify(signal, emptyLogs())

      const hasToolExecEvidence = result.evidence.some(
        e => e.skillId === 'tool-execution',
      )
      assert.ok(hasToolExecEvidence, '证据应包含 tool-execution skillId')
    })
  })

  describe('正反馈 → 总是 execution-lapse', () => {
    const positiveTypes: FeedbackSignal['type'][] = [
      'task-completed',
      'tool-adopted',
      'compression-effective',
      'error-recovered',
      'user-positive',
    ]

    for (const type of positiveTypes) {
      it(`应将 ${type} 归因为 execution-lapse`, () => {
        const signal = makeSignal({ type })
        const result = classifier.classify(signal, emptyLogs())

        assert.equal(result.type, 'execution-lapse', `${type} 应归因为 execution-lapse`)
        assert.equal(result.targetSkillId, undefined, 'execution-lapse 不应有目标 Skill')
        assert.ok(result.reasoning.includes('正反馈'), '推理应提及正反馈')
      })
    }

    it('正反馈不应触发进化流程', () => {
      const signal = makeSignal({ type: 'task-completed' })
      const result = classifier.classify(signal, emptyLogs())

      assert.equal(result.type, 'execution-lapse')
      assert.equal(result.suggestedFix, undefined, 'execution-lapse 不应有修复建议')
    })
  })

  describe('repeat-question + 压缩丢失信息 → skill-changing(compression)', () => {
    it('当压缩裁剪了大量消息时，repeat-question 应归因为 skill-changing', () => {
      const signal = makeSignal({ type: 'repeat-question' })
      const logs = compressionLossLogs()
      const result = classifier.classify(signal, logs)

      assert.equal(result.type, 'skill-changing', '压缩丢失信息时 repeat-question 应归因为 skill-changing')
      assert.equal(result.targetSkillId, 'compression', '目标应为 compression')
    })

    it('当压缩微压缩了大量 tool_result 时，repeat-question 应归因为 skill-changing', () => {
      const signal = makeSignal({ type: 'repeat-question' })
      const logs: ExecutionEvent[] = [
        {
          timestamp: Date.now() - 1000,
          skillId: 'compression',
          eventType: 'skill-execute-end',
          output: {
            success: true,
            stats: {
              snippedMessages: 2,
              microCompacted: 10,  // 微压缩了大量结果
            },
          },
        },
      ]
      const result = classifier.classify(signal, logs)

      assert.equal(result.type, 'skill-changing')
      assert.equal(result.targetSkillId, 'compression')
    })

    it('当信号置信度很高（> 0.8）且无压缩日志时，倾向于 skill-changing', () => {
      const signal = makeSignal({
        type: 'repeat-question',
        confidence: 0.95,  // 高置信度
      })
      const logs: ExecutionEvent[] = [
        {
          timestamp: Date.now() - 1000,
          skillId: 'compression',
          eventType: 'skill-execute-end',
          output: {
            success: true,
            stats: {
              snippedMessages: 0,
              microCompacted: 0,
            },
          },
        },
      ]
      const result = classifier.classify(signal, logs)

      // 高置信度 + 压缩事件存在 → 倾向于 skill-changing
      assert.equal(result.type, 'skill-changing')
      assert.equal(result.targetSkillId, 'compression')
    })
  })

  describe('repeat-question + 压缩未丢失信息 → execution-lapse', () => {
    it('当压缩只裁剪了少量消息时，repeat-question 应归因为 execution-lapse', () => {
      const signal = makeSignal({
        type: 'repeat-question',
        confidence: 0.6,  // 中等置信度
      })
      const logs = noCompressionLossLogs()
      const result = classifier.classify(signal, logs)

      assert.equal(result.type, 'execution-lapse', '压缩未丢失信息时 repeat-question 应归因为 execution-lapse')
    })

    it('当没有压缩事件日志时，repeat-question 应归因为 execution-lapse', () => {
      const signal = makeSignal({
        type: 'repeat-question',
        confidence: 0.6,
      })
      const result = classifier.classify(signal, emptyLogs())

      assert.equal(result.type, 'execution-lapse', '无压缩日志时应归因为 execution-lapse')
    })
  })

  describe('批量归因', () => {
    it('应对多个信号进行批量归因', () => {
      const signals: FeedbackSignal[] = [
        makeSignal({ type: 'context-lost' }),
        makeSignal({ type: 'doom-loop' }),
        makeSignal({ type: 'task-completed' }),
      ]
      const results = classifier.classifyBatch(signals, emptyLogs())

      assert.equal(results.length, 3, '应返回 3 个结果')
      assert.equal(results[0]!.type, 'skill-changing')
      assert.equal(results[0]!.targetSkillId, 'compression')
      assert.equal(results[1]!.type, 'skill-changing')
      assert.equal(results[1]!.targetSkillId, 'tool-execution')
      assert.equal(results[2]!.type, 'execution-lapse')
    })
  })

  describe('其他负反馈类型', () => {
    it('repeated-edit + 工具输出质量差 → skill-changing(tool-execution)', () => {
      const signal = makeSignal({ type: 'repeated-edit' })
      const logs: ExecutionEvent[] = [
        {
          timestamp: Date.now() - 1000,
          skillId: 'tool-execution',
          eventType: 'skill-execute-end',
          output: {
            failureCount: 2,
            results: [{ isError: true }],
          },
        },
      ]
      const result = classifier.classify(signal, logs)

      assert.equal(result.type, 'skill-changing')
      assert.equal(result.targetSkillId, 'tool-execution')
    })

    it('repeated-edit + 工具输出正常 → execution-lapse', () => {
      const signal = makeSignal({ type: 'repeated-edit' })
      const logs: ExecutionEvent[] = [
        {
          timestamp: Date.now() - 1000,
          skillId: 'tool-execution',
          eventType: 'skill-execute-end',
          output: {
            failureCount: 0,
            results: [{ isError: false, result: '正常输出' }],
          },
        },
      ]
      const result = classifier.classify(signal, logs)

      assert.equal(result.type, 'execution-lapse')
    })

    it('tool-rejected + 权限过于严格 → skill-changing(permission)', () => {
      const signal = makeSignal({ type: 'tool-rejected' })
      const logs: ExecutionEvent[] = [
        {
          timestamp: Date.now() - 1000,
          skillId: 'permission',
          eventType: 'skill-execute-end',
          output: {
            denied: ['tool-1'],
          },
        },
      ]
      const result = classifier.classify(signal, logs)

      assert.equal(result.type, 'skill-changing')
      assert.equal(result.targetSkillId, 'permission')
    })

    it('excessive-retries + 重试策略不当 → skill-changing(error-recovery)', () => {
      const signal = makeSignal({ type: 'excessive-retries' })
      // 模拟 6 次重试事件（超过阈值 5）
      const logs: ExecutionEvent[] = Array.from({ length: 6 }, (_, i) => ({
        timestamp: Date.now() - 1000 + i * 100,
        skillId: 'error-recovery',
        eventType: 'error-recovery-retry',
      }))
      const result = classifier.classify(signal, logs)

      assert.equal(result.type, 'skill-changing')
      assert.equal(result.targetSkillId, 'error-recovery')
    })
  })

  describe('归因结果结构完整性', () => {
    it('skill-changing 结果应包含所有必要字段', () => {
      const signal = makeSignal({ type: 'context-lost' })
      const result = classifier.classify(signal, emptyLogs())

      assert.equal(result.type, 'skill-changing')
      assert.equal(typeof result.confidence, 'number')
      assert.ok(result.reasoning.length > 0, '应有推理过程')
      assert.equal(result.feedbackSignal, signal, '应关联原始信号')
      assert.equal(result.targetSkillId, 'compression')
      assert.ok(result.suggestedFix!.length > 0, '应有修复建议')
      assert.ok(result.evidence.length > 0, '应有证据')
    })

    it('execution-lapse 结果应包含必要字段', () => {
      const signal = makeSignal({ type: 'task-completed' })
      const result = classifier.classify(signal, emptyLogs())

      assert.equal(result.type, 'execution-lapse')
      assert.equal(typeof result.confidence, 'number')
      assert.ok(result.reasoning.length > 0)
      assert.equal(result.feedbackSignal, signal)
      assert.equal(result.targetSkillId, undefined, 'execution-lapse 不应有目标 Skill')
      assert.equal(result.suggestedFix, undefined, 'execution-lapse 不应有修复建议')
      assert.ok(result.evidence.length > 0)
    })
  })
})