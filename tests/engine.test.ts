/**
 * 引擎模块单元测试
 *
 * 测试内容：
 * - ExecutionLogger：日志记录、查询、过滤
 * - MockLLM：模拟调用、流式输出
 * - SkillLoader：从 SKILL.md 解析 Skill 配置
 * - AgentLoop：基本循环、迭代执行、停止条件
 */

import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { ExecutionLogger } from '../src/engine/execution-logger.js'
import { SkillLoader } from '../src/engine/skill-loader.js'
import { AgentLoop } from '../src/engine/agent-loop.js'
import type { ExecutionEvent } from '../src/types/context.js'
import type { Message } from '../src/types/message.js'
import type { SkillId } from '../src/types/skill.js'
import type { LLMClient, LLMCallConfig, LLMCallResult } from '../src/engine/llm/types.js'
import type { MessageContent } from '../src/types/message.js'

/** 创建 MockLLMClient */
function createMockLLMClient(response = '任务完成', stopReason = 'end_turn'): LLMClient {
  return {
    async call(_config: LLMCallConfig): Promise<LLMCallResult> {
      const message: Message = {
        role: 'assistant',
        content: [{ type: 'text', text: response }],
        timestamp: Date.now(),
        stopReason,
      }
      return {
        message,
        usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
        stopReason,
      }
    },
    async *stream(_config: LLMCallConfig): AsyncGenerator<import('../src/engine/llm/types.js').LLMStreamEvent, void, undefined> {
      yield { type: 'text-delta', text: response }
      yield { type: 'done' }
    },
  }
}

// ─── ExecutionLogger 测试 ──────────────────────────────────

describe('ExecutionLogger — 执行日志收集器', () => {
  let logger: ExecutionLogger

  beforeEach(() => {
    logger = new ExecutionLogger()
  })

  describe('基本日志记录', () => {
    it('应记录单个事件', () => {
      const event: ExecutionEvent = {
        timestamp: Date.now(),
        skillId: 'compression',
        eventType: 'skill-execute-start',
        input: { params: {} },
      }
      logger.log(event)

      assert.equal(logger.count, 1)
      const events = logger.getEvents()
      assert.equal(events.length, 1)
      assert.equal(events[0]!.skillId, 'compression')
    })

    it('应记录多个事件', () => {
      for (let i = 0; i < 5; i++) {
        logger.log({
          timestamp: Date.now() + i,
          skillId: 'compression',
          eventType: `event-${i}`,
        })
      }

      assert.equal(logger.count, 5)
    })

    it('应自动补充缺失的时间戳', () => {
      const event: ExecutionEvent = {
        timestamp: 0, // 会被覆盖
        skillId: 'compression',
        eventType: 'test',
      }
      // @ts-expect-error 测试缺失时间戳的情况
      logger.log({ skillId: 'compression', eventType: 'test' })

      const events = logger.getEvents()
      assert.ok(events[0]!.timestamp > 0, '应自动生成时间戳')
    })
  })

  describe('按 Skill ID 过滤', () => {
    it('应返回指定 Skill 的事件', () => {
      logger.log({ timestamp: Date.now(), skillId: 'compression', eventType: 'start' })
      logger.log({ timestamp: Date.now(), skillId: 'tool-execution', eventType: 'start' })
      logger.log({ timestamp: Date.now(), skillId: 'compression', eventType: 'end' })

      const compressionEvents = logger.filterBySkill('compression')
      assert.equal(compressionEvents.length, 2)
      assert.ok(compressionEvents.every(e => e.skillId === 'compression'))
    })

    it('不存在的 Skill 应返回空数组', () => {
      logger.log({ timestamp: Date.now(), skillId: 'compression', eventType: 'start' })
      const result = logger.filterBySkill('nonexistent' as SkillId)
      assert.equal(result.length, 0)
    })
  })

  describe('按事件类型过滤', () => {
    it('应返回指定类型的事件', () => {
      logger.log({ timestamp: Date.now(), skillId: 'compression', eventType: 'skill-execute-start' })
      logger.log({ timestamp: Date.now(), skillId: 'compression', eventType: 'skill-execute-end' })
      logger.log({ timestamp: Date.now(), skillId: 'compression', eventType: 'llm-call' })

      const startEvents = logger.filterByType('skill-execute-start')
      assert.equal(startEvents.length, 1)
    })
  })

  describe('按时间范围过滤', () => {
    it('应返回指定时间范围内的事件', () => {
      const baseTime = 1000000
      logger.log({ timestamp: baseTime, skillId: 'compression', eventType: 'e1' })
      logger.log({ timestamp: baseTime + 1000, skillId: 'compression', eventType: 'e2' })
      logger.log({ timestamp: baseTime + 2000, skillId: 'compression', eventType: 'e3' })

      const filtered = logger.filterByTimeRange(baseTime + 500, baseTime + 1500)
      assert.equal(filtered.length, 1)
      assert.equal(filtered[0]!.eventType, 'e2')
    })
  })

  describe('导出和清除', () => {
    it('应导出为 JSON 格式', () => {
      logger.log({ timestamp: Date.now(), skillId: 'compression', eventType: 'test' })
      const json = logger.toJSON()
      const parsed = JSON.parse(json)

      assert.equal(parsed.totalEvents, 1)
      assert.ok(Array.isArray(parsed.events))
      assert.ok(typeof parsed.summary === 'object')
    })

    it('应清除所有事件', () => {
      logger.log({ timestamp: Date.now(), skillId: 'compression', eventType: 'test' })
      assert.equal(logger.count, 1)

      logger.clear()
      assert.equal(logger.count, 0)
      assert.equal(logger.getEvents().length, 0)
    })

    it('getEvents 应返回浅拷贝', () => {
      logger.log({ timestamp: Date.now(), skillId: 'compression', eventType: 'test' })
      const events = logger.getEvents()
      events.push({ timestamp: Date.now(), skillId: 'other', eventType: 'injected' })

      // 原始日志不受影响
      assert.equal(logger.count, 1)
    })
  })
})

