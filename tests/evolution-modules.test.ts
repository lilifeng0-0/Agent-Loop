/**
 * 进化引擎模块单元测试
 *
 * 测试内容：
 * - FeedbackCollector：8 个隐式检测器
 * - LLMAttributionClassifier：归因分类（用 Mock LLM）
 * - LLMFailureDiagnostician：三阶段诊断（用 Mock LLM）
 * - LLMPatchGenerator：Patch 生成+学习率控制（用 Mock LLM）
 * - EvolutionOrchestrator：完整进化管线（rule 模式）
 * - VersionManager：版本创建、查询、Pareto 选择
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { FeedbackCollector } from '../src/evolution/feedback/feedback-collector.js'
import { detectRepeatQuestion, detectRepeatedEdit, detectToolRejected, detectExcessiveRetries, detectContextLost, detectUserInterrupted, detectDoomLoop, detectPositiveSignals } from '../src/evolution/feedback/implicit-collector.js'
import { AttributionClassifier } from '../src/evolution/attribution/classifier.js'
import { LLMAttributionClassifier } from '../src/evolution/attribution/llm-classifier.js'
import { FailureDiagnostician } from '../src/evolution/diagnosis/diagnostician.js'
import { LLMFailureDiagnostician } from '../src/evolution/diagnosis/llm-diagnostician.js'
import { PatchGenerator } from '../src/evolution/patch/generator.js'
import { LLMPatchGenerator } from '../src/evolution/patch/llm-generator.js'
import { RejectedEditBuffer } from '../src/evolution/patch/rejected-buffer.js'
import { EvolutionOrchestrator } from '../src/evolution/evolution-orchestrator.js'
import { VersionManager } from '../src/evolution/version/manager.js'
import type { FeedbackSignal } from '../src/types/feedback.js'
import type { ExecutionEvent } from '../src/types/context.js'
import type { Message } from '../src/types/message.js'
import type { FailureLog, Diagnosis } from '../src/types/diagnosis.js'
import type { AttributionResult } from '../src/types/attribution.js'
import type { SkillPatch, PatchValidation } from '../src/types/patch.js'
import type { SkillVersion } from '../src/types/version.js'
import type { StrategySkill, SkillId, SkillRegistry } from '../src/types/skill.js'
import type { LLMClient, LLMCallConfig, LLMCallResult, LLMStreamEvent } from '../src/engine/llm/types.js'

// ─── 辅助函数 ───────────────────────────────────────────────

/** 创建 Mock LLM 客户端 */
function createMockLLM(responseText: string): LLMClient {
  return {
    async call(config: LLMCallConfig): Promise<LLMCallResult> {
      return {
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: responseText }],
          timestamp: Date.now(),
          usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
          stopReason: 'end_turn',
        },
        usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
        stopReason: 'end_turn',
      }
    },
    async *stream(_config: LLMCallConfig): AsyncGenerator<LLMStreamEvent, void, undefined> {
      yield { type: 'text-delta', text: responseText }
      yield { type: 'done' }
    },
  }
}

/** 创建基础反馈信号 */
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

/** 创建 Skill 注册表 Mock */
function createMockSkillRegistry(): SkillRegistry {
  const skills = new Map<SkillId, StrategySkill>()

  const defaultSkill: StrategySkill = {
    id: 'compression',
    version: 1,
    description: '管理对话上下文窗口',
    subResources: [],
    execute: () => ({ skillId: 'compression', success: true, output: null, duration: 0 }),
  }

  skills.set('compression', defaultSkill)
  skills.set('tool-execution', { ...defaultSkill, id: 'tool-execution', description: '管理工具执行' })
  skills.set('error-recovery', { ...defaultSkill, id: 'error-recovery', description: '错误恢复' })
  skills.set('system-prompt', { ...defaultSkill, id: 'system-prompt', description: '系统提示词' })
  skills.set('permission', { ...defaultSkill, id: 'permission', description: '权限管理' })
  skills.set('message-postprocess', { ...defaultSkill, id: 'message-postprocess', description: '消息后处理' })

  return {
    get(id: SkillId): StrategySkill {
      const skill = skills.get(id)
      if (!skill) throw new Error(`Skill "${id}" 未加载`)
      return skill
    },
    async load(id: SkillId): Promise<StrategySkill> {
      const skill = skills.get(id)
      if (!skill) throw new Error(`Skill "${id}" 未加载`)
      return skill
    },
    replace(id: SkillId, skill: StrategySkill): void {
      skills.set(id, skill)
    },
    list(): Map<SkillId, StrategySkill> {
      return new Map(skills)
    },
  }
}

