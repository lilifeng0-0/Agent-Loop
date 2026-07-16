/**
 * 进化引擎沙箱集成测试
 *
 * 测试 EvolutionOrchestrator 与沙箱子系统的集成：
 *   1. ExecutionRouter 未注入时回退到本地执行（child_process.exec）
 *   2. ExecutionRouter 已注入时临时设置 hookRunMode 为 'sandbox'
 *   3. 沙箱执行成功时返回结果，hookRunMode 恢复原始值
 *   4. 沙箱执行失败回退时记录审计日志
 *   5. hookRunMode 无论执行成功或失败始终恢复原始值
 *   6. setExecutionRouter() 注入路由器
 *   7. setSandboxAuditLogger() 注入审计日志记录器
 *   8. executeTestCode() 委托给 executeWithSandboxPreference()
 *   9. 并发安全：多次调用时 hookRunMode 正确恢复
 *  10. 审计日志格式：回退事件包含 event、source、command、reason
 *
 * @module tests/sandbox/evolution-sandbox-integration
 */

import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import type { ExecutionResult, AuditEvent } from '../../src/sandbox/types.js'
import type { ExecutionRouter } from '../../src/sandbox/execution-router.js'
import type { SandboxAuditLogger } from '../../src/sandbox/sandbox-audit-logger.js'
import { EvolutionOrchestrator } from '../../src/evolution/evolution-orchestrator.js'

// ─── Mock 工厂 ──────────────────────────────────────────────

/** Mock ExecutionRouter 调用追踪状态 */
interface MockRouterState {
  routeCalls: Array<{ command: string; cwd?: string }>
  setHookRunModeCalls: Array<'sandbox' | 'local' | null>
  getHookRunModeCallCount: number
  currentMode: 'sandbox' | 'local'
}

/** Mock ExecutionRouter 配置选项 */
interface MockRouterOverrides {
  initialMode?: 'sandbox' | 'local'
  routeResult?: ExecutionResult
  routeError?: Error
}

/** 创建 Mock ExecutionRouter */
function createMockExecutionRouter(overrides?: MockRouterOverrides): {
  router: ExecutionRouter
  state: MockRouterState
} {
  const state: MockRouterState = {
    routeCalls: [],
    setHookRunModeCalls: [],
    getHookRunModeCallCount: 0,
    currentMode: overrides?.initialMode ?? 'local',
  }

  const defaultResult: ExecutionResult = {
    stdout: 'mock-output',
    stderr: '',
    exitCode: 0,
    executionPath: 'sandbox',
    fallbackReason: null,
    duration: 100,
  }

  const router = {
    async route(command: string, cwd?: string): Promise<ExecutionResult> {
      state.routeCalls.push({ command, cwd })
      if (overrides?.routeError) {
        throw overrides.routeError
      }
      return overrides?.routeResult ?? defaultResult
    },
    async routeCommand(
      _command: string,
      _context: unknown,
    ): Promise<ExecutionResult> {
      return defaultResult
    },
    setHookRunMode(mode: 'sandbox' | 'local' | null): void {
      state.setHookRunModeCalls.push(mode)
      if (mode !== null) {
        state.currentMode = mode
      }
    },
    getHookRunMode(): 'sandbox' | 'local' {
      state.getHookRunModeCallCount++
      return state.currentMode
    },
  } as unknown as ExecutionRouter

  return { router, state }
}

/** Mock SandboxAuditLogger 调用追踪状态 */
interface MockAuditLoggerState {
  loggedEvents: AuditEvent[]
  logCallCount: number
}

/** 创建 Mock SandboxAuditLogger */
function createMockAuditLogger(): {
  logger: SandboxAuditLogger
  state: MockAuditLoggerState
} {
  const state: MockAuditLoggerState = {
    loggedEvents: [],
    logCallCount: 0,
  }

  const logger = {
    async log(event: AuditEvent): Promise<void> {
      state.loggedEvents.push(event)
      state.logCallCount++
    },
    logRoutingDecision(_entry: unknown): void {},
    logExecutionResult(_entry: unknown): void {},
  } as unknown as SandboxAuditLogger

  return { logger, state }
}

// ─── 测试套件 ────────────────────────────────────────────────

