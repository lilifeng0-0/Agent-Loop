/**
 * Advisor Hook 配置测试
 *
 * 根因修复（Issue 2）后，Hook 轨道已被消除，触发逻辑移入 AgentLoop。
 * 本测试验证降级后的行为：
 * - getAdvisorHookConfigs() 始终返回空数组
 * - registerAdvisorHooks() 为空操作
 * - 常量已降级为空字符串（保留导出以保持向后兼容）
 *
 * @module tests/advisor-hook
 */

import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import type { AdvisorConfig } from '../src/config/loader.js'
import { HookRegistry } from '../src/hooks/registry.js'
import {
  getAdvisorHookConfigs,
  registerAdvisorHooks,
  ADVISOR_PRE_COMPLETE_PROMPT,
  ADVISOR_ERROR_REVIEW_PROMPT,
  ADVISOR_DISSATISFACTION_PROMPT,
} from '../src/skills/advisor-hook-config.js'

// ─── 测试用配置工厂 ─────────────────────────────────────────

/** 创建全部启用的 Advisor 配置 */
function createEnabledConfig(): AdvisorConfig {
  return {
    enabled: true,
    reviewerModel: 'claude-sonnet-4-20250514',
    triggers: {
      preCommit: true,
      preComplete: true,
      onError: true,
      onApproachChange: true,
      onToolFailure: true,
      onUserDissatisfaction: true,
    },
    maxAdvicePerSession: 5,
    timeout: 30000,
  }
}

/** 创建禁用的 Advisor 配置 */
function createDisabledConfig(): AdvisorConfig {
  return {
    enabled: false,
    reviewerModel: 'claude-sonnet-4-20250514',
    triggers: {
      preCommit: true,
      preComplete: true,
      onError: true,
      onApproachChange: true,
      onToolFailure: true,
      onUserDissatisfaction: true,
    },
    maxAdvicePerSession: 5,
    timeout: 30000,
  }
}

/** 创建部分启用的 Advisor 配置 */
function createPartialConfig(): AdvisorConfig {
  return {
    enabled: true,
    reviewerModel: 'claude-sonnet-4-20250514',
    triggers: {
      preCommit: false,
      preComplete: true,
      onError: false,
      onApproachChange: false,
      onToolFailure: false,
      onUserDissatisfaction: true,
    },
    maxAdvicePerSession: 5,
    timeout: 30000,
  }
}

// ─── 测试套件 ────────────────────────────────────────────────

describe('Advisor Hook 配置（降级后）', () => {
  // ─── getAdvisorHookConfigs 测试 ──────────────────────────

  describe('getAdvisorHookConfigs()', () => {
    it('在 enabled=false 时返回空数组', () => {
      const config = createDisabledConfig()
      const hooks = getAdvisorHookConfigs(config)
      assert.deepEqual(hooks, [])
    })

    it('在 enabled=true 且全部触发场景启用时也返回空数组（Hook 轨道已消除）', () => {
      const config = createEnabledConfig()
      const hooks = getAdvisorHookConfigs(config)
      assert.deepEqual(hooks, [], 'Hook 轨道已消除，触发逻辑移入 AgentLoop')
    })

    it('在部分触发场景启用时返回空数组（Hook 轨道已消除）', () => {
      const config = createPartialConfig()
      const hooks = getAdvisorHookConfigs(config)
      assert.deepEqual(hooks, [], 'Hook 轨道已消除，触发逻辑移入 AgentLoop')
    })

    it('所有触发场景禁用时返回空数组', () => {
      const config: AdvisorConfig = {
        enabled: true,
        reviewerModel: 'claude-sonnet-4-20250514',
        triggers: {
          preCommit: false,
          preComplete: false,
          onError: false,
          onApproachChange: false,
          onToolFailure: false,
          onUserDissatisfaction: false,
        },
        maxAdvicePerSession: 5,
        timeout: 30000,
      }
      const hooks = getAdvisorHookConfigs(config)
      assert.deepEqual(hooks, [])
    })
  })

  // ─── registerAdvisorHooks 测试 ───────────────────────────

  describe('registerAdvisorHooks()', () => {
    let registry: HookRegistry

    beforeEach(() => {
      registry = new HookRegistry()
    })

    it('在 enabled=true 时不注册任何 Hook（Hook 轨道已消除）', () => {
      const config = createEnabledConfig()
      registerAdvisorHooks(registry, config)
      assert.equal(registry.size, 0, 'Hook 轨道已消除，不应注册任何 Hook')
    })

    it('在 enabled=false 时不注册任何 Hook', () => {
      const config = createDisabledConfig()
      registerAdvisorHooks(registry, config)
      assert.equal(registry.size, 0)
    })

    it('注册的 Hook 总数与 getAdvisorHookConfigs 返回数一致（均为 0）', () => {
      const config = createEnabledConfig()
      const expectedCount = getAdvisorHookConfigs(config).length

      registerAdvisorHooks(registry, config)
      assert.equal(registry.size, expectedCount)
    })

    it('部分触发场景启用时也不注册任何 Hook', () => {
      const config = createPartialConfig()
      registerAdvisorHooks(registry, config)
      assert.equal(registry.size, 0, 'Hook 轨道已消除，不应注册任何 Hook')
    })

    it('多次注册不会追加 Hook（空操作）', () => {
      const config = createEnabledConfig()

      registerAdvisorHooks(registry, config)
      const sizeAfterFirst = registry.size

      registerAdvisorHooks(registry, config)
      const sizeAfterSecond = registry.size

      assert.equal(sizeAfterSecond, sizeAfterFirst, '空操作不应追加 Hook')
      assert.equal(sizeAfterSecond, 0, '始终为 0')
    })
  })

  // ─── 审查提示词常量测试（降级后）──────────────────────────

  describe('审查提示词常量（已降级为空字符串）', () => {
    it('ADVISOR_PRE_COMPLETE_PROMPT 为空字符串（已弃用）', () => {
      assert.equal(ADVISOR_PRE_COMPLETE_PROMPT, '', '常量已降级为空字符串')
    })

    it('ADVISOR_ERROR_REVIEW_PROMPT 为空字符串（已弃用）', () => {
      assert.equal(ADVISOR_ERROR_REVIEW_PROMPT, '', '常量已降级为空字符串')
    })

    it('ADVISOR_DISSATISFACTION_PROMPT 为空字符串（已弃用）', () => {
      assert.equal(ADVISOR_DISSATISFACTION_PROMPT, '', '常量已降级为空字符串')
    })

    it('所有常量仍可正常导入（向后兼容）', () => {
      // 验证常量仍然可以被导入，保持向后兼容
      assert.ok(typeof ADVISOR_PRE_COMPLETE_PROMPT === 'string')
      assert.ok(typeof ADVISOR_ERROR_REVIEW_PROMPT === 'string')
      assert.ok(typeof ADVISOR_DISSATISFACTION_PROMPT === 'string')
    })
  })
})
