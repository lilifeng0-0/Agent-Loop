/**
 * Skill Compose 协议 单元测试
 *
 * 测试内容：
 * - SkillComposer 组合创建
 * - 串行步骤执行
 * - 并行步骤执行
 * - 条件分支步骤执行
 * - 管道传递步骤执行
 * - 错误策略（fail-fast / fail-safe / fallback）
 * - 预定义组合模板
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { SkillComposer } from '../../src/engine/skill-compose.js'
import type {
  SkillComposeConfig,
  ComposeResult,
} from '../../src/engine/skill-compose.js'
import type { StrategySkill, SkillId } from '../../src/types/skill.js'
import type { SkillContext, SkillResult } from '../../src/types/context.js'

/** 创建模拟 Skill */
function createMockSkill(
  id: SkillId,
  behavior: 'success' | 'fail' | 'delay' = 'success',
  output?: unknown,
): StrategySkill {
  return {
    id,
    version: 1,
    description: `Mock ${id}`,
    subResources: [],
    async execute(context: SkillContext): Promise<SkillResult> {
      if (behavior === 'delay') {
        await new Promise(resolve => setTimeout(resolve, 100))
      }

      if (behavior === 'fail') {
        return {
          skillId: id,
          success: false,
          output: null,
          duration: 10,
          error: {
            code: 'MOCK_ERROR',
            message: `Mock ${id} failed`,
            recoverable: true,
          },
        }
      }

      return {
        skillId: id,
        success: true,
        output: output ?? { from: id, params: context.params },
        duration: 10,
      }
    },
  }
}

/** 创建包含多个模拟 Skill 的注册表 */
function createMockRegistry(): Map<SkillId, StrategySkill> {
  const registry = new Map<SkillId, StrategySkill>()
  registry.set('compression', createMockSkill('compression', 'success', { messages: [] }))
  registry.set('system-prompt', createMockSkill('system-prompt', 'success', { prompt: 'test prompt' }))
  registry.set('permission', createMockSkill('permission', 'success', { allowed: ['bash'] }))
  registry.set('tool-execution', createMockSkill('tool-execution', 'success', { results: [] }))
  registry.set('error-recovery', createMockSkill('error-recovery', 'success', { recovered: true }))
  registry.set('message-postprocess', createMockSkill('message-postprocess', 'success', { messages: [] }))
  return registry
}

/** 创建测试用 SkillContext */
function createTestContext(): SkillContext {
  return {
    messages: [],
    tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    modelConfig: { model: 'test', maxTokens: 8192 },
    tools: [],
    workingDirectory: '/test',
    sessionId: 'test-session',
    turnIndex: 0,
    logger: { log: () => {}, getEvents: () => [] },
    params: {},
  }
}

