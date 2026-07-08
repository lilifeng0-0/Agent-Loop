/**
 * FrontendConfigGeneratorImpl 单元测试
 *
 * 测试内容：
 * - generateNodeTemplates：从 SkillEntry 列表生成节点模板
 * - generateSkillConfigs：从 SkillEntry 列表生成 SkillConfig
 * - generateNodeToSkillIdMap：从 SkillEntry 列表生成映射
 * - SUBTYPE_EXCEPTIONS 例外映射（compression→compress）
 * - 非 Skill 节点模板保留（entry/exit/llm/toolSet/evolution）
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { FrontendConfigGeneratorImpl } from '../../src/skills/frontend-config-gen.js'
import type { SkillEntry } from '../../src/skills/skill-registry.js'
import type { SkillManifest } from '../../src/skills/skill-manifest.js'
import type { StrategySkill } from '../../src/types/skill.js'

// ─── 辅助函数 ──────────────────────────────────────────────

/** 创建最小化的 StrategySkill mock */
function createMockSkill(id: string): StrategySkill {
  return {
    id,
    version: 1,
    description: `Mock: ${id}`,
    subResources: [],
    execute: () => ({ skillId: id, success: true, output: null, duration: 0 }),
  }
}

/** 创建最小化的 SkillEntry */
function createEntry(
  id: string,
  overrides: Omit<Partial<SkillEntry>, 'manifest'> & { manifest?: Partial<SkillManifest> } = {},
): SkillEntry {
  const { manifest: manifestOverrides, ...restOverrides } = overrides
  return {
    skill: createMockSkill(id),
    manifest: {
      id,
      version: 1,
      type: 'prompt',
      label: `Label for ${id}`,
      description: `Description for ${id}`,
      category: 'strategy',
      icon: 'sparkle',
      ...manifestOverrides,
    },
    source: 'builtin',
    disabled: false,
    ...restOverrides,
  }
}

// ─── 测试 ──────────────────────────────────────────────────

