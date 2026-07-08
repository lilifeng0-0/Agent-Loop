/**
 * 真实 LLM 联调测试
 *
 * 前提：需要环境变量 ANTHROPIC_API_KEY 或 OPENAI_API_KEY
 * 如果没有 API Key，测试应该 skip（不是 fail）
 *
 * 测试内容：
 * - Anthropic 客户端：非流式调用、流式调用、工具调用
 * - OpenAI 客户端：非流式调用、流式调用、function calling
 * - Agent Loop + 真实 LLM：执行一个简单任务
 * - 进化引擎 + 真实 LLM：归因分类、诊断、Patch 生成
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { AnthropicClient } from '../src/engine/llm/anthropic-client.js'
import { OpenAIClient } from '../src/engine/llm/openai-client.js'
import { createLLMClient } from '../src/engine/llm/client-factory.js'
import { AgentLoop } from '../src/engine/agent-loop.js'
import { LLMAttributionClassifier } from '../src/evolution/attribution/llm-classifier.js'
import { LLMFailureDiagnostician } from '../src/evolution/diagnosis/llm-diagnostician.js'
import { LLMPatchGenerator } from '../src/evolution/patch/llm-generator.js'
import type { FeedbackSignal } from '../src/types/feedback.js'
import type { FailureLog } from '../src/types/diagnosis.js'
import type { AttributionResult } from '../src/types/attribution.js'
import type { Diagnosis } from '../src/types/diagnosis.js'
import type { StrategySkill } from '../src/types/skill.js'
import type { LLMCallConfig } from '../src/engine/llm/types.js'

// ─── 辅助函数 ───────────────────────────────────────────────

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

// ─── Anthropic 客户端测试 ───────────────────────────────────

const hasAnthropicKey = !!process.env.ANTHROPIC_API_KEY

if (hasAnthropicKey) {
  describe('Anthropic 客户端 — 真实 LLM 联调', () => {
    const client = new AnthropicClient()

    describe('非流式调用', () => {
      it('应成功调用 Anthropic API 并返回文本响应', async () => {
        const config: LLMCallConfig = {
          provider: 'anthropic',
          model: 'claude-sonnet-4-20250514',
          maxTokens: 100,
          messages: [
            {
              role: 'user',
              content: [{ type: 'text', text: '请用一句话回答：1+1等于几？' }],
              timestamp: Date.now(),
            },
          ],
        }

        const result = await client.call(config)

        assert.equal(result.message.role, 'assistant')
        assert.ok(result.message.content.length > 0, '应有内容')
        const textContent = result.message.content.find(c => c.type === 'text')
        assert.ok(textContent, '应有文本内容')
        assert.ok(result.usage.totalTokens > 0, '应有 token 使用量')
      })
    })

    describe('流式调用', () => {
      it('应成功进行流式调用并逐步接收内容', async () => {
        const config: LLMCallConfig = {
          provider: 'anthropic',
          model: 'claude-sonnet-4-20250514',
          maxTokens: 100,
          messages: [
            {
              role: 'user',
              content: [{ type: 'text', text: '请说"你好"' }],
              timestamp: Date.now(),
            },
          ],
        }

        const events = []
        for await (const event of client.stream(config)) {
          events.push(event)
        }

        // 应至少有 text-delta 和 done 事件
        assert.ok(events.length > 0, '应有流式事件')
        assert.ok(events.some(e => e.type === 'text-delta'), '应有 text-delta 事件')
        assert.ok(events.some(e => e.type === 'done'), '应有 done 事件')
      })
    })

    describe('工具调用', () => {
      it('应支持工具调用', async () => {
        const config: LLMCallConfig = {
          provider: 'anthropic',
          model: 'claude-sonnet-4-20250514',
          maxTokens: 200,
          messages: [
            {
              role: 'user',
              content: [{ type: 'text', text: '请使用 bash 工具执行 echo hello' }],
              timestamp: Date.now(),
            },
          ],
          tools: [{
            name: 'bash',
            description: '执行 shell 命令',
            inputSchema: {
              type: 'object',
              properties: {
                command: { type: 'string', description: '要执行的命令' },
              },
              required: ['command'],
            },
          }],
        }

        const result = await client.call(config)

        // 应包含工具调用
        const toolUse = result.message.content.find(c => c.type === 'tool_use')
        assert.ok(toolUse, '应包含工具调用')
        if (toolUse && toolUse.type === 'tool_use') {
          assert.equal(toolUse.name, 'bash')
        }
      })
    })
  })
}

// ─── OpenAI 客户端测试 ──────────────────────────────────────

const hasOpenAIKey = !!process.env.OPENAI_API_KEY

if (hasOpenAIKey) {
  describe('OpenAI 客户端 — 真实 LLM 联调', () => {
    const client = new OpenAIClient()

    describe('非流式调用', () => {
      it('应成功调用 OpenAI API 并返回文本响应', async () => {
        const config: LLMCallConfig = {
          provider: 'openai',
          model: 'gpt-4o-mini',
          maxTokens: 100,
          messages: [
            {
              role: 'user',
              content: [{ type: 'text', text: '请用一句话回答：1+1等于几？' }],
              timestamp: Date.now(),
            },
          ],
        }

        const result = await client.call(config)

        assert.equal(result.message.role, 'assistant')
        assert.ok(result.message.content.length > 0)
        const textContent = result.message.content.find(c => c.type === 'text')
        assert.ok(textContent, '应有文本内容')
        assert.ok(result.usage.totalTokens > 0)
      })
    })

    describe('流式调用', () => {
      it('应成功进行流式调用', async () => {
        const config: LLMCallConfig = {
          provider: 'openai',
          model: 'gpt-4o-mini',
          maxTokens: 100,
          messages: [
            {
              role: 'user',
              content: [{ type: 'text', text: '请说"你好"' }],
              timestamp: Date.now(),
            },
          ],
        }

        const events = []
        for await (const event of client.stream(config)) {
          events.push(event)
        }

        assert.ok(events.length > 0)
        assert.ok(events.some(e => e.type === 'text-delta'))
        assert.ok(events.some(e => e.type === 'done'))
      })
    })

    describe('Function Calling', () => {
      it('应支持 function calling', async () => {
        const config: LLMCallConfig = {
          provider: 'openai',
          model: 'gpt-4o-mini',
          maxTokens: 200,
          messages: [
            {
              role: 'user',
              content: [{ type: 'text', text: '请使用 bash 工具执行 echo hello' }],
              timestamp: Date.now(),
            },
          ],
          tools: [{
            name: 'bash',
            description: '执行 shell 命令',
            inputSchema: {
              type: 'object',
              properties: {
                command: { type: 'string', description: '要执行的命令' },
              },
              required: ['command'],
            },
          }],
        }

        const result = await client.call(config)

        const toolUse = result.message.content.find(c => c.type === 'tool_use')
        assert.ok(toolUse, '应包含工具调用')
        if (toolUse && toolUse.type === 'tool_use') {
          assert.equal(toolUse.name, 'bash')
        }
      })
    })
  })
}

// ─── 客户端工厂测试 ─────────────────────────────────────────

describe('createLLMClient — 客户端工厂', () => {
  it('不支持的 Provider 应抛出错误', () => {
    assert.throws(() => {
      createLLMClient('unsupported' as any)
    }, /不支持/)
  })

  if (hasAnthropicKey) {
    it('应创建 Anthropic 客户端', () => {
      const client = createLLMClient('anthropic')
      assert.ok(client)
    })
  }

  if (hasOpenAIKey) {
    it('应创建 OpenAI 客户端', () => {
      const client = createLLMClient('openai')
      assert.ok(client)
    })
  }
})

// ─── Agent Loop + 真实 LLM 测试 ────────────────────────────

if (hasAnthropicKey) {
  describe('Agent Loop + 真实 LLM', () => {
    it('应使用真实 LLM 执行简单任务', async () => {
      const anthropicClient = new AnthropicClient()

      const loop = new AgentLoop({
        modelConfig: { model: 'claude-sonnet-4-20250514', maxTokens: 200 },
        workingDirectory: process.cwd(),
        maxIterations: 2,
        provider: 'anthropic',
        stream: false,
      }, anthropicClient)

      const result = await loop.run([{
        role: 'user',
        content: [{ type: 'text', text: '请用一句话回答：天空是什么颜色的？' }],
        timestamp: Date.now(),
      }])

      assert.ok(result.iterations >= 1, '应至少迭代 1 次')
      assert.ok(result.messages.length > 0, '应有消息')
      assert.ok(result.completed, '应正常完成')
      assert.ok(result.totalUsage.totalTokens > 0, '应有 token 使用')
    })
  })
}

// ─── 进化引擎 + 真实 LLM 测试 ──────────────────────────────

if (hasAnthropicKey) {
  describe('进化引擎 + 真实 LLM', () => {
    const client = new AnthropicClient()

    describe('LLMAttributionClassifier — 归因分类', () => {
      it('应使用真实 LLM 进行归因分类', async () => {
        const classifier = new LLMAttributionClassifier({
          client,
          provider: 'anthropic',
          model: 'claude-sonnet-4-20250514',
        })

        const signal = makeSignal({ type: 'context-lost' })
        const result = await classifier.classify(signal, [])

        // 不管 LLM 怎么回答，结果都应该是有效的
        assert.ok(['skill-changing', 'execution-lapse'].includes(result.type), '归因类型应有效')
        assert.ok(result.confidence >= 0 && result.confidence <= 1, '置信度应在 0-1 范围')
        assert.ok(result.reasoning.length > 0, '应有推理过程')
      })
    })

    describe('LLMFailureDiagnostician — 失败诊断', () => {
      it('应使用真实 LLM 进行失败诊断', async () => {
        const diagnostician = new LLMFailureDiagnostician({
          client,
          provider: 'anthropic',
          model: 'claude-sonnet-4-20250514',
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
          failure: '压缩策略丢失了关键上下文信息，阈值配置不当',
          input: {},
          output: {},
          events: [],
          attribution,
        }

        const result = await diagnostician.diagnose(failureLog)

        // 诊断结果应为 null（execution-lapse）或有效的 Diagnosis
        if (result !== null) {
          assert.ok(result.skillId, '应有 skillId')
          assert.ok(result.problem.length > 0, '应有问题描述')
          assert.ok(result.severity >= 1 && result.severity <= 5, '严重程度应在 1-5 范围')
        }
      })
    })

    describe('LLMPatchGenerator — Patch 生成', () => {
      it('应使用真实 LLM 生成 Patch', async () => {
        const generator = new LLMPatchGenerator({
          client,
          provider: 'anthropic',
          model: 'claude-sonnet-4-20250514',
          learningRate: 0.3,
        })

        const diagnosis: Diagnosis = {
          id: 'test-diag',
          skillId: 'compression',
          problem: '压缩阈值配置不当，导致上下文丢失',
          category: 'threshold-misconfigured',
          severity: 3,
          suggestedFix: '调整压缩阈值参数',
          evidence: [],
          feedbackSignals: [],
        }

        const currentSkill: StrategySkill = {
          id: 'compression',
          version: 1,
          description: '管理对话上下文窗口，防止超出 token 限制',
          subResources: ['strategies/budget.md', 'strategies/snip.md'],
          execute: () => ({ skillId: 'compression', success: true, output: null, duration: 0 }),
        }

        const patch = await generator.generate(diagnosis, currentSkill)

        assert.ok(patch.id, 'Patch 应有 ID')
        assert.equal(patch.skillId, 'compression')
        assert.ok(patch.changes.length > 0, 'Patch 应有修改内容')
        assert.ok(patch.editMagnitude >= 0 && patch.editMagnitude <= 1, '修改幅度应在 0-1 范围')
      })
    })
  })
}