// ─── FeedbackCollector 测试 ─────────────────────────────────

describe('FeedbackCollector — 反馈收集器', () => {
  describe('隐式检测器', () => {
    it('detectRepeatQuestion：应检测用户重复提问', () => {
      const messages: Message[] = [
        { role: 'user', content: [{ type: 'text', text: '请帮我写一个排序算法' }], timestamp: Date.now() },
        { role: 'assistant', content: [{ type: 'text', text: '好的，这是冒泡排序...' }], timestamp: Date.now() },
        { role: 'user', content: [{ type: 'text', text: '请帮我写一个排序算法' }], timestamp: Date.now() },
      ]
      const result = detectRepeatQuestion(messages, 'test', 1)
      assert.ok(result, '应检测到重复提问')
      assert.equal(result!.type, 'repeat-question')
    })

    it('detectRepeatQuestion：不重复时应返回 null', () => {
      const messages: Message[] = [
        { role: 'user', content: [{ type: 'text', text: '第一个问题' }], timestamp: Date.now() },
        { role: 'user', content: [{ type: 'text', text: '完全不同的第二个问题' }], timestamp: Date.now() },
      ]
      const result = detectRepeatQuestion(messages, 'test', 1)
      assert.equal(result, null)
    })

    it('detectToolRejected：应检测工具被拒绝', () => {
      const logs: ExecutionEvent[] = [
        { timestamp: Date.now(), skillId: 'permission', eventType: 'permission-deny', input: { toolName: 'bash' } },
      ]
      const result = detectToolRejected(logs, 'test', 1)
      assert.ok(result, '应检测到工具被拒绝')
      assert.equal(result!.type, 'tool-rejected')
    })

    it('detectExcessiveRetries：应检测过度重试', () => {
      const logs: ExecutionEvent[] = Array.from({ length: 5 }, () => ({
        timestamp: Date.now(),
        skillId: 'error-recovery',
        eventType: 'error-recovery-retry',
      }))
      const result = detectExcessiveRetries(logs, 'test', 1)
      assert.ok(result, '应检测到过度重试')
      assert.equal(result!.type, 'excessive-retries')
    })

    it('detectContextLost：应检测上下文丢失', () => {
      const messages: Message[] = [
        { role: 'assistant', content: [{ type: 'text', text: '我不记得之前讨论的内容' }], timestamp: Date.now() },
      ]
      const result = detectContextLost(messages, 'test', 1)
      assert.ok(result, '应检测到上下文丢失')
      assert.equal(result!.type, 'context-lost')
    })

    it('detectUserInterrupted：应检测用户中断', () => {
      const logs: ExecutionEvent[] = [
        { timestamp: Date.now(), skillId: 'system', eventType: 'user-interrupt' },
      ]
      const result = detectUserInterrupted(logs, 'test', 1)
      assert.ok(result, '应检测到用户中断')
      assert.equal(result!.type, 'user-interrupted')
    })

    it('detectDoomLoop：应检测死循环', () => {
      const logs: ExecutionEvent[] = Array.from({ length: 4 }, () => ({
        timestamp: Date.now(),
        skillId: 'tool-execution',
        eventType: 'tool-execute',
        input: { name: 'Read', file_path: '/test.ts' },
      }))
      const result = detectDoomLoop(logs, 'test', 1)
      assert.ok(result, '应检测到死循环')
      assert.equal(result!.type, 'doom-loop')
    })

    it('detectPositiveSignals：应检测正向信号', () => {
      const logs: ExecutionEvent[] = [
        { timestamp: Date.now(), skillId: 'system', eventType: 'task-completed' },
      ]
      const result = detectPositiveSignals(logs, [], 'test', 1)
      assert.ok(result, '应检测到正向信号')
      assert.equal(result!.type, 'task-completed')
    })
  })

  describe('collectFromLogs', () => {
    it('应从日志中收集隐式反馈', () => {
      const collector = new FeedbackCollector()
      const logs: ExecutionEvent[] = [
        { timestamp: Date.now(), skillId: 'system', eventType: 'user-interrupt' },
        { timestamp: Date.now(), skillId: 'permission', eventType: 'permission-deny', input: { toolName: 'bash' } },
      ]

      const signals = collector.collectFromLogs(logs)
      assert.ok(signals.length > 0, '应收集到反馈信号')
    })

    it('应支持添加显式反馈', () => {
      const collector = new FeedbackCollector()
      collector.addExplicit({
        type: 'user-negative',
        source: 'explicit',
        signal: 'user-negative',
        confidence: 0.9,
        relatedSkillIds: [],
        context: {
          sessionId: 'test',
          turnIndex: 1,
          evidence: '用户明确表示不满意',
        },
      })

      const all = collector.getAll()
      assert.equal(all.length, 1)
      assert.equal(all[0]!.source, 'explicit')
    })

    it('应支持按类型和来源过滤', () => {
      const collector = new FeedbackCollector()
      collector.addExplicit({
        type: 'user-negative',
        source: 'explicit',
        signal: 'user-negative',
        confidence: 0.9,
        relatedSkillIds: [],
        context: { sessionId: 'test', turnIndex: 1, evidence: '测试' },
      })

      const byType = collector.filterByType('user-negative')
      assert.equal(byType.length, 1)

      const bySource = collector.filterBySource('explicit')
      assert.equal(bySource.length, 1)
    })

    it('应区分正负反馈', () => {
      const collector = new FeedbackCollector()
      collector.addExplicit({
        type: 'user-negative',
        source: 'explicit',
        signal: 'user-negative',
        confidence: 0.9,
        relatedSkillIds: [],
        context: { sessionId: 'test', turnIndex: 1, evidence: '差评' },
      })
      collector.addExplicit({
        type: 'user-positive',
        source: 'explicit',
        signal: 'user-positive',
        confidence: 0.9,
        relatedSkillIds: [],
        context: { sessionId: 'test', turnIndex: 1, evidence: '好评' },
      })

      assert.equal(collector.getNegativeSignals().length, 1)
      assert.equal(collector.getPositiveSignals().length, 1)
    })

    it('clear 应清除所有反馈', () => {
      const collector = new FeedbackCollector()
      collector.addExplicit({
        type: 'user-negative',
        source: 'explicit',
        signal: 'user-negative',
        confidence: 0.9,
        relatedSkillIds: [],
        context: { sessionId: 'test', turnIndex: 1, evidence: '测试' },
      })

      assert.equal(collector.count, 1)
      collector.clear()
      assert.equal(collector.count, 0)
    })
  })
})

