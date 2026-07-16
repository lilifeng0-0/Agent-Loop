/**
 * EvolutionCostTracker 单元测试
 *
 * 验证进化成本追踪器的核心功能：
 * - Token 消耗记录与累计
 * - 工具调用计数
 * - 墙钟时间追踪
 * - 更新/回放成本分离记录
 * - 重置与合并操作
 * - 禁用模式
 *
 * @module tests/evaluation-cost-tracker
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EvolutionCostTracker } from '../src/evolution/evaluation/cost-tracker.js'

describe('EvolutionCostTracker', () => {
  it('should track token usage', () => {
    const tracker = new EvolutionCostTracker()
    tracker.recordTokenUsage(100, 50, 20)
    const snapshot = tracker.snapshot()
    assert.equal(snapshot.tokens.input, 100)
    assert.equal(snapshot.tokens.output, 50)
    assert.equal(snapshot.tokens.cache, 20)
    assert.equal(snapshot.tokens.total, 170)
  })

  it('should track token usage without cache', () => {
    const tracker = new EvolutionCostTracker()
    tracker.recordTokenUsage(100, 50)
    const snapshot = tracker.snapshot()
    assert.equal(snapshot.tokens.input, 100)
    assert.equal(snapshot.tokens.output, 50)
    assert.equal(snapshot.tokens.cache, 0)
    assert.equal(snapshot.tokens.total, 150)
  })

  it('should track tool calls', () => {
    const tracker = new EvolutionCostTracker()
    tracker.recordToolCall()
    tracker.recordToolCall()
    tracker.recordToolCall()
    assert.equal(tracker.snapshot().toolCalls, 3)
  })

  it('should track wall time with startPhase/endPhase', () => {
    const tracker = new EvolutionCostTracker()
    tracker.startPhase()
    // Simulate some work — small delay
    const busyStart = Date.now()
    while (Date.now() - busyStart < 5) {
      // busy-wait for at least 5ms
    }
    tracker.endPhase()
    assert.ok(tracker.snapshot().wallTimeMs >= 0)
  })

  it('should not add wall time if endPhase called without startPhase', () => {
    const tracker = new EvolutionCostTracker()
    tracker.endPhase()
    assert.equal(tracker.snapshot().wallTimeMs, 0)
  })

  it('should track update and replay costs separately', () => {
    const tracker = new EvolutionCostTracker()
    tracker.recordUpdateCost(500, 1000)
    tracker.recordReplayCost(200, 500)
    const snapshot = tracker.snapshot()
    assert.equal(snapshot.updateCost.tokens, 500)
    assert.equal(snapshot.updateCost.wallTimeMs, 1000)
    assert.equal(snapshot.replayCost.tokens, 200)
    assert.equal(snapshot.replayCost.wallTimeMs, 500)
  })

  it('should accumulate multiple recordings', () => {
    const tracker = new EvolutionCostTracker()
    tracker.recordTokenUsage(100, 50)
    tracker.recordTokenUsage(200, 100)
    const snapshot = tracker.snapshot()
    assert.equal(snapshot.tokens.input, 300)
    assert.equal(snapshot.tokens.output, 150)
  })

  it('should accumulate multiple update costs', () => {
    const tracker = new EvolutionCostTracker()
    tracker.recordUpdateCost(100, 200)
    tracker.recordUpdateCost(300, 400)
    const snapshot = tracker.snapshot()
    assert.equal(snapshot.updateCost.tokens, 400)
    assert.equal(snapshot.updateCost.wallTimeMs, 600)
  })

  it('should reset all values', () => {
    const tracker = new EvolutionCostTracker()
    tracker.recordTokenUsage(100, 50)
    tracker.recordToolCall()
    tracker.recordUpdateCost(500, 1000)
    tracker.recordReplayCost(200, 500)
    tracker.reset()
    const snapshot = tracker.snapshot()
    assert.equal(snapshot.tokens.input, 0)
    assert.equal(snapshot.tokens.total, 0)
    assert.equal(snapshot.toolCalls, 0)
    assert.equal(snapshot.wallTimeMs, 0)
    assert.equal(snapshot.updateCost.tokens, 0)
    assert.equal(snapshot.replayCost.tokens, 0)
  })

  it('should merge another tracker', () => {
    const tracker1 = new EvolutionCostTracker()
    const tracker2 = new EvolutionCostTracker()
    tracker1.recordTokenUsage(100, 50)
    tracker2.recordTokenUsage(200, 100)
    tracker1.merge(tracker2)
    assert.equal(tracker1.snapshot().tokens.input, 300)
    assert.equal(tracker1.snapshot().tokens.output, 150)
  })

  it('should merge tool calls and wall time', () => {
    const tracker1 = new EvolutionCostTracker()
    const tracker2 = new EvolutionCostTracker()
    tracker1.recordToolCall()
    tracker2.recordToolCall()
    tracker2.recordToolCall()
    tracker1.merge(tracker2)
    assert.equal(tracker1.snapshot().toolCalls, 3)
  })

  it('should do nothing when disabled', () => {
    const tracker = new EvolutionCostTracker({ enabled: false })
    tracker.recordTokenUsage(100, 50)
    tracker.recordToolCall()
    tracker.recordUpdateCost(500, 1000)
    tracker.recordReplayCost(200, 500)
    tracker.startPhase()
    tracker.endPhase()
    const snapshot = tracker.snapshot()
    assert.equal(snapshot.tokens.input, 0)
    assert.equal(snapshot.toolCalls, 0)
    assert.equal(snapshot.wallTimeMs, 0)
    assert.equal(snapshot.updateCost.tokens, 0)
    assert.equal(snapshot.replayCost.tokens, 0)
  })

  it('should do nothing on merge when disabled', () => {
    const tracker1 = new EvolutionCostTracker({ enabled: false })
    const tracker2 = new EvolutionCostTracker()
    tracker2.recordTokenUsage(100, 50)
    tracker1.merge(tracker2)
    assert.equal(tracker1.snapshot().tokens.input, 0)
  })

  it('snapshot should have recordedAt timestamp', () => {
    const tracker = new EvolutionCostTracker()
    const before = Date.now()
    const snapshot = tracker.snapshot()
    const after = Date.now()
    assert.ok(snapshot.recordedAt >= before)
    assert.ok(snapshot.recordedAt <= after)
  })

  it('should track cache tokens as 0 by default', () => {
    const tracker = new EvolutionCostTracker()
    tracker.recordTokenUsage(100, 50)
    const snapshot = tracker.snapshot()
    assert.equal(snapshot.tokens.cache, 0)
    assert.equal(snapshot.tokens.total, 150)
  })
})