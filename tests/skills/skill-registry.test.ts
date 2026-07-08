/**
 * SkillRegistryImpl 单元测试
 *
 * 测试内容：
 * - register：注册新 Skill、重复注册、用户 Skill 与内置 Skill 冲突（默认阻止）、配置允许覆盖
 * - get：获取已注册 Skill、获取禁用 Skill（抛异常）、获取不存在的 Skill（抛异常）
 * - load：异步加载 Skill
 * - replace：替换已注册 Skill
 * - list：返回所有可用 Skill（不含禁用的）
 * - disable/enable：禁用后不可获取、启用后可获取
 * - listEntries：返回所有条目（含禁用的）
 * - listAvailable：返回可用条目（不含禁用的）
 */

import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { SkillRegistryImpl, type SkillEntry } from '../../src/skills/skill-registry.js'
import type { StrategySkill } from '../../src/types/skill.js'

// ─── 辅助函数 ──────────────────────────────────────────────

/** 创建最小化的 StrategySkill mock */
function createMockSkill(id: string, description = `Mock skill: ${id}`): StrategySkill {
  return {
    id,
    version: 1,
    description,
    subResources: [],
    execute: () => ({
      skillId: id,
      success: true,
      output: null,
      duration: 0,
    }),
  }
}

/** 创建最小化的 SkillEntry */
function createEntry(
  id: string,
  source: 'builtin' | 'user' = 'builtin',
  overrides: Partial<SkillEntry> = {},
): SkillEntry {
  const { manifest: manifestOverrides, ...restOverrides } = overrides
  return {
    skill: createMockSkill(id),
    manifest: {
      id,
      version: 1,
      type: 'prompt',
      label: id,
      description: `Description for ${id}`,
      category: 'strategy',
      ...manifestOverrides,
    },
    source,
    disabled: false,
    ...restOverrides,
  }
}

// ─── 测试 ──────────────────────────────────────────────────