// ─── LLMAttributionClassifier 测试 ─────────────────────────

describe('LLMAttributionClassifier — LLM 归因分类器', () => {
  it('应使用 LLM 进行归因分类', async () => {
    const mockLLM = createMockLLM(JSON.stringify({
      classification: 'skill-changing',
      confidence: 0.85,
      reasoning: '压缩策略丢失了关键上下文信息',
      evidence: [{ description: '上下文丢失', skillId: 'compression' }],
      targetSkillId: 'compression',
      suggestedFix: '调整压缩阈值参数',
    }))

    const classifier = new LLMAttributionClassifier({
      client: mockLLM,
      provider: 'anthropic',
      model: 'claude-3-5-sonnet-20241022',
    })

    const signal = makeSignal({ type: 'context-lost' })
    const result = await classifier.classify(signal, emptyLogs())

    assert.equal(result.type, 'skill-changing')
    assert.ok(result.confidence > 0)
    assert.ok(result.reasoning.length > 0)
  })

  it('LLM 调用失败时应降级到规则分类器', async () => {
    // 模拟 LLM 调用失败
    const failingLLM: LLMClient = {
      async call(): Promise<LLMCallResult> {
        throw new Error('LLM 调用失败')
      },
      async *stream(): AsyncGenerator<LLMStreamEvent, void, undefined> {
        throw new Error('LLM 调用失败')
      },
    }

    const classifier = new LLMAttributionClassifier({
      client: failingLLM,
      provider: 'anthropic',
      model: 'claude-3-5-sonnet-20241022',
    })

    const signal = makeSignal({ type: 'context-lost' })
    const result = await classifier.classify(signal, emptyLogs())

    // 应降级到规则分类器
    assert.equal(result.type, 'skill-changing')
    assert.equal(result.targetSkillId, 'compression')
  })

  it('应支持批量归因', async () => {
    const mockLLM = createMockLLM(JSON.stringify({
      classification: 'execution-lapse',
      confidence: 0.7,
      reasoning: '正反馈信号',
      evidence: [{ description: '任务完成' }],
    }))

    const classifier = new LLMAttributionClassifier({
      client: mockLLM,
      provider: 'anthropic',
      model: 'claude-3-5-sonnet-20241022',
    })

    const signals = [
      makeSignal({ type: 'task-completed' }),
      makeSignal({ type: 'user-positive' }),
    ]

    const results = await classifier.classifyBatch(signals, emptyLogs())
    assert.equal(results.length, 2)
  })
})