describe('SkillComposer — Skill 组合协议', () => {
  describe('串行步骤', () => {
    it('应按顺序执行所有 Skill', async () => {
      const registry = createMockRegistry()
      const composer = new SkillComposer(registry)

      const config: SkillComposeConfig = {
        id: 'sequential-test',
        description: '串行测试',
        steps: [
          { type: 'sequential', skillIds: ['compression', 'system-prompt'] },
        ],
      }

      const skill = composer.compose(config)
      const result = await skill.execute(createTestContext())

      assert.equal(result.success, true)
      assert.ok(result.output)
    })

    it('fail-fast 策略下某 Skill 失败应中止', async () => {
      const registry = createMockRegistry()
      registry.set('failing-skill', createMockSkill('failing-skill' as SkillId, 'fail'))

      const composer = new SkillComposer(registry)

      const config: SkillComposeConfig = {
        id: 'sequential-fail-fast',
        description: '串行 fail-fast 测试',
        steps: [
          { type: 'sequential', skillIds: ['failing-skill' as SkillId, 'compression'], errorStrategy: 'fail-fast' },
        ],
      }

      const skill = composer.compose(config)
      const result = await skill.execute(createTestContext())

      assert.equal(result.success, false)
    })

    it('fail-safe 策略下某 Skill 失败应继续', async () => {
      const registry = createMockRegistry()
      registry.set('failing-skill', createMockSkill('failing-skill' as SkillId, 'fail'))

      const composer = new SkillComposer(registry)

      const config: SkillComposeConfig = {
        id: 'sequential-fail-safe',
        description: '串行 fail-safe 测试',
        steps: [
          { type: 'sequential', skillIds: ['failing-skill' as SkillId, 'compression'], errorStrategy: 'fail-safe' },
        ],
      }

      const skill = composer.compose(config)
      const result = await skill.execute(createTestContext())

      // fail-safe 下整体可能不成功，但不会中止
      assert.ok(result.output)
    })
  })

  describe('并行步骤', () => {
    it('应同时执行所有 Skill', async () => {
      const registry = createMockRegistry()
      const composer = new SkillComposer(registry)

      const config: SkillComposeConfig = {
        id: 'parallel-test',
        description: '并行测试',
        steps: [
          { type: 'parallel', skillIds: ['compression', 'system-prompt'] },
        ],
      }

      const skill = composer.compose(config)
      const result = await skill.execute(createTestContext())

      assert.equal(result.success, true)
      assert.ok(result.output)
      const output = result.output as Record<string, unknown>
      assert.ok(output['compression'])
      assert.ok(output['system-prompt'])
    })
  })

  describe('条件分支步骤', () => {
    it('条件为 true 时应执行 ifBranch', async () => {
      const registry = createMockRegistry()
      const composer = new SkillComposer(registry)

      const config: SkillComposeConfig = {
        id: 'conditional-true-test',
        description: '条件 true 测试',
        steps: [
          {
            type: 'conditional',
            predicate: () => true,
            ifBranch: 'compression',
            elseBranch: 'system-prompt',
          },
        ],
      }

      const skill = composer.compose(config)
      const result = await skill.execute(createTestContext())

      assert.equal(result.success, true)
      const output = result.output as Record<string, unknown>
      assert.ok(output['compression'])
    })

    it('条件为 false 时应执行 elseBranch', async () => {
      const registry = createMockRegistry()
      const composer = new SkillComposer(registry)

      const config: SkillComposeConfig = {
        id: 'conditional-false-test',
        description: '条件 false 测试',
        steps: [
          {
            type: 'conditional',
            predicate: () => false,
            ifBranch: 'compression',
            elseBranch: 'system-prompt',
          },
        ],
      }

      const skill = composer.compose(config)
      const result = await skill.execute(createTestContext())

      assert.equal(result.success, true)
      const output = result.output as Record<string, unknown>
      assert.ok(output['system-prompt'])
    })

    it('条件为 false 且无 elseBranch 时应成功', async () => {
      const registry = createMockRegistry()
      const composer = new SkillComposer(registry)

      const config: SkillComposeConfig = {
        id: 'conditional-no-else-test',
        description: '条件无 else 测试',
        steps: [
          {
            type: 'conditional',
            predicate: () => false,
            ifBranch: 'compression',
          },
        ],
      }

      const skill = composer.compose(config)
      const result = await skill.execute(createTestContext())

      assert.equal(result.success, true)
    })
  })

  describe('管道传递步骤', () => {
    it('前序 Skill 的输出应注入后序 Skill 的参数', async () => {
      const registry = createMockRegistry()
      const composer = new SkillComposer(registry)

      const config: SkillComposeConfig = {
        id: 'pipeline-test',
        description: '管道传递测试',
        steps: [
          {
            type: 'pipeline',
            skillIds: ['compression', 'system-prompt'],
            inputKey: '_pipelineInput',
          },
        ],
      }

      const skill = composer.compose(config)
      const result = await skill.execute(createTestContext())

      assert.equal(result.success, true)
    })
  })

  describe('Skill 未找到', () => {
    it('应返回 SKILL_NOT_FOUND 错误', async () => {
      const registry = new Map<SkillId, StrategySkill>()
      const composer = new SkillComposer(registry)

      const config: SkillComposeConfig = {
        id: 'not-found-test',
        description: 'Skill 未找到测试',
        steps: [
          { type: 'sequential', skillIds: ['compression' as SkillId] },
        ],
      }

      const skill = composer.compose(config)
      const result = await skill.execute(createTestContext())

      assert.equal(result.success, false)
    })
  })

  describe('组合 Skill 属性', () => {
    it('组合 Skill 应有正确的 id 和 description', () => {
      const composer = new SkillComposer(new Map())

      const config: SkillComposeConfig = {
        id: 'test-compose',
        description: '测试组合',
        steps: [],
      }

      const skill = composer.compose(config)

      assert.equal(skill.id, 'test-compose')
      assert.equal(skill.description, '测试组合')
      assert.equal(skill.version, 1)
    })
  })
})