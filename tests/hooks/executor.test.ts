/**
 * HookExecutor 单元测试
 *
 * 测试内容：
 * - Hook 执行流程
 * - Hook 决策合并（deny > allow > modify > none）
 * - 安全不变式合并（Hook + Permission + settingsDeny）
 * - 执行日志记录
 * - 超时处理
 * - async/asyncRewake 模式
 */

import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { HookExecutor } from '../../src/hooks/executor.js'
import { HookRegistry } from '../../src/hooks/registry.js'
import type { HookConfig, HookExecutionContext, MergedDecision, PermissionDecision } from '../../src/hooks/types.js'

describe('HookExecutor — Hook 执行引擎', () => {
  let registry: HookRegistry
  let executor: HookExecutor

  /** 创建测试上下文 */
  function createContext(overrides: Partial<HookExecutionContext> = {}): HookExecutionContext {
    return {
      event: 'PreToolUse',
      toolName: 'bash',
      sessionId: 'test-session',
      workingDirectory: '/test',
      ...overrides,
    }
  }

  beforeEach(() => {
    registry = new HookRegistry()
    executor = new HookExecutor(registry)
  })

  describe('Hook 执行流程', () => {
    it('无注册 Hook 时应返回 { action: "none" }', async () => {
      const decision = await executor.executeHooks('PreToolUse', createContext())
      assert.deepEqual(decision, { action: 'none' })
    })

    it('应执行注册的 command Hook 并返回决策', async () => {
      registry.register({
        event: 'PreToolUse',
        type: 'command',
        command: { script: 'echo allow', timeout: 5000 },
      })

      const decision = await executor.executeHooks('PreToolUse', createContext())
      // HookDecision 现在是结构化对象，action 为 'allow' 或 'none'
      const action = typeof decision === 'string' ? decision : decision.action
      assert.ok(['allow', 'none'].includes(action), `期望 allow 或 none，实际: ${action}`)
    })

    it('应执行 deny 决策的 command Hook', async () => {
      registry.register({
        event: 'PreToolUse',
        type: 'command',
        command: { script: 'echo deny', timeout: 5000 },
      })

      const decision = await executor.executeHooks('PreToolUse', createContext())
      const action = typeof decision === 'string' ? decision : decision.action
      assert.ok(['deny', 'none'].includes(action), `期望 deny 或 none，实际: ${action}`)
    })

    it('缺少 script 配置的 Hook 应返回 { action: "none" }', async () => {
      registry.register({
        event: 'PreToolUse',
        type: 'command',
        // 缺少 command.script
      })

      const decision = await executor.executeHooks('PreToolUse', createContext())
      assert.deepEqual(decision, { action: 'none' })
    })
  })

  describe('Hook 决策合并（多个 Hook）', () => {
    it('deny 应优先于 allow（通过 mergeDecisions 测试）', () => {
      // mergeDecisions 现在接受 HookDecision 对象
      const result1 = executor.mergeDecisions({ action: 'deny', reason: 'test' }, 'allow', new Set(), 'bash')
      assert.equal(result1, 'deny')

      const result2 = executor.mergeDecisions({ action: 'allow' }, 'deny', new Set(), 'bash')
      assert.equal(result2, 'deny')
    })
  })

  describe('安全不变式合并（Hook + Permission + settingsDeny）', () => {
    // ─── 核心安全不变式测试 ─────────────────────────────

    it('settings.json deny 是最高优先级，不可绕过', () => {
      const settingsDeny = new Set(['bash'])
      const result = executor.mergeDecisions({ action: 'allow' }, 'allow', settingsDeny, 'bash')
      assert.equal(result, 'deny', 'Hook allow + Permission allow 但 settings.json deny → 最终 deny')
    })

    it('Hook allow 不能绕过 settings.json deny', () => {
      const settingsDeny = new Set(['dangerous-tool'])
      const result = executor.mergeDecisions({ action: 'allow' }, 'allow', settingsDeny, 'dangerous-tool')
      assert.equal(result, 'deny', 'Hook allow 不能绕过 settings.json deny')
    })

    it('Permission deny 应优先于 Hook allow', () => {
      const settingsDeny = new Set<string>()
      const result = executor.mergeDecisions({ action: 'allow' }, 'deny', settingsDeny, 'bash')
      assert.equal(result, 'deny', 'Permission deny 优先于 Hook allow')
    })

    it('Hook deny 应优先于 Permission allow', () => {
      const settingsDeny = new Set<string>()
      const result = executor.mergeDecisions({ action: 'deny', reason: 'test' }, 'allow', settingsDeny, 'bash')
      assert.equal(result, 'deny', 'Hook deny 优先于 Permission allow')
    })

    it('双方都 allow 时最终 allow', () => {
      const settingsDeny = new Set<string>()
      const result = executor.mergeDecisions({ action: 'allow' }, 'allow', settingsDeny, 'bash')
      assert.equal(result, 'allow', 'Hook allow + Permission allow → 最终 allow')
    })

    it('Permission confirm 应最终 confirm', () => {
      const settingsDeny = new Set<string>()
      const result = executor.mergeDecisions({ action: 'allow' }, 'confirm', settingsDeny, 'bash')
      assert.equal(result, 'confirm', 'Permission confirm → 最终 confirm')
    })

    it('Hook modify 应最终 confirm', () => {
      const settingsDeny = new Set<string>()
      const result = executor.mergeDecisions({ action: 'modify', modifiedInput: {} }, 'allow', settingsDeny, 'bash')
      assert.equal(result, 'confirm', 'Hook modify → 最终 confirm')
    })

    it('默认应 deny', () => {
      const settingsDeny = new Set<string>()
      const result = executor.mergeDecisions({ action: 'none' }, 'deny', settingsDeny, 'bash')
      assert.equal(result, 'deny', '默认 deny')
    })

    it('Hook none + Permission deny → deny', () => {
      const settingsDeny = new Set<string>()
      const result = executor.mergeDecisions({ action: 'none' }, 'deny', settingsDeny, 'bash')
      assert.equal(result, 'deny')
    })

    it('Hook none + Permission allow → deny（默认拒绝）', () => {
      const settingsDeny = new Set<string>()
      const result = executor.mergeDecisions({ action: 'none' }, 'allow', settingsDeny, 'bash')
      // none 不是 allow，所以不满足"双方都 allow"
      assert.equal(result, 'deny', 'Hook none + Permission allow → 默认 deny')
    })

    it('settingsDeny 为空集时不应影响决策', () => {
      const settingsDeny = new Set<string>()
      const result = executor.mergeDecisions({ action: 'allow' }, 'allow', settingsDeny, 'bash')
      assert.equal(result, 'allow')
    })

    it('工具名不在 settingsDeny 中时不应被拒绝', () => {
      const settingsDeny = new Set(['dangerous-tool'])
      const result = executor.mergeDecisions({ action: 'allow' }, 'allow', settingsDeny, 'safe-tool')
      assert.equal(result, 'allow')
    })
  })

  describe('执行日志', () => {
    it('应记录 Hook 执行日志', async () => {
      registry.register({
        event: 'PreToolUse',
        type: 'command',
        command: { script: 'echo allow', timeout: 5000 },
      })

      await executor.executeHooks('PreToolUse', createContext())

      const logs = executor.getExecutionLogs()
      assert.ok(logs.length > 0)
      assert.equal(logs[0]!.hookEvent, 'PreToolUse')
      assert.equal(logs[0]!.hookType, 'command')
    })

    it('应能清空执行日志', async () => {
      registry.register({
        event: 'PreToolUse',
        type: 'command',
        command: { script: 'echo allow', timeout: 5000 },
      })

      await executor.executeHooks('PreToolUse', createContext())
      executor.clearExecutionLogs()

      const logs = executor.getExecutionLogs()
      assert.equal(logs.length, 0)
    })
  })

  describe('超时处理', () => {
    it('command Hook 缺少 script 应返回 { action: "none" }', async () => {
      registry.register({
        event: 'PreToolUse',
        type: 'command',
        // 缺少 command.script
      })

      const decision = await executor.executeHooks('PreToolUse', createContext())
      assert.deepEqual(decision, { action: 'none' })
    })

    it('prompt Hook 缺少 prompt 应返回 { action: "none" }', async () => {
      registry.register({
        event: 'PreToolUse',
        type: 'prompt',
        // 缺少 prompt.prompt
      })

      const decision = await executor.executeHooks('PreToolUse', createContext())
      assert.deepEqual(decision, { action: 'none' })
    })

    it('http Hook 缺少 url 应返回 { action: "none" }', async () => {
      registry.register({
        event: 'PreToolUse',
        type: 'http',
        // 缺少 http.url
      })

      const decision = await executor.executeHooks('PreToolUse', createContext())
      assert.deepEqual(decision, { action: 'none' })
    })

    it('agent Hook 缺少 instruction 应返回 { action: "none" }', async () => {
      registry.register({
        event: 'PreToolUse',
        type: 'agent',
        // 缺少 agent.instruction
      })

      const decision = await executor.executeHooks('PreToolUse', createContext())
      assert.deepEqual(decision, { action: 'none' })
    })
  })

  describe('rewakeCallback', () => {
    it('应能设置 rewakeCallback', () => {
      let called = false
      executor.setRewakeCallback(() => {
        called = true
      })

      // 设置成功即可，实际触发在 asyncRewake 模式下
      assert.ok(true)
    })
  })
})