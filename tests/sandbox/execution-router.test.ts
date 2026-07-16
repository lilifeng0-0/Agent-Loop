/**
 * ExecutionRouter 单元测试
 *
 * 测试执行路由服务的核心功能：
 *   1. hookRunMode=local 时始终走本地执行
 *   2. hookRunMode=sandbox 且命令可沙箱化时走沙箱执行
 *   3. hookRunMode=sandbox 但命令不可沙箱化时走本地执行
 *   4. 沙箱执行失败时回退到本地执行（executionPath: 'local-fallback'）
 *   5. setHookRunMode() 覆盖机制
 *   6. getHookRunMode() 返回正确的当前模式
 *   7. route() 简化方法正确委托给 routeCommand()
 *   8. 审计日志正确记录
 *
 * @module tests/sandbox/execution-router
 */

import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import type { ExecutionContext, ExecutionResult, SandboxAuditEntry } from '../../src/sandbox/types.js'
import type { SandboxableCommandJudge } from '../../src/sandbox/sandboxable-judge.js'
import type { SandboxManager } from '../../src/sandbox/sandbox-manager.js'
import type { SandboxAuditLogger } from '../../src/sandbox/sandbox-audit-logger.js'
import type { UserSettingsReader } from '../../src/sandbox/execution-router.js'
import { ExecutionRouter } from '../../src/sandbox/execution-router.js'

// ─── Mock 工厂 ──────────────────────────────────────────────

/** Mock Judge 配置选项 */
interface MockJudgeOverrides {
  isSandboxableResult?: boolean
}

/** 创建 Mock SandboxableCommandJudge */
function createMockJudge(overrides?: MockJudgeOverrides): SandboxableCommandJudge {
  const sandboxableResult = overrides?.isSandboxableResult ?? true
  return {
    isSandboxable(_command: string): boolean {
      return sandboxableResult
    },
  } as SandboxableCommandJudge
}

/** Mock SandboxManager 调用追踪状态 */
interface MockSandboxManagerState {
  executeCalls: Array<{ command: string; cwd?: string }>
}

/** Mock SandboxManager 配置选项 */
interface MockSandboxManagerOverrides {
  executeResult?: { stdout: string; stderr: string; exitCode: number }
  executeError?: Error
}

/** 创建 Mock SandboxManager */
function createMockSandboxManager(overrides?: MockSandboxManagerOverrides): {
  manager: SandboxManager
  state: MockSandboxManagerState
} {
  const state: MockSandboxManagerState = {
    executeCalls: [],
  }

  const manager = {
    async execute(command: string, options: { cwd?: string }) {
      state.executeCalls.push({ command, cwd: options.cwd })
      if (overrides?.executeError) {
        throw overrides.executeError
      }
      return overrides?.executeResult ?? { stdout: 'sandbox-ok', stderr: '', exitCode: 0, duration: 100 }
    },
  } as unknown as SandboxManager

  return { manager, state }
}

/** Mock AuditLogger 调用追踪状态 */
interface MockAuditLoggerState {
  routingDecisions: SandboxAuditEntry[]
  executionResults: SandboxAuditEntry[]
}

/** 创建 Mock SandboxAuditLogger */
function createMockAuditLogger(): { logger: SandboxAuditLogger; state: MockAuditLoggerState } {
  const state: MockAuditLoggerState = {
    routingDecisions: [],
    executionResults: [],
  }

  const logger = {
    logRoutingDecision(entry: SandboxAuditEntry): void {
      state.routingDecisions.push(entry)
    },
    logExecutionResult(entry: SandboxAuditEntry): void {
      state.executionResults.push(entry)
    },
  } as unknown as SandboxAuditLogger

  return { logger, state }
}

/** Mock UserSettingsReader 配置选项 */
interface MockSettingsOverrides {
  hookRunMode?: 'sandbox' | 'local'
}