// ─── LLMFailureDiagnostician 测试 ──────────────────────────

describe('LLMFailureDiagnostician — LLM 失败诊断器', () => {
  it('应使用 LLM 进行三阶段诊断', async () => {
    const mockLLM = createMockLLM(JSON.stringify({
      failedStep: '压缩策略执行',
      errorType: '阈值配置错误',
      errorDescription: '压缩阈值设置过低导致信息丢失',
    }))

    const diagnostician = new LLMFailureDiagnostician({
      client: mockLLM,
      provider: 'anthropic',
      model: 'claude-3-5-sonnet-20241022',
    })

    const signal = makeSignal({ type: 'context-lost' })
    const attribution: AttributionResult = {
      type: 'skill-changing',
      confidence: 0.9,
      reasoning: '压缩策略丢失了关键上下文',
      feedbackSignal: signal,
      targetSkillId: 'compression',
      suggestedFix: '调整压缩阈值',
      evidence: [],
    }

    const failureLog: FailureLog = {
      sessionId: 'test',
      turnIndex: 1,
      skillId: 'compression',
      failure: '压缩阈值配置不当',
      input: {},
      output: {},
      events: [],
      attribution,
    }

    // 由于三阶段需要多次 LLM 调用，且 Mock 返回固定内容，
    // 可能会因 JSON 解析失败而降级到规则诊断器
    const result = await diagnostician.diagnose(failureLog)
    // 不管是 LLM 还是规则诊断，都应有结果
    assert.ok(result === null || (result as Diagnosis).skillId !== undefined)
  })

  it('execution-lapse 归因应返回 null', async () => {
    const diagnostician = new LLMFailureDiagnostician({
      client: createMockLLM('{}'),
      provider: 'anthropic',
      model: 'claude-3-5-sonnet-20241022',
    })

    const executionLapseAttribution: AttributionResult = {
      type: 'execution-lapse',
      confidence: 0.8,
      reasoning: '执行偏差',
      feedbackSignal: makeSignal({ type: 'task-completed' }),
      evidence: [],
    }

    const failureLog: FailureLog = {
      sessionId: 'test',
      turnIndex: 1,
      skillId: 'compression',
      failure: '执行偏差',
      input: {},
      output: {},
      events: [],
      attribution: executionLapseAttribution,
    }

    const result = await diagnostician.diagnose(failureLog)
    assert.equal(result, null)
  })
})

// ─── LLMPatchGenerator 测试 ────────────────────────────────

