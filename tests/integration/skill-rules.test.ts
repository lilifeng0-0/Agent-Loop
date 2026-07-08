/**
 * SkillRulesIntegration 集成测试
 *
 * 测试内容：
 * - Rules 注入到 SystemPrompt 参数
 * - PromptSections 扩展
 * - CLAUDE.md / DESIGN.md 内容格式化
 * - 元数据传递
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { SkillRulesIntegration } from '../../src/integration/skill-rules.js'
import type { RulesLoadResult } from '../../src/rules/types.js'
import type { ContextInjectionResult } from '../../src/context/types.js'

describe('SkillRulesIntegration — Rules 集成', () => {
  const rulesIntegration = new SkillRulesIntegration()

  /** 创建测试 RulesLoadResult */
  function createRulesResult(overrides: Partial<RulesLoadResult> = {}): RulesLoadResult {
    return {
      mergedText: '规则1\n规则2',
      loadedRules: [
        {
          filePath: '/test/rule1.md',
          priority: 2,
          frontmatter: { description: '项目规则' },
          body: '规则1',
          size: 10,
          includes: [],
        },
      ],
      skippedRules: [],
      duration: 50,
      totalSize: 10,
      ...overrides,
    }
  }

  /** 创建测试 ContextInjectionResult */
  function createContextResult(overrides: Partial<ContextInjectionResult> = {}): ContextInjectionResult {
    const { developMdFiles, ...restOverrides } = overrides
    return {
      claudeMdFiles: [
        {
          type: 'CLAUDE.md',
          filePath: '/test/CLAUDE.md',
          body: 'CLAUDE.md 内容',
          size: 100,
          truncated: false,
        },
      ],
      designMdFiles: [],
      developMdFiles: developMdFiles ?? [],
      injectionText: '<system-reminder>\n[CLAUDE.md]\nCLAUDE.md 内容\n</system-reminder>',
      duration: 30,
      memories: [],
      ...restOverrides,
    }
  }

  describe('injectRulesToPrompt', () => {
    it('应将 Rules 注入到参数中', () => {
      const rulesResult = createRulesResult()
      const contextResult = createContextResult()
      const params: Record<string, unknown> = { existingParam: 'value' }

      const result = rulesIntegration.injectRulesToPrompt(rulesResult, contextResult, params)

      assert.equal(result.rules, '规则1\n规则2')
      assert.equal(result.existingParam, 'value')
    })

    it('应注入 CLAUDE.md 内容', () => {
      const rulesResult = createRulesResult()
      const contextResult = createContextResult()
      const params: Record<string, unknown> = {}

      const result = rulesIntegration.injectRulesToPrompt(rulesResult, contextResult, params)

      assert.ok(result.claudeMd)
    })

    it('应注入 Rules 元数据', () => {
      const rulesResult = createRulesResult()
      const contextResult = createContextResult()
      const params: Record<string, unknown> = {}

      const result = rulesIntegration.injectRulesToPrompt(rulesResult, contextResult, params)

      const metadata = result.rulesMetadata as { loadedCount: number; skippedCount: number; duration: number }
      assert.ok(metadata)
      assert.equal(metadata.loadedCount, 1)
      assert.equal(metadata.skippedCount, 0)
      assert.equal(metadata.duration, 50)
    })

    it('应注入 Context 元数据', () => {
      const rulesResult = createRulesResult()
      const contextResult = createContextResult()
      const params: Record<string, unknown> = {}

      const result = rulesIntegration.injectRulesToPrompt(rulesResult, contextResult, params)

      const metadata = result.contextMetadata as { claudeMdCount: number; designMdLoaded: boolean }
      assert.ok(metadata)
      assert.equal(metadata.claudeMdCount, 1)
      assert.equal(metadata.designMdLoaded, false)
    })

    it('DESIGN.md 存在时 designMdLoaded 应为 true', () => {
      const rulesResult = createRulesResult()
      const contextResult = createContextResult({
        designMdFiles: [
          {
            type: 'DESIGN.md',
            filePath: '/test/DESIGN.md',
            body: 'DESIGN.md 内容',
            size: 200,
            truncated: false,
          },
        ],
      })
      const params: Record<string, unknown> = {}

      const result = rulesIntegration.injectRulesToPrompt(rulesResult, contextResult, params)

      const metadata = result.contextMetadata as { claudeMdCount: number; designMdLoaded: boolean }
      assert.equal(metadata.designMdLoaded, true)
    })

    it('应保留现有参数', () => {
      const rulesResult = createRulesResult()
      const contextResult = createContextResult()
      const params: Record<string, unknown> = {
        loadedSkills: [{ id: 'test', description: 'Test Skill' }],
        customParam: 'custom value',
      }

      const result = rulesIntegration.injectRulesToPrompt(rulesResult, contextResult, params)

      assert.deepEqual(result.loadedSkills, [{ id: 'test', description: 'Test Skill' }])
      assert.equal(result.customParam, 'custom value')
    })
  })

  describe('extendPromptSections', () => {
    it('应扩展 PromptSections 新增 V2 字段', () => {
      const rulesResult = createRulesResult()
      const contextResult = createContextResult()
      const sections: Record<string, string> = {
        identity: 'You are an assistant.',
        tools: 'Available tools: bash, read',
      }

      const extended = rulesIntegration.extendPromptSections(sections, rulesResult, contextResult)

      assert.equal(extended.identity, 'You are an assistant.')
      assert.equal(extended.tools, 'Available tools: bash, read')
      assert.ok(extended.rules)
      assert.ok(extended.claudeMd)
      assert.equal(extended.designMd, '')
    })

    it('空 Rules 时 rules 字段应为空字符串', () => {
      const rulesResult = createRulesResult({ mergedText: '', loadedRules: [] })
      const contextResult = createContextResult({ claudeMdFiles: [], injectionText: '' })
      const sections: Record<string, string> = {}

      const extended = rulesIntegration.extendPromptSections(sections, rulesResult, contextResult)

      assert.equal(extended.rules, '')
    })

    it('DESIGN.md 存在时应包含 designMd 内容', () => {
      const rulesResult = createRulesResult()
      const contextResult = createContextResult({
        designMdFiles: [
          {
            type: 'DESIGN.md',
            filePath: '/test/DESIGN.md',
            body: '设计上下文内容',
            size: 200,
            truncated: false,
          },
        ],
      })
      const sections: Record<string, string> = {}

      const extended = rulesIntegration.extendPromptSections(sections, rulesResult, contextResult)

      assert.ok(extended.designMd.includes('设计上下文内容'))
    })

    it('缺失的 section 应默认为空字符串', () => {
      const rulesResult = createRulesResult()
      const contextResult = createContextResult()
      const sections: Record<string, string> = {}

      const extended = rulesIntegration.extendPromptSections(sections, rulesResult, contextResult)

      assert.equal(extended.identity, '')
      assert.equal(extended.tools, '')
      assert.equal(extended.workspace, '')
      assert.equal(extended.skills, '')
      assert.equal(extended.memories, '')
      assert.equal(extended.dynamic, '')
    })
  })
})