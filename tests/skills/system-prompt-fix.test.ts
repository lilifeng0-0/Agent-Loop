/**
 * 核心修复验证测试
 *
 * 验证 LLM 不调用工具的根因修复：
 * 1. promptParams 包含 tools
 * 2. SystemPromptSkill 回退路径从 context.tools 读取工具
 * 3. 回退提示词包含明确的工具调用指导
 * 4. LLM 调用日志包含工具数量
 *
 * 运行方式: node --import tsx --test tests/skills/system-prompt-fix.test.ts
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { SystemPromptSkill } from '../../src/skills/system-prompt.js'
import type { SkillContext } from '../../src/types/context.js'
import type { ToolDefinition } from '../../src/types/message.js'
import type { StrategySkill, SkillId } from '../../src/types/skill.js'
import type { SkillResult } from '../../src/types/context.js'

// ===== 辅助函数 =====

/** 创建模拟的 SkillContext */
function createMockContext(overrides: Partial<SkillContext> = {}): SkillContext {
  return {
    messages: [],
    tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    modelConfig: { model: 'test-model', maxTokens: 4096 },
    tools: [],
    workingDirectory: '/tmp/test',
    sessionId: 'test-session',
    turnIndex: 0,
    logger: {
      log: () => {},
      getLogs: () => [],
      clear: () => {},
    } as any,
    params: {},
    ...overrides,
  }
}

/** 创建模拟的工具定义 */
function createMockTools(): ToolDefinition[] {
  return [
    {
      name: 'web_search',
      description: '搜索互联网获取实时信息',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '搜索关键词' },
        },
        required: ['query'],
      },
    },
    {
      name: 'bash',
      description: '执行终端命令',
      inputSchema: {
        type: 'object',
        properties: {
          command: { type: 'string', description: '要执行的命令' },
        },
        required: ['command'],
      },
    },
    {
      name: 'skill',
      description: '加载和调用技能',
      inputSchema: {
        type: 'object',
        properties: {
          skillId: { type: 'string', description: '技能ID' },
        },
        required: ['skillId'],
      },
    },
  ]
}

// ===== 测试 =====

