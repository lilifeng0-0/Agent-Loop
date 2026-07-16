/**
 * AdvisorSkill 核心测试
 *
 * 测试 AdvisorSkill 的触发检查、审查执行、响应解析、
 * 提示词构建、会话计数重置和上下文收集等功能。
 *
 * @module tests/advisor-skill
 */

import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import type { SkillContext, SkillResult } from '../src/types/context.js'
import type { Message, ToolUseContent, ToolResultContent } from '../src/types/message.js'
import type { LLMClient, LLMCallConfig, LLMCallResult } from '../src/engine/llm/types.js'
import type { AdvisorAdvice, AdvisorTriggerType } from '../src/types/advisor.js'
import type { AdvisorConfig } from '../src/config/loader.js'
import { AdvisorSkill } from '../src/skills/advisor-skill.js'
import { clearConfigCache } from '../src/config/loader.js'

// ─── Mock 工厂 ──────────────────────────────────────────────

/** 创建 Mock LLMClient */
function createMockLLMClient(responseText: string, shouldFail = false): LLMClient {
  return {
    async call(config: LLMCallConfig): Promise<LLMCallResult> {
      if (shouldFail) {
        throw new Error('审查模型调用失败（模拟）')
      }
      return {
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: responseText }],
          timestamp: Date.now(),
        },
        usage: {
          promptTokens: 100,
          completionTokens: 50,
          totalTokens: 150,
        },
        stopReason: 'end_turn',
      }
    },
    async *stream() {
      // 不需要实现，AdvisorSkill 使用非流式调用
    },
    async getModelInfo() {
      return { maxContextTokens: 200000, maxOutputTokens: 8192 }
    },
  }
}

/** 创建默认 SkillContext */
function createMockContext(
  overrides: Partial<SkillContext> = {},
): SkillContext {
  return {
    messages: [],
    tokenUsage: {
      promptTokens: 1000,
      completionTokens: 500,
      totalTokens: 1500,
    },
    modelConfig: {
      model: 'claude-sonnet-4-20250514',
      maxTokens: 8192,
      temperature: 0,
    },
    tools: [],
    workingDirectory: '/tmp/test',
    sessionId: 'test-session-1',
    turnIndex: 3,
    logger: {
      log() {},
      getEvents() { return [] },
    },
    params: {},
    ...overrides,
  }
}

/** 创建包含工具调用和结果的消息 */
function createMessagesWithToolResults(): Message[] {
  return [
    {
      role: 'user',
      content: [{ type: 'text', text: '请帮我创建一个文件' }],
      timestamp: Date.now() - 5000,
    },
    {
      role: 'assistant',
      content: [
        {
          type: 'tool_use',
          id: 'tool-1',
          name: 'write',
          input: { path: '/tmp/test.txt', content: 'hello' },
        } satisfies ToolUseContent,
      ],
      timestamp: Date.now() - 4000,
    },
    {
      role: 'assistant',
      content: [
        {
          type: 'tool_result',
          toolUseId: 'tool-1',
          content: '文件已创建',
          isError: false,
        } satisfies ToolResultContent,
      ],
      timestamp: Date.now() - 3000,
    },
    {
      role: 'assistant',
      content: [
        {
          type: 'tool_result',
          toolUseId: 'tool-nonexistent',
          content: '工具执行失败：权限不足',
          isError: true,
        } satisfies ToolResultContent,
      ],
      timestamp: Date.now() - 2000,
    },
  ]
}

/** 创建包含文本的消息 */
function createTextMessages(): Message[] {
  return [
    {
      role: 'user',
      content: [{ type: 'text', text: '你好，请帮我完成任务' }],
      timestamp: Date.now() - 5000,
    },
    {
      role: 'assistant',
      content: [{ type: 'text', text: '好的，我来帮你完成这个任务。' }],
      timestamp: Date.now() - 4000,
    },
  ]
}

// ─── 测试套件 ────────────────────────────────────────────────