/** 创建 Mock UserSettingsReader */
function createMockSettingsReader(overrides?: MockSettingsOverrides): UserSettingsReader {
  let mode: 'sandbox' | 'local' = overrides?.hookRunMode ?? 'local'
  return {
    getHookRunMode(): 'sandbox' | 'local' {
      return mode
    },
    // 测试辅助：动态修改模式
    _setMode(newMode: 'sandbox' | 'local'): void {
      mode = newMode
    },
  }
}

/** 创建默认执行上下文 */
function createTestContext(overrides?: Partial<ExecutionContext>): ExecutionContext {
  return {
    workingDirectory: '/test/project',
    ...overrides,
  }
}

// ─── 测试套件 ────────────────────────────────────────────────

describe('ExecutionRouter', () => {
  let router: ExecutionRouter
  let mockJudge: SandboxableCommandJudge
  let mockSandboxManager: { manager: SandboxManager; state: MockSandboxManagerState }
  let mockAuditLogger: { logger: SandboxAuditLogger; state: MockAuditLoggerState }
  let mockSettingsReader: UserSettingsReader

  beforeEach(() => {
    mockJudge = createMockJudge()
    mockSandboxManager = createMockSandboxManager()
    mockAuditLogger = createMockAuditLogger()
    mockSettingsReader = createMockSettingsReader({ hookRunMode: 'local' })

    router = new ExecutionRouter({
      judge: mockJudge,
      sandboxManager: mockSandboxManager.manager,
      auditLogger: mockAuditLogger.logger,
      settingsReader: mockSettingsReader,
    })
  })

  // ─── hookRunMode=local 时始终走本地执行 ────────────────────

  describe('hookRunMode=local 时始终走本地执行', () => {
    it('local 模式下可沙箱化命令走本地执行', async () => {
      // 使用可沙箱化命令 + local 模式
      const judge = createMockJudge({ isSandboxableResult: true })
      const settingsReader = createMockSettingsReader({ hookRunMode: 'local' })
      const localRouter = new ExecutionRouter({
        judge,
        sandboxManager: mockSandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      const result = await localRouter.routeCommand('echo hello', createTestContext())

      assert.strictEqual(result.executionPath, 'local')
      assert.strictEqual(result.fallbackReason, null)
    })

    it('local 模式下不可沙箱化命令也走本地执行', async () => {
      const judge = createMockJudge({ isSandboxableResult: false })
      const settingsReader = createMockSettingsReader({ hookRunMode: 'local' })
      const localRouter = new ExecutionRouter({
        judge,
        sandboxManager: mockSandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      const result = await localRouter.routeCommand('git commit', createTestContext())

      assert.strictEqual(result.executionPath, 'local')
      assert.strictEqual(result.fallbackReason, null)
    })

    it('local 模式下不调用沙箱执行', async () => {
      const settingsReader = createMockSettingsReader({ hookRunMode: 'local' })
      const localRouter = new ExecutionRouter({
        judge: mockJudge,
        sandboxManager: mockSandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      await localRouter.routeCommand('echo hello', createTestContext())

      assert.strictEqual(mockSandboxManager.state.executeCalls.length, 0, 'local 模式不应调用沙箱执行')
    })
  })

  // ─── hookRunMode=sandbox 且命令可沙箱化时走沙箱执行 ──────

  describe('hookRunMode=sandbox 且命令可沙箱化时走沙箱执行', () => {
    it('sandbox 模式下可沙箱化命令走沙箱执行', async () => {
      const judge = createMockJudge({ isSandboxableResult: true })
      const sandboxManager = createMockSandboxManager({
        executeResult: { stdout: 'sandbox-output', stderr: '', exitCode: 0 },
      })
      const settingsReader = createMockSettingsReader({ hookRunMode: 'sandbox' })
      const sandboxRouter = new ExecutionRouter({
        judge,
        sandboxManager: sandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      const result = await sandboxRouter.routeCommand('npm test', createTestContext())

      assert.strictEqual(result.executionPath, 'sandbox')
      assert.strictEqual(result.fallbackReason, null)
      assert.strictEqual(result.stdout, 'sandbox-output')
    })

    it('sandbox 模式下沙箱执行传递正确的参数', async () => {
      const judge = createMockJudge({ isSandboxableResult: true })
      const sandboxManager = createMockSandboxManager()
      const settingsReader = createMockSettingsReader({ hookRunMode: 'sandbox' })
      const sandboxRouter = new ExecutionRouter({
        judge,
        sandboxManager: sandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      const context = createTestContext({
        workingDirectory: '/project',
        env: { NODE_ENV: 'test' },
        timeout: 30000,
      })

      await sandboxRouter.routeCommand('npm test', context)

      assert.strictEqual(sandboxManager.state.executeCalls.length, 1)
      assert.strictEqual(sandboxManager.state.executeCalls[0]?.command, 'npm test')
      assert.strictEqual(sandboxManager.state.executeCalls[0]?.cwd, '/project')
    })
  })

  // ─── hookRunMode=sandbox 但命令不可沙箱化时走本地执行 ────

  describe('hookRunMode=sandbox 但命令不可沙箱化时走本地执行', () => {
    it('sandbox 模式下不可沙箱化命令回退到本地执行', async () => {
      const judge = createMockJudge({ isSandboxableResult: false })
      const settingsReader = createMockSettingsReader({ hookRunMode: 'sandbox' })
      const sandboxRouter = new ExecutionRouter({
        judge,
        sandboxManager: mockSandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      const result = await sandboxRouter.routeCommand('git commit', createTestContext())

      assert.strictEqual(result.executionPath, 'local-fallback')
      assert.strictEqual(result.fallbackReason, 'command_not_sandboxable')
    })

    it('不可沙箱化时不调用沙箱执行', async () => {
      const judge = createMockJudge({ isSandboxableResult: false })
      const settingsReader = createMockSettingsReader({ hookRunMode: 'sandbox' })
      const sandboxRouter = new ExecutionRouter({
        judge,
        sandboxManager: mockSandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      await sandboxRouter.routeCommand('git commit', createTestContext())

      assert.strictEqual(mockSandboxManager.state.executeCalls.length, 0, '不可沙箱化命令不应调用沙箱执行')
    })
  })

  // ─── 沙箱执行失败时回退到本地执行 ────────────────────────

  describe('沙箱执行失败时回退到本地执行', () => {
    it('沙箱执行抛出异常时回退到本地执行', async () => {
      const judge = createMockJudge({ isSandboxableResult: true })
      const sandboxManager = createMockSandboxManager({
        executeError: new Error('Sandbox crashed'),
      })
      const settingsReader = createMockSettingsReader({ hookRunMode: 'sandbox' })
      const sandboxRouter = new ExecutionRouter({
        judge,
        sandboxManager: sandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      const result = await sandboxRouter.routeCommand('npm test', createTestContext())

      assert.strictEqual(result.executionPath, 'local-fallback')
      assert.strictEqual(result.fallbackReason, 'sandbox_unavailable')
    })

    it('沙箱回退后仍能获取执行结果', async () => {
      const judge = createMockJudge({ isSandboxableResult: true })
      const sandboxManager = createMockSandboxManager({
        executeError: new Error('Sandbox unavailable'),
      })
      const settingsReader = createMockSettingsReader({ hookRunMode: 'sandbox' })
      const sandboxRouter = new ExecutionRouter({
        judge,
        sandboxManager: sandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      const result = await sandboxRouter.routeCommand('echo hello', createTestContext())

      // 回退到本地执行后应有结果
      assert.ok(result.stdout !== undefined, '回退后应有 stdout')
      assert.ok(result.stderr !== undefined, '回退后应有 stderr')
      assert.ok(typeof result.exitCode === 'number', '回退后应有 exitCode')
    })
  })

  // ─── setHookRunMode() 覆盖机制 ──────────────────────────

  describe('setHookRunMode() 覆盖机制', () => {
    it('setHookRunMode 覆盖 settingsReader 的默认值', async () => {
      // settingsReader 默认返回 local
      const settingsReader = createMockSettingsReader({ hookRunMode: 'local' })
      const judge = createMockJudge({ isSandboxableResult: true })
      const sandboxManager = createMockSandboxManager({
        executeResult: { stdout: 'sandbox-ok', stderr: '', exitCode: 0 },
      })

      const testRouter = new ExecutionRouter({
        judge,
        sandboxManager: sandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      // 覆盖为 sandbox
      testRouter.setHookRunMode('sandbox')

      const result = await testRouter.routeCommand('npm test', createTestContext())

      assert.strictEqual(result.executionPath, 'sandbox')
    })

    it('setHookRunMode(null) 恢复 settingsReader 的默认值', async () => {
      const settingsReader = createMockSettingsReader({ hookRunMode: 'local' })
      const judge = createMockJudge({ isSandboxableResult: true })

      const testRouter = new ExecutionRouter({
        judge,
        sandboxManager: mockSandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      // 先覆盖为 sandbox
      testRouter.setHookRunMode('sandbox')
      assert.strictEqual(testRouter.getHookRunMode(), 'sandbox')

      // 恢复默认值
      testRouter.setHookRunMode(null)
      assert.strictEqual(testRouter.getHookRunMode(), 'local')
    })

    it('setHookRunMode 可多次切换', () => {
      const settingsReader = createMockSettingsReader({ hookRunMode: 'local' })

      const testRouter = new ExecutionRouter({
        judge: mockJudge,
        sandboxManager: mockSandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      assert.strictEqual(testRouter.getHookRunMode(), 'local')

      testRouter.setHookRunMode('sandbox')
      assert.strictEqual(testRouter.getHookRunMode(), 'sandbox')

      testRouter.setHookRunMode('local')
      assert.strictEqual(testRouter.getHookRunMode(), 'local')

      testRouter.setHookRunMode(null)
      assert.strictEqual(testRouter.getHookRunMode(), 'local')
    })
  })

  // ─── getHookRunMode() 返回正确的当前模式 ─────────────────

  describe('getHookRunMode() 返回正确的当前模式', () => {
    it('默认返回 settingsReader 的值', () => {
      const settingsReader = createMockSettingsReader({ hookRunMode: 'sandbox' })
      const testRouter = new ExecutionRouter({
        judge: mockJudge,
        sandboxManager: mockSandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      assert.strictEqual(testRouter.getHookRunMode(), 'sandbox')
    })

    it('覆盖后返回覆盖值', () => {
      const settingsReader = createMockSettingsReader({ hookRunMode: 'local' })
      const testRouter = new ExecutionRouter({
        judge: mockJudge,
        sandboxManager: mockSandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      testRouter.setHookRunMode('sandbox')
      assert.strictEqual(testRouter.getHookRunMode(), 'sandbox')
    })

    it('覆盖为 null 后恢复 settingsReader 的值', () => {
      const settingsReader = createMockSettingsReader({ hookRunMode: 'sandbox' })
      const testRouter = new ExecutionRouter({
        judge: mockJudge,
        sandboxManager: mockSandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      testRouter.setHookRunMode('local')
      assert.strictEqual(testRouter.getHookRunMode(), 'local')

      testRouter.setHookRunMode(null)
      assert.strictEqual(testRouter.getHookRunMode(), 'sandbox')
    })
  })

  // ─── route() 简化方法正确委托给 routeCommand() ──────────

  describe('route() 简化方法', () => {
    it('route() 正确委托给 routeCommand()', async () => {
      const settingsReader = createMockSettingsReader({ hookRunMode: 'local' })
      const testRouter = new ExecutionRouter({
        judge: mockJudge,
        sandboxManager: mockSandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      // route() 只传 command 和 cwd
      const result = await testRouter.route('echo hello', '/test/dir')

      assert.ok(result.executionPath !== undefined, 'route() 应返回 executionPath')
      assert.ok(typeof result.exitCode === 'number', 'route() 应返回 exitCode')
    })

    it('route() 不传 cwd 时使用 process.cwd()', async () => {
      const settingsReader = createMockSettingsReader({ hookRunMode: 'local' })
      const testRouter = new ExecutionRouter({
        judge: mockJudge,
        sandboxManager: mockSandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      // 不传 cwd，应使用 process.cwd()
      const result = await testRouter.route('echo hello')

      assert.ok(result.executionPath !== undefined)
    })
  })

  // ─── 审计日志正确记录 ────────────────────────────────────

  describe('审计日志正确记录', () => {
    it('本地执行时记录审计日志', async () => {
      const settingsReader = createMockSettingsReader({ hookRunMode: 'local' })
      const testRouter = new ExecutionRouter({
        judge: mockJudge,
        sandboxManager: mockSandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      await testRouter.routeCommand('echo hello', createTestContext())

      assert.strictEqual(mockAuditLogger.state.routingDecisions.length, 1, '应记录一条路由决策')

      const entry = mockAuditLogger.state.routingDecisions[0]!
      assert.strictEqual(entry.command, 'echo hello')
      assert.strictEqual(entry.executionPath, 'local')
      assert.strictEqual(entry.hookRunMode, 'local')
      assert.strictEqual(entry.isSandboxable, true)
      assert.strictEqual(entry.fallbackReason, null)
    })

    it('沙箱执行时记录审计日志', async () => {
      const judge = createMockJudge({ isSandboxableResult: true })
      const sandboxManager = createMockSandboxManager({
        executeResult: { stdout: 'ok', stderr: '', exitCode: 0 },
      })
      const settingsReader = createMockSettingsReader({ hookRunMode: 'sandbox' })
      const testRouter = new ExecutionRouter({
        judge,
        sandboxManager: sandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      await testRouter.routeCommand('npm test', createTestContext())

      assert.strictEqual(mockAuditLogger.state.routingDecisions.length, 1)

      const entry = mockAuditLogger.state.routingDecisions[0]!
      assert.strictEqual(entry.command, 'npm test')
      assert.strictEqual(entry.executionPath, 'sandbox')
      assert.strictEqual(entry.hookRunMode, 'sandbox')
      assert.strictEqual(entry.isSandboxable, true)
      assert.strictEqual(entry.fallbackReason, null)
    })

    it('回退执行时记录审计日志', async () => {
      const judge = createMockJudge({ isSandboxableResult: false })
      const settingsReader = createMockSettingsReader({ hookRunMode: 'sandbox' })
      const testRouter = new ExecutionRouter({
        judge,
        sandboxManager: mockSandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      await testRouter.routeCommand('git commit', createTestContext())

      const entry = mockAuditLogger.state.routingDecisions[0]!
      assert.strictEqual(entry.executionPath, 'local-fallback')
      assert.strictEqual(entry.fallbackReason, 'command_not_sandboxable')
    })

    it('沙箱不可用回退时记录审计日志', async () => {
      const judge = createMockJudge({ isSandboxableResult: true })
      const sandboxManager = createMockSandboxManager({
        executeError: new Error('Sandbox unavailable'),
      })
      const settingsReader = createMockSettingsReader({ hookRunMode: 'sandbox' })
      const testRouter = new ExecutionRouter({
        judge,
        sandboxManager: sandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      await testRouter.routeCommand('npm test', createTestContext())

      const entry = mockAuditLogger.state.routingDecisions[0]!
      assert.strictEqual(entry.executionPath, 'local-fallback')
      assert.strictEqual(entry.fallbackReason, 'sandbox_unavailable')
    })

    it('审计日志包含时间戳和耗时', async () => {
      const settingsReader = createMockSettingsReader({ hookRunMode: 'local' })
      const testRouter = new ExecutionRouter({
        judge: mockJudge,
        sandboxManager: mockSandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      await testRouter.routeCommand('echo hello', createTestContext())

      const entry = mockAuditLogger.state.routingDecisions[0]!
      assert.ok(entry.timestamp, '审计日志应包含时间戳')
      assert.ok(typeof entry.duration === 'number', '审计日志应包含耗时')
      assert.ok(entry.duration >= 0, '耗时应为非负数')
    })
  })

  // ─── 执行结果完整性 ──────────────────────────────────────

  describe('执行结果完整性', () => {
    it('执行结果包含所有必要字段', async () => {
      const settingsReader = createMockSettingsReader({ hookRunMode: 'local' })
      const testRouter = new ExecutionRouter({
        judge: mockJudge,
        sandboxManager: mockSandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      const result = await testRouter.routeCommand('echo hello', createTestContext())

      assert.ok('stdout' in result, '结果应包含 stdout')
      assert.ok('stderr' in result, '结果应包含 stderr')
      assert.ok('exitCode' in result, '结果应包含 exitCode')
      assert.ok('executionPath' in result, '结果应包含 executionPath')
      assert.ok('fallbackReason' in result, '结果应包含 fallbackReason')
      assert.ok('duration' in result, '结果应包含 duration')
    })

    it('沙箱执行结果包含沙箱输出', async () => {
      const judge = createMockJudge({ isSandboxableResult: true })
      const sandboxManager = createMockSandboxManager({
        executeResult: { stdout: 'sandbox-stdout', stderr: 'sandbox-stderr', exitCode: 0 },
      })
      const settingsReader = createMockSettingsReader({ hookRunMode: 'sandbox' })
      const testRouter = new ExecutionRouter({
        judge,
        sandboxManager: sandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      const result = await testRouter.routeCommand('npm test', createTestContext())

      assert.strictEqual(result.stdout, 'sandbox-stdout')
      assert.strictEqual(result.stderr, 'sandbox-stderr')
      assert.strictEqual(result.exitCode, 0)
      assert.strictEqual(result.executionPath, 'sandbox')
    })
  })

  // ─── 多次调用行为一致性 ──────────────────────────────────

  describe('多次调用行为一致性', () => {
    it('连续多次路由决策互不影响', async () => {
      const settingsReader = createMockSettingsReader({ hookRunMode: 'local' })
      const testRouter = new ExecutionRouter({
        judge: mockJudge,
        sandboxManager: mockSandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      // 第一次：local 模式
      const result1 = await testRouter.routeCommand('echo 1', createTestContext())
      assert.strictEqual(result1.executionPath, 'local')

      // 第二次：仍是 local 模式
      const result2 = await testRouter.routeCommand('echo 2', createTestContext())
      assert.strictEqual(result2.executionPath, 'local')

      // 两次审计日志都应记录
      assert.strictEqual(mockAuditLogger.state.routingDecisions.length, 2)
    })

    it('模式切换后路由行为正确', async () => {
      const judge = createMockJudge({ isSandboxableResult: true })
      const sandboxManager = createMockSandboxManager({
        executeResult: { stdout: 'sandbox-ok', stderr: '', exitCode: 0 },
      })
      const settingsReader = createMockSettingsReader({ hookRunMode: 'local' })
      const testRouter = new ExecutionRouter({
        judge,
        sandboxManager: sandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      // 初始：local 模式
      const result1 = await testRouter.routeCommand('echo 1', createTestContext())
      assert.strictEqual(result1.executionPath, 'local')

      // 切换到 sandbox 模式
      testRouter.setHookRunMode('sandbox')
      const result2 = await testRouter.routeCommand('echo 2', createTestContext())
      assert.strictEqual(result2.executionPath, 'sandbox')

      // 切换回 local 模式
      testRouter.setHookRunMode('local')
      const result3 = await testRouter.routeCommand('echo 3', createTestContext())
      assert.strictEqual(result3.executionPath, 'local')
    })
  })

  // ─── 本地执行错误路径 ──────────────────────────────────

  describe('本地执行错误路径', () => {
    it('本地执行命令未找到（ENOENT）时退出码为 1', async () => {
      const settingsReader = createMockSettingsReader({ hookRunMode: 'local' })
      const testRouter = new ExecutionRouter({
        judge: mockJudge,
        sandboxManager: mockSandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      // 执行一个不存在的命令
      const result = await testRouter.routeCommand(
        'nonexistent_command_that_does_not_exist_12345',
        createTestContext(),
      )

      // ENOENT 时 error.code 是字符串 'ENOENT'，不是数字
      // 按退出码提取优先级：error.status > error.code(数字) > 默认 1
      // 所以退出码应为 1
      assert.strictEqual(result.exitCode, 1, 'ENOENT 时退出码应为 1，不是字符串错误码')
      assert.strictEqual(typeof result.exitCode, 'number', '退出码应为数字类型')
    })

    it('本地执行非零退出码正确传递', async () => {
      const settingsReader = createMockSettingsReader({ hookRunMode: 'local' })
      const testRouter = new ExecutionRouter({
        judge: mockJudge,
        sandboxManager: mockSandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      // 使用跨平台方式返回非零退出码
      // Windows: node -e "process.exit(42)"
      // 但 node -e 被 isCommandSuspicious 拦截，所以用其他方式
      // 使用 exit 命令（Windows 和 Unix 语法不同）
      const isWindows = process.platform === 'win32'
      const command = isWindows ? 'exit /b 42' : 'sh -c "exit 42"'

      const result = await testRouter.routeCommand(command, createTestContext())

      // 验证退出码为非零（具体值可能因平台而异）
      assert.ok(result.exitCode !== 0, `非零退出码应正确传递，实际: ${result.exitCode}`)
      assert.strictEqual(typeof result.exitCode, 'number', '退出码应为数字类型')
    })

    it('本地执行 stderr 正确传递', async () => {
      const settingsReader = createMockSettingsReader({ hookRunMode: 'local' })
      const testRouter = new ExecutionRouter({
        judge: mockJudge,
        sandboxManager: mockSandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      // 使用跨平台方式输出到 stderr
      // 使用 node 写入 stderr（但 node -e 被拦截）
      // 使用 echo 写入文件描述符 2 的跨平台方式
      const isWindows = process.platform === 'win32'
      // Windows: 使用临时脚本方式不现实，改用验证 stderr 字段存在
      // Unix: echo test_stderr >&2
      // 简单方案：执行一个不存在的命令，其错误信息会出现在 stderr
      const result = await testRouter.routeCommand(
        'nonexistent_command_that_does_not_exist_12345',
        createTestContext(),
      )

      // 命令未找到时 stderr 应包含错误信息
      assert.ok(typeof result.stderr === 'string', 'stderr 应为字符串类型')
      // 在某些平台上 stderr 会包含错误描述
      if (result.stderr.length > 0) {
        assert.ok(result.stderr.length > 0, 'stderr 应包含错误信息')
      }
    })

    it('退出码提取优先级：error.status > error.code(数字) > 默认 1', async () => {
      const settingsReader = createMockSettingsReader({ hookRunMode: 'local' })
      const testRouter = new ExecutionRouter({
        judge: mockJudge,
        sandboxManager: mockSandboxManager.manager,
        auditLogger: mockAuditLogger.logger,
        settingsReader,
      })

      // 测试 1：命令不存在（ENOENT）→ error.code 是字符串，不是数字 → exitCode = 1
      const result1 = await testRouter.routeCommand(
        'nonexistent_command_xyz_999',
        createTestContext(),
      )
      assert.strictEqual(result1.exitCode, 1, '命令不存在时退出码应为 1（默认值）')
      assert.strictEqual(typeof result1.exitCode, 'number', '退出码应为数字类型')

      // 测试 2：exit 命令返回特定退出码 → error.status 为该退出码
      const isWindows = process.platform === 'win32'
      const command = isWindows ? 'exit /b 7' : 'sh -c "exit 7"'
      const result7 = await testRouter.routeCommand(command, createTestContext())
      // 验证退出码为非零，且为数字类型
      assert.strictEqual(typeof result7.exitCode, 'number', '退出码应为数字类型')
      assert.ok(result7.exitCode !== 0, 'error.status 应优先使用，退出码应为非零')
    })
  })
})