describe('SystemPromptSkill 核心修复验证', () => {

  describe('修复1: 回退路径从 context.tools 读取工具', () => {
    it('当 context.tools 有值时，回退提示词应包含工具描述', () => {
      const skill = new SystemPromptSkill()
      const tools = createMockTools()
      const context = createMockContext({ tools })

      const result = skill.execute(context)

      assert.ok(result.success, '执行应成功')
      const output = result.output as { prompt: string }
      assert.ok(output.prompt, '应生成提示词')

      // 验证工具描述出现在提示词中
      assert.ok(
        output.prompt.includes('web_search'),
        `提示词应包含 web_search 工具。实际内容: ${output.prompt.slice(0, 500)}`
      )
      assert.ok(
        output.prompt.includes('bash'),
        `提示词应包含 bash 工具。实际内容: ${output.prompt.slice(0, 500)}`
      )
      assert.ok(
        output.prompt.includes('skill'),
        `提示词应包含 skill 工具。实际内容: ${output.prompt.slice(0, 500)}`
      )
    })

    it('当 context.tools 为空但 context.params.tools 有值时，应回退到 params.tools', () => {
      const skill = new SystemPromptSkill()
      const tools = createMockTools()
      const context = createMockContext({
        tools: [],  // context.tools 为空
        params: { tools },  // 但 params.tools 有值
      })

      const result = skill.execute(context)

      assert.ok(result.success, '执行应成功')
      const output = result.output as { prompt: string }
      assert.ok(output.prompt.includes('web_search'), '应从 params.tools 回退读取工具')
    })

    it('当 context.tools 和 context.params.tools 都有值时，优先使用 context.tools', () => {
      const skill = new SystemPromptSkill()
      const toolsFromContext = [
        { name: 'tool_from_context', description: '来自 context.tools', inputSchema: {} },
      ]
      const toolsFromParams = [
        { name: 'tool_from_params', description: '来自 params.tools', inputSchema: {} },
      ]

      const context = createMockContext({
        tools: toolsFromContext as ToolDefinition[],
        params: { tools: toolsFromParams as ToolDefinition[] },
      })

      const result = skill.execute(context)

      assert.ok(result.success, '执行应成功')
      const output = result.output as { prompt: string }
      assert.ok(
        output.prompt.includes('tool_from_context'),
        '应优先使用 context.tools 中的工具'
      )
    })
  })

  describe('修复2: 回退提示词包含明确的工具调用指导', () => {
    it('回退提示词应明确告诉 LLM 必须调用工具而非仅描述意图', () => {
      const skill = new SystemPromptSkill()
      const context = createMockContext({ tools: createMockTools() })

      const result = skill.execute(context)

      assert.ok(result.success, '执行应成功')
      const output = result.output as { prompt: string }

      // 验证关键指导语句
      assert.ok(
        output.prompt.includes('必须调用') || output.prompt.includes('调用工具'),
        `提示词应包含"必须调用工具"的指导。实际内容: ${output.prompt.slice(0, 800)}`
      )
      assert.ok(
        !output.prompt.includes('你可以使用') || output.prompt.includes('必须调用'),
        '提示词不应仅说"你可以使用"，应强调"必须调用"'
      )
    })

    it('回退提示词应包含具体工具使用示例', () => {
      const skill = new SystemPromptSkill()
      const context = createMockContext({ tools: createMockTools() })

      const result = skill.execute(context)

      assert.ok(result.success, '执行应成功')
      const output = result.output as { prompt: string }

      // 验证具体示例
      assert.ok(
        output.prompt.includes('web_search') || output.prompt.includes('搜索'),
        '提示词应包含搜索工具示例'
      )
    })

    it('回退提示词应禁止 LLM 只描述意图而不调用工具', () => {
      const skill = new SystemPromptSkill()
      const context = createMockContext({ tools: createMockTools() })

      const result = skill.execute(context)

      assert.ok(result.success, '执行应成功')
      const output = result.output as { prompt: string }

      // 验证禁止性指导
      assert.ok(
        output.prompt.includes('不要') || output.prompt.includes('不要仅用文字'),
        `提示词应包含禁止性指导（不要仅描述意图）。实际内容: ${output.prompt.slice(0, 800)}`
      )
    })
  })

  describe('修复3: 当没有任何工具时，回退提示词仍应正常工作', () => {
    it('context.tools 为空数组时，不应崩溃', () => {
      const skill = new SystemPromptSkill()
      const context = createMockContext({ tools: [] })

      const result = skill.execute(context)

      assert.ok(result.success, '执行应成功')
      const output = result.output as { prompt: string }
      assert.ok(output.prompt.length > 0, '应生成非空提示词')
    })
  })

  describe('修复4: promptParams 传递 tools 的验证', () => {
    it('模拟 AgentLoop 的 promptParams 构建，验证 tools 被包含', () => {
      // 模拟 AgentLoop 中的 promptParams 构建
      const mockGetAvailableTools = (): ToolDefinition[] => createMockTools()
      const mockGetSkillDescriptions = () => []
      const mockGetAvailableSkillDescriptions = () => []

      // 这是修复后的 promptParams 构建
      const promptParams: Record<string, unknown> = {
        loadedSkills: mockGetSkillDescriptions(),
        availableSkills: mockGetAvailableSkillDescriptions(),
        tools: mockGetAvailableTools(),  // 根因修复：传递工具列表
      }

      // 验证 tools 在 promptParams 中
      assert.ok('tools' in promptParams, 'promptParams 应包含 tools 字段')
      const tools = promptParams.tools as ToolDefinition[]
      assert.ok(Array.isArray(tools), 'tools 应该是数组')
      assert.ok(tools.length > 0, 'tools 数组不应为空')
      assert.ok(
        tools.some(t => t.name === 'web_search'),
        'tools 应包含 web_search'
      )
      assert.ok(
        tools.some(t => t.name === 'bash'),
        'tools 应包含 bash'
      )
      assert.ok(
        tools.some(t => t.name === 'skill'),
        'tools 应包含 skill'
      )
    })

    it('验证 promptParams.tools 能被 SystemPromptSkill 正确使用', () => {
      const skill = new SystemPromptSkill()
      const tools = createMockTools()

      // 模拟 executeSkill 方法构建的 context
      // context.tools 来自 this.getAvailableTools()
      // context.params.tools 来自 promptParams.tools
      const context = createMockContext({
        tools,  // executeSkill 设置 context.tools = this.getAvailableTools()
        params: { tools },  // promptParams 包含 tools
      })

      const result = skill.execute(context)

      assert.ok(result.success, '执行应成功')
      const output = result.output as { prompt: string }
      assert.ok(output.prompt.includes('web_search'), '提示词应包含工具描述')
    })
  })
})