describe('SkillRegistryImpl', () => {
  let registry: SkillRegistryImpl

  beforeEach(() => {
    registry = new SkillRegistryImpl()
  })

  // ─── register ──────────────────────────────────────────

  describe('register', () => {
    it('注册新的内置 Skill 应成功', () => {
      const result = registry.register(createEntry('compression'))
      assert.equal(result.success, true)
      assert.equal(result.action, 'register')
    })

    it('注册新的用户 Skill 应成功', () => {
      const result = registry.register(createEntry('my-skill', 'user'))
      assert.equal(result.success, true)
      assert.equal(result.action, 'register')
    })

    it('重复注册同 ID 同来源应返回 duplicate', () => {
      registry.register(createEntry('compression'))
      const result = registry.register(createEntry('compression'))
      assert.equal(result.success, false)
      assert.equal(result.reason, 'duplicate')
      assert.ok(result.message?.includes('已注册'))
    })

    it('用户 Skill 与内置 Skill ID 冲突时默认阻止', () => {
      registry.register(createEntry('compression', 'builtin'))
      const result = registry.register(createEntry('compression', 'user'))
      assert.equal(result.success, false)
      assert.equal(result.reason, 'conflict')
      assert.ok(result.message?.includes('冲突'))
      assert.ok(result.message?.includes('未配置 override'))
    })

    it('配置允许覆盖时，用户 Skill 可覆盖内置 Skill', () => {
      registry.register(createEntry('compression', 'builtin'))
      // 设置覆盖允许
      registry.setOverrideAllowed('compression')
      const result = registry.register(createEntry('compression', 'user'))
      assert.equal(result.success, true)
      assert.equal(result.action, 'override')
    })

    it('覆盖后获取的应是用户 Skill', () => {
      registry.register(createEntry('compression', 'builtin'))
      registry.setOverrideAllowed('compression')
      registry.register(createEntry('compression', 'user'))

      const skill = registry.get('compression')
      assert.equal(skill.id, 'compression')
      // 验证是用户 Skill 的实例（通过 listEntries 检查 source）
      const entry = registry.listEntries().get('compression')
      assert.equal(entry?.source, 'user')
    })

    it('注册多个不同 ID 的 Skill 应全部成功', () => {
      const r1 = registry.register(createEntry('compression'))
      const r2 = registry.register(createEntry('error-recovery'))
      const r3 = registry.register(createEntry('tool-execution'))
      assert.equal(r1.success, true)
      assert.equal(r2.success, true)
      assert.equal(r3.success, true)
    })
  })

  // ─── get ───────────────────────────────────────────────

  describe('get', () => {
    it('获取已注册的 Skill 应返回对应实例', () => {
      registry.register(createEntry('compression'))
      const skill = registry.get('compression')
      assert.equal(skill.id, 'compression')
    })

    it('获取不存在的 Skill 应抛出异常', () => {
      assert.throws(
        () => registry.get('nonexistent'),
        /Skill not found: nonexistent/,
      )
    })

    it('获取已禁用的 Skill 应抛出异常', () => {
      registry.register(createEntry('compression'))
      registry.disable('compression')
      assert.throws(
        () => registry.get('compression'),
        /Skill is disabled: compression/,
      )
    })
  })

  // ─── load ──────────────────────────────────────────────

  describe('load', () => {
    it('异步加载已注册的 Skill 应返回对应实例', async () => {
      registry.register(createEntry('compression'))
      const skill = await registry.load('compression')
      assert.equal(skill.id, 'compression')
    })

    it('异步加载不存在的 Skill 应抛出异常', async () => {
      await assert.rejects(
        () => registry.load('nonexistent'),
        /Skill not found: nonexistent/,
      )
    })

    it('异步加载已禁用的 Skill 应抛出异常', async () => {
      registry.register(createEntry('compression'))
      registry.disable('compression')
      await assert.rejects(
        () => registry.load('compression'),
        /Skill is disabled: compression/,
      )
    })
  })

  // ─── replace ───────────────────────────────────────────

  describe('replace', () => {
    it('替换已注册的 Skill 应更新实例', () => {
      registry.register(createEntry('compression'))
      const newSkill = createMockSkill('compression', 'Updated description')
      registry.replace('compression', newSkill)
      const skill = registry.get('compression')
      assert.equal(skill.description, 'Updated description')
    })

    it('替换不存在的 Skill 应抛出异常', () => {
      const newSkill = createMockSkill('nonexistent')
      assert.throws(
        () => registry.replace('nonexistent', newSkill),
        /Skill not found: nonexistent/,
      )
    })

    it('替换后 manifest 和 source 应保持不变', () => {
      registry.register(createEntry('compression', 'builtin'))
      const newSkill = createMockSkill('compression', 'Replaced')
      registry.replace('compression', newSkill)
      const entry = registry.listEntries().get('compression')
      assert.equal(entry?.source, 'builtin')
      assert.equal(entry?.manifest.id, 'compression')
    })
  })

  // ─── list ──────────────────────────────────────────────

  describe('list', () => {
    it('应返回所有可用 Skill（不含禁用的）', () => {
      registry.register(createEntry('compression'))
      registry.register(createEntry('error-recovery'))
      registry.register(createEntry('tool-execution'))

      const list = registry.list()
      assert.equal(list.size, 3)
      assert.ok(list.has('compression'))
      assert.ok(list.has('error-recovery'))
      assert.ok(list.has('tool-execution'))
    })

    it('禁用的 Skill 不应出现在 list 中', () => {
      registry.register(createEntry('compression'))
      registry.register(createEntry('error-recovery'))
      registry.disable('compression')

      const list = registry.list()
      assert.equal(list.size, 1)
      assert.ok(!list.has('compression'))
      assert.ok(list.has('error-recovery'))
    })

    it('空注册表应返回空 Map', () => {
      const list = registry.list()
      assert.equal(list.size, 0)
    })
  })

  // ─── disable / enable ─────────────────────────────────

  describe('disable / enable', () => {
    it('禁用后 get 应抛出异常', () => {
      registry.register(createEntry('compression'))
      registry.disable('compression')
      assert.throws(
        () => registry.get('compression'),
        /Skill is disabled/,
      )
    })

    it('启用后 get 应正常返回', () => {
      registry.register(createEntry('compression'))
      registry.disable('compression')
      registry.enable('compression')
      const skill = registry.get('compression')
      assert.equal(skill.id, 'compression')
    })

    it('禁用不存在的 Skill 应静默忽略', () => {
      // 不应抛异常
      registry.disable('nonexistent')
    })

    it('启用不存在的 Skill 应静默忽略', () => {
      // 不应抛异常
      registry.enable('nonexistent')
    })

    it('禁用时可指定来源', () => {
      registry.register(createEntry('compression'))
      registry.disable('compression', 'config:compression.disabled')
      const entry = registry.listEntries().get('compression')
      assert.equal(entry?.disabled, true)
      assert.equal(entry?.overrideSource, 'config:compression.disabled')
    })

    it('禁用后 list 不包含该 Skill', () => {
      registry.register(createEntry('compression'))
      registry.register(createEntry('error-recovery'))
      registry.disable('compression')
      assert.equal(registry.list().size, 1)
    })

    it('启用后 list 包含该 Skill', () => {
      registry.register(createEntry('compression'))
      registry.disable('compression')
      registry.enable('compression')
      assert.equal(registry.list().size, 1)
    })
  })

  // ─── listEntries ──────────────────────────────────────

  describe('listEntries', () => {
    it('应返回所有注册条目（含禁用的）', () => {
      registry.register(createEntry('compression'))
      registry.register(createEntry('error-recovery'))
      registry.disable('compression')

      const entries = registry.listEntries()
      assert.equal(entries.size, 2)
      assert.ok(entries.has('compression'))
      assert.ok(entries.has('error-recovery'))
    })

    it('禁用的条目应标记 disabled 为 true', () => {
      registry.register(createEntry('compression'))
      registry.disable('compression')

      const entry = registry.listEntries().get('compression')
      assert.equal(entry?.disabled, true)
    })

    it('返回的 Map 应为副本，不影响原数据', () => {
      registry.register(createEntry('compression'))
      const entries = registry.listEntries()
      entries.delete('compression')
      // 原始数据不受影响
      assert.ok(registry.listEntries().has('compression'))
    })
  })

  // ─── listAvailable ────────────────────────────────────

  describe('listAvailable', () => {
    it('应返回可用的 Skill 列表（不含禁用的）', () => {
      registry.register(createEntry('compression'))
      registry.register(createEntry('error-recovery'))
      registry.disable('compression')

      const available = registry.listAvailable()
      assert.equal(available.length, 1)
      assert.equal(available[0].manifest.id, 'error-recovery')
    })

    it('所有可用 Skill 的 disabled 应为 false', () => {
      registry.register(createEntry('compression'))
      registry.register(createEntry('error-recovery'))
      registry.disable('compression')

      const available = registry.listAvailable()
      for (const entry of available) {
        assert.equal(entry.disabled, false)
      }
    })

    it('空注册表应返回空数组', () => {
      const available = registry.listAvailable()
      assert.equal(available.length, 0)
    })
  })

  // ─── setOverrideAllowed ───────────────────────────────

  describe('setOverrideAllowed', () => {
    it('设置后允许用户 Skill 覆盖内置 Skill', () => {
      registry.register(createEntry('compression', 'builtin'))
      registry.setOverrideAllowed('compression')
      const result = registry.register(createEntry('compression', 'user'))
      assert.equal(result.success, true)
      assert.equal(result.action, 'override')
    })

    it('未设置时阻止用户 Skill 覆盖内置 Skill', () => {
      registry.register(createEntry('compression', 'builtin'))
      const result = registry.register(createEntry('compression', 'user'))
      assert.equal(result.success, false)
      assert.equal(result.reason, 'conflict')
    })
  })
})