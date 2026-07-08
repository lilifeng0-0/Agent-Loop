/**
 * OutputEvaluator 测试
 *
 * 验证输出质量评估器的三层评估：
 * 1. 结构化校验（success-check, error-check, output-non-empty, json-valid, tool-success, code-compilable）
 * 2. LLM-as-Judge（需要 mock LLM 客户端）
 * 3. 综合评分（加权组合）
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { OutputEvaluator } from '../../src/evolution/evaluation/output-evaluator.js'
import type { QualityScore, QualityCheck } from '../../src/evolution/evaluation/output-evaluator.js'
import type { SkillResult, SkillError } from '../../src/types/context.js'
import type { LLMClient, LLMCallConfig, LLMCallResult } from '../../src/engine/llm/types.js'

// ─── 辅助函数 ───────────────────────────────────────────────

/** 创建成功的 SkillResult */
function createSuccessResult(output: unknown): SkillResult {
  return {
    skillId: 'test-skill',
    success: true,
    output,
    duration: 100,
  }
}

/** 创建失败的 SkillResult */
function createFailureResult(error?: SkillError): SkillResult {
  return {
    skillId: 'test-skill',
    success: false,
    output: null,
    duration: 100,
    error,
  }
}

/** Mock LLM 客户端，用于测试 LLM-as-Judge */
function createMockLLMClient(score: number, feedback: string): LLMClient {
  return {
    call: async (_config: LLMCallConfig): Promise<LLMCallResult> => ({
      message: {
        role: 'assistant' as const,
        content: [{
          type: 'text' as const,
          text: JSON.stringify({ score, feedback }),
        }],
        timestamp: Date.now(),
      },
      usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
      stopReason: 'end_turn',
    }),
    stream: async function* () {},
  }
}

/** 创建返回无效 JSON 的 Mock LLM 客户端 */
function createInvalidJsonLLMClient(): LLMClient {
  return {
    call: async (_config: LLMCallConfig): Promise<LLMCallResult> => ({
      message: {
        role: 'assistant' as const,
        content: [{
          type: 'text' as const,
          text: 'this is not valid json at all {{{',
        }],
        timestamp: Date.now(),
      },
      usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
      stopReason: 'end_turn',
    }),
    stream: async function* () {},
  }
}

/** 创建抛出异常的 Mock LLM 客户端 */
function createErrorLLMClient(errorMsg: string): LLMClient {
  return {
    call: async (_config: LLMCallConfig): Promise<LLMCallResult> => {
      throw new Error(errorMsg)
    },
    stream: async function* () {},
  }
}

/** 查找指定名称的校验项 */
function findCheck(checks: QualityCheck[], name: string): QualityCheck | undefined {
  return checks.find(c => c.name === name)
}

// ─── 结构化校验测试 ─────────────────────────────────────────

