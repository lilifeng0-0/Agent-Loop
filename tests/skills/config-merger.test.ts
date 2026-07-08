/**
 * ConfigMergerImpl 单元测试
 *
 * 测试内容：
 * - loadConfig：正确加载 JSON 配置、文件不存在时抛异常、格式错误时抛异常
 * - applyConfig：disabled 覆盖、label/description 覆盖、override 标记、
 *   覆盖不存在的 SkillId（忽略并警告）、disabled 值非布尔值时忽略
 */

import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import * as path from 'node:path'
import * as os from 'node:os'
import { ConfigMergerImpl, type SkillRegistryConfig } from '../../src/skills/config-merger.js'
import { SkillRegistryImpl, type SkillEntry } from '../../src/skills/skill-registry.js'
import type { StrategySkill } from '../../src/types/skill.js'

// ─── 辅助函数 ──────────────────────────────────────────────

/** 创建临时目录 */
async function createTempDir(prefix: string): Promise<string> {
  return mkdir(path.join(os.tmpdir()!, `${prefix}-${Date.now()}`), { recursive: true }) as Promise<string>
}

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
function createEntry(id: string, source: 'builtin' | 'user' = 'builtin'): SkillEntry {
  return {
    skill: createMockSkill(id),
    manifest: {
      id,
      version: 1,
      type: 'prompt',
      label: id,
      description: `Description for ${id}`,
      category: 'strategy',
    },
    source,
    disabled: false,
  }
}

// ─── 测试 ──────────────────────────────────────────────────

