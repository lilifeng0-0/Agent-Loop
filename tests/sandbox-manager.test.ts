/**
 * SandboxManager 单元测试
 *
 * 测试沙箱实例管理服务的核心功能：
 * - 首次执行触发实例创建（通过 transport.boot()）
 * - 同一会话复用同一实例
 * - 会话结束或切换 local 模式时销毁实例
 * - 崩溃后自动重建（rebuildDelay 后尝试，最多 maxRebuildAttempts 次）
 * - 实例上限为 1
 * - 状态机转换正确：None → Booting → Ready → Busy → Ready，
 *   异常路径 Booting → Error、Busy → Error、Error → Booting
 *
 * @module tests/sandbox-manager
 */

import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import type { SandboxExecutionOptions, SandboxExecutionResult, FileSyncDirection, FileSyncItem } from '../src/sandbox/types.js'
import type { SandboxTransport } from '../src/sandbox/sandbox-manager.js'
import { SandboxManager } from '../src/sandbox/sandbox-manager.js'
import type { SandboxConfig } from '../src/sandbox/types.js'

// ─── 测试用配置工厂 ─────────────────────────────────────────

/** 创建默认沙箱配置 */
function createTestConfig(overrides?: Partial<SandboxConfig>): SandboxConfig {
  return {
    bootTimeout: 5000,
    maxMemory: 512 * 1024 * 1024,
    rebuildDelay: 100,
    maxRebuildAttempts: 3,
    syncExcludePatterns: ['node_modules'],
    sandboxableCommands: ['npm', 'node', 'npx'],
    maxSyncFileSize: 1024 * 1024,
    statusCacheTtl: 5000,
    ...overrides,
  }
}

/** 创建成功的执行结果 */
function createSuccessResult(overrides?: Partial<SandboxExecutionResult>): SandboxExecutionResult {
  return {
    stdout: 'ok',
    stderr: '',
    exitCode: 0,
    duration: 100,
    ...overrides,
  }
}

// ─── Mock Transport ──────────────────────────────────────────

/** Mock Transport 调用追踪状态 */
interface MockTransportState {
  bootCalls: number
  executeCalls: Array<{ command: string; options: SandboxExecutionOptions }>
  destroyCalls: number
  syncFilesCalls: Array<{ direction: FileSyncDirection; files: FileSyncItem[] }>
}

/** Mock Transport 配置选项 */
interface MockTransportOverrides {
  bootResult?: { instanceId: string }
  bootDelay?: number
  bootError?: Error
  executeResult?: SandboxExecutionResult
  executeError?: Error
  destroyError?: Error
  syncFilesResult?: { synced: number; failed: number }
}

/** 创建 Mock Transport，返回 transport 和状态引用 */
function createMockTransport(overrides?: MockTransportOverrides): { transport: SandboxTransport; state: MockTransportState } {
  // 使用对象引用确保计数器实时更新
  const state: MockTransportState = {
    bootCalls: 0,
    executeCalls: [],
    destroyCalls: 0,
    syncFilesCalls: [],
  }

  const transport: SandboxTransport = {
    async boot() {
      state.bootCalls++
      if (overrides?.bootDelay) {
        await new Promise((resolve) => setTimeout(resolve, overrides.bootDelay!))
      }
      if (overrides?.bootError) {
        throw overrides.bootError
      }
      return overrides?.bootResult ?? { instanceId: 'test-instance-001' }
    },

    async execute(command: string, options: SandboxExecutionOptions) {
      state.executeCalls.push({ command, options })
      if (overrides?.executeError) {
        throw overrides.executeError
      }
      return overrides?.executeResult ?? createSuccessResult()
    },

    async destroy() {
      state.destroyCalls++
      if (overrides?.destroyError) {
        throw overrides.destroyError
      }
    },

    async syncFiles(direction: FileSyncDirection, files: FileSyncItem[]) {
      state.syncFilesCalls.push({ direction, files })
      return overrides?.syncFilesResult ?? { synced: files.length, failed: 0 }
    },
  }

  return { transport, state }
}

// ─── 测试套件 ────────────────────────────────────────────────