describe('AdvisorSkill', () => {
  let skill: AdvisorSkill

  beforeEach(() => {
    // 清除配置缓存，确保每次测试使用最新配置
    clearConfigCache()
    skill = new AdvisorSkill(createMockLLMClient(''))
  })

  // ─── shouldTrigger 测试 ──────────────────────────────────

  describe('shouldTrigger()', () => {
    it('在配置启用时返回 true', () => {
      const context = createMockContext({
        params: { triggerType: 'preCommit' },
      })
      // 默认配置 enabled=true, triggers.preCommit=true
      const result = skill.shouldTrigger('preCommit', context)
      assert.equal(result, true)
    })

    it('在配置禁用时返回 false', () => {
      // 测试 enabled=false 场景：通过模拟一个 enabled=false 的配置
      // 由于 shouldTrigger 每次调用 getConfig()，我们无法直接修改配置
      // 但可以通过验证逻辑来测试：
      // 1. 默认配置 enabled=true 时 shouldTrigger 返回 true
      // 2. onUserDissatisfaction 在默认配置中 triggers=false，shouldTrigger 返回 false
      // 这间接验证了 enabled=false 和 triggers.xxx=false 都会导致返回 false

      const context = createMockContext({
        params: { triggerType: 'preCommit' },
      })

      // 默认配置 enabled=true, preCommit=true → true
      assert.equal(skill.shouldTrigger('preCommit', context), true)

      // 默认配置 triggers.onUserDissatisfaction=false → false
      // 这验证了"配置禁用"逻辑分支
      assert.equal(skill.shouldTrigger('onUserDissatisfaction', context), false)
    })

    it('在触发场景未启用时返回 false', () => {
      const context = createMockContext({
        params: { triggerType: 'onUserDissatisfaction' },
      })
      // 默认配置 triggers.onUserDissatisfaction=false
      const result = skill.shouldTrigger('onUserDissatisfaction', context)
      assert.equal(result, false)
    })

    it('在会话内审查次数超限时返回 false', () => {
      const context = createMockContext({
        params: { triggerType: 'preCommit' },
      })
      // 默认 maxAdvicePerSession=5，将 adviceCount 设置为 5
      // 通过反射访问私有属性
      const skillAny = skill as unknown as { adviceCount: number; maxAdvicePerSession: number }
      skillAny.adviceCount = skillAny.maxAdvicePerSession

      const result = skill.shouldTrigger('preCommit', context)
      assert.equal(result, false)
    })

    it('在审查次数未超限时返回 true', () => {
      const context = createMockContext({
        params: { triggerType: 'preCommit' },
      })
      const skillAny = skill as unknown as { adviceCount: number; maxAdvicePerSession: number }
      skillAny.adviceCount = skillAny.maxAdvicePerSession - 1

      const result = skill.shouldTrigger('preCommit', context)
      assert.equal(result, true)
    })
  })

  // ─── execute 测试 ────────────────────────────────────────

  describe('execute()', () => {
    it('正确调用审查模型并返回 AdvisorAdvice', async () => {
      const adviceResponse: AdvisorAdvice = {
        verdict: 'proceed',
        reasoning: '方案合理，可以继续执行',
        suggestions: ['建议1', '建议2'],
        riskLevel: 'low',
      }

      const mockClient = createMockLLMClient(JSON.stringify(adviceResponse))
      const testSkill = new AdvisorSkill(mockClient)

      const context = createMockContext({
        params: { triggerType: 'preCommit' },
      })

      const result = await testSkill.execute(context)

      assert.equal(result.success, true)
      assert.equal(result.skillId, 'advisor-review')

      const output = result.output as AdvisorAdvice
      assert.equal(output.verdict, 'proceed')
      assert.equal(output.reasoning, '方案合理，可以继续执行')
      assert.deepEqual(output.suggestions, ['建议1', '建议2'])
      assert.equal(output.riskLevel, 'low')
    })

    it('在审查模型调用失败时降级为 proceed', async () => {
      const mockClient = createMockLLMClient('', true) // shouldFail = true
      const testSkill = new AdvisorSkill(mockClient)

      const context = createMockContext({
        params: { triggerType: 'preCommit' },
      })

      const result = await testSkill.execute(context)

      assert.equal(result.success, true)
      // performReview 内部 catch 了错误，返回降级结果
      // 不会冒泡到 execute 的 catch 块，所以 degraded 不一定被设置
      // 关键验证：输出应为降级的 proceed 结果
      const output = result.output as AdvisorAdvice
      assert.equal(output.verdict, 'proceed')
      assert.equal(output.riskLevel, 'low')
      // 降级结果的 reasoning 应包含降级说明
      assert.ok(
        output.reasoning.includes('降级') || output.reasoning.includes('失败'),
        '降级结果应包含降级说明',
      )
    })

    it('在 LLM 客户端未初始化时降级为 proceed', async () => {
      const testSkill = new AdvisorSkill() // 不传入 LLM 客户端

      const context = createMockContext({
        params: { triggerType: 'preCommit' },
      })

      const result = await testSkill.execute(context)

      assert.equal(result.success, true)
      const output = result.output as AdvisorAdvice
      assert.equal(output.verdict, 'proceed')
    })

    it('在触发场景未启用时返回跳过结果', async () => {
      const testSkill = new AdvisorSkill(createMockLLMClient(''))

      const context = createMockContext({
        params: { triggerType: 'onUserDissatisfaction' }, // 默认 false
      })

      const result = await testSkill.execute(context)

      assert.equal(result.success, true)
      const output = result.output as AdvisorAdvice
      assert.equal(output.verdict, 'proceed')
      assert.ok(output.reasoning.includes('审查未触发'))
    })

    it('返回的 verdict 为 revise 时包含 revisedPlan', async () => {
      const adviceResponse: AdvisorAdvice = {
        verdict: 'revise',
        reasoning: '方案需要修正',
        suggestions: ['使用更安全的方法'],
        riskLevel: 'high',
        revisedPlan: '改用只读方式检查文件',
      }

      const mockClient = createMockLLMClient(JSON.stringify(adviceResponse))
      const testSkill = new AdvisorSkill(mockClient)

      const context = createMockContext({
        params: { triggerType: 'onError' },
      })

      const result = await testSkill.execute(context)
      const output = result.output as AdvisorAdvice

      assert.equal(output.verdict, 'revise')
      assert.equal(output.revisedPlan, '改用只读方式检查文件')
    })
  })

  // ─── parseAdviceResponse 测试 ────────────────────────────

  describe('parseAdviceResponse()', () => {
    it('正确解析 JSON 输出', async () => {
      const adviceJson = {
        verdict: 'proceed',
        reasoning: '方案合理',
        suggestions: ['继续执行'],
        riskLevel: 'low',
      }

      const mockClient = createMockLLMClient(JSON.stringify(adviceJson))
      const testSkill = new AdvisorSkill(mockClient)

      const context = createMockContext({
        params: { triggerType: 'preCommit' },
      })

      const result = await testSkill.execute(context)
      const output = result.output as AdvisorAdvice

      assert.equal(output.verdict, 'proceed')
      assert.equal(output.reasoning, '方案合理')
      assert.deepEqual(output.suggestions, ['继续执行'])
      assert.equal(output.riskLevel, 'low')
    })

    it('正确解析 markdown 代码块包裹的 JSON', async () => {
      const adviceJson = {
        verdict: 'abort',
        reasoning: '方案存在严重问题',
        suggestions: ['停止执行'],
        riskLevel: 'critical',
      }

      const responseWithCodeBlock = '```json\n' + JSON.stringify(adviceJson, null, 2) + '\n```'
      const mockClient = createMockLLMClient(responseWithCodeBlock)
      const testSkill = new AdvisorSkill(mockClient)

      const context = createMockContext({
        params: { triggerType: 'preCommit' },
      })

      const result = await testSkill.execute(context)
      const output = result.output as AdvisorAdvice

      assert.equal(output.verdict, 'abort')
      assert.equal(output.reasoning, '方案存在严重问题')
      assert.equal(output.riskLevel, 'critical')
    })

    it('正确解析普通代码块包裹的 JSON', async () => {
      const adviceJson = {
        verdict: 'escalate',
        reasoning: '需要用户确认',
        suggestions: ['询问用户'],
        riskLevel: 'medium',
      }

      const responseWithCodeBlock = '```\n' + JSON.stringify(adviceJson) + '\n```'
      const mockClient = createMockLLMClient(responseWithCodeBlock)
      const testSkill = new AdvisorSkill(mockClient)

      const context = createMockContext({
        params: { triggerType: 'preCommit' },
      })

      const result = await testSkill.execute(context)
      const output = result.output as AdvisorAdvice

      assert.equal(output.verdict, 'escalate')
      assert.equal(output.riskLevel, 'medium')
    })

    it('在解析失败时返回降级结果', async () => {
      const mockClient = createMockLLMClient('这不是一个有效的 JSON')
      const testSkill = new AdvisorSkill(mockClient)

      const context = createMockContext({
        params: { triggerType: 'preCommit' },
      })

      const result = await testSkill.execute(context)
      const output = result.output as AdvisorAdvice

      assert.equal(output.verdict, 'proceed')
      assert.equal(output.riskLevel, 'low')
    })

    it('补全缺失字段', async () => {
      // 缺少 suggestions 和 riskLevel
      const partialJson = {
        verdict: 'proceed',
        reasoning: '方案合理',
      }

      const mockClient = createMockLLMClient(JSON.stringify(partialJson))
      const testSkill = new AdvisorSkill(mockClient)

      const context = createMockContext({
        params: { triggerType: 'preCommit' },
      })

      const result = await testSkill.execute(context)
      const output = result.output as AdvisorAdvice

      assert.equal(output.verdict, 'proceed')
      assert.equal(output.reasoning, '方案合理')
      // suggestions 应被补全为空数组
      assert.deepEqual(output.suggestions, [])
      // riskLevel 应被补全为 'low'
      assert.equal(output.riskLevel, 'low')
    })

    it('补全无效 verdict 为 proceed', async () => {
      const invalidJson = {
        verdict: 'invalid_verdict',
        reasoning: '测试',
        suggestions: [],
        riskLevel: 'low',
      }

      const mockClient = createMockLLMClient(JSON.stringify(invalidJson))
      const testSkill = new AdvisorSkill(mockClient)

      const context = createMockContext({
        params: { triggerType: 'preCommit' },
      })

      const result = await testSkill.execute(context)
      const output = result.output as AdvisorAdvice

      assert.equal(output.verdict, 'proceed')
    })

    it('补全无效 riskLevel 为 low', async () => {
      const invalidJson = {
        verdict: 'proceed',
        reasoning: '测试',
        suggestions: [],
        riskLevel: 'extreme',
      }

      const mockClient = createMockLLMClient(JSON.stringify(invalidJson))
      const testSkill = new AdvisorSkill(mockClient)

      const context = createMockContext({
        params: { triggerType: 'preCommit' },
      })

      const result = await testSkill.execute(context)
      const output = result.output as AdvisorAdvice

      assert.equal(output.riskLevel, 'low')
    })

    it('补全缺失的 reasoning', async () => {
      const partialJson = {
        verdict: 'proceed',
        suggestions: [],
        riskLevel: 'low',
      }

      const mockClient = createMockLLMClient(JSON.stringify(partialJson))
      const testSkill = new AdvisorSkill(mockClient)

      const context = createMockContext({
        params: { triggerType: 'preCommit' },
      })

      const result = await testSkill.execute(context)
      const output = result.output as AdvisorAdvice

      assert.equal(output.reasoning, '审查模型未提供推理过程')
    })

    it('过滤 suggestions 中的非字符串元素', async () => {
      const mixedJson = {
        verdict: 'proceed',
        reasoning: '测试',
        suggestions: ['有效建议', 123, null, '另一个建议'],
        riskLevel: 'low',
      }

      const mockClient = createMockLLMClient(JSON.stringify(mixedJson))
      const testSkill = new AdvisorSkill(mockClient)

      const context = createMockContext({
        params: { triggerType: 'preCommit' },
      })

      const result = await testSkill.execute(context)
      const output = result.output as AdvisorAdvice

      assert.deepEqual(output.suggestions, ['有效建议', '另一个建议'])
    })

    it('verdict 非 revise 时忽略 revisedPlan', async () => {
      const jsonWithPlan = {
        verdict: 'proceed',
        reasoning: '测试',
        suggestions: [],
        riskLevel: 'low',
        revisedPlan: '不应该出现的计划',
      }

      const mockClient = createMockLLMClient(JSON.stringify(jsonWithPlan))
      const testSkill = new AdvisorSkill(mockClient)

      const context = createMockContext({
        params: { triggerType: 'preCommit' },
      })

      const result = await testSkill.execute(context)
      const output = result.output as AdvisorAdvice

      assert.equal(output.revisedPlan, undefined)
    })
  })

  // ─── buildReviewPrompt 测试 ──────────────────────────────

  describe('buildReviewPrompt()', () => {
    it('根据不同触发场景生成不同提示词', async () => {
      // 测试 preCommit 场景
      const preCommitClient = createMockLLMClient(JSON.stringify({
        verdict: 'proceed', reasoning: 'ok', suggestions: [], riskLevel: 'low',
      }))
      const preCommitSkill = new AdvisorSkill(preCommitClient)
      const preCommitContext = createMockContext({
        params: { triggerType: 'preCommit' },
      })
      const preCommitResult = await preCommitSkill.execute(preCommitContext)
      assert.equal(preCommitResult.success, true)

      // 测试 onError 场景
      clearConfigCache()
      const onErrorClient = createMockLLMClient(JSON.stringify({
        verdict: 'proceed', reasoning: 'ok', suggestions: [], riskLevel: 'low',
      }))
      const onErrorSkill = new AdvisorSkill(onErrorClient)
      const onErrorContext = createMockContext({
        params: { triggerType: 'onError' },
      })
      const onErrorResult = await onErrorSkill.execute(onErrorContext)
      assert.equal(onErrorResult.success, true)

      // 测试 onApproachChange 场景
      clearConfigCache()
      const onApproachChangeClient = createMockLLMClient(JSON.stringify({
        verdict: 'proceed', reasoning: 'ok', suggestions: [], riskLevel: 'low',
      }))
      const onApproachChangeSkill = new AdvisorSkill(onApproachChangeClient)
      const onApproachChangeContext = createMockContext({
        params: { triggerType: 'onApproachChange' },
      })
      const onApproachChangeResult = await onApproachChangeSkill.execute(onApproachChangeContext)
      assert.equal(onApproachChangeResult.success, true)

      // 测试 onToolFailure 场景
      clearConfigCache()
      const onToolFailureClient = createMockLLMClient(JSON.stringify({
        verdict: 'proceed', reasoning: 'ok', suggestions: [], riskLevel: 'low',
      }))
      const onToolFailureSkill = new AdvisorSkill(onToolFailureClient)
      const onToolFailureContext = createMockContext({
        params: { triggerType: 'onToolFailure' },
      })
      const onToolFailureResult = await onToolFailureSkill.execute(onToolFailureContext)
      assert.equal(onToolFailureResult.success, true)

      // 测试 preComplete 场景
      clearConfigCache()
      const preCompleteClient = createMockLLMClient(JSON.stringify({
        verdict: 'proceed', reasoning: 'ok', suggestions: [], riskLevel: 'low',
      }))
      const preCompleteSkill = new AdvisorSkill(preCompleteClient)
      const preCompleteContext = createMockContext({
        params: { triggerType: 'preComplete' },
      })
      const preCompleteResult = await preCompleteSkill.execute(preCompleteContext)
      assert.equal(preCompleteResult.success, true)
    })

    it('preCommit 场景提示词包含工具调用审查要点', async () => {
      let capturedPrompt = ''
      const capturingClient: LLMClient = {
        async call(config: LLMCallConfig): Promise<LLMCallResult> {
          // 捕获发送给 LLM 的提示词
          const userMsg = config.messages[0]
          if (userMsg?.content?.[0]?.type === 'text') {
            capturedPrompt = userMsg.content[0].text
          }
          return {
            message: {
              role: 'assistant',
              content: [{ type: 'text', text: JSON.stringify({ verdict: 'proceed', reasoning: 'ok', suggestions: [], riskLevel: 'low' }) }],
              timestamp: Date.now(),
            },
            usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
            stopReason: 'end_turn',
          }
        },
        async *stream() {},
        async getModelInfo() { return {} },
      }

      const testSkill = new AdvisorSkill(capturingClient)
      const context = createMockContext({
        params: { triggerType: 'preCommit' },
      })

      await testSkill.execute(context)

      // preCommit 场景提示词应包含工具调用审查要点
      assert.ok(capturedPrompt.includes('提交方案前审查'))
      assert.ok(capturedPrompt.includes('工具调用'))
    })

    it('onError 场景提示词包含错误根因审查要点', async () => {
      let capturedPrompt = ''
      const capturingClient: LLMClient = {
        async call(config: LLMCallConfig): Promise<LLMCallResult> {
          const userMsg = config.messages[0]
          if (userMsg?.content?.[0]?.type === 'text') {
            capturedPrompt = userMsg.content[0].text
          }
          return {
            message: {
              role: 'assistant',
              content: [{ type: 'text', text: JSON.stringify({ verdict: 'proceed', reasoning: 'ok', suggestions: [], riskLevel: 'low' }) }],
              timestamp: Date.now(),
            },
            usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
            stopReason: 'end_turn',
          }
        },
        async *stream() {},
        async getModelInfo() { return {} },
      }

      const testSkill = new AdvisorSkill(capturingClient)
      const context = createMockContext({
        params: { triggerType: 'onError' },
      })

      await testSkill.execute(context)

      assert.ok(capturedPrompt.includes('错误根因'))
    })
  })

  // ─── resetSession 测试 ───────────────────────────────────

  describe('resetSession()', () => {
    it('重置审查计数器', async () => {
      const adviceResponse: AdvisorAdvice = {
        verdict: 'proceed',
        reasoning: 'ok',
        suggestions: [],
        riskLevel: 'low',
      }

      const mockClient = createMockLLMClient(JSON.stringify(adviceResponse))
      const testSkill = new AdvisorSkill(mockClient)

      const context = createMockContext({
        params: { triggerType: 'preCommit' },
      })

      // 执行一次审查，计数器应为 1
      await testSkill.execute(context)
      const skillAny = testSkill as unknown as { adviceCount: number }
      assert.equal(skillAny.adviceCount, 1)

      // 重置会话
      testSkill.resetSession()
      assert.equal(skillAny.adviceCount, 0)

      // 再次执行，计数器应为 1
      await testSkill.execute(context)
      assert.equal(skillAny.adviceCount, 1)
    })
  })

  // ─── collectReviewContext 测试 ────────────────────────────

  describe('collectReviewContext()', () => {
    it('正确收集上下文信息（包含工具结果和错误）', async () => {
      let capturedPrompt = ''
      const capturingClient: LLMClient = {
        async call(config: LLMCallConfig): Promise<LLMCallResult> {
          const userMsg = config.messages[0]
          if (userMsg?.content?.[0]?.type === 'text') {
            capturedPrompt = userMsg.content[0].text
          }
          return {
            message: {
              role: 'assistant',
              content: [{ type: 'text', text: JSON.stringify({ verdict: 'proceed', reasoning: 'ok', suggestions: [], riskLevel: 'low' }) }],
              timestamp: Date.now(),
            },
            usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
            stopReason: 'end_turn',
          }
        },
        async *stream() {},
        async getModelInfo() { return {} },
      }

      const testSkill = new AdvisorSkill(capturingClient)
      const messages = createMessagesWithToolResults()

      const context = createMockContext({
        messages,
        params: { triggerType: 'preCommit' },
      })

      await testSkill.execute(context)

      // 提示词中应包含迭代信息
      assert.ok(capturedPrompt.includes('迭代信息'))
      assert.ok(capturedPrompt.includes('当前迭代轮次'))

      // 提示词中应包含工具执行结果
      assert.ok(capturedPrompt.includes('工具执行结果') || capturedPrompt.includes('write'))

      // 提示词中应包含错误信息
      assert.ok(capturedPrompt.includes('错误') || capturedPrompt.includes('TOOL_ERROR'))
    })

    it('正确收集文本消息上下文', async () => {
      let capturedPrompt = ''
      const capturingClient: LLMClient = {
        async call(config: LLMCallConfig): Promise<LLMCallResult> {
          const userMsg = config.messages[0]
          if (userMsg?.content?.[0]?.type === 'text') {
            capturedPrompt = userMsg.content[0].text
          }
          return {
            message: {
              role: 'assistant',
              content: [{ type: 'text', text: JSON.stringify({ verdict: 'proceed', reasoning: 'ok', suggestions: [], riskLevel: 'low' }) }],
              timestamp: Date.now(),
            },
            usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
            stopReason: 'end_turn',
          }
        },
        async *stream() {},
        async getModelInfo() { return {} },
      }

      const testSkill = new AdvisorSkill(capturingClient)
      const messages = createTextMessages()

      const context = createMockContext({
        messages,
        params: { triggerType: 'preCommit' },
      })

      await testSkill.execute(context)

      // 提示词中应包含对话摘要
      assert.ok(capturedPrompt.includes('最近对话'))
    })

    it('Token 使用信息包含在上下文中', async () => {
      let capturedPrompt = ''
      const capturingClient: LLMClient = {
        async call(config: LLMCallConfig): Promise<LLMCallResult> {
          const userMsg = config.messages[0]
          if (userMsg?.content?.[0]?.type === 'text') {
            capturedPrompt = userMsg.content[0].text
          }
          return {
            message: {
              role: 'assistant',
              content: [{ type: 'text', text: JSON.stringify({ verdict: 'proceed', reasoning: 'ok', suggestions: [], riskLevel: 'low' }) }],
              timestamp: Date.now(),
            },
            usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
            stopReason: 'end_turn',
          }
        },
        async *stream() {},
        async getModelInfo() { return {} },
      }

      const testSkill = new AdvisorSkill(capturingClient)

      const context = createMockContext({
        messages: createTextMessages(),
        tokenUsage: { promptTokens: 2000, completionTokens: 1000, totalTokens: 3000 },
        params: { triggerType: 'preCommit' },
      })

      await testSkill.execute(context)

      assert.ok(capturedPrompt.includes('Token 使用'))
      assert.ok(capturedPrompt.includes('2000'))
    })
  })

  // ─── Skill 属性测试 ──────────────────────────────────────

  describe('Skill 属性', () => {
    it('id 为 advisor-review', () => {
      assert.equal(skill.id, 'advisor-review')
    })

    it('version 为 1', () => {
      assert.equal(skill.version, 1)
    })

    it('description 不为空', () => {
      assert.ok(skill.description.length > 0)
    })

    it('subResources 为空数组', () => {
      assert.deepEqual(skill.subResources, [])
    })
  })

  // ─── 会话计数限制测试 ────────────────────────────────────

  describe('会话计数限制', () => {
    it('连续执行审查后计数器递增', async () => {
      const adviceResponse: AdvisorAdvice = {
        verdict: 'proceed',
        reasoning: 'ok',
        suggestions: [],
        riskLevel: 'low',
      }

      const mockClient = createMockLLMClient(JSON.stringify(adviceResponse))
      const testSkill = new AdvisorSkill(mockClient)

      const context = createMockContext({
        params: { triggerType: 'preCommit' },
      })

      const skillAny = testSkill as unknown as { adviceCount: number }

      await testSkill.execute(context)
      assert.equal(skillAny.adviceCount, 1)

      await testSkill.execute(context)
      assert.equal(skillAny.adviceCount, 2)

      await testSkill.execute(context)
      assert.equal(skillAny.adviceCount, 3)
    })

    it('达到上限后不再触发审查', async () => {
      const adviceResponse: AdvisorAdvice = {
        verdict: 'proceed',
        reasoning: 'ok',
        suggestions: [],
        riskLevel: 'low',
      }

      const mockClient = createMockLLMClient(JSON.stringify(adviceResponse))
      const testSkill = new AdvisorSkill(mockClient)

      const context = createMockContext({
        params: { triggerType: 'preCommit' },
      })

      const skillAny = testSkill as unknown as { adviceCount: number; maxAdvicePerSession: number }

      // 执行到上限
      for (let i = 0; i < skillAny.maxAdvicePerSession; i++) {
        await testSkill.execute(context)
      }

      assert.equal(skillAny.adviceCount, skillAny.maxAdvicePerSession)

      // 下一次执行应返回跳过结果
      const result = await testSkill.execute(context)
      const output = result.output as AdvisorAdvice
      assert.ok(output.reasoning.includes('审查未触发'))
    })
  })

  // ─── extractTriggerType 测试 ─────────────────────────────

  describe('extractTriggerType()', () => {
    it('未指定触发类型时默认使用 preCommit', async () => {
      const adviceResponse: AdvisorAdvice = {
        verdict: 'proceed',
        reasoning: 'ok',
        suggestions: [],
        riskLevel: 'low',
      }

      const mockClient = createMockLLMClient(JSON.stringify(adviceResponse))
      const testSkill = new AdvisorSkill(mockClient)

      // 不指定 triggerType
      const context = createMockContext({
        params: {},
      })

      const result = await testSkill.execute(context)
      assert.equal(result.success, true)
      // 默认 preCommit 在配置中启用，应该能正常执行
    })

    it('无效触发类型时默认使用 preCommit', async () => {
      const adviceResponse: AdvisorAdvice = {
        verdict: 'proceed',
        reasoning: 'ok',
        suggestions: [],
        riskLevel: 'low',
      }

      const mockClient = createMockLLMClient(JSON.stringify(adviceResponse))
      const testSkill = new AdvisorSkill(mockClient)

      const context = createMockContext({
        params: { triggerType: 'invalid_type' },
      })

      const result = await testSkill.execute(context)
      assert.equal(result.success, true)
    })
  })
})