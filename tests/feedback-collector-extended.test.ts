/**
 * FeedbackCollector 扩展功能单元测试
 *
 * 测试 addUserFeedback() 便捷方法，验证构造的 FeedbackSignal
 * 的 type/source/confidence/relatedSkillIds/context 字段。
 *
 * @module tests/feedback-collector-extended
 */

import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { FeedbackCollector } from '../src/evolution/feedback/feedback-collector'
import type { FeedbackSignal } from '../src/types/feedback'

// ============================================================================
// 1. addUserFeedback() 基本功能
// ============================================================================

describe('FeedbackCollector.addUserFeedback()', () => {
  let collector: FeedbackCollector

  beforeEach(() => {
    collector = new FeedbackCollector()
  })

  describe('正面反馈', () => {
    it('feedbackType=user-positive 时 type 应为 user-positive', () => {
      collector.addUserFeedback({
        feedbackType: 'user-positive',
        sessionId: 'session-1',
        messageId: 'msg-1',
      })

      const signals = collector.getAll()
      assert.equal(signals.length, 1)
      assert.equal(signals[0]!.type, 'user-positive')
    })

    it('signal 应为 user-approved-response', () => {
      collector.addUserFeedback({
        feedbackType: 'user-positive',
        sessionId: 'session-1',
        messageId: 'msg-1',
      })

      const signals = collector.getAll()
      assert.equal(signals[0]!.signal, 'user-approved-response')
    })

    it('source 应为 explicit', () => {
      collector.addUserFeedback({
        feedbackType: 'user-positive',
        sessionId: 'session-1',
        messageId: 'msg-1',
      })

      const signals = collector.getAll()
      assert.equal(signals[0]!.source, 'explicit')
    })

    it('confidence 应为 1.0', () => {
      collector.addUserFeedback({
        feedbackType: 'user-positive',
        sessionId: 'session-1',
        messageId: 'msg-1',
      })

      const signals = collector.getAll()
      assert.equal(signals[0]!.confidence, 1.0)
    })

    it('relatedSkillIds 默认为空数组', () => {
      collector.addUserFeedback({
        feedbackType: 'user-positive',
        sessionId: 'session-1',
        messageId: 'msg-1',
      })

      const signals = collector.getAll()
      assert.deepEqual(signals[0]!.relatedSkillIds, [])
    })

    it('context.sessionId 应正确传递', () => {
      collector.addUserFeedback({
        feedbackType: 'user-positive',
        sessionId: 'session-abc',
        messageId: 'msg-1',
      })

      const signals = collector.getAll()
      assert.equal(signals[0]!.context.sessionId, 'session-abc')
    })

    it('context.turnIndex 应为 0', () => {
      collector.addUserFeedback({
        feedbackType: 'user-positive',
        sessionId: 'session-1',
        messageId: 'msg-1',
      })

      const signals = collector.getAll()
      assert.equal(signals[0]!.context.turnIndex, 0)
    })

    it('context.evidence 应包含正面反馈描述', () => {
      collector.addUserFeedback({
        feedbackType: 'user-positive',
        sessionId: 'session-1',
        messageId: 'msg-42',
      })

      const signals = collector.getAll()
      assert.ok(signals[0]!.context.evidence.includes('msg-42'))
      assert.ok(signals[0]!.context.evidence.includes('正面'))
    })
  })

  describe('负面反馈', () => {
    it('feedbackType=user-negative 时 type 应为 user-negative', () => {
      collector.addUserFeedback({
        feedbackType: 'user-negative',
        sessionId: 'session-1',
        messageId: 'msg-1',
      })

      const signals = collector.getAll()
      assert.equal(signals[0]!.type, 'user-negative')
    })

    it('signal 应为 user-rejected-response', () => {
      collector.addUserFeedback({
        feedbackType: 'user-negative',
        sessionId: 'session-1',
        messageId: 'msg-1',
      })

      const signals = collector.getAll()
      assert.equal(signals[0]!.signal, 'user-rejected-response')
    })

    it('source 应为 explicit', () => {
      collector.addUserFeedback({
        feedbackType: 'user-negative',
        sessionId: 'session-1',
        messageId: 'msg-1',
      })

      const signals = collector.getAll()
      assert.equal(signals[0]!.source, 'explicit')
    })

    it('confidence 应为 1.0', () => {
      collector.addUserFeedback({
        feedbackType: 'user-negative',
        sessionId: 'session-1',
        messageId: 'msg-1',
      })

      const signals = collector.getAll()
      assert.equal(signals[0]!.confidence, 1.0)
    })

    it('context.evidence 应包含负面反馈描述', () => {
      collector.addUserFeedback({
        feedbackType: 'user-negative',
        sessionId: 'session-1',
        messageId: 'msg-99',
      })

      const signals = collector.getAll()
      assert.ok(signals[0]!.context.evidence.includes('msg-99'))
      assert.ok(signals[0]!.context.evidence.includes('负面'))
    })
  })

  describe('可选参数', () => {
    it('relatedSkillIds 应正确传递', () => {
      collector.addUserFeedback({
        feedbackType: 'user-negative',
        sessionId: 'session-1',
        messageId: 'msg-1',
        relatedSkillIds: ['skill-a', 'skill-b'],
      })

      const signals = collector.getAll()
      assert.deepEqual(signals[0]!.relatedSkillIds, ['skill-a', 'skill-b'])
    })

    it('evidence 自定义时应覆盖默认值', () => {
      collector.addUserFeedback({
        feedbackType: 'user-positive',
        sessionId: 'session-1',
        messageId: 'msg-1',
        evidence: '自定义证据描述',
      })

      const signals = collector.getAll()
      assert.equal(signals[0]!.context.evidence, '自定义证据描述')
    })

    it('currentNodeId 参数应被接受（不影响 FeedbackSignal 字段）', () => {
      collector.addUserFeedback({
        feedbackType: 'user-negative',
        sessionId: 'session-1',
        messageId: 'msg-1',
        currentNodeId: 'ip-execute',
      })

      const signals = collector.getAll()
      // currentNodeId 不直接映射到 FeedbackSignal 字段，但不应导致错误
      assert.equal(signals.length, 1)
      assert.equal(signals[0]!.type, 'user-negative')
    })
  })

  describe('多次调用', () => {
    it('多次调用应累积反馈信号', () => {
      collector.addUserFeedback({
        feedbackType: 'user-positive',
        sessionId: 'session-1',
        messageId: 'msg-1',
      })
      collector.addUserFeedback({
        feedbackType: 'user-negative',
        sessionId: 'session-1',
        messageId: 'msg-2',
      })

      const signals = collector.getAll()
      assert.equal(signals.length, 2)
    })

    it('clear() 后应清除所有用户反馈', () => {
      collector.addUserFeedback({
        feedbackType: 'user-positive',
        sessionId: 'session-1',
        messageId: 'msg-1',
      })
      collector.clear()

      const signals = collector.getAll()
      assert.equal(signals.length, 0)
    })
  })

  describe('与其他方法的交互', () => {
    it('addUserFeedback 添加的信号可通过 getPositiveSignals 获取', () => {
      collector.addUserFeedback({
        feedbackType: 'user-positive',
        sessionId: 'session-1',
        messageId: 'msg-1',
      })

      const positiveSignals = collector.getPositiveSignals()
      assert.equal(positiveSignals.length, 1)
      assert.equal(positiveSignals[0]!.type, 'user-positive')
    })

    it('addUserFeedback 添加的负面信号可通过 getNegativeSignals 获取', () => {
      collector.addUserFeedback({
        feedbackType: 'user-negative',
        sessionId: 'session-1',
        messageId: 'msg-1',
      })

      const negativeSignals = collector.getNegativeSignals()
      assert.equal(negativeSignals.length, 1)
      assert.equal(negativeSignals[0]!.type, 'user-negative')
    })

    it('addUserFeedback 添加的信号可通过 filterBySource("explicit") 获取', () => {
      collector.addUserFeedback({
        feedbackType: 'user-positive',
        sessionId: 'session-1',
        messageId: 'msg-1',
      })

      const explicitSignals = collector.filterBySource('explicit')
      assert.equal(explicitSignals.length, 1)
    })

    it('addUserFeedback 添加的信号可通过 filterByType 获取', () => {
      collector.addUserFeedback({
        feedbackType: 'user-negative',
        sessionId: 'session-1',
        messageId: 'msg-1',
      })

      const negativeTypeSignals = collector.filterByType('user-negative')
      assert.equal(negativeTypeSignals.length, 1)
    })

    it('count 属性应反映累积数量', () => {
      assert.equal(collector.count, 0)

      collector.addUserFeedback({
        feedbackType: 'user-positive',
        sessionId: 'session-1',
        messageId: 'msg-1',
      })
      assert.equal(collector.count, 1)

      collector.addUserFeedback({
        feedbackType: 'user-negative',
        sessionId: 'session-1',
        messageId: 'msg-2',
      })
      assert.equal(collector.count, 2)
    })
  })
})

