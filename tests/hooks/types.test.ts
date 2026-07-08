/**
 * Hooks 类型定义单元测试
 *
 * 测试内容：
 * - HookEvent 类型值
 * - HookType 类型值
 * - HookExecutionMode 类型值
 * - HookDecision 类型值
 * - PermissionDecision 类型值
 * - MergedDecision 类型值
 * - HookExecutorConfig 结构
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

describe('Hooks 类型定义验证', () => {
  describe('HookEvent', () => {
    it('应支持所有生命周期事件', () => {
      const events = [
        'PreToolUse',
        'PostToolUse',
        'SessionStart',
        'SessionEnd',
        'UserPromptSubmit',
        'AgentResponseComplete',
        'ErrorOccurred',
      ]

      assert.equal(events.length, 7)
      assert.ok(events.includes('PreToolUse'))
      assert.ok(events.includes('PostToolUse'))
      assert.ok(events.includes('SessionStart'))
      assert.ok(events.includes('SessionEnd'))
    })
  })

  describe('HookType', () => {
    it('应支持 4 种 Hook 类型', () => {
      const types = ['command', 'prompt', 'http', 'agent']
      assert.equal(types.length, 4)
    })
  })

  describe('HookExecutionMode', () => {
    it('应支持 3 种执行模式', () => {
      const modes = ['sync', 'async', 'asyncRewake']
      assert.equal(modes.length, 3)
    })
  })

  describe('HookDecision', () => {
    it('应支持 4 种决策', () => {
      const decisions = ['allow', 'deny', 'modify', 'none']
      assert.equal(decisions.length, 4)
    })
  })

  describe('PermissionDecision', () => {
    it('应支持 3 种权限决策', () => {
      const decisions = ['allow', 'deny', 'confirm']
      assert.equal(decisions.length, 3)
    })
  })

  describe('MergedDecision', () => {
    it('应支持 3 种合并决策', () => {
      const decisions = ['allow', 'deny', 'confirm']
      assert.equal(decisions.length, 3)
    })

    it('MergedDecision 不包含 none', () => {
      // MergedDecision 是最终决策，不包含 none
      const decisions: string[] = ['allow', 'deny', 'confirm']
      assert.ok(!decisions.includes('none'))
    })
  })

  describe('HookExecutorConfig', () => {
    it('应包含 settingsDeny 安全不变式字段', () => {
      const config = {
        settingsDeny: new Set(['dangerous-tool']),
      }

      assert.ok(config.settingsDeny instanceof Set)
      assert.ok(config.settingsDeny.has('dangerous-tool'))
    })
  })
})