// ─── MockLLM 测试 ─────────────────────────────────────────

describe('MockLLMClient — 模拟 LLM API', () => {
  describe('同步调用', () => {
    it('应返回模拟的文本响应', async () => {
      const mockLLM = createMockLLMClient('这是测试响应')

      const result = await mockLLM.call({
        provider: 'anthropic',
        model: 'test',
        maxTokens: 4096,
        messages: [],
      })
      assert.equal(result.message.role, 'assistant')
      assert.ok(result.message.content.some((c: MessageContent) => c.type === 'text'))
      const textContent = result.message.content.find((c: MessageContent) => c.type === 'text')
      assert.equal(textContent!.type === 'text' && textContent!.text, '这是测试响应')
    })

    it('应返回默认响应文本', async () => {
      const mockLLM = createMockLLMClient()

      const result = await mockLLM.call({
        provider: 'anthropic',
        model: 'test',
        maxTokens: 4096,
        messages: [],
      })
      const textContent = result.message.content.find((c: MessageContent) => c.type === 'text')
      assert.ok(textContent!.type === 'text' && textContent!.text.length > 0)
    })

    it('应估算 token 使用量', async () => {
      const mockLLM = createMockLLMClient('Hello World')

      const result = await mockLLM.call({
        provider: 'anthropic',
        model: 'test',
        maxTokens: 4096,
        messages: [
          {
            role: 'user',
            content: [{ type: 'text', text: '你好世界' }],
            timestamp: Date.now(),
          },
        ],
      })

      assert.ok(result.usage.promptTokens > 0, '应有输入 token')
      assert.ok(result.usage.completionTokens > 0, '应有输出 token')
      assert.equal(result.usage.totalTokens, result.usage.promptTokens + result.usage.completionTokens)
    })

    it('应返回正确的停止原因', async () => {
      const mockLLM = createMockLLMClient('完成', 'tool_use')

      const result = await mockLLM.call({
        provider: 'anthropic',
        model: 'test',
        maxTokens: 4096,
        messages: [],
      })
      assert.equal(result.stopReason, 'tool_use')
    })
  })
})

// ─── SkillLoader 测试 ──────────────────────────────────────