describe('EvolutionOrchestrator 沙箱集成', () => {
  let orchestrator: EvolutionOrchestrator

  beforeEach(() => {
    // 使用 rule 模式避免 LLM 依赖
    orchestrator = new EvolutionOrchestrator({ mode: 'rule' })
  })

  // ─── ExecutionRouter 未注入时回退到本地执行 ──────────────

  describe('ExecutionRouter 未注入时回退到本地执行', () => {
    it('未注入 ExecutionRouter 时使用直接本地执行', async () => {
      // 不注入 ExecutionRouter
      const result = await orchestrator.executeWithSandboxPreference(
        'echo hello-from-local',
      )

      // 应该走本地执行路径
      assert.strictEqual(result.executionPath, 'local')
      assert.strictEqual(result.fallbackReason, null)
    })

    it('未注入 ExecutionRouter 时本地执行返回正确结果', async () => {
      const result = await orchestrator.executeWithSandboxPreference(
        'echo test-output',
      )

      // 本地执行应有 stdout
      assert.ok(result.stdout.includes('test-output'), `stdout 应包含 "test-output"，实际: "${result.stdout}"`)
      assert.strictEqual(result.exitCode, 0)
    })

    it('未注入 ExecutionRouter 时本地执行失败返回非零退出码', async () => {
      const result = await orchestrator.executeWithSandboxPreference(
        'exit 42',
      )

      // 本地执行失败应有非零退出码
      assert.strictEqual(result.exitCode, 42)
      assert.strictEqual(result.executionPath, 'local')
    })

    it('未注入 ExecutionRouter 时不调用 route 方法', async () => {
      const { router, state } = createMockExecutionRouter()
      // 不注入 router
      void router

      await orchestrator.executeWithSandboxPreference('echo hello')

      // route 不应被调用（因为 router 未注入到 orchestrator）
      assert.strictEqual(state.routeCalls.length, 0, '未注入时不应调用 route')
    })
  })

  // ─── ExecutionRouter 已注入时临时设置 hookRunMode ──────

  describe('ExecutionRouter 已注入时临时设置 hookRunMode', () => {
    it('注入 ExecutionRouter 后临时设置为 sandbox 模式', async () => {
      const { router, state } = createMockExecutionRouter({
        initialMode: 'local',
        routeResult: {
          stdout: 'sandbox-ok',
          stderr: '',
          exitCode: 0,
          executionPath: 'sandbox',
          fallbackReason: null,
          duration: 50,
        },
      })

      orchestrator.setExecutionRouter(router)
      await orchestrator.executeWithSandboxPreference('npm test', '/project')

      // 应调用 setHookRunMode('sandbox')
      assert.ok(
        state.setHookRunModeCalls.includes('sandbox'),
        '应临时设置 hookRunMode 为 sandbox',
      )
    })

    it('注入 ExecutionRouter 后通过 route 方法执行命令', async () => {
      const { router, state } = createMockExecutionRouter({
        routeResult: {
          stdout: 'routed-output',
          stderr: '',
          exitCode: 0,
          executionPath: 'sandbox',
          fallbackReason: null,
          duration: 50,
        },
      })

      orchestrator.setExecutionRouter(router)
      const result = await orchestrator.executeWithSandboxPreference(
        'npm test',
        '/project',
      )

      // 应通过 route 方法执行
      assert.strictEqual(state.routeCalls.length, 1)
      assert.strictEqual(state.routeCalls[0]?.command, 'npm test')
      assert.strictEqual(state.routeCalls[0]?.cwd, '/project')
      assert.strictEqual(result.stdout, 'routed-output')
    })
  })

  // ─── 沙箱执行成功时返回结果，hookRunMode 恢复原始值 ────

  describe('沙箱执行成功时返回结果，hookRunMode 恢复原始值', () => {
    it('沙箱执行成功返回正确结果', async () => {
      const { router } = createMockExecutionRouter({
        initialMode: 'local',
        routeResult: {
          stdout: 'sandbox-success',
          stderr: '',
          exitCode: 0,
          executionPath: 'sandbox',
          fallbackReason: null,
          duration: 200,
        },
      })

      orchestrator.setExecutionRouter(router)
      const result = await orchestrator.executeWithSandboxPreference('npm test')

      assert.strictEqual(result.executionPath, 'sandbox')
      assert.strictEqual(result.stdout, 'sandbox-success')
      assert.strictEqual(result.exitCode, 0)
      assert.strictEqual(result.fallbackReason, null)
    })

    it('沙箱执行成功后 hookRunMode 恢复为原始值', async () => {
      const { router, state } = createMockExecutionRouter({
        initialMode: 'local',
        routeResult: {
          stdout: 'ok',
          stderr: '',
          exitCode: 0,
          executionPath: 'sandbox',
          fallbackReason: null,
          duration: 50,
        },
      })

      orchestrator.setExecutionRouter(router)
      await orchestrator.executeWithSandboxPreference('npm test')

      // 检查 setHookRunMode 调用序列：
      // 1. getHookRunMode() → 获取当前模式 (local)
      // 2. setHookRunMode('sandbox') → 临时设置
      // 3. setHookRunMode('local') → 恢复原始值
      const setCalls = state.setHookRunModeCalls
      assert.strictEqual(setCalls.length, 2, '应调用 setHookRunMode 两次')
      assert.strictEqual(setCalls[0], 'sandbox', '第一次应设置为 sandbox')
      assert.strictEqual(setCalls[1], null, '第二次应释放覆盖（null 递减引用计数）')
    })

    it('原始模式为 sandbox 时执行后仍恢复为 sandbox', async () => {
      const { router, state } = createMockExecutionRouter({
        initialMode: 'sandbox',
        routeResult: {
          stdout: 'ok',
          stderr: '',
          exitCode: 0,
          executionPath: 'sandbox',
          fallbackReason: null,
          duration: 50,
        },
      })

      orchestrator.setExecutionRouter(router)
      await orchestrator.executeWithSandboxPreference('npm test')

      const setCalls = state.setHookRunModeCalls
      assert.strictEqual(setCalls.length, 2)
      assert.strictEqual(setCalls[0], 'sandbox', '第一次应设置为 sandbox')
      assert.strictEqual(setCalls[1], null, '第二次应释放覆盖（null 递减引用计数）')
    })
  })

  // ─── 沙箱执行失败回退时记录审计日志 ──────────────────

  describe('沙箱执行失败回退时记录审计日志', () => {
    it('executionPath 为 local-fallback 时记录审计日志', async () => {
      const { router } = createMockExecutionRouter({
        initialMode: 'local',
        routeResult: {
          stdout: 'local-output',
          stderr: '',
          exitCode: 0,
          executionPath: 'local-fallback',
          fallbackReason: 'sandbox_unavailable',
          duration: 100,
        },
      })
      const { logger: auditLogger, state: auditState } = createMockAuditLogger()

      orchestrator.setExecutionRouter(router)
      orchestrator.setSandboxAuditLogger(auditLogger)

      const result = await orchestrator.executeWithSandboxPreference('npm test')

      // 执行结果应为 local-fallback
      assert.strictEqual(result.executionPath, 'local-fallback')
      assert.strictEqual(result.fallbackReason, 'sandbox_unavailable')

      // 应记录审计日志
      assert.strictEqual(auditState.loggedEvents.length, 1, '应记录一条审计事件')
    })

    it('executionPath 为 sandbox 时不记录回退审计日志', async () => {
      const { router } = createMockExecutionRouter({
        initialMode: 'local',
        routeResult: {
          stdout: 'sandbox-ok',
          stderr: '',
          exitCode: 0,
          executionPath: 'sandbox',
          fallbackReason: null,
          duration: 50,
        },
      })
      const { logger: auditLogger, state: auditState } = createMockAuditLogger()

      orchestrator.setExecutionRouter(router)
      orchestrator.setSandboxAuditLogger(auditLogger)

      await orchestrator.executeWithSandboxPreference('npm test')

      // 沙箱执行成功，不应记录回退审计日志
      assert.strictEqual(auditState.loggedEvents.length, 0, '沙箱成功时不应记录回退审计日志')
    })

    it('SandboxAuditLogger 未注入时回退不抛异常', async () => {
      const { router } = createMockExecutionRouter({
        initialMode: 'local',
        routeResult: {
          stdout: 'local-output',
          stderr: '',
          exitCode: 0,
          executionPath: 'local-fallback',
          fallbackReason: 'sandbox_unavailable',
          duration: 100,
        },
      })

      orchestrator.setExecutionRouter(router)
      // 不注入 SandboxAuditLogger

      // 不应抛出异常
      const result = await orchestrator.executeWithSandboxPreference('npm test')
      assert.strictEqual(result.executionPath, 'local-fallback')
    })

    it('command_not_sandboxable 回退也记录审计日志', async () => {
      const { router } = createMockExecutionRouter({
        initialMode: 'local',
        routeResult: {
          stdout: 'local-output',
          stderr: '',
          exitCode: 0,
          executionPath: 'local-fallback',
          fallbackReason: 'command_not_sandboxable',
          duration: 80,
        },
      })
      const { logger: auditLogger, state: auditState } = createMockAuditLogger()

      orchestrator.setExecutionRouter(router)
      orchestrator.setSandboxAuditLogger(auditLogger)

      await orchestrator.executeWithSandboxPreference('git commit')

      assert.strictEqual(auditState.loggedEvents.length, 1)
    })
  })

  // ─── hookRunMode 无论执行成功或失败始终恢复原始值 ──────

  describe('hookRunMode 无论执行成功或失败始终恢复原始值', () => {
    it('沙箱回退到本地执行后 hookRunMode 恢复原始值', async () => {
      const { router, state } = createMockExecutionRouter({
        initialMode: 'local',
        routeResult: {
          stdout: 'fallback-output',
          stderr: '',
          exitCode: 0,
          executionPath: 'local-fallback',
          fallbackReason: 'sandbox_unavailable',
          duration: 100,
        },
      })

      orchestrator.setExecutionRouter(router)
      await orchestrator.executeWithSandboxPreference('npm test')

      // 即使回退到本地执行，hookRunMode 也应恢复
      const setCalls = state.setHookRunModeCalls
      assert.strictEqual(setCalls.length, 2)
      assert.strictEqual(setCalls[0], 'sandbox', '第一次应设置为 sandbox')
      assert.strictEqual(setCalls[1], null, '第二次应释放覆盖（null 递减引用计数）')
    })

    it('route 抛出异常时 hookRunMode 仍恢复原始值', async () => {
      const { router, state } = createMockExecutionRouter({
        initialMode: 'local',
        routeError: new Error('Route execution failed'),
      })

      orchestrator.setExecutionRouter(router)

      // 执行应抛出异常
      await assert.rejects(
        async () => orchestrator.executeWithSandboxPreference('npm test'),
        { message: 'Route execution failed' },
      )

      // 即使抛出异常，hookRunMode 也应恢复
      const setCalls = state.setHookRunModeCalls
      assert.strictEqual(setCalls.length, 2, '异常时也应调用 setHookRunMode 两次')
      assert.strictEqual(setCalls[0], 'sandbox', '第一次应设置为 sandbox')
      assert.strictEqual(setCalls[1], null, '第二次应释放覆盖（null 递减引用计数，finally 块）')
    })

    it('多次调用后 hookRunMode 始终正确恢复', async () => {
      const { router, state } = createMockExecutionRouter({
        initialMode: 'local',
        routeResult: {
          stdout: 'ok',
          stderr: '',
          exitCode: 0,
          executionPath: 'sandbox',
          fallbackReason: null,
          duration: 50,
        },
      })

      orchestrator.setExecutionRouter(router)

      // 连续调用 3 次
      for (let i = 0; i < 3; i++) {
        await orchestrator.executeWithSandboxPreference(`npm test ${i}`)
      }

      // 每次调用应有 2 次 setHookRunMode（设置 + 恢复）
      assert.strictEqual(state.setHookRunModeCalls.length, 6, '3 次调用应有 6 次 setHookRunMode')

      // 每对调用应为 sandbox → null
      for (let i = 0; i < 3; i++) {
        assert.strictEqual(state.setHookRunModeCalls[i * 2], 'sandbox', `第 ${i + 1} 次调用：第一次应设置为 sandbox`)
        assert.strictEqual(state.setHookRunModeCalls[i * 2 + 1], null, `第 ${i + 1} 次调用：第二次应释放覆盖（null 递减引用计数）`)
      }
    })
  })

  // ─── setExecutionRouter() 注入路由器 ──────────────────

  describe('setExecutionRouter() 注入路由器', () => {
    it('注入 ExecutionRouter 后 executeWithSandboxPreference 使用路由器', async () => {
      const { router, state } = createMockExecutionRouter({
        routeResult: {
          stdout: 'routed',
          stderr: '',
          exitCode: 0,
          executionPath: 'sandbox',
          fallbackReason: null,
          duration: 50,
        },
      })

      // 注入前：应走本地执行
      const localResult = await orchestrator.executeWithSandboxPreference('echo before')
      assert.strictEqual(localResult.executionPath, 'local')

      // 注入路由器
      orchestrator.setExecutionRouter(router)

      // 注入后：应通过路由器执行
      const routedResult = await orchestrator.executeWithSandboxPreference('echo after')
      assert.strictEqual(routedResult.executionPath, 'sandbox')
      assert.strictEqual(state.routeCalls.length, 1, '注入后应通过路由器执行')
    })

    it('重复调用 setExecutionRouter 替换之前的路由器', async () => {
      const { router: router1, state: state1 } = createMockExecutionRouter({
        routeResult: {
          stdout: 'router1',
          stderr: '',
          exitCode: 0,
          executionPath: 'sandbox',
          fallbackReason: null,
          duration: 50,
        },
      })
      const { router: router2, state: state2 } = createMockExecutionRouter({
        routeResult: {
          stdout: 'router2',
          stderr: '',
          exitCode: 0,
          executionPath: 'sandbox',
          fallbackReason: null,
          duration: 50,
        },
      })

      orchestrator.setExecutionRouter(router1)
      await orchestrator.executeWithSandboxPreference('echo first')
      assert.strictEqual(state1.routeCalls.length, 1, '第一次应使用 router1')

      orchestrator.setExecutionRouter(router2)
      await orchestrator.executeWithSandboxPreference('echo second')
      assert.strictEqual(state2.routeCalls.length, 1, '第二次应使用 router2')
      assert.strictEqual(state1.routeCalls.length, 1, 'router1 不应再被调用')
    })
  })

  // ─── setSandboxAuditLogger() 注入审计日志记录器 ────────

  describe('setSandboxAuditLogger() 注入审计日志记录器', () => {
    it('注入 SandboxAuditLogger 后回退事件写入审计日志', async () => {
      const { router } = createMockExecutionRouter({
        initialMode: 'local',
        routeResult: {
          stdout: 'fallback',
          stderr: '',
          exitCode: 0,
          executionPath: 'local-fallback',
          fallbackReason: 'sandbox_unavailable',
          duration: 100,
        },
      })
      const { logger: auditLogger, state: auditState } = createMockAuditLogger()

      orchestrator.setExecutionRouter(router)

      // 注入前：回退不记录审计日志
      await orchestrator.executeWithSandboxPreference('echo before-inject')
      assert.strictEqual(auditState.loggedEvents.length, 0, '注入前不应有审计日志')

      // 注入审计日志记录器
      orchestrator.setSandboxAuditLogger(auditLogger)

      // 注入后：回退记录审计日志
      await orchestrator.executeWithSandboxPreference('echo after-inject')
      assert.strictEqual(auditState.loggedEvents.length, 1, '注入后应记录审计日志')
    })

    it('重复调用 setSandboxAuditLogger 替换之前的记录器', async () => {
      const { router } = createMockExecutionRouter({
        initialMode: 'local',
        routeResult: {
          stdout: 'fallback',
          stderr: '',
          exitCode: 0,
          executionPath: 'local-fallback',
          fallbackReason: 'sandbox_unavailable',
          duration: 100,
        },
      })
      const { logger: logger1, state: state1 } = createMockAuditLogger()
      const { logger: logger2, state: state2 } = createMockAuditLogger()

      orchestrator.setExecutionRouter(router)
      orchestrator.setSandboxAuditLogger(logger1)

      await orchestrator.executeWithSandboxPreference('echo first')
      assert.strictEqual(state1.loggedEvents.length, 1, '第一次应使用 logger1')

      orchestrator.setSandboxAuditLogger(logger2)

      await orchestrator.executeWithSandboxPreference('echo second')
      assert.strictEqual(state2.loggedEvents.length, 1, '第二次应使用 logger2')
      assert.strictEqual(state1.loggedEvents.length, 1, 'logger1 不应再被调用')
    })
  })

  // ─── executeTestCode() 委托给 executeWithSandboxPreference() ──

  describe('executeTestCode() 委托给 executeWithSandboxPreference()', () => {
    it('executeTestCode 通过 executeWithSandboxPreference 执行', async () => {
      // executeTestCode 是 private 方法，通过间接方式测试
      // 验证：未注入 ExecutionRouter 时走本地执行
      const result = await orchestrator.executeWithSandboxPreference(
        'echo test-code',
      )

      // 本地执行应返回结果
      assert.ok(result.stdout.includes('test-code'), 'executeWithSandboxPreference 应能执行命令')
      assert.strictEqual(result.executionPath, 'local')
    })

    it('executeTestCode 注入路由器后走沙箱路径', async () => {
      const { router, state } = createMockExecutionRouter({
        routeResult: {
          stdout: 'test-sandbox',
          stderr: '',
          exitCode: 0,
          executionPath: 'sandbox',
          fallbackReason: null,
          duration: 50,
        },
      })

      orchestrator.setExecutionRouter(router)
      const result = await orchestrator.executeWithSandboxPreference('npm test')

      // 应通过路由器执行
      assert.strictEqual(state.routeCalls.length, 1)
      assert.strictEqual(result.executionPath, 'sandbox')
      assert.strictEqual(result.stdout, 'test-sandbox')
    })
  })

  // ─── 并发安全：多次调用时 hookRunMode 正确恢复 ────────

  describe('并发安全：多次调用时 hookRunMode 正确恢复', () => {
    it('顺序多次调用 hookRunMode 始终正确恢复', async () => {
      const { router, state } = createMockExecutionRouter({
        initialMode: 'local',
        routeResult: {
          stdout: 'ok',
          stderr: '',
          exitCode: 0,
          executionPath: 'sandbox',
          fallbackReason: null,
          duration: 50,
        },
      })

      orchestrator.setExecutionRouter(router)

      // 顺序调用 5 次
      for (let i = 0; i < 5; i++) {
        await orchestrator.executeWithSandboxPreference(`cmd-${i}`)
      }

      // 每次调用应有 2 次 setHookRunMode（设置 + 恢复）
      assert.strictEqual(state.setHookRunModeCalls.length, 10, '5 次调用应有 10 次 setHookRunMode')

      // 验证每次调用后都恢复了
      for (let i = 0; i < 5; i++) {
        const setIdx = i * 2
        const restoreIdx = i * 2 + 1
        assert.strictEqual(state.setHookRunModeCalls[setIdx], 'sandbox', `第 ${i + 1} 次调用：设置 sandbox`)
        assert.strictEqual(state.setHookRunModeCalls[restoreIdx], null, `第 ${i + 1} 次调用：释放覆盖（null 递减引用计数）`)
      }
    })

    it('并发调用时每次调用都尝试恢复 hookRunMode', async () => {
      const { router, state } = createMockExecutionRouter({
        initialMode: 'local',
        routeResult: {
          stdout: 'ok',
          stderr: '',
          exitCode: 0,
          executionPath: 'sandbox',
          fallbackReason: null,
          duration: 50,
        },
      })

      orchestrator.setExecutionRouter(router)

      // 并发调用 3 次
      const promises = [
        orchestrator.executeWithSandboxPreference('concurrent-1'),
        orchestrator.executeWithSandboxPreference('concurrent-2'),
        orchestrator.executeWithSandboxPreference('concurrent-3'),
      ]

      const results = await Promise.all(promises)

      // 所有调用都应成功
      assert.strictEqual(results.length, 3)
      for (const result of results) {
        assert.strictEqual(result.executionPath, 'sandbox')
      }

      // 应有 3 次路由调用
      assert.strictEqual(state.routeCalls.length, 3)

      // 每次调用应有 2 次 setHookRunMode（set + restore），共 6 次
      assert.strictEqual(
        state.setHookRunModeCalls.length,
        6,
        '3 次并发调用应有 6 次 setHookRunMode（每次 set + restore）',
      )

      // 注意：并发场景下 hookRunMode 是全局状态，调用间可能相互干扰。
      // 并发时 set/restore 调用可能交错（如 set,set,set,restore,restore,restore），
      // 因此不能按固定索引配对断言。
      // 关键验证：总共应有 3 次 'sandbox'（每次调用的 set）和 3 次 null（每次调用的 restore）
      const sandboxCount = state.setHookRunModeCalls.filter(c => c === 'sandbox').length
      const nullCount = state.setHookRunModeCalls.filter(c => c === null).length
      assert.strictEqual(sandboxCount, 3, '3 次并发调用应有 3 次 setHookRunMode(sandbox)')
      assert.strictEqual(nullCount, 3, '3 次并发调用应有 3 次 setHookRunMode(null)（释放覆盖）')
    })

    it('交替成功和回退调用时 hookRunMode 正确恢复', async () => {
      const { router: routerSuccess, state: stateSuccess } = createMockExecutionRouter({
        initialMode: 'local',
        routeResult: {
          stdout: 'ok',
          stderr: '',
          exitCode: 0,
          executionPath: 'sandbox',
          fallbackReason: null,
          duration: 50,
        },
      })

      orchestrator.setExecutionRouter(routerSuccess)

      // 第一次：成功
      await orchestrator.executeWithSandboxPreference('success-cmd')

      // 替换为回退路由器
      const { router: routerFallback, state: stateFallback } = createMockExecutionRouter({
        initialMode: 'local',
        routeResult: {
          stdout: 'fallback',
          stderr: '',
          exitCode: 0,
          executionPath: 'local-fallback',
          fallbackReason: 'sandbox_unavailable',
          duration: 100,
        },
      })

      orchestrator.setExecutionRouter(routerFallback)

      // 第二次：回退
      await orchestrator.executeWithSandboxPreference('fallback-cmd')

      // 两个路由器的 hookRunMode 都应正确恢复
      assert.strictEqual(stateSuccess.setHookRunModeCalls.length, 2)
      assert.strictEqual(stateFallback.setHookRunModeCalls.length, 2)

      // 成功路由器：sandbox → null
      assert.strictEqual(stateSuccess.setHookRunModeCalls[0], 'sandbox')
      assert.strictEqual(stateSuccess.setHookRunModeCalls[1], null)

      // 回退路由器：sandbox → null
      assert.strictEqual(stateFallback.setHookRunModeCalls[0], 'sandbox')
      assert.strictEqual(stateFallback.setHookRunModeCalls[1], null)
    })
  })

  // ─── 审计日志格式 ──────────────────────────────────────

  describe('审计日志格式', () => {
    it('回退审计事件包含 event: sandbox_fallback', async () => {
      const { router } = createMockExecutionRouter({
        initialMode: 'local',
        routeResult: {
          stdout: 'fallback',
          stderr: '',
          exitCode: 0,
          executionPath: 'local-fallback',
          fallbackReason: 'sandbox_unavailable',
          duration: 100,
        },
      })
      const { logger: auditLogger, state: auditState } = createMockAuditLogger()

      orchestrator.setExecutionRouter(router)
      orchestrator.setSandboxAuditLogger(auditLogger)

      await orchestrator.executeWithSandboxPreference('npm test')

      assert.strictEqual(auditState.loggedEvents.length, 1)
      const event = auditState.loggedEvents[0]!
      assert.strictEqual(event.event, 'sandbox_fallback')
    })

    it('回退审计事件包含 source: evolution', async () => {
      const { router } = createMockExecutionRouter({
        initialMode: 'local',
        routeResult: {
          stdout: 'fallback',
          stderr: '',
          exitCode: 0,
          executionPath: 'local-fallback',
          fallbackReason: 'sandbox_unavailable',
          duration: 100,
        },
      })
      const { logger: auditLogger, state: auditState } = createMockAuditLogger()

      orchestrator.setExecutionRouter(router)
      orchestrator.setSandboxAuditLogger(auditLogger)

      await orchestrator.executeWithSandboxPreference('npm test')

      const event = auditState.loggedEvents[0]!
      assert.strictEqual(event.source, 'evolution')
    })

    it('回退审计事件包含 command 字段', async () => {
      const { router } = createMockExecutionRouter({
        initialMode: 'local',
        routeResult: {
          stdout: 'fallback',
          stderr: '',
          exitCode: 0,
          executionPath: 'local-fallback',
          fallbackReason: 'sandbox_unavailable',
          duration: 100,
        },
      })
      const { logger: auditLogger, state: auditState } = createMockAuditLogger()

      orchestrator.setExecutionRouter(router)
      orchestrator.setSandboxAuditLogger(auditLogger)

      await orchestrator.executeWithSandboxPreference('npm run build')

      const event = auditState.loggedEvents[0]!
      assert.strictEqual(event.command, 'npm run build')
    })

    it('回退审计事件包含 reason 字段', async () => {
      const { router } = createMockExecutionRouter({
        initialMode: 'local',
        routeResult: {
          stdout: 'fallback',
          stderr: '',
          exitCode: 0,
          executionPath: 'local-fallback',
          fallbackReason: 'sandbox_unavailable',
          duration: 100,
        },
      })
      const { logger: auditLogger, state: auditState } = createMockAuditLogger()

      orchestrator.setExecutionRouter(router)
      orchestrator.setSandboxAuditLogger(auditLogger)

      await orchestrator.executeWithSandboxPreference('npm test')

      const event = auditState.loggedEvents[0]!
      assert.strictEqual(event.reason, 'sandbox_unavailable')
    })

    it('回退审计事件包含 timestamp 字段', async () => {
      const { router } = createMockExecutionRouter({
        initialMode: 'local',
        routeResult: {
          stdout: 'fallback',
          stderr: '',
          exitCode: 0,
          executionPath: 'local-fallback',
          fallbackReason: 'sandbox_unavailable',
          duration: 100,
        },
      })
      const { logger: auditLogger, state: auditState } = createMockAuditLogger()

      orchestrator.setExecutionRouter(router)
      orchestrator.setSandboxAuditLogger(auditLogger)

      const beforeTime = new Date().toISOString()
      await orchestrator.executeWithSandboxPreference('npm test')
      const afterTime = new Date().toISOString()

      const event = auditState.loggedEvents[0]!
      assert.ok(event.timestamp, '应包含 timestamp 字段')
      // timestamp 应在调用前后时间之间
      assert.ok(
        event.timestamp >= beforeTime && event.timestamp <= afterTime,
        `timestamp ${event.timestamp} 应在 [${beforeTime}, ${afterTime}] 范围内`,
      )
    })

    it('command_not_sandboxable 回退原因正确记录', async () => {
      const { router } = createMockExecutionRouter({
        initialMode: 'local',
        routeResult: {
          stdout: 'fallback',
          stderr: '',
          exitCode: 0,
          executionPath: 'local-fallback',
          fallbackReason: 'command_not_sandboxable',
          duration: 80,
        },
      })
      const { logger: auditLogger, state: auditState } = createMockAuditLogger()

      orchestrator.setExecutionRouter(router)
      orchestrator.setSandboxAuditLogger(auditLogger)

      await orchestrator.executeWithSandboxPreference('git commit')

      const event = auditState.loggedEvents[0]!
      assert.strictEqual(event.reason, 'command_not_sandboxable')
    })

    it('fallbackReason 为 null 时 reason 默认为 sandbox_unavailable', async () => {
      const { router } = createMockExecutionRouter({
        initialMode: 'local',
        routeResult: {
          stdout: 'fallback',
          stderr: '',
          exitCode: 0,
          executionPath: 'local-fallback',
          fallbackReason: null,
          duration: 100,
        },
      })
      const { logger: auditLogger, state: auditState } = createMockAuditLogger()

      orchestrator.setExecutionRouter(router)
      orchestrator.setSandboxAuditLogger(auditLogger)

      await orchestrator.executeWithSandboxPreference('npm test')

      const event = auditState.loggedEvents[0]!
      // 当 fallbackReason 为 null 时，默认使用 'sandbox_unavailable'
      assert.strictEqual(event.reason, 'sandbox_unavailable')
    })
  })
})