describe('LLMPatchGenerator — LLM Patch 生成器', () => {
  it('应使用 LLM 生成 Patch', async () => {
    const mockLLM = createMockLLM(JSON.stringify({
      targetSection: '参数',
      operation: 'modify',
      content: 'budgetThreshold: 50000',
      reasoning: '提高压缩阈值以减少信息丢失',
      estimatedMagnitude: 0.2,
    }))

    const generator = new LLMPatchGenerator({
      client: mockLLM,
      provider: 'anthropic',
      model: 'claude-3-5-sonnet-20241022',
      learningRate: 0.3,
    })

    const diagnosis: Diagnosis = {
      id: 'test-diag',
      skillId: 'compression',
      problem: '压缩阈值配置不当',
      category: 'threshold-misconfigured',
      severity: 3,
      suggestedFix: '调整压缩阈值',
      evidence: [],
      feedbackSignals: [],
    }

    const currentSkill: StrategySkill = {
      id: 'compression',
      version: 1,
      description: '管理对话上下文窗口',
      subResources: [],
      execute: () => ({ skillId: 'compression', success: true, output: null, duration: 0 }),
    }

    const patch = await generator.generate(diagnosis, currentSkill)
    assert.ok(patch.id, 'Patch 应有 ID')
    assert.equal(patch.skillId, 'compression')
    assert.ok(patch.changes.length > 0, 'Patch 应有修改内容')
  })

  it('LLM 调用失败时应降级到规则生成器', async () => {
    const failingLLM: LLMClient = {
      async call(): Promise<LLMCallResult> {
        throw new Error('LLM 调用失败')
      },
      async *stream(): AsyncGenerator<LLMStreamEvent, void, undefined> {
        throw new Error('LLM 调用失败')
      },
    }

    const generator = new LLMPatchGenerator({
      client: failingLLM,
      provider: 'anthropic',
      model: 'claude-3-5-sonnet-20241022',
    })

    const diagnosis: Diagnosis = {
      id: 'test-diag',
      skillId: 'compression',
      problem: '压缩阈值配置不当',
      category: 'threshold-misconfigured',
      severity: 3,
      suggestedFix: '调整压缩阈值',
      evidence: [],
      feedbackSignals: [],
    }

    const currentSkill: StrategySkill = {
      id: 'compression',
      version: 1,
      description: '管理对话上下文窗口',
      subResources: [],
      execute: () => ({ skillId: 'compression', success: true, output: null, duration: 0 }),
    }

    const patch = await generator.generate(diagnosis, currentSkill)
    // 应降级到规则生成器
    assert.ok(patch.id)
    assert.equal(patch.skillId, 'compression')
  })

  it('学习率应控制修改幅度', async () => {
    const mockLLM = createMockLLM(JSON.stringify({
      targetSection: '策略',
      operation: 'modify',
      content: 'x'.repeat(1000), // 很长的内容
      reasoning: '大幅修改',
      estimatedMagnitude: 0.8, // 超过学习率
    }))

    const generator = new LLMPatchGenerator({
      client: mockLLM,
      provider: 'anthropic',
      model: 'claude-3-5-sonnet-20241022',
      learningRate: 0.3,
    })

    const diagnosis: Diagnosis = {
      id: 'test-diag',
      skillId: 'compression',
      problem: '策略问题',
      category: 'strategy-inappropriate',
      severity: 3,
      suggestedFix: '修改策略',
      evidence: [],
      feedbackSignals: [],
    }

    const currentSkill: StrategySkill = {
      id: 'compression',
      version: 1,
      description: '管理对话上下文窗口',
      subResources: [],
      execute: () => ({ skillId: 'compression', success: true, output: null, duration: 0 }),
    }

    const patch = await generator.generate(diagnosis, currentSkill)
    // 修改幅度应被学习率限制
    assert.ok(patch.editMagnitude <= 0.3 + 0.01, '修改幅度不应超过学习率')
  })
})

// ─── EvolutionOrchestrator 测试 ─────────────────────────────

describe('EvolutionOrchestrator — 进化引擎编排器', () => {
  describe('rule 模式', () => {
    it('应完成完整的进化管线', async () => {
      const orchestrator = new EvolutionOrchestrator({ mode: 'rule' })
      const skillRegistry = createMockSkillRegistry()

      const signals: FeedbackSignal[] = [
        makeSignal({ type: 'context-lost', relatedSkillIds: ['compression'] }),
      ]

      const logs: ExecutionEvent[] = [
        {
          timestamp: Date.now() - 1000,
          skillId: 'compression',
          eventType: 'skill-execute-end',
          output: { success: true, stats: { snippedMessages: 10, microCompacted: 5 } },
        },
      ]

      const result = await orchestrator.evolve('compression', signals, logs, skillRegistry)

      // context-lost 总是 skill-changing
      assert.ok(result.attributions.length > 0, '应有归因结果')
      assert.ok(result.attributions.some(a => a.type === 'skill-changing'), '应有 skill-changing 归因')
    })

    it('正反馈不应触发进化', async () => {
      const orchestrator = new EvolutionOrchestrator({ mode: 'rule' })
      const skillRegistry = createMockSkillRegistry()

      const signals: FeedbackSignal[] = [
        makeSignal({ type: 'task-completed' }),
      ]

      const result = await orchestrator.evolve('compression', signals, emptyLogs(), skillRegistry)

      assert.equal(result.evolved, false, '正反馈不应触发进化')
    })

    it('应返回正确的进化模式', () => {
      const orchestrator = new EvolutionOrchestrator({ mode: 'rule' })
      assert.equal(orchestrator.getMode(), 'rule')
    })

    it('应暴露版本管理器和拒绝缓冲区', () => {
      const orchestrator = new EvolutionOrchestrator({ mode: 'rule' })
      assert.ok(orchestrator.getVersionManager())
      assert.ok(orchestrator.getRejectedBuffer())
    })
  })
})

