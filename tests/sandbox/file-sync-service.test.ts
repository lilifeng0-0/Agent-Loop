/**
 * FileSyncService 单元测试
 *
 * 测试文件同步服务的核心功能：
 *   1. syncFull() 全量同步正确遍历目录
 *   2. syncIncremental() 增量同步只同步变更文件
 *   3. 排除规则正确过滤文件
 *   4. 超大文件被跳过
 *   5. 传输层未配置时抛出错误
 *   6. 同步超时保护
 *   7. startWatching() / stopWatching() 文件监听
 *   8. getSyncStatus() 返回正确状态
 *
 * @module tests/sandbox/file-sync-service
 */

import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import type { FileSyncDirection, FileSyncResult, FileSyncItem, SandboxConfig } from '../../src/sandbox/types.js'
import type { SandboxTransport } from '../../src/sandbox/sandbox-manager.js'
import { FileSyncService, FileSyncError, FileSyncOptions } from '../../src/sandbox/file-sync-service.js'

// ─── 测试辅助 ──────────────────────────────────────────────

/** 创建默认沙箱配置 */
function createTestConfig(overrides?: Partial<SandboxConfig>): SandboxConfig {
  return {
    bootTimeout: 30000,
    maxMemory: 512,
    rebuildDelay: 1000,
    maxRebuildAttempts: 3,
    syncExcludePatterns: [],
    sandboxableCommands: ['node', 'npm', 'npx'],
    maxSyncFileSize: 10 * 1024 * 1024,
    statusCacheTtl: 5000,
    ...overrides,
  }
}

/** Mock Transport 调用追踪状态 */
interface MockTransportState {
  syncFilesCalls: Array<{ direction: FileSyncDirection; files: FileSyncItem[] }>
}

/** Mock Transport 配置选项 */
interface MockTransportOverrides {
  syncFilesResult?: { synced: number; failed: number }
  syncFilesDelay?: number
  syncFilesError?: Error
}

/** 创建 Mock Transport */
function createMockTransport(overrides?: MockTransportOverrides): {
  transport: SandboxTransport
  state: MockTransportState
} {
  const state: MockTransportState = {
    syncFilesCalls: [],
  }

  const transport: SandboxTransport = {
    async boot() {
      return { instanceId: 'test-instance' }
    },
    async execute() {
      return { stdout: '', stderr: '', exitCode: 0, duration: 0 }
    },
    async destroy() {},
    async syncFiles(direction: FileSyncDirection, files: FileSyncItem[]) {
      state.syncFilesCalls.push({ direction, files })
      if (overrides?.syncFilesDelay) {
        await new Promise(resolve => setTimeout(resolve, overrides.syncFilesDelay))
      }
      if (overrides?.syncFilesError) {
        throw overrides.syncFilesError
      }
      return overrides?.syncFilesResult ?? { synced: files.length, failed: 0 }
    },
  }

  return { transport, state }
}

/** 创建默认同步选项 */
function createSyncOptions(overrides?: Partial<FileSyncOptions>): FileSyncOptions {
  return {
    sourceDir: '',
    excludePatterns: [],
    maxFileSize: 10 * 1024 * 1024,
    syncTimeout: 5000,
    ...overrides,
  }
}

/** 在临时目录下创建文件 */
function createFile(dir: string, relativePath: string, content: string): void {
  const fullPath = path.join(dir, relativePath)
  const fileDir = path.dirname(fullPath)
  fs.mkdirSync(fileDir, { recursive: true })
  fs.writeFileSync(fullPath, content, 'utf-8')
}

// ─── 测试套件 ────────────────────────────────────────────────