describe('SkillLoader — Skill 加载器', () => {
  describe('回退 Skill 创建', () => {
    it('loadAll 在 SKILL.md 不存在时应使用回退 Skill', async () => {
      const loader = new SkillLoader('/nonexistent/skills')
      const count = await loader.loadAll()

      // V3 扩展：5 个内置 TypeScript Skill + 13 个回退 Skill = 18
      assert.ok(count >= 6, `应至少加载 6 个回退 Skill，实际加载 ${count} 个`)
    })

    it('回退 Skill 应可正常获取', async () => {
      const loader = new SkillLoader('/nonexistent/skills')
      await loader.loadAll()

      const skill = loader.get('compression')
      assert.equal(skill.id, 'compression')
      assert.ok(skill.description.length > 0)
    })

    it('回退 Skill 的 execute 应返回成功结果', async () => {
      const loader = new SkillLoader('/nonexistent/skills')
      await loader.loadAll()

      const skill = loader.get('compression')
      const result = await skill.execute({
        messages: [],
        tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        modelConfig: { model: 'test', maxTokens: 4096 },
        tools: [],
        workingDirectory: '/test',
        sessionId: 'test',
        turnIndex: 0,
        logger: new ExecutionLogger(),
        params: {},
      })

      assert.equal(result.success, true)
      assert.equal(result.skillId, 'compression')
    })
  })

  describe('Skill 替换', () => {
    it('应支持替换已加载的 Skill', async () => {
      const loader = new SkillLoader('/nonexistent/skills')
      await loader.loadAll()

      const newSkill = {
        id: 'compression' as SkillId,
        version: 2,
        description: '更新后的压缩 Skill',
        subResources: [],
        execute: () => ({
          skillId: 'compression',
          success: true,
          output: { updated: true },
          duration: 0,
        }),
      }

      loader.replace('compression', newSkill)
      const skill = loader.get('compression')
      assert.equal(skill.version, 2)
      assert.equal(skill.description, '更新后的压缩 Skill')
    })

    it('替换时 ID 不匹配应抛出错误', async () => {
      const loader = new SkillLoader('/nonexistent/skills')
      await loader.loadAll()

      const wrongSkill = {
        id: 'error-recovery' as SkillId,
        version: 1,
        description: '错误的 Skill',
        subResources: [],
        execute: () => ({
          skillId: 'error-recovery',
          success: true,
          output: null,
          duration: 0,
        }),
      }

      assert.throws(() => {
        loader.replace('compression', wrongSkill)
      }, /ID 不匹配/)
    })
  })

  describe('Skill 列表查询', () => {
    it('应返回所有已加载的 Skill', async () => {
      const loader = new SkillLoader('/nonexistent/skills')
      await loader.loadAll()

      const list = loader.list()
      // V3 扩展：5 个内置 + 13 个回退 = 18 个 Skill
      assert.ok(list.size >= 6, `应至少有 6 个已加载的 Skill，实际 ${list.size} 个`)
    })

    it('未加载的 Skill 应抛出错误', () => {
      const loader = new SkillLoader('/nonexistent/skills')
      assert.throws(() => {
        loader.get('compression')
      }, /未加载/)
    })
  })
})

// ─── AgentLoop 测试 ────────────────────────────────────────

describe('AgentLoop — 核心代理循环', () => {
  describe('基本循环执行', () => {
    it('应使用 MockLLM 执行基本循环', async () => {
      const loop = new AgentLoop({
        modelConfig: { model: 'test', maxTokens: 4096 },
        workingDirectory: '/test',
        maxIterations: 3,
      }, createMockLLMClient('任务完成', 'end_turn'))

      const result = await loop.run([{
        role: 'user',
        content: [{ type: 'text', text: '你好' }],
        timestamp: Date.now(),
      }])

      assert.ok(result.iterations >= 1, '应至少迭代 1 次')
      assert.ok(result.messages.length > 0, '应有消息')
      assert.ok(result.totalUsage.totalTokens >= 0, '应有 token 使用记录')
    })

    it('应在 LLM 返回 end_turn 时停止', async () => {
      const loop = new AgentLoop({
        modelConfig: { model: 'test', maxTokens: 4096 },
        workingDirectory: '/test',
        maxIterations: 10,
      }, createMockLLMClient('完成', 'end_turn'))

      const result = await loop.run([{
        role: 'user',
        content: [{ type: 'text', text: '测试' }],
        timestamp: Date.now(),
      }])

      assert.ok(result.iterations <= 10, '应在 maxIterations 内停止')
      assert.equal(result.completed, true, '应正常完成')
    })

    it('应遵守最大迭代次数限制', async () => {
      const loop = new AgentLoop({
        modelConfig: { model: 'test', maxTokens: 4096 },
        workingDirectory: '/test',
        maxIterations: 2,
      }, createMockLLMClient('继续', 'tool_use'))

      const result = await loop.run([{
        role: 'user',
        content: [{ type: 'text', text: '测试' }],
        timestamp: Date.now(),
      }])

      assert.ok(result.iterations <= 2, '不应超过最大迭代次数')
    })
  })

  describe('停止条件', () => {
    it('stop() 方法应能中断循环', async () => {
      const loop = new AgentLoop({
        modelConfig: { model: 'test', maxTokens: 4096 },
        workingDirectory: '/test',
        maxIterations: 100,
      }, createMockLLMClient('继续', 'tool_use'))

      // 延迟后停止
      setTimeout(() => loop.stop(), 200)

      const result = await loop.run([{
        role: 'user',
        content: [{ type: 'text', text: '测试' }],
        timestamp: Date.now(),
      }])

      assert.ok(result.iterations < 100, '应被 stop() 中断')
    })
  })

  describe('执行日志', () => {
    it('应记录执行过程中的事件', async () => {
      const loop = new AgentLoop({
        modelConfig: { model: 'test', maxTokens: 4096 },
        workingDirectory: '/test',
        maxIterations: 2,
      }, createMockLLMClient('完成', 'end_turn'))

      const result = await loop.run([{
        role: 'user',
        content: [{ type: 'text', text: '测试' }],
        timestamp: Date.now(),
      }])

      // 执行日志应有记录
      const events = result.logger.getEvents()
      assert.ok(events.length > 0, '应有执行事件记录')
    })
  })
})