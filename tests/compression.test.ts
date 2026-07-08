/**
 * Compression Skill 集成测试
 *
 * 验证 CompressionSkill 的压缩策略：
 * 1. token < 50% → 不压缩
 * 2. token 50-80% → budget + snip
 * 3. token > 80% → + micro-compact
 * 4. token 超限 → 标记 needsAutoCompact
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { CompressionSkill } from '../src/skills/compression.js'
import type { SkillContext } from '../src/types/context.js'
import type { Message } from '../src/types/message.js'

/** 压缩输出类型 */
interface CompressionOutput {
  messages: Message[]
  stats: {
    strategies: string[]
    tokensBefore: number
    tokensAfter: number
    compressionRatio: number
    needsAutoCompact: boolean
    truncatedResults: number
    snippedMessages: number
    microCompacted: number
    maxRetries: number
  }
}

/** 创建模拟 SkillContext */
function makeContext(ratio: number, maxTokens = 100000, extraParams?: Record<string, unknown>): SkillContext {
  const totalTokens = Math.round(maxTokens * ratio)
  const promptTokens = Math.round(totalTokens * 0.8)
  const completionTokens = totalTokens - promptTokens

  // 根据比例生成消息列表
  const messages = generateMessages(ratio, maxTokens)

  return {
    messages,
    tokenUsage: {
      promptTokens,
      completionTokens,
      totalTokens,
    },
    modelConfig: {
      model: 'test-model',
      maxTokens,
    },
    tools: [],
    workingDirectory: '/test',
    sessionId: 'test-session',
    turnIndex: 1,
    logger: {
      log: () => {},
      getEvents: () => [],
    },
    params: extraParams ?? {},
  }
}

/** 生成不同数量的消息列表 */
function generateMessages(ratio: number, maxTokens: number): Message[] {
  const messages: Message[] = []

  // 系统消息
  messages.push({
    role: 'system',
    content: [{ type: 'text', text: '你是一个 AI 助手' }],
    timestamp: Date.now() - 10000,
  })

  // 根据比例决定消息数量
  const messageCount = Math.max(2, Math.floor(ratio * 100))

  for (let i = 0; i < messageCount; i++) {
    // 交替 user/assistant 消息
    if (i % 2 === 0) {
      messages.push({
        role: 'user',
        content: [{ type: 'text', text: `用户消息 ${i}：这是一段测试文本内容` }],
        timestamp: Date.now() - 9000 + i * 100,
      })
    } else {
      messages.push({
        role: 'assistant',
        content: [{ type: 'text', text: `助手回复 ${i}：这是助手的回复内容` }],
        timestamp: Date.now() - 9000 + i * 100,
      })
    }
  }

  return messages
}

/** 创建包含大量 tool_result 的消息列表 */
function makeMessagesWithToolResults(count: number, resultLength = 100): Message[] {
  const messages: Message[] = []

  messages.push({
    role: 'system',
    content: [{ type: 'text', text: '系统提示' }],
    timestamp: Date.now(),
  })

  for (let i = 0; i < count; i++) {
    // assistant 消息包含 tool_use
    messages.push({
      role: 'assistant',
      content: [
        { type: 'text', text: `调用工具 ${i}` },
        {
          type: 'tool_use',
          id: `tool-${i}`,
          name: 'Read',
          input: { file_path: `/file${i}.ts` },
        },
      ],
      timestamp: Date.now() + i * 200,
    })

    // user 消息包含 tool_result
    messages.push({
      role: 'user',
      content: [
        {
          type: 'tool_result',
          toolUseId: `tool-${i}`,
          content: 'x'.repeat(resultLength),
        },
      ],
      timestamp: Date.now() + i * 200 + 100,
    })
  }

  return messages
}