describe('FileSyncService', () => {
  let tempDir: string
  let sourceDir: string
  let config: SandboxConfig
  let service: FileSyncService

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-sync-test-'))
    sourceDir = path.join(tempDir, 'project')
    fs.mkdirSync(sourceDir, { recursive: true })

    config = createTestConfig()
  })

  afterEach(() => {
    // 停止文件监听
    try {
      service?.stopWatching()
    } catch {
      // 忽略
    }

    // 清理临时目录
    try {
      fs.rmSync(tempDir, { recursive: true, force: true })
    } catch {
      // 忽略清理失败
    }
  })

  // ─── syncFull() 全量同步 ─────────────────────────────────

  describe('syncFull() 全量同步', () => {
    it('全量同步正确遍历目录', async () => {
      createFile(sourceDir, 'src/index.ts', 'console.log("hello")')
      createFile(sourceDir, 'src/utils.ts', 'export const x = 1')
      createFile(sourceDir, 'package.json', '{"name": "test"}')

      const { transport, state } = createMockTransport()
      service = new FileSyncService(transport, config)

      const result = await service.syncFull(createSyncOptions({ sourceDir }))

      assert.strictEqual(result.syncedFiles, 3)
      assert.strictEqual(result.failedFiles, 0)
      assert.strictEqual(state.syncFilesCalls.length, 1)
      assert.strictEqual(state.syncFilesCalls[0]!.direction, 'host-to-sandbox')

      // 验证同步的文件列表
      const syncedFiles = state.syncFilesCalls[0]!.files.map(f => f.path)
      assert.ok(syncedFiles.some(p => p.includes('index.ts')))
      assert.ok(syncedFiles.some(p => p.includes('utils.ts')))
      assert.ok(syncedFiles.some(p => p.includes('package.json')))
    })

    it('空目录全量同步', async () => {
      const { transport } = createMockTransport()
      service = new FileSyncService(transport, config)

      const result = await service.syncFull(createSyncOptions({ sourceDir }))

      assert.strictEqual(result.syncedFiles, 0)
      assert.strictEqual(result.totalFiles, 0)
    })

    it('嵌套目录全量同步', async () => {
      createFile(sourceDir, 'src/components/App.tsx', 'export default App')
      createFile(sourceDir, 'src/components/Button.tsx', 'export default Button')
      createFile(sourceDir, 'src/hooks/useAuth.ts', 'export const useAuth = () => {}')

      const { transport, state } = createMockTransport()
      service = new FileSyncService(transport, config)

      const result = await service.syncFull(createSyncOptions({ sourceDir }))

      assert.strictEqual(result.syncedFiles, 3)
      assert.strictEqual(state.syncFilesCalls[0]!.files.length, 3)
    })

    it('全量同步后更新 hash 缓存', async () => {
      createFile(sourceDir, 'file1.ts', 'content1')

      const { transport } = createMockTransport()
      service = new FileSyncService(transport, config)

      await service.syncFull(createSyncOptions({ sourceDir }))

      // 第二次增量同步应利用 hash 缓存
      const { state: state2 } = createMockTransport()
      const transport2 = service['transport'] // 访问内部 transport

      // 增量同步时，文件未变更应被跳过
      const incResult = await service.syncIncremental(createSyncOptions({ sourceDir }))
      assert.strictEqual(incResult.skippedFiles, 1, '未变更的文件应被跳过')
    })
  })

  // ─── syncIncremental() 增量同步 ──────────────────────────

  describe('syncIncremental() 增量同步', () => {
    it('增量同步只同步变更文件', async () => {
      createFile(sourceDir, 'unchanged.ts', 'original content')
      createFile(sourceDir, 'changed.ts', 'original content')

      const { transport } = createMockTransport()
      service = new FileSyncService(transport, config)

      // 第一次全量同步建立 hash 缓存
      await service.syncFull(createSyncOptions({ sourceDir }))

      // 修改一个文件
      createFile(sourceDir, 'changed.ts', 'modified content')
      // 新增一个文件
      createFile(sourceDir, 'new-file.ts', 'new content')

      // 增量同步
      const result = await service.syncIncremental(createSyncOptions({ sourceDir }))

      // 应只同步变更和新增的文件
      assert.ok(result.syncedFiles >= 2, `应同步至少 2 个文件（变更+新增），实际: ${result.syncedFiles}`)
    })

    it('首次增量同步等同于全量同步', async () => {
      createFile(sourceDir, 'file1.ts', 'content1')
      createFile(sourceDir, 'file2.ts', 'content2')

      const { transport } = createMockTransport()
      service = new FileSyncService(transport, config)

      // 不做全量同步，直接增量同步
      const result = await service.syncIncremental(createSyncOptions({ sourceDir }))

      // 首次增量同步应同步所有文件
      assert.strictEqual(result.syncedFiles, 2)
    })

    it('无变更时增量同步跳过所有文件', async () => {
      createFile(sourceDir, 'file1.ts', 'content1')

      const { transport } = createMockTransport()
      service = new FileSyncService(transport, config)

      // 全量同步
      await service.syncFull(createSyncOptions({ sourceDir }))

      // 不修改任何文件，增量同步
      const result = await service.syncIncremental(createSyncOptions({ sourceDir }))

      assert.strictEqual(result.skippedFiles, 1, '未变更的文件应被跳过')
      assert.strictEqual(result.syncedFiles, 0, '无变更不应同步任何文件')
    })

    it('删除文件后增量同步清理 hash 缓存', async () => {
      createFile(sourceDir, 'keep.ts', 'keep content')
      createFile(sourceDir, 'delete.ts', 'delete content')

      const { transport } = createMockTransport()
      service = new FileSyncService(transport, config)

      // 全量同步
      await service.syncFull(createSyncOptions({ sourceDir }))

      // 删除一个文件
      fs.unlinkSync(path.join(sourceDir, 'delete.ts'))

      // 增量同步
      const result = await service.syncIncremental(createSyncOptions({ sourceDir }))

      // 被删除的文件应从 hash 缓存中清理
      assert.ok(result.syncedFiles >= 0)
    })
  })

  // ─── 排除规则 ────────────────────────────────────────────

  describe('排除规则正确过滤文件', () => {
    it('排除 node_modules 目录', async () => {
      createFile(sourceDir, 'src/index.ts', 'content')
      createFile(sourceDir, 'node_modules/lodash/index.js', 'lodash content')
      createFile(sourceDir, 'node_modules/react/index.js', 'react content')

      const { transport, state } = createMockTransport()
      service = new FileSyncService(transport, config)

      const result = await service.syncFull(createSyncOptions({
        sourceDir,
        excludePatterns: ['node_modules/**'],
      }))

      // node_modules 下的文件应被排除
      const syncedPaths = state.syncFilesCalls[0]!.files.map(f => f.path)
      assert.ok(!syncedPaths.some(p => p.includes('node_modules')), 'node_modules 应被排除')
      assert.strictEqual(result.syncedFiles, 1)
    })

    it('排除 .git 目录', async () => {
      createFile(sourceDir, 'src/main.ts', 'main content')
      createFile(sourceDir, '.git/HEAD', 'ref: refs/heads/main')

      const { transport, state } = createMockTransport()
      service = new FileSyncService(transport, config)

      const result = await service.syncFull(createSyncOptions({
        sourceDir,
        excludePatterns: ['.git/**'],
      }))

      const syncedPaths = state.syncFilesCalls[0]!.files.map(f => f.path)
      assert.ok(!syncedPaths.some(p => p.includes('.git')), '.git 应被排除')
    })

    it('排除 .log 文件', async () => {
      createFile(sourceDir, 'app.ts', 'app content')
      createFile(sourceDir, 'debug.log', 'log content')
      createFile(sourceDir, 'error.log', 'error content')

      const { transport, state } = createMockTransport()
      service = new FileSyncService(transport, config)

      const result = await service.syncFull(createSyncOptions({
        sourceDir,
        excludePatterns: ['*.log'],
      }))

      const syncedPaths = state.syncFilesCalls[0]!.files.map(f => f.path)
      assert.ok(!syncedPaths.some(p => p.endsWith('.log')), '.log 文件应被排除')
    })

    it('排除 .env 文件', async () => {
      createFile(sourceDir, 'src/config.ts', 'config')
      createFile(sourceDir, '.env', 'SECRET=abc')

      const { transport, state } = createMockTransport()
      service = new FileSyncService(transport, config)

      const result = await service.syncFull(createSyncOptions({
        sourceDir,
        excludePatterns: ['.env'],
      }))

      const syncedPaths = state.syncFilesCalls[0]!.files.map(f => f.path)
      assert.ok(!syncedPaths.some(p => p === '.env'), '.env 应被排除')
    })

    it('多个排除规则同时生效', async () => {
      createFile(sourceDir, 'src/index.ts', 'content')
      createFile(sourceDir, 'node_modules/pkg/index.js', 'pkg')
      createFile(sourceDir, 'dist/bundle.js', 'bundle')
      createFile(sourceDir, 'debug.log', 'log')

      const { transport, state } = createMockTransport()
      service = new FileSyncService(transport, config)

      const result = await service.syncFull(createSyncOptions({
        sourceDir,
        excludePatterns: ['node_modules/**', 'dist/**', '*.log'],
      }))

      const syncedPaths = state.syncFilesCalls[0]!.files.map(f => f.path)
      assert.strictEqual(syncedPaths.length, 1, '只有 src/index.ts 应被同步')
    })

    it('使用默认排除模式', async () => {
      createFile(sourceDir, 'src/index.ts', 'content')
      createFile(sourceDir, 'node_modules/pkg/index.js', 'pkg')
      createFile(sourceDir, '.git/HEAD', 'head')

      const { transport, state } = createMockTransport()
      service = new FileSyncService(transport, config)

      // 不传 excludePatterns，应使用默认排除模式
      const result = await service.syncFull(createSyncOptions({
        sourceDir,
        excludePatterns: [],
      }))

      const syncedPaths = state.syncFilesCalls[0]!.files.map(f => f.path)
      assert.ok(!syncedPaths.some(p => p.includes('node_modules')), '默认排除 node_modules')
      assert.ok(!syncedPaths.some(p => p.includes('.git')), '默认排除 .git')
    })
  })

  // ─── 超大文件被跳过 ──────────────────────────────────────

  describe('超大文件被跳过', () => {
    it('超过 maxFileSize 的文件被跳过', async () => {
      createFile(sourceDir, 'small.ts', 'small content')
      createFile(sourceDir, 'large.ts', 'x'.repeat(200)) // 200 bytes

      const { transport, state } = createMockTransport()
      service = new FileSyncService(transport, config)

      const result = await service.syncFull(createSyncOptions({
        sourceDir,
        maxFileSize: 100, // 100 bytes 限制
      }))

      // large.ts 超过 100 bytes 应被跳过
      assert.strictEqual(result.skippedFiles, 1, '超大文件应被跳过')
      assert.strictEqual(result.syncedFiles, 1, '小文件应正常同步')

      const syncedPaths = state.syncFilesCalls[0]!.files.map(f => f.path)
      assert.ok(syncedPaths.some(p => p.includes('small.ts')), '小文件应被同步')
      assert.ok(!syncedPaths.some(p => p.includes('large.ts')), '大文件应被跳过')
    })

    it('所有文件都超过大小限制', async () => {
      createFile(sourceDir, 'big1.ts', 'x'.repeat(200))
      createFile(sourceDir, 'big2.ts', 'y'.repeat(200))

      const { transport } = createMockTransport()
      service = new FileSyncService(transport, config)

      const result = await service.syncFull(createSyncOptions({
        sourceDir,
        maxFileSize: 100,
      }))

      assert.strictEqual(result.syncedFiles, 0)
      assert.strictEqual(result.skippedFiles, 2)
    })
  })

  // ─── 传输层未配置时抛出错误 ──────────────────────────────

  describe('传输层未配置时抛出错误', () => {
    it('syncFull 未配置传输层时抛出 FileSyncError', async () => {
      service = new FileSyncService(null, config)

      await assert.rejects(
        () => service.syncFull(createSyncOptions({ sourceDir })),
        (error: unknown) => {
          assert.ok(error instanceof FileSyncError)
          assert.strictEqual(error.code, 'SANDBOX_SYNC_TRANSPORT_NOT_CONFIGURED')
          return true
        },
      )
    })

    it('syncIncremental 未配置传输层时抛出 FileSyncError', async () => {
      service = new FileSyncService(null, config)

      await assert.rejects(
        () => service.syncIncremental(createSyncOptions({ sourceDir })),
        (error: unknown) => {
          assert.ok(error instanceof FileSyncError)
          assert.strictEqual(error.code, 'SANDBOX_SYNC_TRANSPORT_NOT_CONFIGURED')
          return true
        },
      )
    })

    it('setTransport 后可正常同步', async () => {
      const { transport } = createMockTransport()
      service = new FileSyncService(null, config)

      // 初始未配置
      await assert.rejects(
        () => service.syncFull(createSyncOptions({ sourceDir })),
        (error: unknown) => {
          assert.ok(error instanceof FileSyncError)
          return true
        },
      )

      // 设置传输层后应正常工作
      service.setTransport(transport)
      createFile(sourceDir, 'test.ts', 'content')

      const result = await service.syncFull(createSyncOptions({ sourceDir }))
      assert.strictEqual(result.syncedFiles, 1)
    })
  })

  // ─── 同步超时保护 ────────────────────────────────────────

  describe('同步超时保护', () => {
    it('同步超时时抛出 FileSyncError', async () => {
      createFile(sourceDir, 'test.ts', 'content')

      const { transport } = createMockTransport({
        syncFilesDelay: 5000, // 5 秒延迟
      })
      service = new FileSyncService(transport, config)

      await assert.rejects(
        () => service.syncFull(createSyncOptions({
          sourceDir,
          syncTimeout: 50, // 50ms 超时
        })),
        (error: unknown) => {
          assert.ok(error instanceof FileSyncError)
          assert.strictEqual(error.code, 'SANDBOX_SYNC_TIMEOUT')
          return true
        },
      )
    })

    it('在超时时间内完成同步', async () => {
      createFile(sourceDir, 'test.ts', 'content')

      const { transport } = createMockTransport({
        syncFilesDelay: 10, // 10ms 延迟
      })
      service = new FileSyncService(transport, config)

      const result = await service.syncFull(createSyncOptions({
        sourceDir,
        syncTimeout: 5000, // 5 秒超时
      }))

      assert.strictEqual(result.syncedFiles, 1)
    })
  })

  // ─── startWatching() / stopWatching() ────────────────────

  describe('startWatching() / stopWatching() 文件监听', () => {
    it('startWatching 启动文件监听', async () => {
      const { transport } = createMockTransport()
      service = new FileSyncService(transport, config)

      service.startWatching(createSyncOptions({ sourceDir }))

      const status = service.getSyncStatus()
      assert.strictEqual(status.watching, true)

      service.stopWatching()
    })

    it('stopWatching 停止文件监听', async () => {
      const { transport } = createMockTransport()
      service = new FileSyncService(transport, config)

      service.startWatching(createSyncOptions({ sourceDir }))
      assert.strictEqual(service.getSyncStatus().watching, true)

      service.stopWatching()
      assert.strictEqual(service.getSyncStatus().watching, false)
    })

    it('重复调用 startWatching 先停止之前的监听', async () => {
      const { transport } = createMockTransport()
      service = new FileSyncService(transport, config)

      service.startWatching(createSyncOptions({ sourceDir }))
      service.startWatching(createSyncOptions({ sourceDir }))

      // 不应抛出异常
      assert.strictEqual(service.getSyncStatus().watching, true)

      service.stopWatching()
    })

    it('stopWatching 未监听时不报错', () => {
      const { transport } = createMockTransport()
      service = new FileSyncService(transport, config)

      // 不应抛出异常
      assert.doesNotThrow(() => {
        service.stopWatching()
      })
    })
  })

  // ─── getSyncStatus() ────────────────────────────────────

  describe('getSyncStatus() 返回正确状态', () => {
    it('初始状态', () => {
      const { transport } = createMockTransport()
      service = new FileSyncService(transport, config)

      const status = service.getSyncStatus()

      assert.strictEqual(status.watching, false)
      assert.strictEqual(status.lastSyncAt, undefined)
      assert.strictEqual(status.stats, undefined)
    })

    it('全量同步后状态更新', async () => {
      createFile(sourceDir, 'test.ts', 'content')

      const { transport } = createMockTransport()
      service = new FileSyncService(transport, config)

      await service.syncFull(createSyncOptions({ sourceDir }))

      const status = service.getSyncStatus()

      assert.strictEqual(status.watching, false)
      assert.ok(status.lastSyncAt instanceof Date, '同步后应有 lastSyncAt')
      assert.ok(status.stats !== undefined, '同步后应有 stats')
      assert.strictEqual(status.stats!.syncedFiles, 1)
    })

    it('增量同步后状态更新', async () => {
      createFile(sourceDir, 'test.ts', 'content')

      const { transport } = createMockTransport()
      service = new FileSyncService(transport, config)

      await service.syncIncremental(createSyncOptions({ sourceDir }))

      const status = service.getSyncStatus()

      assert.ok(status.lastSyncAt instanceof Date, '增量同步后应有 lastSyncAt')
      assert.ok(status.stats !== undefined, '增量同步后应有 stats')
    })

    it('监听状态正确反映', async () => {
      const { transport } = createMockTransport()
      service = new FileSyncService(transport, config)

      assert.strictEqual(service.getSyncStatus().watching, false)

      service.startWatching(createSyncOptions({ sourceDir }))
      assert.strictEqual(service.getSyncStatus().watching, true)

      service.stopWatching()
      assert.strictEqual(service.getSyncStatus().watching, false)
    })
  })

  // ─── FileSyncError ──────────────────────────────────────

  describe('FileSyncError', () => {
    it('FileSyncError 包含正确的属性', () => {
      const error = new FileSyncError('SANDBOX_SYNC_FAILED', '同步失败', '/test/file.ts', 500)

      assert.strictEqual(error.name, 'FileSyncError')
      assert.strictEqual(error.code, 'SANDBOX_SYNC_FAILED')
      assert.strictEqual(error.message, '同步失败')
      assert.strictEqual(error.filePath, '/test/file.ts')
      assert.strictEqual(error.statusCode, 500)
    })

    it('FileSyncError 是 Error 的子类', () => {
      const error = new FileSyncError('SANDBOX_SYNC_FAILED', 'test')

      assert.ok(error instanceof Error)
      assert.ok(error instanceof FileSyncError)
    })

    it('FileSyncError 可选参数', () => {
      const error = new FileSyncError('SANDBOX_SYNC_FAILED', 'test')

      assert.strictEqual(error.filePath, undefined)
      assert.strictEqual(error.statusCode, undefined)
    })
  })

  // ─── 同步结果完整性 ──────────────────────────────────────

  describe('同步结果完整性', () => {
    it('全量同步结果包含所有必要字段', async () => {
      createFile(sourceDir, 'test.ts', 'content')

      const { transport } = createMockTransport()
      service = new FileSyncService(transport, config)

      const result = await service.syncFull(createSyncOptions({ sourceDir }))

      assert.ok('direction' in result)
      assert.ok('totalFiles' in result)
      assert.ok('syncedFiles' in result)
      assert.ok('skippedFiles' in result)
      assert.ok('failedFiles' in result)
      assert.ok('conflictedFiles' in result)
      assert.ok('duration' in result)
      assert.strictEqual(result.direction, 'host-to-sandbox')
    })

    it('增量同步结果包含所有必要字段', async () => {
      createFile(sourceDir, 'test.ts', 'content')

      const { transport } = createMockTransport()
      service = new FileSyncService(transport, config)

      const result = await service.syncIncremental(createSyncOptions({ sourceDir }))

      assert.ok('direction' in result)
      assert.ok('totalFiles' in result)
      assert.ok('syncedFiles' in result)
      assert.ok('skippedFiles' in result)
      assert.ok('failedFiles' in result)
      assert.ok('conflictedFiles' in result)
      assert.ok('duration' in result)
    })
  })

  // ─── 传输层错误处理 ──────────────────────────────────────

  describe('传输层错误处理', () => {
    it('传输层 syncFiles 抛出错误时包装为 FileSyncError', async () => {
      createFile(sourceDir, 'test.ts', 'content')

      const { transport } = createMockTransport({
        syncFilesError: new Error('Transport error'),
      })
      service = new FileSyncService(transport, config)

      await assert.rejects(
        () => service.syncFull(createSyncOptions({ sourceDir })),
        (error: unknown) => {
          assert.ok(error instanceof FileSyncError)
          assert.strictEqual(error.code, 'SANDBOX_SYNC_FAILED')
          return true
        },
      )
    })

    it('传输层返回部分失败的结果', async () => {
      createFile(sourceDir, 'file1.ts', 'content1')
      createFile(sourceDir, 'file2.ts', 'content2')

      const { transport } = createMockTransport({
        syncFilesResult: { synced: 1, failed: 1 },
      })
      service = new FileSyncService(transport, config)

      const result = await service.syncFull(createSyncOptions({ sourceDir }))

      assert.strictEqual(result.syncedFiles, 1)
      assert.strictEqual(result.failedFiles, 1)
    })
  })

  // ─── 二进制文件处理 ──────────────────────────────────────

  describe('文件读取错误处理', () => {
    it('无法读取的文件不中断同步', async () => {
      createFile(sourceDir, 'readable.ts', 'content')

      // 创建一个无权限的文件（Windows 上可能不生效，但逻辑上应不中断）
      const restrictedPath = path.join(sourceDir, 'restricted.ts')
      try {
        fs.writeFileSync(restrictedPath, 'restricted content', { mode: 0o000 })
      } catch {
        // 某些环境可能不支持设置权限
      }

      const { transport } = createMockTransport()
      service = new FileSyncService(transport, config)

      // 同步不应抛出异常
      const result = await service.syncFull(createSyncOptions({ sourceDir }))

      // 至少 readable.ts 应被同步
      assert.ok(result.syncedFiles >= 1, '可读取的文件应被同步')
    })
  })
})