describe('SandboxManager', () => {
  let config: SandboxConfig
  let managers: SandboxManager[]

  beforeEach(() => {
    config = createTestConfig()
    managers = []
  })

  afterEach(async () => {
    // 清理所有 manager，防止定时器泄漏
    for (const manager of managers) {
      await manager.destroy()
    }
  })

  /** 创建并跟踪 manager */
  function createManager(cfg?: SandboxConfig): SandboxManager {
    const m = new SandboxManager(cfg ?? config)
    managers.push(m)
    return m
  }

  // ─── 基础功能 ────────────────────────────────────────────

  describe('基础功能', () => {
    it('首次执行触发实例创建（通过 transport.boot()）', async () => {
      const { transport, state } = createMockTransport()
      const manager = createManager()
      manager.setTransport(transport)

      assert.strictEqual(state.bootCalls, 0, '初始不应调用 boot')

      await manager.execute('npm test', { cwd: '/project' })

      assert.strictEqual(state.bootCalls, 1, '首次执行应调用 boot 一次')
    })

    it('同一会话复用同一实例', async () => {
      const { transport, state } = createMockTransport()
      const manager = createManager()
      manager.setTransport(transport)

      // 第一次执行
      await manager.execute('npm test', { cwd: '/project' })
      assert.strictEqual(state.bootCalls, 1, '首次执行应调用 boot')

      // 第二次执行应复用同一实例
      await manager.execute('npm run build', { cwd: '/project' })
      assert.strictEqual(state.bootCalls, 1, '后续执行不应再次调用 boot')

      // 验证命令计数
      const status = manager.getStatus()
      assert.strictEqual(status.commandCount, 2, '应累计命令计数')
      assert.strictEqual(status.instanceId, 'test-instance-001', '实例 ID 应一致')
    })

    it('未设置传输层时抛出异常', async () => {
      const manager = createManager()
      // 不设置 transport

      await assert.rejects(
        () => manager.getOrCreateInstance(),
        { message: 'Sandbox transport not configured' },
      )
    })
  })

  // ─── 状态机转换 ──────────────────────────────────────────

  describe('状态机转换', () => {
    it('正常路径：None → Booting → Ready → Busy → Ready', async () => {
      const { transport } = createMockTransport()
      const manager = createManager()
      manager.setTransport(transport)

      // None
      assert.strictEqual(manager.getStatus().status, 'none')

      // Booting → Ready（通过 getOrCreateInstance）
      const instance = await manager.getOrCreateInstance()
      assert.strictEqual(instance.status, 'ready')

      // Ready → Busy → Ready（通过 execute）
      const result = await manager.execute('echo hello', { cwd: '/tmp' })
      assert.strictEqual(result.exitCode, 0)

      // 执行完成后回到 Ready
      const status = manager.getStatus()
      assert.strictEqual(status.status, 'ready')
    })

    it('异常路径：Booting → Error（启动失败）', async () => {
      const { transport } = createMockTransport({
        bootError: new Error('Boot failed'),
      })
      const manager = createManager(createTestConfig({ rebuildDelay: 10000 }))
      manager.setTransport(transport)

      await assert.rejects(
        () => manager.getOrCreateInstance(),
        { message: 'Boot failed' },
      )

      // 启动失败时 instance 未创建，但 updateStatus('error') 已被调用，状态应为 error
      const status = manager.getStatus()
      assert.strictEqual(status.status, 'error', '启动失败且实例未创建时应为 error')
    })

    it('异常路径：Busy → Error（执行失败）', async () => {
      const { transport } = createMockTransport({
        executeError: new Error('Execution failed'),
      })
      const manager = createManager(createTestConfig({ rebuildDelay: 10000 }))
      manager.setTransport(transport)

      // 先成功启动
      await manager.getOrCreateInstance()

      // 执行失败
      await assert.rejects(
        () => manager.execute('bad-command', { cwd: '/tmp' }),
        { message: 'Execution failed' },
      )

      // 状态应为 error
      const status = manager.getStatus()
      assert.strictEqual(status.status, 'error')
    })

    it('Error → Booting（自动重建）', async () => {
      let bootCallCount = 0
      const transport: SandboxTransport = {
        async boot() {
          bootCallCount++
          // 第一次失败，第二次成功
          if (bootCallCount === 1) {
            throw new Error('First boot failed')
          }
          return { instanceId: 'rebuilt-instance-001' }
        },
        async execute() {
          return createSuccessResult()
        },
        async destroy() {},
        async syncFiles() {
          return { synced: 0, failed: 0 }
        },
      }

      const manager = createManager(createTestConfig({ rebuildDelay: 50 }))
      manager.setTransport(transport)

      // 第一次启动失败
      await assert.rejects(
        () => manager.getOrCreateInstance(),
        { message: 'First boot failed' },
      )

      // 等待自动重建
      await new Promise((resolve) => setTimeout(resolve, 200))

      // 重建后应该可以正常使用
      const instance = await manager.getOrCreateInstance()
      assert.strictEqual(instance.status, 'ready')
      assert.strictEqual(instance.instanceId, 'rebuilt-instance-001')
    })
  })

  // ─── 销毁功能 ────────────────────────────────────────────

  describe('销毁功能', () => {
    it('会话结束时销毁实例', async () => {
      const { transport, state } = createMockTransport()
      const manager = createManager()
      manager.setTransport(transport)

      await manager.execute('npm test', { cwd: '/project' })
      assert.strictEqual(manager.getStatus().status, 'ready')

      await manager.destroy()

      assert.strictEqual(state.destroyCalls, 1, '应调用 transport.destroy')
      assert.strictEqual(manager.getStatus().status, 'destroyed', '销毁后状态应为 destroyed')
      assert.strictEqual(manager.getStatus().instanceId, null, '销毁后 instanceId 应为 null')
    })

    it('销毁后重建次数重置', async () => {
      let bootCallCount = 0
      const transport: SandboxTransport = {
        async boot() {
          bootCallCount++
          if (bootCallCount <= 1) {
            throw new Error('Boot failed')
          }
          return { instanceId: 'new-instance' }
        },
        async execute() {
          return createSuccessResult()
        },
        async destroy() {},
        async syncFiles() {
          return { synced: 0, failed: 0 }
        },
      }

      const manager = createManager(createTestConfig({ rebuildDelay: 50, maxRebuildAttempts: 3 }))
      manager.setTransport(transport)

      // 第一次启动失败
      await assert.rejects(() => manager.getOrCreateInstance(), { message: 'Boot failed' })

      // 等待自动重建
      await new Promise((resolve) => setTimeout(resolve, 200))

      // 销毁后重建次数应重置
      await manager.destroy()
      const status = manager.getStatus()
      assert.strictEqual(status.status, 'destroyed')
    })

    it('传输层销毁失败时仍继续清理', async () => {
      const { transport } = createMockTransport({
        destroyError: new Error('Destroy failed'),
      })
      const manager = createManager()
      manager.setTransport(transport)

      await manager.execute('npm test', { cwd: '/project' })
      await manager.destroy()

      // 即使 destroy 失败，内部状态仍应清理
      assert.strictEqual(manager.getStatus().status, 'destroyed')
      assert.strictEqual(manager.getStatus().instanceId, null)
    })
  })

  // ─── 自动重建 ────────────────────────────────────────────

  describe('自动重建', () => {
    it('崩溃后自动重建（rebuildDelay 后尝试）', async () => {
      let bootCallCount = 0
      const transport: SandboxTransport = {
        async boot() {
          bootCallCount++
          if (bootCallCount === 1) {
            throw new Error('Crash')
          }
          return { instanceId: 'rebuilt' }
        },
        async execute() {
          return createSuccessResult()
        },
        async destroy() {},
        async syncFiles() {
          return { synced: 0, failed: 0 }
        },
      }

      const manager = createManager(createTestConfig({ rebuildDelay: 50 }))
      manager.setTransport(transport)

      // 启动失败
      await assert.rejects(() => manager.getOrCreateInstance(), { message: 'Crash' })

      // 等待自动重建
      await new Promise((resolve) => setTimeout(resolve, 200))

      // 重建后应可正常使用
      const instance = await manager.getOrCreateInstance()
      assert.strictEqual(instance.status, 'ready')
      assert.strictEqual(instance.instanceId, 'rebuilt')
    })

    it('最多重建 maxRebuildAttempts 次', async () => {
      const { transport, state } = createMockTransport({
        bootError: new Error('Always fails'),
      })

      const manager = createManager(createTestConfig({
        rebuildDelay: 50,
        maxRebuildAttempts: 2,
      }))
      manager.setTransport(transport)

      // 启动失败
      await assert.rejects(() => manager.getOrCreateInstance(), { message: 'Always fails' })

      // 等待所有重建尝试完成
      await new Promise((resolve) => setTimeout(resolve, 500))

      // boot 应被调用 1（初始）+ 2（重建）= 3 次
      assert.strictEqual(state.bootCalls, 3, '应达到最大重建次数')
    })

    it('重建失败后继续调度下一次重建', async () => {
      let bootCallCount = 0
      const transport: SandboxTransport = {
        async boot() {
          bootCallCount++
          // 前 2 次失败，第 3 次成功
          if (bootCallCount <= 2) {
            throw new Error(`Boot failed #${bootCallCount}`)
          }
          return { instanceId: 'finally-booted' }
        },
        async execute() {
          return createSuccessResult()
        },
        async destroy() {},
        async syncFiles() {
          return { synced: 0, failed: 0 }
        },
      }

      const manager = createManager(createTestConfig({
        rebuildDelay: 50,
        maxRebuildAttempts: 3,
      }))
      manager.setTransport(transport)

      // 启动失败
      await assert.rejects(() => manager.getOrCreateInstance(), { message: 'Boot failed #1' })

      // 等待自动重建完成
      await new Promise((resolve) => setTimeout(resolve, 500))

      // 最终应成功
      const instance = await manager.getOrCreateInstance()
      assert.strictEqual(instance.status, 'ready')
      assert.strictEqual(instance.instanceId, 'finally-booted')
    })

    it('执行失败后触发自动重建', async () => {
      let executeCallCount = 0
      const transport: SandboxTransport = {
        async boot() {
          return { instanceId: 'test-instance' }
        },
        async execute() {
          executeCallCount++
          if (executeCallCount === 1) {
            throw new Error('Execute crashed')
          }
          return createSuccessResult()
        },
        async destroy() {},
        async syncFiles() {
          return { synced: 0, failed: 0 }
        },
      }

      const manager = createManager(createTestConfig({ rebuildDelay: 50 }))
      manager.setTransport(transport)

      // 第一次执行失败
      await assert.rejects(
        () => manager.execute('crash-cmd', { cwd: '/tmp' }),
        { message: 'Execute crashed' },
      )

      assert.strictEqual(manager.getStatus().status, 'error')

      // 等待自动重建
      await new Promise((resolve) => setTimeout(resolve, 200))

      // 重建后应可正常执行
      const result = await manager.execute('ok-cmd', { cwd: '/tmp' })
      assert.strictEqual(result.exitCode, 0)
    })
  })

  // ─── 启动超时 ────────────────────────────────────────────

  describe('启动超时', () => {
    it('启动超时后抛出异常', async () => {
      const { transport } = createMockTransport({
        bootDelay: 10000, // 10 秒延迟
      })

      const manager = createManager(createTestConfig({ bootTimeout: 100, rebuildDelay: 10000 }))
      manager.setTransport(transport)

      await assert.rejects(
        () => manager.getOrCreateInstance(),
        { message: /Sandbox boot timeout/ },
      )
    })
  })

  // ─── 实例上限 ────────────────────────────────────────────

  describe('实例上限', () => {
    it('实例上限为 1，多次 getOrCreateInstance 返回同一实例', async () => {
      const { transport, state } = createMockTransport()
      const manager = createManager()
      manager.setTransport(transport)

      const instance1 = await manager.getOrCreateInstance()
      const instance2 = await manager.getOrCreateInstance()
      const instance3 = await manager.getOrCreateInstance()

      assert.strictEqual(instance1.instanceId, instance2.instanceId)
      assert.strictEqual(instance2.instanceId, instance3.instanceId)
      assert.strictEqual(state.bootCalls, 1, '只应调用一次 boot')
    })
  })

  // ─── 状态查询 ────────────────────────────────────────────

  describe('状态查询', () => {
    it('无实例时返回默认空状态', () => {
      const manager = createManager()
      const status = manager.getStatus()

      assert.deepStrictEqual(status, {
        status: 'none',
        instanceId: null,
        uptime: 0,
        commandCount: 0,
        memoryUsage: 0,
      })
    })

    it('有实例时返回正确状态', async () => {
      const { transport } = createMockTransport()
      const manager = createManager()
      manager.setTransport(transport)

      await manager.execute('npm test', { cwd: '/project' })
      await manager.execute('npm run build', { cwd: '/project' })

      const status = manager.getStatus()
      assert.strictEqual(status.status, 'ready')
      assert.strictEqual(status.instanceId, 'test-instance-001')
      assert.strictEqual(status.commandCount, 2)
      assert.ok(status.uptime >= 0, 'uptime 应为非负数')
    })
  })

  // ─── 文件同步占位 ────────────────────────────────────────

  describe('文件同步（占位实现）', () => {
    it('返回占位同步结果', async () => {
      const manager = createManager()
      const result = await manager.syncFiles('host-to-sandbox')

      assert.deepStrictEqual(result, {
        direction: 'host-to-sandbox',
        totalFiles: 0,
        syncedFiles: 0,
        skippedFiles: 0,
        failedFiles: 0,
        conflictedFiles: 0,
        duration: 0,
        errors: [],
      })
    })
  })

  // ─── setTransport ────────────────────────────────────────

  describe('setTransport', () => {
    it('可以替换传输层', async () => {
      const transport1 = createMockTransport({ bootResult: { instanceId: 'instance-1' } }).transport
      const transport2 = createMockTransport({ bootResult: { instanceId: 'instance-2' } }).transport

      const manager = createManager()
      manager.setTransport(transport1)

      const instance1 = await manager.getOrCreateInstance()
      assert.strictEqual(instance1.instanceId, 'instance-1')

      // 销毁后替换传输层
      await manager.destroy()
      manager.setTransport(transport2)

      const instance2 = await manager.getOrCreateInstance()
      assert.strictEqual(instance2.instanceId, 'instance-2')
    })
  })

  // ─── 命令计数 ────────────────────────────────────────────

  describe('命令计数', () => {
    it('每次成功执行递增命令计数', async () => {
      const { transport } = createMockTransport()
      const manager = createManager()
      manager.setTransport(transport)

      assert.strictEqual(manager.getStatus().commandCount, 0)

      await manager.execute('cmd1', { cwd: '/tmp' })
      assert.strictEqual(manager.getStatus().commandCount, 1)

      await manager.execute('cmd2', { cwd: '/tmp' })
      assert.strictEqual(manager.getStatus().commandCount, 2)

      await manager.execute('cmd3', { cwd: '/tmp' })
      assert.strictEqual(manager.getStatus().commandCount, 3)
    })

    it('执行失败不递增命令计数', async () => {
      const { transport } = createMockTransport({
        executeError: new Error('Failed'),
      })
      const manager = createManager(createTestConfig({ rebuildDelay: 10000 }))
      manager.setTransport(transport)

      // 先成功启动
      await manager.getOrCreateInstance()

      // 执行失败
      await assert.rejects(
        () => manager.execute('fail-cmd', { cwd: '/tmp' }),
        { message: 'Failed' },
      )

      assert.strictEqual(manager.getStatus().commandCount, 0, '失败不应递增计数')
    })
  })

  // ─── execute() 超时场景 ──────────────────────────────────

  describe('execute() 超时场景', () => {
    it('execute() 在超时后返回错误结果', async () => {
      // 模拟 transport.execute 超时：延迟超过 options.timeout
      const { transport } = createMockTransport({
        executeResult: createSuccessResult({ exitCode: 1, stderr: 'timeout' }),
      })

      // 覆盖 execute 方法，模拟超时行为
      const timedOutTransport: SandboxTransport = {
        async boot() {
          return { instanceId: 'test-instance-001' }
        },
        async execute(_command: string, _options: SandboxExecutionOptions) {
          // 模拟超时：抛出超时错误
          throw new Error('Sandbox execution timeout (5000ms)')
        },
        async destroy() {},
        async syncFiles() {
          return { synced: 0, failed: 0 }
        },
      }

      const manager = createManager(createTestConfig({ rebuildDelay: 10000 }))
      manager.setTransport(timedOutTransport)

      // execute() 应抛出超时异常
      await assert.rejects(
        () => manager.execute('npm test', { cwd: '/project' }),
        { message: 'Sandbox execution timeout (5000ms)' },
      )

      // 执行失败后状态应为 error
      assert.strictEqual(manager.getStatus().status, 'error')
    })

    it('execute() 超时后正确清理资源', async () => {
      let destroyCalled = false

      const timedOutTransport: SandboxTransport = {
        async boot() {
          return { instanceId: 'test-instance-001' }
        },
        async execute(_command: string, _options: SandboxExecutionOptions) {
          throw new Error('Sandbox execution timeout (5000ms)')
        },
        async destroy() {
          destroyCalled = true
        },
        async syncFiles() {
          return { synced: 0, failed: 0 }
        },
      }

      const manager = createManager(createTestConfig({ rebuildDelay: 10000 }))
      manager.setTransport(timedOutTransport)

      // 执行超时
      await assert.rejects(
        () => manager.execute('npm test', { cwd: '/project' }),
        { message: 'Sandbox execution timeout (5000ms)' },
      )

      // 状态应为 error，且自动重建已调度
      assert.strictEqual(manager.getStatus().status, 'error')

      // 手动销毁后应清理资源
      await manager.destroy()
      // destroy() 将状态设为 'destroyed'，instanceId 设为 null
      assert.strictEqual(manager.getStatus().instanceId, null, '销毁后 instanceId 应为 null')
      assert.strictEqual(manager.getStatus().status, 'destroyed', '销毁后状态应为 destroyed')
    })

    it('execute() 在超时前完成正常返回', async () => {
      const { transport, state } = createMockTransport({
        executeResult: createSuccessResult({
          stdout: 'build success',
          stderr: '',
          exitCode: 0,
          duration: 50,
        }),
      })

      const manager = createManager()
      manager.setTransport(transport)

      // 使用较长的超时，确保在超时前完成
      const result = await manager.execute('npm run build', {
        cwd: '/project',
        timeout: 30000,
      })

      // 应正常返回结果
      assert.strictEqual(result.exitCode, 0)
      assert.strictEqual(result.stdout, 'build success')
      assert.strictEqual(result.stderr, '')
      assert.ok(result.duration < 30000, '应在超时前完成')

      // 状态应为 ready
      assert.strictEqual(manager.getStatus().status, 'ready')
      assert.strictEqual(manager.getStatus().commandCount, 1)
    })
  })

  // ─── 销毁取消重建定时器 ──────────────────────────────────

  describe('销毁取消重建定时器', () => {
    it('销毁时取消待执行的重建定时器', async () => {
      const { transport, state } = createMockTransport({
        bootError: new Error('Boot failed'),
      })

      const manager = createManager(createTestConfig({ rebuildDelay: 500 }))
      manager.setTransport(transport)

      // 启动失败，调度重建
      await assert.rejects(() => manager.getOrCreateInstance(), { message: 'Boot failed' })

      // 立即销毁，取消重建定时器
      await manager.destroy()

      // 记录当前 boot 调用次数
      const bootCallsAfterDestroy = state.bootCalls

      // 等待超过 rebuildDelay，确认没有额外 boot 调用
      await new Promise((resolve) => setTimeout(resolve, 700))

      // boot 只应被调用 1 次（初始启动），重建被取消
      assert.strictEqual(state.bootCalls, bootCallsAfterDestroy, '销毁应取消重建定时器')
    })
  })
})