describe('FrontendConfigGeneratorImpl', () => {
  const generator = new FrontendConfigGeneratorImpl()

  // ─── generateNodeTemplates ────────────────────────────

  describe('generateNodeTemplates', () => {
    it('应从 SkillEntry 列表生成节点模板', () => {
      const entries = [
        createEntry('compression'),
        createEntry('error-recovery'),
      ]

      const templates = generator.generateNodeTemplates(entries)

      // 应包含非 Skill 节点模板 + Skill 节点模板
      const skillTemplates = templates.filter(t => t.nodeType === 'skillNode')
      assert.equal(skillTemplates.length, 2)
    })

    it('应保留 entry/exit/llm/toolSet/evolution 非 Skill 节点模板', () => {
      const entries = [createEntry('compression')]

      const templates = generator.generateNodeTemplates(entries)

      const nonSkillTypes = templates
        .filter(t => t.nodeType !== 'skillNode')
        .map(t => t.subType)

      assert.ok(nonSkillTypes.includes('entry'))
      assert.ok(nonSkillTypes.includes('exit'))
      assert.ok(nonSkillTypes.includes('llm'))
      assert.ok(nonSkillTypes.includes('toolSet'))
      assert.ok(nonSkillTypes.includes('evolution'))
    })

    it('禁用的 Skill 不应生成模板', () => {
      const entries = [
        createEntry('compression'),
        createEntry('error-recovery', { disabled: true }),
      ]

      const templates = generator.generateNodeTemplates(entries)
      const skillTemplates = templates.filter(t => t.nodeType === 'skillNode')

      assert.equal(skillTemplates.length, 1)
      assert.equal(skillTemplates[0].subType, 'compress') // compression → compress 例外映射
    })

    it('label 应取自 manifest.label', () => {
      const entries = [createEntry('compression', {
        manifest: { label: '上下文压缩' },
      })]

      const templates = generator.generateNodeTemplates(entries)
      const skillTemplate = templates.find(t => t.subType === 'compress')

      assert.ok(skillTemplate)
      assert.equal(skillTemplate.label, '上下文压缩')
    })

    it('description 应取自 manifest.description', () => {
      const entries = [createEntry('compression', {
        manifest: { description: '智能压缩上下文' },
      })]

      const templates = generator.generateNodeTemplates(entries)
      const skillTemplate = templates.find(t => t.subType === 'compress')

      assert.ok(skillTemplate)
      assert.equal(skillTemplate.description, '智能压缩上下文')
    })

    it('icon 应取自 manifest.icon', () => {
      const entries = [createEntry('compression', {
        manifest: { icon: 'customIcon' },
      })]

      const templates = generator.generateNodeTemplates(entries)
      const skillTemplate = templates.find(t => t.subType === 'compress')

      assert.ok(skillTemplate)
      assert.equal(skillTemplate.icon, 'customIcon')
    })

    it('compression 的 subType 应为 compress（例外映射）', () => {
      const entries = [createEntry('compression')]

      const templates = generator.generateNodeTemplates(entries)
      const skillTemplate = templates.find(t => t.nodeType === 'skillNode')

      assert.ok(skillTemplate)
      assert.equal(skillTemplate.subType, 'compress')
    })

    it('message-postprocess 的 subType 应为 postProcess（例外映射）', () => {
      const entries = [createEntry('message-postprocess')]

      const templates = generator.generateNodeTemplates(entries)
      const skillTemplate = templates.find(t => t.nodeType === 'skillNode')

      assert.ok(skillTemplate)
      assert.equal(skillTemplate.subType, 'postProcess')
    })

    it('标准 Skill 的 subType 应为 camelCase 格式', () => {
      const entries = [createEntry('error-recovery')]

      const templates = generator.generateNodeTemplates(entries)
      const skillTemplate = templates.find(t => t.nodeType === 'skillNode')

      assert.ok(skillTemplate)
      assert.equal(skillTemplate.subType, 'errorRecovery')
    })

    it('空 entries 应只返回非 Skill 节点模板', () => {
      const templates = generator.generateNodeTemplates([])

      const skillTemplates = templates.filter(t => t.nodeType === 'skillNode')
      assert.equal(skillTemplates.length, 0)
      assert.equal(templates.length, 5) // entry, exit, llm, toolSet, evolution
    })

    it('category 应取自 manifest.category', () => {
      const entries = [createEntry('my-skill', {
        manifest: { category: 'function' },
      })]

      const templates = generator.generateNodeTemplates(entries)
      const skillTemplate = templates.find(t => t.nodeType === 'skillNode')

      assert.ok(skillTemplate)
      assert.equal(skillTemplate.category, 'function')
    })
  })

  // ─── generateSkillConfigs ─────────────────────────────

  describe('generateSkillConfigs', () => {
    it('应从 SkillEntry 列表生成 SkillConfig', () => {
      const entries = [
        createEntry('compression'),
        createEntry('error-recovery'),
      ]

      const configs = generator.generateSkillConfigs(entries)

      assert.equal(configs.length, 2)
    })

    it('skillType 应为 camelCase 格式', () => {
      const entries = [createEntry('error-recovery')]

      const configs = generator.generateSkillConfigs(entries)

      assert.equal(configs[0].skillType, 'errorRecovery')
    })

    it('compression 的 skillType 应为 compress（例外映射）', () => {
      const entries = [createEntry('compression')]

      const configs = generator.generateSkillConfigs(entries)

      assert.equal(configs[0].skillType, 'compress')
    })

    it('message-postprocess 的 skillType 应为 postProcess（例外映射）', () => {
      const entries = [createEntry('message-postprocess')]

      const configs = generator.generateSkillConfigs(entries)

      assert.equal(configs[0].skillType, 'postProcess')
    })

    it('禁用的 Skill 不应生成配置', () => {
      const entries = [
        createEntry('compression'),
        createEntry('error-recovery', { disabled: true }),
      ]

      const configs = generator.generateSkillConfigs(entries)

      assert.equal(configs.length, 1)
      assert.equal(configs[0].skillType, 'compress')
    })

    it('fields 取自 manifest.fields', () => {
      const entries = [createEntry('compression', {
        manifest: {
          fields: [
            { key: 'threshold', label: '阈值', type: 'slider' as const, defaultValue: 70 },
          ],
        },
      })]

      const configs = generator.generateSkillConfigs(entries)

      assert.equal(configs[0].fields.length, 1)
      assert.equal(configs[0].fields[0].key, 'threshold')
    })

    it('manifest.fields 为空时 fields 应为空数组', () => {
      const entries = [createEntry('compression')]

      const configs = generator.generateSkillConfigs(entries)

      assert.ok(Array.isArray(configs[0].fields))
      assert.equal(configs[0].fields.length, 0)
    })

    it('label 应取自 manifest.label', () => {
      const entries = [createEntry('compression', {
        manifest: { label: '上下文压缩' },
      })]

      const configs = generator.generateSkillConfigs(entries)

      assert.equal(configs[0].label, '上下文压缩')
    })

    it('description 应取自 manifest.description', () => {
      const entries = [createEntry('compression', {
        manifest: { description: '智能压缩' },
      })]

      const configs = generator.generateSkillConfigs(entries)

      assert.equal(configs[0].description, '智能压缩')
    })
  })

  // ─── generateNodeToSkillIdMap ─────────────────────────

  describe('generateNodeToSkillIdMap', () => {
    it('应从 SkillEntry 列表生成 subType→id 映射', () => {
      const entries = [
        createEntry('compression'),
        createEntry('error-recovery'),
      ]

      const mapping = generator.generateNodeToSkillIdMap(entries)

      // compression → compress（例外映射）
      assert.equal(mapping['compress'], 'compression')
      // error-recovery → errorRecovery
      assert.equal(mapping['errorRecovery'], 'error-recovery')
    })

    it('应保留 entry/exit/llm/toolSet/evolution 非 Skill 映射', () => {
      const entries = [createEntry('compression')]

      const mapping = generator.generateNodeToSkillIdMap(entries)

      assert.equal(mapping['entry'], 'entry')
      assert.equal(mapping['exit'], 'exit')
      assert.equal(mapping['llm'], 'llm')
      assert.equal(mapping['toolSet'], 'toolSet')
      assert.equal(mapping['evolution'], 'evolution')
    })

    it('禁用的 Skill 不应出现在映射中', () => {
      const entries = [
        createEntry('compression'),
        createEntry('error-recovery', { disabled: true }),
      ]

      const mapping = generator.generateNodeToSkillIdMap(entries)

      assert.ok('compress' in mapping)
      assert.ok(!('errorRecovery' in mapping))
    })

    it('空 entries 应只返回非 Skill 映射', () => {
      const mapping = generator.generateNodeToSkillIdMap([])

      assert.equal(Object.keys(mapping).length, 5) // entry, exit, llm, toolSet, evolution
    })

    it('compression 的 subType 应映射为 compress', () => {
      const entries = [createEntry('compression')]

      const mapping = generator.generateNodeToSkillIdMap(entries)

      assert.equal(mapping['compress'], 'compression')
    })

    it('message-postprocess 的 subType 应映射为 postProcess', () => {
      const entries = [createEntry('message-postprocess')]

      const mapping = generator.generateNodeToSkillIdMap(entries)

      assert.equal(mapping['postProcess'], 'message-postprocess')
    })

    it('多个 Skill 应生成完整映射', () => {
      const entries = [
        createEntry('compression'),
        createEntry('error-recovery'),
        createEntry('tool-execution'),
        createEntry('system-prompt'),
      ]

      const mapping = generator.generateNodeToSkillIdMap(entries)

      assert.equal(mapping['compress'], 'compression')
      assert.equal(mapping['errorRecovery'], 'error-recovery')
      assert.equal(mapping['toolExecution'], 'tool-execution')
      assert.equal(mapping['systemPrompt'], 'system-prompt')
    })
  })
})