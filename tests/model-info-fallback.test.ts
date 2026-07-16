/**
 * 模型信息回退逻辑测试
 *
 * 验证 inferModelInfo() 模型映射、LLM_DEFAULTS 动态默认值、
 * LLMModelInfo 类型兼容性，以及 OpenAI/Anthropic 客户端 getModelInfo() 三层回退。
 *
 * @module tests/model-info-fallback
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { inferModelInfo, LLM_DEFAULTS } from '../src/config/llm'
import type { LLMModelInfo } from '../src/engine/llm/types'

// ============================================================================
// 1. inferModelInfo() 模型映射测试
// ============================================================================

describe('inferModelInfo() 模型映射', () => {
  // --------------------------------------------------------------------------
  // OpenAI 系列
  // --------------------------------------------------------------------------
  describe('OpenAI 系列', () => {
    it('o1-preview → maxOutputTokens: 100000, maxContextTokens: 200000', () => {
      const info = inferModelInfo('o1-preview')
      assert.equal(info.maxOutputTokens, 100000)
      assert.equal(info.maxContextTokens, 200000)
    })

    it('o3-mini → maxOutputTokens: 100000, maxContextTokens: 200000', () => {
      const info = inferModelInfo('o3-mini')
      assert.equal(info.maxOutputTokens, 100000)
      assert.equal(info.maxContextTokens, 200000)
    })

    it('gpt-4o → maxOutputTokens: 16384, maxContextTokens: 128000', () => {
      const info = inferModelInfo('gpt-4o')
      assert.equal(info.maxOutputTokens, 16384)
      assert.equal(info.maxContextTokens, 128000)
    })

    it('gpt-4o-mini → maxOutputTokens: 16384, maxContextTokens: 128000', () => {
      const info = inferModelInfo('gpt-4o-mini')
      assert.equal(info.maxOutputTokens, 16384)
      assert.equal(info.maxContextTokens, 128000)
    })

    it('gpt-4-turbo → maxOutputTokens: 4096, maxContextTokens: 128000', () => {
      const info = inferModelInfo('gpt-4-turbo')
      assert.equal(info.maxOutputTokens, 4096)
      assert.equal(info.maxContextTokens, 128000)
    })

    it('gpt-4 → maxOutputTokens: 8192, maxContextTokens: 128000', () => {
      const info = inferModelInfo('gpt-4')
      assert.equal(info.maxOutputTokens, 8192)
      assert.equal(info.maxContextTokens, 128000)
    })

    it('gpt-5 → maxOutputTokens: 8192, maxContextTokens: 128000', () => {
      const info = inferModelInfo('gpt-5')
      assert.equal(info.maxOutputTokens, 8192)
      assert.equal(info.maxContextTokens, 128000)
    })
  })

  // --------------------------------------------------------------------------
  // Anthropic 系列
  // --------------------------------------------------------------------------
  describe('Anthropic 系列', () => {
    it('claude-sonnet-4-20250514 → maxOutputTokens: 16384, maxContextTokens: 200000', () => {
      const info = inferModelInfo('claude-sonnet-4-20250514')
      assert.equal(info.maxOutputTokens, 16384)
      assert.equal(info.maxContextTokens, 200000)
    })

    it('claude-opus-4-20250514 → maxOutputTokens: 16384, maxContextTokens: 200000', () => {
      const info = inferModelInfo('claude-opus-4-20250514')
      assert.equal(info.maxOutputTokens, 16384)
      assert.equal(info.maxContextTokens, 200000)
    })

    it('claude-3-5-sonnet-20241022 → maxOutputTokens: 8192, maxContextTokens: 200000', () => {
      const info = inferModelInfo('claude-3-5-sonnet-20241022')
      assert.equal(info.maxOutputTokens, 8192)
      assert.equal(info.maxContextTokens, 200000)
    })

    it('claude-3-5-haiku-20241022 → maxOutputTokens: 8192, maxContextTokens: 200000', () => {
      const info = inferModelInfo('claude-3-5-haiku-20241022')
      assert.equal(info.maxOutputTokens, 8192)
      assert.equal(info.maxContextTokens, 200000)
    })

    it('claude-3-sonnet → maxOutputTokens: 8192, maxContextTokens: 200000', () => {
      const info = inferModelInfo('claude-3-sonnet')
      assert.equal(info.maxOutputTokens, 8192)
      assert.equal(info.maxContextTokens, 200000)
    })

    it('claude-3-opus → maxOutputTokens: 8192, maxContextTokens: 200000', () => {
      const info = inferModelInfo('claude-3-opus')
      assert.equal(info.maxOutputTokens, 8192)
      assert.equal(info.maxContextTokens, 200000)
    })

    it('claude-3-haiku → maxOutputTokens: 8192, maxContextTokens: 200000', () => {
      const info = inferModelInfo('claude-3-haiku')
      assert.equal(info.maxOutputTokens, 8192)
      assert.equal(info.maxContextTokens, 200000)
    })
  })

  // --------------------------------------------------------------------------
  // DeepSeek 系列
  // --------------------------------------------------------------------------
  describe('DeepSeek 系列', () => {
    it('deepseek-chat → maxOutputTokens: 8192, maxContextTokens: 128000', () => {
      const info = inferModelInfo('deepseek-chat')
      assert.equal(info.maxOutputTokens, 8192)
      assert.equal(info.maxContextTokens, 128000)
    })

    it('deepseek-r1 → maxOutputTokens: 16384, maxContextTokens: 128000', () => {
      const info = inferModelInfo('deepseek-r1')
      assert.equal(info.maxOutputTokens, 16384)
      assert.equal(info.maxContextTokens, 128000)
    })

    it('deepseek-reasoner → maxOutputTokens: 16384, maxContextTokens: 128000', () => {
      const info = inferModelInfo('deepseek-reasoner')
      assert.equal(info.maxOutputTokens, 16384)
      assert.equal(info.maxContextTokens, 128000)
    })
  })

  // --------------------------------------------------------------------------
  // GLM 系列
  // --------------------------------------------------------------------------
  describe('GLM 系列', () => {
    it('glm-4-flash → maxOutputTokens: 4096, maxContextTokens: 128000', () => {
      const info = inferModelInfo('glm-4-flash')
      assert.equal(info.maxOutputTokens, 4096)
      assert.equal(info.maxContextTokens, 128000)
    })

    it('glm-4 → maxOutputTokens: 16384, maxContextTokens: 128000', () => {
      const info = inferModelInfo('glm-4')
      assert.equal(info.maxOutputTokens, 16384)
      assert.equal(info.maxContextTokens, 128000)
    })

    it('glm-5 → maxOutputTokens: 16384, maxContextTokens: 128000', () => {
      const info = inferModelInfo('glm-5')
      assert.equal(info.maxOutputTokens, 16384)
      assert.equal(info.maxContextTokens, 128000)
    })
  })

  // --------------------------------------------------------------------------
  // Qwen 系列
  // --------------------------------------------------------------------------
  describe('Qwen 系列', () => {
    it('qwen-max → maxOutputTokens: 8192, maxContextTokens: 32768', () => {
      const info = inferModelInfo('qwen-max')
      assert.equal(info.maxOutputTokens, 8192)
      assert.equal(info.maxContextTokens, 32768)
    })

    it('qwen2.5 → maxOutputTokens: 8192, maxContextTokens: 131072', () => {
      const info = inferModelInfo('qwen2.5')
      assert.equal(info.maxOutputTokens, 8192)
      assert.equal(info.maxContextTokens, 131072)
    })
  })

  // --------------------------------------------------------------------------
  // Gemini 系列
  // --------------------------------------------------------------------------
  describe('Gemini 系列', () => {
    it('gemini-1.5-pro → maxOutputTokens: 8192, maxContextTokens: 2097152', () => {
      const info = inferModelInfo('gemini-1.5-pro')
      assert.equal(info.maxOutputTokens, 8192)
      assert.equal(info.maxContextTokens, 2097152)
    })

    it('gemini-2.5-pro → maxOutputTokens: 8192, maxContextTokens: 1048576', () => {
      const info = inferModelInfo('gemini-2.5-pro')
      assert.equal(info.maxOutputTokens, 8192)
      assert.equal(info.maxContextTokens, 1048576)
    })
  })

  // --------------------------------------------------------------------------
  // Mistral 系列
  // --------------------------------------------------------------------------
  describe('Mistral 系列', () => {
    it('codestral → maxOutputTokens: 8192, maxContextTokens: 256000', () => {
      const info = inferModelInfo('codestral')
      assert.equal(info.maxOutputTokens, 8192)
      assert.equal(info.maxContextTokens, 256000)
    })

    it('mistral-large → maxOutputTokens: 8192, maxContextTokens: 128000', () => {
      const info = inferModelInfo('mistral-large')
      assert.equal(info.maxOutputTokens, 8192)
      assert.equal(info.maxContextTokens, 128000)
    })
  })

  // --------------------------------------------------------------------------
  // 未知模型
  // --------------------------------------------------------------------------
  describe('未知模型', () => {
    it('unknown-model-xyz → maxOutputTokens: 8192, maxContextTokens: 128000', () => {
      const info = inferModelInfo('unknown-model-xyz')
      assert.equal(info.maxOutputTokens, 8192)
      assert.equal(info.maxContextTokens, 128000)
    })
  })

  // --------------------------------------------------------------------------
  // 大小写不敏感
  // --------------------------------------------------------------------------
  describe('大小写不敏感', () => {
    it('GPT-4O（大写）应与 gpt-4o 返回相同结果', () => {
      const upper = inferModelInfo('GPT-4O')
      const lower = inferModelInfo('gpt-4o')
      assert.deepEqual(upper, lower)
    })

    it('CLAUDE-SONNET-4（大写）应与 claude-sonnet-4 返回相同结果', () => {
      const upper = inferModelInfo('CLAUDE-SONNET-4')
      const lower = inferModelInfo('claude-sonnet-4')
      assert.deepEqual(upper, lower)
    })
  })

  // --------------------------------------------------------------------------
  // contextWindow 一致性
  // --------------------------------------------------------------------------
  describe('contextWindow 一致性', () => {
    it('contextWindow 应与 maxContextTokens 一致', () => {
      const models = [
        'o1-preview', 'gpt-4o', 'gpt-4-turbo', 'gpt-4', 'gpt-5',
        'claude-sonnet-4-20250514', 'claude-opus-4-20250514',
        'claude-3-5-sonnet-20241022', 'claude-3-haiku',
        'deepseek-chat', 'deepseek-r1',
        'glm-4-flash', 'glm-4', 'glm-5',
        'qwen-max', 'qwen2.5',
        'gemini-1.5-pro', 'gemini-2.5-pro',
        'codestral', 'mistral-large',
        'unknown-model-xyz',
      ]
      for (const model of models) {
        const info = inferModelInfo(model)
        assert.equal(
          info.contextWindow,
          info.maxContextTokens,
          `contextWindow 应等于 maxContextTokens for ${model}`,
        )
      }
    })
  })
})

// ============================================================================
// 2. LLM_DEFAULTS 动态默认值测试
// ============================================================================

describe('LLM_DEFAULTS 动态默认值', () => {
  it('GENERAL.maxTokens 应为正整数', () => {
    assert.ok(Number.isInteger(LLM_DEFAULTS.GENERAL.maxTokens))
    assert.ok(LLM_DEFAULTS.GENERAL.maxTokens > 0)
  })

  it('GENERAL.maxTokens 应 >= 8192', () => {
    assert.ok(
      LLM_DEFAULTS.GENERAL.maxTokens >= 8192,
      `GENERAL.maxTokens=${LLM_DEFAULTS.GENERAL.maxTokens} 应 >= 8192`,
    )
  })

  it('COMPACTION.maxTokens 应为正整数', () => {
    assert.ok(Number.isInteger(LLM_DEFAULTS.COMPACTION.maxTokens))
    assert.ok(LLM_DEFAULTS.COMPACTION.maxTokens > 0)
  })

  it('GENERATOR.maxTokens 应为正整数', () => {
    assert.ok(Number.isInteger(LLM_DEFAULTS.GENERATOR.maxTokens))
    assert.ok(LLM_DEFAULTS.GENERATOR.maxTokens > 0)
  })

  it('CLASSIFIER.maxTokens 应为正整数', () => {
    assert.ok(Number.isInteger(LLM_DEFAULTS.CLASSIFIER.maxTokens))
    assert.ok(LLM_DEFAULTS.CLASSIFIER.maxTokens > 0)
  })

  it('DIAGNOSTICIAN.maxTokens 应为正整数', () => {
    assert.ok(Number.isInteger(LLM_DEFAULTS.DIAGNOSTICIAN.maxTokens))
    assert.ok(LLM_DEFAULTS.DIAGNOSTICIAN.maxTokens > 0)
  })

  it('EVALUATOR.maxTokens 应为正整数', () => {
    assert.ok(Number.isInteger(LLM_DEFAULTS.EVALUATOR.maxTokens))
    assert.ok(LLM_DEFAULTS.EVALUATOR.maxTokens > 0)
  })
})

// ============================================================================
// 3. LLMModelInfo 类型兼容性测试
// ============================================================================

describe('LLMModelInfo 类型兼容性', () => {
  it('inferModelInfo 返回值符合 LLMModelInfo 接口', () => {
    const info: LLMModelInfo = inferModelInfo('claude-sonnet-4-20250514')
    // 验证字段类型：number | undefined
    assert.ok(
      typeof info.maxContextTokens === 'number' || info.maxContextTokens === undefined,
      'maxContextTokens 应为 number | undefined',
    )
    assert.ok(
      typeof info.maxOutputTokens === 'number' || info.maxOutputTokens === undefined,
      'maxOutputTokens 应为 number | undefined',
    )
    assert.ok(
      typeof info.contextWindow === 'number' || info.contextWindow === undefined,
      'contextWindow 应为 number | undefined',
    )
  })

  it('已知模型返回值所有字段均为 number', () => {
    const models = ['gpt-4o', 'claude-sonnet-4-20250514', 'deepseek-r1', 'qwen-max']
    for (const model of models) {
      const info: LLMModelInfo = inferModelInfo(model)
      assert.equal(typeof info.maxContextTokens, 'number', `${model} maxContextTokens 应为 number`)
      assert.equal(typeof info.maxOutputTokens, 'number', `${model} maxOutputTokens 应为 number`)
      assert.equal(typeof info.contextWindow, 'number', `${model} contextWindow 应为 number`)
    }
  })

  it('返回值包含可选的 maxContextTokens、maxOutputTokens、contextWindow 字段', () => {
    const info = inferModelInfo('gpt-4o')
    assert.ok('maxContextTokens' in info, '应包含 maxContextTokens 字段')
    assert.ok('maxOutputTokens' in info, '应包含 maxOutputTokens 字段')
    assert.ok('contextWindow' in info, '应包含 contextWindow 字段')
  })
})

// ============================================================================
// 4. OpenAI 客户端 getModelInfo() 三层回退测试
// ============================================================================

describe('OpenAI 客户端 getModelInfo() 三层回退', () => {
  it('第二层回退：API 查询失败时回退到 inferModelInfo', async () => {
    // 动态导入以避免模块加载时构造函数报错
    const { OpenAIClient } = await import('../src/engine/llm/openai-client')

    // 使用假 API Key 构造客户端（API 调用会失败，触发第二层回退）
    const client = new OpenAIClient('sk-test-fake-key-for-unit-test', 'http://localhost:1')

    // API 调用会失败（连接被拒绝），回退到 inferModelInfo
    const info = await client.getModelInfo('gpt-4o')
    assert.equal(info.maxOutputTokens, 16384)
    assert.equal(info.maxContextTokens, 128000)
  })

  it('第三层回退：未知模型使用默认值', async () => {
    const { OpenAIClient } = await import('../src/engine/llm/openai-client')

    const client = new OpenAIClient('sk-test-fake-key-for-unit-test', 'http://localhost:1')

    // API 调用失败 + inferModelInfo 返回默认值
    const info = await client.getModelInfo('totally-unknown-xyz')
    // inferModelInfo 对未知模型返回 { maxContextTokens: 128000, maxOutputTokens: 8192 }
    // OpenAI 客户端第二层检查 maxContextTokens !== undefined，所以会使用 inferModelInfo 的结果
    assert.equal(info.maxOutputTokens, 8192)
    assert.equal(info.maxContextTokens, 128000)
  })
})

// ============================================================================
// 5. Anthropic 客户端 getModelInfo() 回退测试
// ============================================================================

describe('Anthropic 客户端 getModelInfo() 回退', () => {
  it('第二层回退：使用 inferModelInfo 推断已知模型', async () => {
    const { AnthropicClient } = await import('../src/engine/llm/anthropic-client')

    // 使用假 API Key 构造客户端
    const client = new AnthropicClient('sk-ant-fake-key-for-unit-test')

    const info = await client.getModelInfo('claude-sonnet-4-20250514')
    assert.equal(info.maxOutputTokens, 16384)
    assert.equal(info.maxContextTokens, 200000)
  })

  it('第三层回退：未知模型补充默认值', async () => {
    const { AnthropicClient } = await import('../src/engine/llm/anthropic-client')

    const client = new AnthropicClient('sk-ant-fake-key-for-unit-test')

    // Anthropic 客户端对未知模型补充默认值
    const info = await client.getModelInfo('totally-unknown-xyz')
    // inferModelInfo 返回 { maxContextTokens: 128000, maxOutputTokens: 8192 }
    // Anthropic 客户端使用 ?? 运算符，但值已存在所以不会替换
    assert.equal(info.maxOutputTokens, 8192)
    assert.equal(info.maxContextTokens, 128000)
  })

  it('Anthropic 客户端对已知模型不使用默认值覆盖', async () => {
    const { AnthropicClient } = await import('../src/engine/llm/anthropic-client')

    const client = new AnthropicClient('sk-ant-fake-key-for-unit-test')

    const info = await client.getModelInfo('gpt-4o')
    // inferModelInfo 对 gpt-4o 返回 maxOutputTokens: 16384
    // Anthropic 客户端不应覆盖为默认的 8192
    assert.equal(info.maxOutputTokens, 16384)
    assert.equal(info.maxContextTokens, 128000)
  })
})