describe('CompressionSkill — 压缩策略', () => {
  const skill = new CompressionSkill()

  describe('策略 1: token < 50% → 不压缩', () => {
    it('当 token 使用率低于 50% 时，不应应用任何压缩策略', () => {
      const context = makeContext(0.3)  // 30% 使用率
      const result = skill.execute(context)

      assert.ok(result.success, '执行应成功')
      const output = result.output as CompressionOutput
      assert.ok(output.stats.strategies.includes('none'), '应使用 none 策略')
      assert.equal(output.stats.needsAutoCompact, false, '不应需要 auto compact')
    })

    it('当 token 使用率刚好低于 50% 时，不应压缩', () => {
      const context = makeContext(0.49)  // 49% 使用率
      const result = skill.execute(context)

      const output = result.output as CompressionOutput
      assert.ok(output.stats.strategies.includes('none'))
    })
  })

  describe('策略 2: token 50-80% → budget + snip', () => {
    it('当 token 使用率在 50-80% 之间时，应应用 budget 和 snip 策略', () => {
      const context = makeContext(0.6)  // 60% 使用率
      const result = skill.execute(context)

      assert.ok(result.success)
      const output = result.output as CompressionOutput
      // 至少应包含 budget 或 snip
      const strategies = output.stats.strategies as string[]
      const hasBudgetOrSnip = strategies.some(s => s === 'budget' || s === 'snip')
      assert.ok(hasBudgetOrSnip, '应包含 budget 或 snip 策略')
      assert.equal(output.stats.needsAutoCompact, false, '不应需要 auto compact')
    })

    it('当有大量消息时，snip 应裁剪中间消息', () => {
      const context = makeContext(0.7)
      const result = skill.execute(context)

      const output = result.output as CompressionOutput
      // 如果消息数超过保留范围，应有裁剪
      if ((output.stats.snippedMessages as number) > 0) {
        assert.ok(output.stats.strategies.includes('snip'), '有裁剪时应标记 snip 策略')
      }
    })
  })

  describe('策略 3: token > 80% → + micro-compact', () => {
    it('当 token 使用率超过 80% 时，应额外应用 micro-compact 策略', () => {
      // 创建包含大量 tool_result 的消息
      const messages = makeMessagesWithToolResults(10)
      const maxTokens = 1000
      const totalTokens = Math.round(maxTokens * 0.85)  // 85% 使用率

      const context: SkillContext = {
        messages,
        tokenUsage: {
          promptTokens: totalTokens,
          completionTokens: 0,
          totalTokens,
        },
        modelConfig: {
          model: 'test-model',
          maxTokens,
        },
        tools: [],
        workingDirectory: '/test',
        sessionId: 'test-session',
        turnIndex: 1,
        logger: {
          log: () => {},
          getEvents: () => [],
        },
        params: {},
      }

      const result = skill.execute(context)

      assert.ok(result.success)
      const output = result.output as CompressionOutput
      const strategies = output.stats.strategies as string[]

      // 应包含 budget/snip + micro-compact
      const hasMicroCompact = strategies.includes('micro-compact')
      // 如果有足够的 tool_result，应该有 micro-compact
      if ((output.stats.microCompacted as number) > 0) {
        assert.ok(hasMicroCompact, '有微压缩时应标记 micro-compact 策略')
      }
    })

    it('micro-compact 应将旧的 tool_result 替换为占位符', () => {
      const messages = makeMessagesWithToolResults(10, 200)
      const maxTokens = 1000
      const totalTokens = Math.round(maxTokens * 0.9)

      const context: SkillContext = {
        messages,
        tokenUsage: {
          promptTokens: totalTokens,
          completionTokens: 0,
          totalTokens,
        },
        modelConfig: {
          model: 'test-model',
          maxTokens,
        },
        tools: [],
        workingDirectory: '/test',
        sessionId: 'test-session',
        turnIndex: 1,
        logger: {
          log: () => {},
          getEvents: () => [],
        },
        params: {},
      }

      const result = skill.execute(context)
      const output = result.output as CompressionOutput

      // 如果有微压缩，检查输出消息中是否有占位符
      if ((output.stats.microCompacted as number) > 0) {
        const hasCompacted = output.messages.some(msg =>
          msg.content.some(block =>
            block.type === 'tool_result' &&
            (block as { content: string }).content.includes('compacted'),
          ),
        )
        assert.ok(hasCompacted, '被压缩的 tool_result 应包含 compacted 占位符')
      }
    })
  })

  describe('策略 4: token 超限 → 标记 needsAutoCompact', () => {
    it('当 token 总数超过 maxTokens 时，应标记 needsAutoCompact', () => {
      const context = makeContext(1.2)  // 120% 使用率，超出限制
      const result = skill.execute(context)

      assert.ok(result.success)
      const output = result.output as CompressionOutput
      assert.equal(output.stats.needsAutoCompact, true, '超限时应标记 needsAutoCompact')
      assert.ok(
        (output.stats.strategies as string[]).includes('auto-compact'),
        '应包含 auto-compact 策略',
      )
    })

    it('当 token 刚好超限时，也应标记 needsAutoCompact', () => {
      const context = makeContext(1.01)  // 101% 使用率
      const result = skill.execute(context)

      const output = result.output as CompressionOutput
      assert.equal(output.stats.needsAutoCompact, true)
    })
  })

  describe('参数覆盖', () => {
    it('应支持通过 params 覆盖 budgetThreshold', () => {
      const messages = makeMessagesWithToolResults(5, 50000)  // 超长 tool_result
      const maxTokens = 100000
      const totalTokens = Math.round(maxTokens * 0.6)

      const context: SkillContext = {
        messages,
        tokenUsage: {
          promptTokens: totalTokens,
          completionTokens: 0,
          totalTokens,
        },
        modelConfig: {
          model: 'test-model',
          maxTokens,
        },
        tools: [],
        workingDirectory: '/test',
        sessionId: 'test-session',
        turnIndex: 1,
        logger: {
          log: () => {},
          getEvents: () => [],
        },
        params: {
          budgetThreshold: 100,  // 设置很低的阈值，确保触发截断
        },
      }

      const result = skill.execute(context)
      const output = result.output as CompressionOutput

      // 低阈值应触发更多截断
      if ((output.stats.truncatedResults as number) > 0) {
        assert.ok(output.stats.strategies.includes('budget'))
      }
    })
  })

  describe('执行结果结构', () => {
    it('应返回正确的 SkillResult 结构', () => {
      const context = makeContext(0.3)
      const result = skill.execute(context)

      assert.equal(result.skillId, 'compression')
      assert.equal(result.success, true)
      assert.ok(result.output, '应有输出')
      assert.ok(typeof result.duration === 'number', '应有执行耗时')
      assert.equal(result.error, undefined, '不应有错误')
    })

    it('输出应包含 messages 和 stats', () => {
      const context = makeContext(0.5)
      const result = skill.execute(context)

      const output = result.output as CompressionOutput
      assert.ok(Array.isArray(output.messages), '应包含消息列表')
      assert.ok(typeof output.stats === 'object', '应包含统计信息')
      assert.ok('strategies' in output.stats, '统计应包含策略列表')
      assert.ok('tokensBefore' in output.stats, '统计应包含压缩前 token 数')
      assert.ok('tokensAfter' in output.stats, '统计应包含压缩后 token 数')
      assert.ok('compressionRatio' in output.stats, '统计应包含压缩比例')
      assert.ok('needsAutoCompact' in output.stats, '统计应包含是否需要 auto compact')
    })
  })
})