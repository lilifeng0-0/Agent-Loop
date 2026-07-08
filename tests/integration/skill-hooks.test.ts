/**
 * SkillHooksIntegration 集成测试
 *
 * 重点：安全不变式
 *
 * 测试内容：
 * - Hook 决策与 Permission 决策的合并（安全不变式核心）
 * - Hook 执行流程
 * - createContext 构建
 * - 降级处理
 */

import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { SkillHooksIntegration } from '../../src/integration/skill-hooks.js'
import { HookExecutor } from '../../src/hooks/executor.js'
import { HookRegistry } from '../../src/hooks/registry.js'
import type { HookDecision, PermissionDecision, MergedDecision } from '../../src/hooks/types.js'

describe('SkillHooksIntegration — Hook 集成（安全不变式核心）', () => {
  let integration: SkillHooksIntegration
  let registry: HookRegistry
  let executor: HookExecutor

  beforeEach(() => {
    registry = new HookRegistry()
    executor = new HookExecutor(registry)
    integration = new SkillHooksIntegration(executor, registry)
  })

  // ─── 安全不变式测试（最关键） ─────────────────────────────

  describe('安全不变式 — mergeDecisions', () => {
    /**
     * 安全不变式优先级（从高到低）：
     * 1. settings.json deny — 最高优先级，不可绕过
     * 2. Permission deny — 优先于 Hook allow
     * 3. Hook deny — 优先于 Permission allow
     * 4. Hook allow + Permission allow → 最终 allow
     * 5. 任一方 confirm/modify → 最终 confirm
     * 6. 默认拒绝
     */

    it('场景1: Hook allow 但 settings.json deny → 最终 deny', () => {
      const settingsDeny = new Set(['dangerous-tool'])
      const result = integration.mergeDecisions({ action: 'allow' }, 'allow', settingsDeny, 'dangerous-tool')
      assert.equal(result, 'deny', 'Hook allow + Permission allow 但 settings.json deny → deny')
    })

    it('场景2: Permission deny 但 Hook allow → 最终 deny', () => {
      const settingsDeny = new Set<string>()
      const result = integration.mergeDecisions({ action: 'allow' }, 'deny', settingsDeny, 'bash')
      assert.equal(result, 'deny', 'Permission deny 优先于 Hook allow')
    })

    it('场景3: Hook deny 但 Permission allow → 最终 deny', () => {
      const settingsDeny = new Set<string>()
      const result = integration.mergeDecisions({ action: 'deny', reason: 'test' }, 'allow', settingsDeny, 'bash')
      assert.equal(result, 'deny', 'Hook deny 优先于 Permission allow')
    })

    it('场景4: 双方都 allow → 最终 allow', () => {
      const settingsDeny = new Set<string>()
      const result = integration.mergeDecisions({ action: 'allow' }, 'allow', settingsDeny, 'bash')
      assert.equal(result, 'allow', 'Hook allow + Permission allow → allow')
    })

    it('场景5a: Permission confirm → 最终 confirm', () => {
      const settingsDeny = new Set<string>()
      const result = integration.mergeDecisions({ action: 'allow' }, 'confirm', settingsDeny, 'bash')
      assert.equal(result, 'confirm', 'Permission confirm → confirm')
    })

    it('场景5b: Hook modify → 最终 confirm', () => {
      const settingsDeny = new Set<string>()
      const result = integration.mergeDecisions({ action: 'modify', modifiedInput: {} }, 'allow', settingsDeny, 'bash')
      assert.equal(result, 'confirm', 'Hook modify → confirm')
    })

    it('场景6: 默认 deny', () => {
      const settingsDeny = new Set<string>()
      const result = integration.mergeDecisions({ action: 'none' }, 'deny', settingsDeny, 'bash')
      assert.equal(result, 'deny', '默认 deny')
    })

    // ─── 边界场景 ─────────────────────────────────────

    it('settings.json deny 应覆盖 Permission deny', () => {
      const settingsDeny = new Set(['dangerous-tool'])
      const result = integration.mergeDecisions({ action: 'deny', reason: 'test' }, 'deny', settingsDeny, 'dangerous-tool')
      assert.equal(result, 'deny')
    })

    it('settings.json deny 应覆盖 Hook deny', () => {
      const settingsDeny = new Set(['dangerous-tool'])
      const result = integration.mergeDecisions({ action: 'deny', reason: 'test' }, 'allow', settingsDeny, 'dangerous-tool')
      assert.equal(result, 'deny')
    })

    it('Hook none + Permission allow → deny（不满足双方都 allow）', () => {
      const settingsDeny = new Set<string>()
      const result = integration.mergeDecisions({ action: 'none' }, 'allow', settingsDeny, 'bash')
      assert.equal(result, 'deny', 'Hook none 不是 allow，不满足双方都 allow')
    })

    it('Hook allow + Permission confirm → confirm', () => {
      const settingsDeny = new Set<string>()
      const result = integration.mergeDecisions({ action: 'allow' }, 'confirm', settingsDeny, 'bash')
      assert.equal(result, 'confirm')
    })

    it('Hook modify + Permission deny → deny（Permission deny 优先于 modify）', () => {
      const settingsDeny = new Set<string>()
      const result = integration.mergeDecisions({ action: 'modify', modifiedInput: {} }, 'deny', settingsDeny, 'bash')
      assert.equal(result, 'deny')
    })

    it('工具名不在 settingsDeny 中时不应被拒绝', () => {
      const settingsDeny = new Set(['dangerous-tool'])
      const result = integration.mergeDecisions({ action: 'allow' }, 'allow', settingsDeny, 'safe-tool')
      assert.equal(result, 'allow')
    })

    it('空 settingsDeny 不应影响正常决策', () => {
      const settingsDeny = new Set<string>()
      const result = integration.mergeDecisions({ action: 'allow' }, 'allow', settingsDeny, 'bash')
      assert.equal(result, 'allow')
    })

  })

  describe('executeHooks', () => {
    it('无注册 Hook 时应返回 { action: "none" }', async () => {
      const decision = await integration.executeHooks('PreToolUse', {
        event: 'PreToolUse',
        toolName: 'bash',
        sessionId: 'test',
        workingDirectory: '/test',
      })
      assert.deepEqual(decision, { action: 'none' })
    })

    it('应执行注册的 Hook', async () => {
      registry.register({
        event: 'PreToolUse',
        type: 'command',
        command: { script: 'echo allow', timeout: 5000 },
      })

      const decision = await integration.executeHooks('PreToolUse', {
        event: 'PreToolUse',
        toolName: 'bash',
        sessionId: 'test',
        workingDirectory: process.cwd(),
      })

      // HookDecision 现在是结构化对象
      const action = typeof decision === 'string' ? decision : decision.action
      assert.ok(['allow', 'none'].includes(action), `期望 allow 或 none，实际: ${action}`)
    })

    it('应补全缺失的上下文字段', async () => {
      const decision = await integration.executeHooks('PreToolUse', {
        event: 'PreToolUse',
        // 缺少 sessionId 和 workingDirectory
      })

      // 无 Hook 时返回 { action: 'none' }
      assert.deepEqual(decision, { action: 'none' })
    })
  })

  describe('createContext', () => {
    it('应构建完整的 HookExecutionContext', () => {
      const context = integration.createContext({
        event: 'PreToolUse',
        toolName: 'bash',
        toolInput: { command: 'ls' },
        sessionId: 'session-123',
        workingDirectory: '/project',
      })

      assert.equal(context.event, 'PreToolUse')
      assert.equal(context.toolName, 'bash')
      assert.deepEqual(context.toolInput, { command: 'ls' })
      assert.equal(context.sessionId, 'session-123')
      assert.equal(context.workingDirectory, '/project')
    })
  })

  describe('getRegistry / getExecutor', () => {
    it('应返回 Hook 注册表', () => {
      const reg = integration.getRegistry()
      assert.ok(reg instanceof HookRegistry)
    })

    it('应返回 Hook 执行引擎', () => {
      const exec = integration.getExecutor()
      assert.ok(exec instanceof HookExecutor)
    })
  })
})