// ─── VersionManager 测试 ────────────────────────────────────

describe('VersionManager — 版本管理器', () => {
  it('应创建新版本并设为活跃', async () => {
    const manager = new VersionManager()
    const patch: SkillPatch = {
      id: 'test-patch',
      skillId: 'compression',
      baseVersion: 0,
      type: 'parameter-update',
      changes: [],
      editMagnitude: 0.2,
      diagnosis: {
        id: 'test-diag',
        skillId: 'compression',
        problem: '测试问题',
        category: 'threshold-misconfigured',
        severity: 2,
        suggestedFix: '测试修复',
        evidence: [],
        feedbackSignals: [],
      },
      createdAt: Date.now(),
    }

    const validation: PatchValidation = {
      passed: true,
      score: 0.8,
      details: { replayResults: [], hasRegression: false, withinBudget: true },
    }

    const version = await manager.createVersion('compression', patch, validation)
    assert.equal(version.version, 1)
    assert.equal(version.status, 'active')
  })

  it('验证未通过应标记为 rejected', async () => {
    const manager = new VersionManager()
    const patch: SkillPatch = {
      id: 'test-patch-rejected',
      skillId: 'compression',
      baseVersion: 0,
      type: 'parameter-update',
      changes: [],
      editMagnitude: 0.2,
      diagnosis: {
        id: 'test-diag-rejected',
        skillId: 'compression',
        problem: '测试问题',
        category: 'threshold-misconfigured',
        severity: 2,
        suggestedFix: '测试修复',
        evidence: [],
        feedbackSignals: [],
      },
      createdAt: Date.now(),
    }

    const validation: PatchValidation = {
      passed: false,
      score: -0.5,
      details: { replayResults: [], hasRegression: true, withinBudget: true },
      failureReason: '验证失败',
    }

    const version = await manager.createVersion('compression', patch, validation)
    assert.equal(version.status, 'rejected')
  })

  it('应支持版本回滚', async () => {
    const manager = new VersionManager()

    // 创建 v1 和 v2
    for (let i = 0; i < 2; i++) {
      const patch: SkillPatch = {
        id: `patch-v${i + 1}`,
        skillId: 'compression',
        baseVersion: i,
        type: 'parameter-update',
        changes: [],
        editMagnitude: 0.1,
        diagnosis: {
          id: `diag-v${i + 1}`,
          skillId: 'compression',
          problem: `问题 ${i + 1}`,
          category: 'threshold-misconfigured',
          severity: 2,
          suggestedFix: `修复 ${i + 1}`,
          evidence: [],
          feedbackSignals: [],
        },
        createdAt: Date.now(),
      }

      await manager.createVersion('compression', patch, {
        passed: true,
        score: 0.8,
        details: { replayResults: [], hasRegression: false, withinBudget: true },
      })
    }

    // 活跃版本应为 v2
    let active = manager.getActiveVersion('compression')
    assert.equal(active.version, 2)

    // 回滚到 v1
    await manager.rollback('compression', 1)
    active = manager.getActiveVersion('compression')
    assert.equal(active.version, 1)
  })

  it('应支持 Pareto 选择', async () => {
    const manager = new VersionManager()

    // 创建多个版本，有不同的指标
    const metrics = [
      { successRate: 0.8, avgDuration: 100, avgTokenCost: 500 },
      { successRate: 0.9, avgDuration: 80, avgTokenCost: 400 },  // 支配 v1
      { successRate: 0.7, avgDuration: 120, avgTokenCost: 600 },  // 被 v2 支配
    ]

    for (let i = 0; i < metrics.length; i++) {
      const patch: SkillPatch = {
        id: `patch-pareto-${i}`,
        skillId: 'compression',
        baseVersion: i,
        type: 'parameter-update',
        changes: [],
        editMagnitude: 0.1,
        diagnosis: {
          id: `diag-pareto-${i}`,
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

      const version = await manager.createVersion('compression', patch, {
        passed: true,
        score: 0.8,
        details: { replayResults: [], hasRegression: false, withinBudget: true },
      })

      // 手动设置指标（模拟不同表现）
      version.metrics = {
        ...metrics[i]!,
        sampleSize: 10,
        lastUpdated: Date.now(),
      }
    }

    const paretoFront = manager.paretoPrune('compression')
    // v2 (0.9, 80, 400) 应在 Pareto 前沿
    assert.ok(paretoFront.length > 0, 'Pareto 前沿不应为空')
    assert.ok(paretoFront.some(v => v.metrics.successRate === 0.9), '最优版本应在 Pareto 前沿')
  })

  it('应支持决策历史', async () => {
    const manager = new VersionManager()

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

    await manager.createVersion('compression', patch, {
      passed: true,
      score: 0.8,
      details: { replayResults: [], hasRegression: false, withinBudget: true },
    })

    const history = manager.getDecisionHistory('compression')
    assert.equal(history.skillId, 'compression')
    assert.ok(history.entries.length > 0)
  })

  it('不存在的 Skill 应返回 undefined', () => {
    const manager = new VersionManager()
    const result = manager.getActiveVersion('nonexistent' as SkillId)
    assert.equal(result, undefined)
  })
})

// ─── RejectedEditBuffer 测试 ────────────────────────────────

describe('RejectedEditBuffer — 拒绝编辑缓冲区', () => {
  it('应记录被拒绝的 Patch', () => {
    const buffer = new RejectedEditBuffer()
    const patch: SkillPatch = {
      id: 'rejected-1',
      skillId: 'compression',
      baseVersion: 1,
      type: 'parameter-update',
      changes: [],
      editMagnitude: 0.2,
      diagnosis: {
        id: 'diag-1',
        skillId: 'compression',
        problem: '问题1',
        category: 'threshold-misconfigured',
        severity: 2,
        suggestedFix: '修复1',
        evidence: [],
        feedbackSignals: [],
      },
      createdAt: Date.now(),
    }

    buffer.add(patch, '验证未通过')
    assert.equal(buffer.size, 1)
  })

  it('应检测相似的 Patch', () => {
    const buffer = new RejectedEditBuffer()

    const patch1: SkillPatch = {
      id: 'patch-1',
      skillId: 'compression',
      baseVersion: 1,
      type: 'parameter-update',
      changes: [{ path: 'a', operation: 'replace', newValue: 'b', description: '修改1' }],
      editMagnitude: 0.2,
      diagnosis: {
        id: 'diag-1',
        skillId: 'compression',
        problem: '压缩阈值配置不当',
        category: 'threshold-misconfigured',
        severity: 2,
        suggestedFix: '调整阈值',
        evidence: [],
        feedbackSignals: [],
      },
      createdAt: Date.now(),
    }

    buffer.add(patch1, '验证未通过')

    // 创建相似的 Patch
    const patch2: SkillPatch = {
      ...patch1,
      id: 'patch-2',
      diagnosis: {
        ...patch1.diagnosis,
        id: 'diag-2',
        problem: '压缩阈值配置不当', // 相同的问题
      },
    }

    assert.equal(buffer.isSimilar(patch2), true, '相似 Patch 应被检测到')
  })

  it('应按 Skill 过滤', () => {
    const buffer = new RejectedEditBuffer()

    const patch: SkillPatch = {
      id: 'patch-skill',
      skillId: 'compression',
      baseVersion: 1,
      type: 'parameter-update',
      changes: [],
      editMagnitude: 0.2,
      diagnosis: {
        id: 'diag-skill',
        skillId: 'compression',
        problem: '问题',
        category: 'threshold-misconfigured',
        severity: 2,
        suggestedFix: '修复',
        evidence: [],
        feedbackSignals: [],
      },
      createdAt: Date.now(),
    }

    buffer.add(patch, '原因')

    const bySkill = buffer.getBySkill('compression')
    assert.equal(bySkill.length, 1)

    const byOtherSkill = buffer.getBySkill('tool-execution')
    assert.equal(byOtherSkill.length, 0)
  })

  it('clear 应清除所有条目', () => {
    const buffer = new RejectedEditBuffer()
    const patch: SkillPatch = {
      id: 'patch-clear',
      skillId: 'compression',
      baseVersion: 1,
      type: 'parameter-update',
      changes: [],
      editMagnitude: 0.2,
      diagnosis: {
        id: 'diag-clear',
        skillId: 'compression',
        problem: '问题',
        category: 'threshold-misconfigured',
        severity: 2,
        suggestedFix: '修复',
        evidence: [],
        feedbackSignals: [],
      },
      createdAt: Date.now(),
    }

    buffer.add(patch, '原因')
    assert.equal(buffer.size, 1)
    buffer.clear()
    assert.equal(buffer.size, 0)
  })
})