describe('OutputEvaluator - evaluateStructure', () => {
  it('成功的 Skill 结果应得到高分', () => {
    const evaluator = new OutputEvaluator()
    const result = createSuccessResult({ messages: ['hello'] })
    const score = evaluator.evaluateStructure(result)

    // 成功结果：success-check=true, error-check=true, output-non-empty=true
    // json-valid 跳过（不以 { 或 [ 开头）, tool-success 跳过, code-compilable 跳过
    assert.ok(score.structure >= 0.5, `成功结果的结构化分数应 >= 0.5，实际: ${score.structure}`)
    assert.strictEqual(score.composite, score.structure, '仅结构化时，综合分数等于结构化分数')
    assert.strictEqual(score.llmScore, null, '仅结构化时，LLM 分数应为 null')

    // 验证关键校验项
    const successCheck = findCheck(score.details.checks, 'success-check')
    const errorCheck = findCheck(score.details.checks, 'error-check')
    assert.ok(successCheck, '应有 success-check')
    assert.ok(errorCheck, '应有 error-check')
    assert.strictEqual(successCheck!.passed, true, 'success-check 应通过')
    assert.strictEqual(errorCheck!.passed, true, 'error-check 应通过')
  })

  it('失败的 Skill 结果应得到低分', () => {
    const evaluator = new OutputEvaluator()
    const result = createFailureResult()
    const score = evaluator.evaluateStructure(result)

    // 失败结果：success-check=false, error-check=true（无 error 对象）, output-non-empty=false
    // 其他检查（json-valid, tool-success, code-compilable）跳过时默认通过
    // 所以分数可能不低于 0.5，但应低于成功结果
    const successResult = createSuccessResult({ messages: ['hello'] })
    const successScore = evaluator.evaluateStructure(successResult)
    assert.ok(
      score.structure < successScore.structure,
      `失败结果的结构化分数应低于成功结果，失败: ${score.structure}，成功: ${successScore.structure}`,
    )

    const successCheck = findCheck(score.details.checks, 'success-check')
    assert.strictEqual(successCheck!.passed, false, 'success-check 应未通过')
  })

  it('有错误的 Skill 结果应扣分', () => {
    const evaluator = new OutputEvaluator()
    const error: SkillError = {
      code: 'TEST_ERROR',
      message: '测试错误',
      recoverable: false,
    }
    const result = createFailureResult(error)
    const score = evaluator.evaluateStructure(result)

    const errorCheck = findCheck(score.details.checks, 'error-check')
    assert.strictEqual(errorCheck!.passed, false, 'error-check 应未通过')

    const successCheck = findCheck(score.details.checks, 'success-check')
    assert.strictEqual(successCheck!.passed, false, 'success-check 应未通过')
  })

  it('空输出应得到低分', () => {
    const evaluator = new OutputEvaluator()
    const result = createSuccessResult(null)
    const score = evaluator.evaluateStructure(result)

    const outputCheck = findCheck(score.details.checks, 'output-non-empty')
    assert.strictEqual(outputCheck!.passed, false, 'output-non-empty 应未通过')
  })

  it('有效的 JSON 输出应通过 json-valid 检查', () => {
    const evaluator = new OutputEvaluator()
    const result = createSuccessResult({ key: 'value' })
    const score = evaluator.evaluateStructure(result)

    // 对象输出会被序列化为 JSON 字符串（以 { 开头），然后做 JSON 校验
    const jsonCheck = findCheck(score.details.checks, 'json-valid')
    assert.ok(jsonCheck, '应有 json-valid 检查')
    assert.strictEqual(jsonCheck!.passed, true, '有效 JSON 应通过 json-valid 检查')
  })

  it('无效的 JSON 输出应未通过 json-valid 检查', () => {
    const evaluator = new OutputEvaluator()
    // 字符串输出以 { 开头但不是合法 JSON
    const result = createSuccessResult('{ invalid json }')
    const score = evaluator.evaluateStructure(result)

    const jsonCheck = findCheck(score.details.checks, 'json-valid')
    assert.ok(jsonCheck, '应有 json-valid 检查')
    assert.strictEqual(jsonCheck!.passed, false, '无效 JSON 应未通过 json-valid 检查')
  })

  it('代码输出应通过 code-compilable 检查（括号平衡）', () => {
    const evaluator = new OutputEvaluator()
    // 包含多个代码模式（function, return, =>）且括号平衡
    const codeOutput = 'function hello() { return "world"; }'
    const result = createSuccessResult(codeOutput)
    const score = evaluator.evaluateStructure(result)

    const codeCheck = findCheck(score.details.checks, 'code-compilable')
    assert.ok(codeCheck, '应有 code-compilable 检查')
    assert.strictEqual(codeCheck!.passed, true, '括号平衡的代码应通过 code-compilable 检查')
  })

  it('不平衡的代码输出应未通过 code-compilable 检查', () => {
    const evaluator = new OutputEvaluator()
    // 包含多个代码模式但括号不平衡
    const codeOutput = 'function hello() { return "world";'
    const result = createSuccessResult(codeOutput)
    const score = evaluator.evaluateStructure(result)

    const codeCheck = findCheck(score.details.checks, 'code-compilable')
    assert.ok(codeCheck, '应有 code-compilable 检查')
    assert.strictEqual(codeCheck!.passed, false, '括号不平衡的代码应未通过 code-compilable 检查')
  })
})

// ─── LLM-as-Judge 测试 ──────────────────────────────────────