describe('ConfigMergerImpl', () => {
  let merger: ConfigMergerImpl
  let tempDir: string

  beforeEach(async () => {
    merger = new ConfigMergerImpl()
    tempDir = await createTempDir('config-merger-test')
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  // ─── loadConfig ───────────────────────────────────────

  describe('loadConfig', () => {
    it('应正确加载合法的 JSON 配置文件', async () => {
      const configPath = path.join(tempDir, 'skill-registry.json')
      const config = {
        version: 1,
        skills: {
          'error-recovery': { disabled: true },
          compression: { label: '上下文压缩' },
        },
      }
      await writeFile(configPath, JSON.stringify(config, null, 2), 'utf-8')

      const result = await merger.loadConfig(configPath)
      assert.equal(result.version, 1)
      assert.ok(result.skills['error-recovery'])
      assert.equal(result.skills['error-recovery'].disabled, true)
      assert.equal(result.skills.compression.label, '上下文压缩')
    })

    it('文件不存在时应抛出异常', async () => {
      const configPath = path.join(tempDir, 'nonexistent.json')
      await assert.rejects(
        () => merger.loadConfig(configPath),
        /配置文件不存在或无法读取/,
      )
    })

    it('JSON 格式错误时应抛出异常', async () => {
      const configPath = path.join(tempDir, 'bad-json.json')
      await writeFile(configPath, '{ invalid json }', 'utf-8')

      await assert.rejects(
        () => merger.loadConfig(configPath),
        /配置文件格式错误/,
      )
    })

    it('version 不是 1 时应抛出异常', async () => {
      const configPath = path.join(tempDir, 'bad-version.json')
      await writeFile(configPath, JSON.stringify({ version: 2, skills: {} }), 'utf-8')

      await assert.rejects(
        () => merger.loadConfig(configPath),
        /配置文件版本不兼容/,
      )
    })

    it('缺少 skills 字段时应抛出异常', async () => {
      const configPath = path.join(tempDir, 'no-skills.json')
      await writeFile(configPath, JSON.stringify({ version: 1 }), 'utf-8')

      await assert.rejects(
        () => merger.loadConfig(configPath),
        /缺少 skills 字段/,
      )
    })

    it('根元素不是对象时应抛出异常', async () => {
      const configPath = path.join(tempDir, 'not-object.json')
      await writeFile(configPath, 'null', 'utf-8')

      await assert.rejects(
        () => merger.loadConfig(configPath),
        /配置文件格式错误/,
      )
    })

    it('包含完整配置项时应正确解析', async () => {
      const configPath = path.join(tempDir, 'full-config.json')
      const config = {
        version: 1,
        skills: {
          compression: {
            disabled: true,
            override: true,
            label: '上下文压缩',
            description: '智能压缩上下文窗口内容',
            fields: [
              { key: 'threshold', label: '阈值', type: 'slider', defaultValue: 70 },
            ],
          },
        },
      }
      await writeFile(configPath, JSON.stringify(config, null, 2), 'utf-8')

      const result = await merger.loadConfig(configPath)
      assert.equal(result.skills.compression.disabled, true)
      assert.equal(result.skills.compression.override, true)
      assert.equal(result.skills.compression.label, '上下文压缩')
      assert.equal(result.skills.compression.description, '智能压缩上下文窗口内容')
      assert.ok(Array.isArray(result.skills.compression.fields))
      assert.equal(result.skills.compression.fields!.length, 1)
    })
  })

  // ─── applyConfig ──────────────────────────────────────

  describe('applyConfig', () => {
    it('disabled: true 应标记 Skill 为禁用', () => {
      const registry = new SkillRegistryImpl()
      registry.register(createEntry('error-recovery'))
      const entries = registry.listEntries()

      const config: SkillRegistryConfig = {
        version: 1,
        skills: {
          'error-recovery': { disabled: true },
        },
      }

      const result = merger.applyConfig(entries, config, registry)

      const entry = result.get('error-recovery')
      assert.equal(entry?.disabled, true)
    })

    it('disabled 的 Skill 不应出现在 list() 中（通过 replaceEntries 写回后）', () => {
      const registry = new SkillRegistryImpl()
      registry.register(createEntry('error-recovery'))
      registry.register(createEntry('compression'))

      const entries = registry.listEntries()
      const config: SkillRegistryConfig = {
        version: 1,
        skills: {
          'error-recovery': { disabled: true },
        },
      }

      const result = merger.applyConfig(entries, config, registry)
      registry.replaceEntries(result)

      // 通过 registry 验证
      assert.throws(
        () => registry.get('error-recovery'),
        /Skill is disabled/,
      )
    })

    it('label 覆盖应正确合并到 manifest', () => {
      const registry = new SkillRegistryImpl()
      registry.register(createEntry('compression'))
      const entries = registry.listEntries()

      const config: SkillRegistryConfig = {
        version: 1,
        skills: {
          compression: { label: '上下文压缩' },
        },
      }

      const result = merger.applyConfig(entries, config, registry)

      const entry = result.get('compression')
      assert.equal(entry?.manifest.label, '上下文压缩')
    })

    it('description 覆盖应正确合并到 manifest', () => {
      const registry = new SkillRegistryImpl()
      registry.register(createEntry('compression'))
      const entries = registry.listEntries()

      const config: SkillRegistryConfig = {
        version: 1,
        skills: {
          compression: { description: '智能压缩上下文窗口内容' },
        },
      }

      const result = merger.applyConfig(entries, config, registry)

      const entry = result.get('compression')
      assert.equal(entry?.manifest.description, '智能压缩上下文窗口内容')
    })

    it('fields 覆盖应正确合并到 manifest', () => {
      const registry = new SkillRegistryImpl()
      registry.register(createEntry('compression'))
      const entries = registry.listEntries()

      const config: SkillRegistryConfig = {
        version: 1,
        skills: {
          compression: {
            fields: [
              { key: 'threshold', label: '阈值', type: 'slider', defaultValue: 70 },
            ],
          },
        },
      }

      const result = merger.applyConfig(entries, config, registry)

      const entry = result.get('compression')
      assert.ok(Array.isArray(entry?.manifest.fields))
      assert.equal(entry?.manifest.fields?.length, 1)
      assert.equal(entry?.manifest.fields?.[0].key, 'threshold')
    })

    it('override: true 应调用 registry.setOverrideAllowed', () => {
      const registry = new SkillRegistryImpl()
      registry.register(createEntry('compression', 'builtin'))
      const entries = registry.listEntries()

      const config: SkillRegistryConfig = {
        version: 1,
        skills: {
          compression: { override: true },
        },
      }

      merger.applyConfig(entries, config, registry)

      // 验证 override 已生效：用户 Skill 可以覆盖内置 Skill
      const result = registry.register(createEntry('compression', 'user'))
      assert.equal(result.success, true)
      assert.equal(result.action, 'override')
    })

    it('覆盖不存在的 SkillId 应忽略（不崩溃）', () => {
      const registry = new SkillRegistryImpl()
      registry.register(createEntry('compression'))
      const entries = registry.listEntries()

      const config: SkillRegistryConfig = {
        version: 1,
        skills: {
          'nonexistent-skill': { disabled: true },
        },
      }

      // 不应抛异常
      const result = merger.applyConfig(entries, config, registry)

      // 原有 Skill 不受影响
      const entry = result.get('compression')
      assert.equal(entry?.disabled, false)
    })

    it('disabled 值不是布尔值时应忽略', () => {
      const registry = new SkillRegistryImpl()
      registry.register(createEntry('compression'))
      const entries = registry.listEntries()

      const config: SkillRegistryConfig = {
        version: 1,
        skills: {
          // 通过 as unknown 绕过类型检查来模拟错误数据
          compression: { disabled: 'yes' as unknown as boolean },
        },
      }

      const result = merger.applyConfig(entries, config, registry)

      // disabled 不应被设置为 true
      const entry = result.get('compression')
      assert.equal(entry?.disabled, false)
    })

    it('多个配置项应同时生效', () => {
      const registry = new SkillRegistryImpl()
      registry.register(createEntry('compression'))
      registry.register(createEntry('error-recovery'))
      registry.register(createEntry('tool-execution'))
      const entries = registry.listEntries()

      const config: SkillRegistryConfig = {
        version: 1,
        skills: {
          'error-recovery': { disabled: true },
          compression: { label: '上下文压缩', description: '智能压缩' },
          'tool-execution': { override: true },
        },
      }

      const result = merger.applyConfig(entries, config, registry)

      // error-recovery 被禁用
      assert.equal(result.get('error-recovery')?.disabled, true)
      // compression label 和 description 被覆盖
      assert.equal(result.get('compression')?.manifest.label, '上下文压缩')
      assert.equal(result.get('compression')?.manifest.description, '智能压缩')
      // tool-execution 允许覆盖
      const overrideResult = registry.register(createEntry('tool-execution', 'user'))
      assert.equal(overrideResult.success, true)
      assert.equal(overrideResult.action, 'override')
    })

    it('disabled: false 不应改变已有状态', () => {
      const registry = new SkillRegistryImpl()
      registry.register(createEntry('compression'))
      // 先禁用
      registry.disable('compression')
      const entries = registry.listEntries()

      const config: SkillRegistryConfig = {
        version: 1,
        skills: {
          compression: { disabled: false },
        },
      }

      const result = merger.applyConfig(entries, config, registry)

      // disabled: false 不会覆盖已有的 disabled: true
      // 因为 applyConfig 只在 disabled === true 时设置
      const entry = result.get('compression')
      // 注意：当前实现中 disabled: false 不会清除已有的 disabled 状态
      // 但 disabled: true 会设置。disabled: false 不做操作
      assert.equal(entry?.disabled, true)
    })

    it('空 skills 配置不应影响任何 Skill', () => {
      const registry = new SkillRegistryImpl()
      registry.register(createEntry('compression'))
      const entries = registry.listEntries()

      const config: SkillRegistryConfig = {
        version: 1,
        skills: {},
      }

      const result = merger.applyConfig(entries, config, registry)

      const entry = result.get('compression')
      assert.equal(entry?.disabled, false)
      assert.equal(entry?.manifest.label, 'compression')
    })

    it('applyConfig 应返回新 Map，不修改原始 entries（不可变原则）', () => {
      const registry = new SkillRegistryImpl()
      registry.register(createEntry('compression'))
      const entries = registry.listEntries()

      const originalDisabled = entries.get('compression')!.disabled
      const originalLabel = entries.get('compression')!.manifest.label

      const config: SkillRegistryConfig = {
        version: 1,
        skills: {
          compression: { disabled: true, label: '上下文压缩' },
        },
      }

      const result = merger.applyConfig(entries, config, registry)

      // 原始 entries 不被修改
      assert.equal(entries.get('compression')!.disabled, originalDisabled)
      assert.equal(entries.get('compression')!.manifest.label, originalLabel)

      // 返回的新 Map 包含合并结果
      assert.equal(result.get('compression')!.disabled, true)
      assert.equal(result.get('compression')!.manifest.label, '上下文压缩')
    })
  })
})