// ============================================================================
// 2. FeedbackSignal 字段完整性验证
// ============================================================================

describe('FeedbackSignal 字段完整性', () => {
  let collector: FeedbackCollector

  beforeEach(() => {
    collector = new FeedbackCollector()
  })

  it('正面反馈信号应包含所有必要字段', () => {
    collector.addUserFeedback({
      feedbackType: 'user-positive',
      sessionId: 'session-test',
      messageId: 'msg-test',
      relatedSkillIds: ['skill-x'],
      evidence: '测试证据',
    })

    const signal: FeedbackSignal = collector.getAll()[0]!

    // type
    assert.equal(signal.type, 'user-positive')
    // source
    assert.equal(signal.source, 'explicit')
    // signal
    assert.equal(signal.signal, 'user-approved-response')
    // confidence
    assert.equal(signal.confidence, 1.0)
    // relatedSkillIds
    assert.deepEqual(signal.relatedSkillIds, ['skill-x'])
    // context
    assert.equal(signal.context.sessionId, 'session-test')
    assert.equal(signal.context.turnIndex, 0)
    assert.equal(signal.context.evidence, '测试证据')
  })

  it('负面反馈信号应包含所有必要字段', () => {
    collector.addUserFeedback({
      feedbackType: 'user-negative',
      sessionId: 'session-test',
      messageId: 'msg-test',
      relatedSkillIds: ['skill-y'],
      evidence: '负面证据',
    })

    const signal: FeedbackSignal = collector.getAll()[0]!

    assert.equal(signal.type, 'user-negative')
    assert.equal(signal.source, 'explicit')
    assert.equal(signal.signal, 'user-rejected-response')
    assert.equal(signal.confidence, 1.0)
    assert.deepEqual(signal.relatedSkillIds, ['skill-y'])
    assert.equal(signal.context.sessionId, 'session-test')
    assert.equal(signal.context.turnIndex, 0)
    assert.equal(signal.context.evidence, '负面证据')
  })

  it('默认 evidence 应包含消息 ID 和反馈类型', () => {
    collector.addUserFeedback({
      feedbackType: 'user-positive',
      sessionId: 'session-1',
      messageId: 'msg-42',
    })

    const signal = collector.getAll()[0]!
    assert.ok(signal.context.evidence.includes('msg-42'), 'evidence 应包含消息 ID')
    assert.ok(signal.context.evidence.includes('正面'), 'evidence 应包含反馈方向')
  })

  it('默认 relatedSkillIds 应为空数组', () => {
    collector.addUserFeedback({
      feedbackType: 'user-negative',
      sessionId: 'session-1',
      messageId: 'msg-1',
    })

    const signal = collector.getAll()[0]!
    assert.ok(Array.isArray(signal.relatedSkillIds))
    assert.equal(signal.relatedSkillIds.length, 0)
  })
})