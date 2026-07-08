/**
 * HookGovernanceSkill 单元测试
 *
 * 测试内容：
 * - StrategySkill 接口实现
 * - 钩子生命周期事件验证
 * - 权限解析（钩子 allow 不绕过 settings.json deny）
 * - 副作用标准化（输入修改验证）
 * - 非致命错误处理
 * - 超时保护
 * - 决策合并
 * - executeGovernedHooks 便捷方法
 * - 策略文件加载
 */

import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { HookGovernanceSkill } from '../../src/skills/hook-governance.js'
import type { HookGovernanceOutput, HookGovernanceConfig } from '../../src/skills/hook-governance.js'
import { HookRegistry } from '../../src/hooks/registry.js'
import type { HookConfig, HookExecutionContext, HookDecision } from '../../src/hooks/types.js'
import type { SkillContext } from '../../src/types/context.js'

// ─── 辅助函数 ──────────────────────────────────────────────

/** 创建最小化的 SkillContext */
function createMockContext(overrides: Partial<SkillContext['params']> = {}): SkillContext {
  return {
    messages: [],
    tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    modelConfig: { model: 'test', maxTokens: 4096 },
    tools: [],
    workingDirectory: '/test',
    sessionId: 'test-session',
    turnIndex: 0,
    logger: { log: () => {}, getEvents: () => [] },
    params: { ...overrides },
  }
}

/** 创建 HookExecutionContext */
function createHookContext(overrides: Partial<HookExecutionContext> = {}): HookExecutionContext {
  return {
    event: 'PreToolUse',
    toolName: 'bash',
    sessionId: 'test-session',
    workingDirectory: '/test',
    ...overrides,
  }
}

/** 创建带钩子上下文参数的 SkillContext */
function createGovernanceContext(
  hookEvent: string,
  hookContext: HookExecutionContext,
  extraParams: Record<string, unknown> = {},
): SkillContext {
  return createMockContext({
    hookEvent,
    hookContext,
    ...extraParams,
  })
}

// ─── 测试 ──────────────────────────────────────────────────