describe('OutputEvaluator - evaluateWithLLM', () => {
  it('应正确调用 LLM 并解析评分', async () => {
    const mockLLM = createMockLLMClient(8, '输出质量良好')
    const evaluator = new OutputEvaluator({ llmClient: mockLLM })
    const result = createSuccessResult({ answer: '42' })

    const llmResult = await evaluator.evaluateWithLLM('计算答案', result)

    // 分数应归一化到 0-1：8/10 = 0.8
    assert.strictEqual(llmResult.score, 0.8, `LLM 分数应为 0.8，实际: ${llmResult.score}`)
    assert.strictEqual(llmResult.feedback, '输出质量良好', '反馈文本应正确返回')
  })

  it('LLM 返回无效 JSON 时应使用默认分数', async () => {
    const mockLLM = createInvalidJsonLLMClient()
    const evaluator = new OutputEvaluator({ llmClient: mockLLM })
    const result = createSuccessResult({ answer: '42' })

    // parseLLMJudgeResponse 在无法解析时会返回默认分数 5（归一化为 0.5）
    const llmResult = await evaluator.evaluateWithLLM('计算答案', result)
    assert.strictEqual(llmResult.score, 0.5, `LLM 无效 JSON 时应使用默认分数 0.5，实际: ${llmResult.score}`)
  })

  it('无 LLM 客户端时应抛出错误', async () => {
    const evaluator = new OutputEvaluator()
    const result = createSuccessResult({ answer: '42' })

    await assert.rejects(
      async () => evaluator.evaluateWithLLM('计算答案', result),
      { message: 'LLM 客户端未配置，无法执行 LLM 评估' },
    )
  })
})

// ─── 综合评估测试 ────────────────────────────────────────────

describe('OutputEvaluator - evaluate', () => {
  it('无 LLM 时应仅使用结构化校验', async () => {
    const evaluator = new OutputEvaluator()
    const result = createSuccessResult({ answer: '42' })

    const score = await evaluator.evaluate('计算答案', result)

    assert.strictEqual(score.llmScore, null, '无 LLM 时 llmScore 应为 null')
    assert.strictEqual(score.composite, score.structure, '无 LLM 时综合分数应等于结构化分数')
    assert.ok(score.details.checks.length > 0, '应有结构化校验项')
  })

  it('有 LLM 时应组合结构和 LLM 分数', async () => {
    const mockLLM = createMockLLMClient(8, '良好')
    const evaluator = new OutputEvaluator({ llmClient: mockLLM })
    const result = createSuccessResult({ answer: '42' })

    const score = await evaluator.evaluate('计算答案', result)

    assert.strictEqual(score.llmScore, 0.8, 'LLM 分数应为 0.8')
    // 综合分数 = 0.4 * structure + 0.6 * 0.8
    const expectedComposite = 0.4 * score.structure + 0.6 * 0.8
    assert.ok(
      Math.abs(score.composite - expectedComposite) < 0.001,
      `综合分数应约为 ${expectedComposite}，实际: ${score.composite}`,
    )
    assert.strictEqual(score.details.llmFeedback, '良好', 'LLM 反馈应正确返回')
  })

  it('LLM 调用失败时应降级到仅结构化校验', async () => {
    const mockLLM = createErrorLLMClient('LLM 服务不可用')
    const evaluator = new OutputEvaluator({ llmClient: mockLLM })
    const result = createSuccessResult({ answer: '42' })

    const score = await evaluator.evaluate('计算答案', result)

    // LLM 失败后应降级
    assert.strictEqual(score.llmScore, null, 'LLM 失败时 llmScore 应为 null')
    assert.strictEqual(score.composite, score.structure, '降级后综合分数应等于结构化分数')
    assert.ok(score.details.error, '应有降级错误信息')
    assert.ok(
      score.details.error!.includes('LLM 评估降级'),
      `错误信息应包含降级说明，实际: ${score.details.error}`,
    )
  })
})

// ─── isLowQuality 测试 ───────────────────────────────────────

describe('OutputEvaluator - isLowQuality', () => {
  it('低于阈值应返回 true', () => {
    const evaluator = new OutputEvaluator({ qualityThreshold: 0.5 })
    const score: QualityScore = {
      composite: 0.3,
      structure: 0.3,
      llmScore: null,
      details: { checks: [] },
      duration: 0,
    }

    assert.strictEqual(evaluator.isLowQuality(score), true, '低于阈值应返回 true')
  })

  it('高于阈值应返回 false', () => {
    const evaluator = new OutputEvaluator({ qualityThreshold: 0.5 })
    const score: QualityScore = {
      composite: 0.8,
      structure: 0.8,
      llmScore: null,
      details: { checks: [] },
      duration: 0,
    }

    assert.strictEqual(evaluator.isLowQuality(score), false, '高于阈值应返回 false')
  })
})