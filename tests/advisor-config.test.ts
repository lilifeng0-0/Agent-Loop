/**
 * Advisor 配置测试
 *
 * 测试 getConfig().advisor 返回的配置对象、
 * 字段默认值、触发场景开关和配置缓存清除。
 *
 * @module tests/advisor-config
 */

import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import type { AdvisorConfig, AdvisorTriggersConfig } from '../src/config/loader.js'
import { getConfig, clearConfigCache } from '../src/config/loader.js'

describe('Advisor 配置', () => {
  beforeEach(() => {
    // 每次测试前清除缓存，确保读取最新配置
    clearConfigCache()
  })

  // ─── getConfig().advisor 返回完整配置对象 ─────────────────

  describe('getConfig().advisor', () => {
    it('返回完整配置对象', () => {
      const config = getConfig()
      const advisor = config.advisor

      assert.ok(advisor, 'advisor 配置应存在')
      assert.ok(typeof advisor === 'object', 'advisor 应为对象')
    })

    it('包含 enabled 字段', () => {
      const advisor = getConfig().advisor
      assert.ok('enabled' in advisor, '应包含 enabled 字段')
      assert.equal(typeof advisor.enabled, 'boolean')
    })

    it('包含 reviewerModel 字段', () => {
      const advisor = getConfig().advisor
      assert.ok('reviewerModel' in advisor, '应包含 reviewerModel 字段')
      assert.equal(typeof advisor.reviewerModel, 'string')
    })

    it('包含 triggers 字段', () => {
      const advisor = getConfig().advisor
      assert.ok('triggers' in advisor, '应包含 triggers 字段')
      assert.ok(typeof advisor.triggers === 'object', 'triggers 应为对象')
    })

    it('包含 maxAdvicePerSession 字段', () => {
      const advisor = getConfig().advisor
      assert.ok('maxAdvicePerSession' in advisor, '应包含 maxAdvicePerSession 字段')
      assert.equal(typeof advisor.maxAdvicePerSession, 'number')
    })

    it('包含 timeout 字段', () => {
      const advisor = getConfig().advisor
      assert.ok('timeout' in advisor, '应包含 timeout 字段')
      assert.equal(typeof advisor.timeout, 'number')
    })
  })

  // ─── 所有字段有合理默认值 ────────────────────────────────

  describe('字段默认值', () => {
    it('enabled 默认为 true', () => {
      const advisor = getConfig().advisor
      assert.equal(advisor.enabled, true)
    })

    it('reviewerModel 默认为有效模型名', () => {
      const advisor = getConfig().advisor
      assert.ok(advisor.reviewerModel.length > 0, 'reviewerModel 不应为空')
      // 默认应为 claude-sonnet-4-20250514
      assert.ok(
        advisor.reviewerModel.includes('claude') || advisor.reviewerModel.length > 0,
        'reviewerModel 应为有效模型名',
      )
    })

    it('maxAdvicePerSession 默认为正整数', () => {
      const advisor = getConfig().advisor
      assert.ok(advisor.maxAdvicePerSession > 0, 'maxAdvicePerSession 应为正数')
      assert.ok(
        Number.isInteger(advisor.maxAdvicePerSession),
        'maxAdvicePerSession 应为整数',
      )
      // 默认应为 5
      assert.equal(advisor.maxAdvicePerSession, 5)
    })

    it('timeout 默认为合理的毫秒值', () => {
      const advisor = getConfig().advisor
      assert.ok(advisor.timeout > 0, 'timeout 应为正数')
      assert.ok(advisor.timeout >= 5000, 'timeout 应至少 5 秒')
      // 默认应为 30000
      assert.equal(advisor.timeout, 30000)
    })

    it('triggers 包含所有六种触发场景', () => {
      const triggers = getConfig().advisor.triggers
      const expectedKeys: (keyof AdvisorTriggersConfig)[] = [
        'preCommit',
        'preComplete',
        'onError',
        'onApproachChange',
        'onToolFailure',
        'onUserDissatisfaction',
      ]

      for (const key of expectedKeys) {
        assert.ok(key in triggers, `triggers 应包含 ${key} 字段`)
        assert.equal(typeof triggers[key], 'boolean', `${key} 应为布尔值`)
      }
    })
  })

  // ─── 触发场景开关正确读取 ────────────────────────────────

  describe('触发场景开关', () => {
    it('preCommit 默认启用', () => {
      const triggers = getConfig().advisor.triggers
      assert.equal(triggers.preCommit, true)
    })

    it('preComplete 默认启用', () => {
      const triggers = getConfig().advisor.triggers
      assert.equal(triggers.preComplete, true)
    })

    it('onError 默认启用', () => {
      const triggers = getConfig().advisor.triggers
      assert.equal(triggers.onError, true)
    })

    it('onApproachChange 默认启用', () => {
      const triggers = getConfig().advisor.triggers
      assert.equal(triggers.onApproachChange, true)
    })

    it('onToolFailure 默认启用', () => {
      const triggers = getConfig().advisor.triggers
      assert.equal(triggers.onToolFailure, true)
    })

    it('onUserDissatisfaction 默认禁用', () => {
      const triggers = getConfig().advisor.triggers
      assert.equal(triggers.onUserDissatisfaction, false)
    })
  })

  // ─── clearConfigCache 测试 ───────────────────────────────

  describe('clearConfigCache()', () => {
    it('正确清除缓存', () => {
      // 第一次调用，加载并缓存
      const config1 = getConfig()
      assert.ok(config1, '第一次调用应返回配置')

      // 第二次调用，从缓存读取（同一个对象引用）
      const config2 = getConfig()
      assert.strictEqual(config1, config2, '缓存未清除时应返回同一对象')

      // 清除缓存
      clearConfigCache()

      // 第三次调用，重新加载（新对象）
      const config3 = getConfig()
      assert.notStrictEqual(config1, config3, '缓存清除后应返回新对象')

      // 但配置值应相同
      assert.deepEqual(config1.advisor, config3.advisor, '配置值应相同')
    })

    it('清除缓存后 advisor 配置仍然正确', () => {
      clearConfigCache()
      const advisor = getConfig().advisor

      assert.equal(advisor.enabled, true)
      assert.equal(advisor.maxAdvicePerSession, 5)
      assert.equal(advisor.timeout, 30000)
      assert.equal(advisor.triggers.preCommit, true)
      assert.equal(advisor.triggers.onUserDissatisfaction, false)
    })
  })
})