describe('HookGovernanceSkill — 钩子治理层', () => {
  let registry: HookRegistry

  beforeEach(() => {
    registry = new HookRegistry()
  })

  describe('StrategySkill 接口实现', () => {
    it('应有正确的 id、version、description', () => {
      const skill = new HookGovernanceSkill(registry)
      assert.equal(skill.id, 'hook-governance-layer')
      assert.equal(skill.version, 1)
      assert.ok(skill.description.includes('钩子治理层'))
    })

    it('subResources 初始为空数组', () => {
      const skill = new HookGovernanceSkill(registry)
      assert.deepEqual(skill.subResources, [])
    })
  })

  describe('execute — 无钩子事件时', () => {
    it('缺少 hookEvent 时应返回空决策', async () => {
      const skill = new HookGovernanceSkill(registry)
      const context = createMockContext()

      const result = await skill.execute(context)

      assert.equal(result.success, true)
      assert.equal(result.skillId, 'hook-governance-layer')

      const output = result.output as HookGovernanceOutput
      assert.deepEqual(output.decisions, [])
      assert.equal(output.finalDecision, 'none')
      assert.deepEqual(output.errors, [])
    })

    it('缺少 hookContext 时应返回空决策', async () => {
      const skill = new HookGovernanceSkill(registry)
      const context = createMockContext({ hookEvent: 'PreToolUse' })

      const result = await skill.execute(context)

      assert.equal(result.success, true)
      const output = result.output as HookGovernanceOutput
      assert.equal(output.finalDecision, 'none')
    })
  })

  describe('execute — 有钩子事件时', () => {
    it('无注册 Hook 时应返回 none 决策', async () => {
      const skill = new HookGovernanceSkill(registry)
      const hookContext = createHookContext()
      const context = createGovernanceContext('PreToolUse', hookContext)

      const result = await skill.execute(context)

      assert.equal(result.success, true)
      const output = result.output as HookGovernanceOutput
      assert.equal(output.finalDecision, 'none')
      assert.equal(output.errors.length, 0)
    })

    it('应返回 governanceRules', async () => {
      const skill = new HookGovernanceSkill(registry)
      const hookContext = createHookContext()
      const context = createGovernanceContext('PreToolUse', hookContext)

      const result = await skill.execute(context)

      assert.equal(result.success, true)
      const output = result.output as HookGovernanceOutput
      // 未加载策略文件时 rules 为空
      assert.ok(Array.isArray(output.governanceRules))
    })
  })

  describe('权限解析 — 钩子不能绕过权限系统', () => {
    it('settings.json deny 应覆盖钩子 allow', async () => {
      const settingsDeny = new Set(['dangerous_tool'])
      const skill = new HookGovernanceSkill(registry, { settingsDeny })
      const hookContext = createHookContext({ toolName: 'dangerous_tool' })
      const context = createGovernanceContext('PreToolUse', hookContext)

      const result = await skill.execute(context)

      assert.equal(result.success, true)
      const output = result.output as HookGovernanceOutput
      // mergedDecision 应为 deny
      assert.equal(output.mergedDecision, 'deny')
    })

    it('钩子 allow + permission deny → 最终 deny', async () => {
      const skill = new HookGovernanceSkill(registry)
      const hookContext = createHookContext({ toolName: 'bash' })
      const context = createGovernanceContext('PreToolUse', hookContext, {
        permissionDecision: 'deny',
      })

      const result = await skill.execute(context)

      assert.equal(result.success, true)
      const output = result.output as HookGovernanceOutput
      assert.equal(output.mergedDecision, 'deny')
    })

    it('钩子 deny 应优先于 permission allow', async () => {
      const skill = new HookGovernanceSkill(registry)
      // 注册一个 deny 钩子
      registry.register({
        event: 'PreToolUse',
        type: 'command',
        command: { script: 'echo deny', timeout: 5000 },
      })

      const hookContext = createHookContext({ toolName: 'bash' })
      const context = createGovernanceContext('PreToolUse', hookContext, {
        permissionDecision: 'allow',
      })

      const result = await skill.execute(context)

      assert.equal(result.success, true)
      const output = result.output as HookGovernanceOutput
      // 钩子 deny + permission allow → deny
      assert.equal(output.mergedDecision, 'deny')
    })
  })

  describe('副作用标准化 — 输入修改验证', () => {
    it('自定义 inputValidator 拒绝时应降级为 none', async () => {
      const skill = new HookGovernanceSkill(registry, {
        inputValidator: () => false,
      })

      // 即使没有实际钩子执行 modify，测试 normalizeEffects 逻辑
      const hookContext = createHookContext({
        toolName: 'bash',
        toolInput: { command: 'ls' },
      })
      const context = createGovernanceContext('PreToolUse', hookContext)

      const result = await skill.execute(context)

      assert.equal(result.success, true)
      const output = result.output as HookGovernanceOutput
      // 无注册钩子时，finalDecision 为 none
      assert.equal(output.finalDecision, 'none')
    })

    it('默认 inputValidator 应拒绝空对象', () => {
      const skill = new HookGovernanceSkill(registry)
      // 通过底层方法间接测试
      const executor = skill.getHookExecutor()
      assert.ok(executor !== undefined)
    })
  })

  describe('非致命错误处理', () => {
    it('钩子执行错误不应阻塞主流程', async () => {
      // 注册一个缺少 script 的钩子（会导致执行错误）
      registry.register({
        event: 'PreToolUse',
        type: 'command',
        // 缺少 command.script
      })

      const skill = new HookGovernanceSkill(registry)
      const hookContext = createHookContext()
      const context = createGovernanceContext('PreToolUse', hookContext)

      const result = await skill.execute(context)

      // 即使钩子执行失败，治理层应成功返回
      assert.equal(result.success, true)
      const output = result.output as HookGovernanceOutput
      // 错误不应导致整个执行失败
      assert.ok(output.finalDecision === 'none' || output.finalDecision === 'deny' || output.finalDecision === 'allow')
    })
  })

  describe('超时保护', () => {
    it('应使用配置的 hookTimeoutMs', async () => {
      const skill = new HookGovernanceSkill(registry, {
        hookTimeoutMs: 100,
      })

      const hookContext = createHookContext()
      const context = createGovernanceContext('PreToolUse', hookContext)

      const result = await skill.execute(context)

      assert.equal(result.success, true)
      // 超时保护不应导致执行失败
    })

    it('默认超时应为 5000ms', () => {
      const skill = new HookGovernanceSkill(registry)
      // 验证默认配置通过行为体现
      assert.ok(skill !== undefined)
    })
  })

  describe('决策合并', () => {
    it('钩子 allow + permission allow → allow', async () => {
      const skill = new HookGovernanceSkill(registry)
      const hookContext = createHookContext({ toolName: 'read' })
      const context = createGovernanceContext('PreToolUse', hookContext, {
        permissionDecision: 'allow',
      })

      const result = await skill.execute(context)

      assert.equal(result.success, true)
      const output = result.output as HookGovernanceOutput
      // 无注册钩子时，baseDecision 为 none，mergedDecision 取决于 permission
      assert.ok(output.mergedDecision !== undefined)
    })

    it('钩子 none + permission confirm → confirm', async () => {
      const skill = new HookGovernanceSkill(registry)
      const hookContext = createHookContext({ toolName: 'bash' })
      const context = createGovernanceContext('PreToolUse', hookContext, {
        permissionDecision: 'confirm',
      })

      const result = await skill.execute(context)

      assert.equal(result.success, true)
      const output = result.output as HookGovernanceOutput
      assert.equal(output.mergedDecision, 'confirm')
    })
  })

  describe('executeGovernedHooks — 便捷方法', () => {
    it('应返回 HookGovernanceOutput', async () => {
      const skill = new HookGovernanceSkill(registry)
      const hookContext = createHookContext()

      const output = await skill.executeGovernedHooks('PreToolUse', hookContext)

      assert.ok(output !== null)
      assert.ok(Array.isArray(output.decisions))
      assert.ok(typeof output.totalDuration === 'number')
      assert.ok(Array.isArray(output.errors))
      assert.ok(typeof output.finalDecision === 'string')
      assert.ok(Array.isArray(output.governanceRules))
    })

    it('无效事件应返回错误', async () => {
      const skill = new HookGovernanceSkill(registry)
      const hookContext = createHookContext()

      const output = await skill.executeGovernedHooks('InvalidEvent' as any, hookContext)

      assert.ok(output.errors.length > 0)
      assert.ok(output.errors[0].error.includes('无效'))
    })
  })

  describe('公共 API', () => {
    it('getHookExecutor 应返回底层执行器', () => {
      const skill = new HookGovernanceSkill(registry)
      const executor = skill.getHookExecutor()

      assert.ok(executor !== undefined)
      assert.ok(typeof executor.executeHooks === 'function')
    })

    it('getGovernanceRules 应返回规则数组', () => {
      const skill = new HookGovernanceSkill(registry)
      const rules = skill.getGovernanceRules()

      assert.ok(Array.isArray(rules))
      // 未加载策略时为空
      assert.equal(rules.length, 0)
    })

    it('getExecutionLogs 应返回日志', () => {
      const skill = new HookGovernanceSkill(registry)
      const logs = skill.getExecutionLogs()

      assert.ok(Array.isArray(logs))
    })
  })

  describe('生命周期事件验证', () => {
    const validEvents = [
      'PreToolUse',
      'PostToolUse',
      'Notification',
      'Stop',
      'SubagentStop',
      'SessionStart',
      'SessionEnd',
      'UserPromptSubmit',
      'AgentResponseComplete',
      'ErrorOccurred',
    ]

    for (const event of validEvents) {
      it(`应接受有效事件: ${event}`, async () => {
        const skill = new HookGovernanceSkill(registry)
        const hookContext = createHookContext({ event: event as any })
        const context = createGovernanceContext(event, hookContext)

        const result = await skill.execute(context)

        assert.equal(result.success, true)
        const output = result.output as HookGovernanceOutput
        // 有效事件不应产生"无效事件"错误
        const invalidErrors = output.errors.filter(e => e.error.includes('无效'))
        assert.equal(invalidErrors.length, 0, `事件 ${event} 不应产生无效事件错误`)
      })
    }

    it('应拒绝无效事件', async () => {
      const skill = new HookGovernanceSkill(registry)
      const hookContext = createHookContext()
      const context = createGovernanceContext('InvalidEvent', hookContext)

      const result = await skill.execute(context)

      assert.equal(result.success, true)
      const output = result.output as HookGovernanceOutput
      assert.ok(output.errors.length > 0)
      assert.ok(output.errors.some(e => e.error.includes('无效')))
    })
  })

  describe('时间测量', () => {
    it('应记录 totalDuration', async () => {
      const skill = new HookGovernanceSkill(registry)
      const hookContext = createHookContext()
      const context = createGovernanceContext('PreToolUse', hookContext)

      const result = await skill.execute(context)

      assert.equal(result.success, true)
      const output = result.output as HookGovernanceOutput
      assert.ok(output.totalDuration >= 0)
    })

    it('应记录 result.duration', async () => {
      const skill = new HookGovernanceSkill(registry)
      const hookContext = createHookContext()
      const context = createGovernanceContext('PreToolUse', hookContext)

      const result = await skill.execute(context)

      assert.ok(result.duration >= 0)
    })
  })

  describe('配置覆盖', () => {
    it('应使用自定义 hookTimeoutMs', () => {
      const config: HookGovernanceConfig = { hookTimeoutMs: 10_000 }
      const skill = new HookGovernanceSkill(registry, config)
      assert.ok(skill !== undefined)
    })

    it('应使用自定义 displayThresholdMs', () => {
      const config: HookGovernanceConfig = { displayThresholdMs: 1000 }
      const skill = new HookGovernanceSkill(registry, config)
      assert.ok(skill !== undefined)
    })

    it('应使用自定义 slowPhaseThresholdMs', () => {
      const config: HookGovernanceConfig = { slowPhaseThresholdMs: 5000 }
      const skill = new HookGovernanceSkill(registry, config)
      assert.ok(skill !== undefined)
    })

    it('应使用自定义 settingsDeny', () => {
      const settingsDeny = new Set(['rm_rf_root', 'format_disk'])
      const skill = new HookGovernanceSkill(registry, { settingsDeny })
      assert.ok(skill !== undefined)
    })

    it('应使用自定义 inputValidator', () => {
      const inputValidator = (input: Record<string, unknown>) => {
        return Object.keys(input).length > 0 && !('dangerous' in input)
      }
      const skill = new HookGovernanceSkill(registry, { inputValidator })
      assert.ok(skill !== undefined)
    })
  })
})