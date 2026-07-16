/**
 * SandboxAuditLogger 单元测试
 *
 * 测试沙箱审计日志记录器的核心功能：
 *   1. logRoutingDecision() 正确记录路由决策
 *   2. logExecutionResult() 正确记录执行结果
 *   3. log() 方法记录通用审计事件
 *   4. 日志文件正确创建和写入（JSONL 格式）
 *   5. 文件写入失败时不抛出异常（静默失败）
 *   6. flush() 方法正确刷新缓冲区
 *   7. 多条日志批量写入
 *
 * @module tests/sandbox/sandbox-audit-logger
 */

import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import type { SandboxAuditEntry, AuditEvent } from '../../src/sandbox/types.js'
import { SandboxAuditLogger } from '../../src/sandbox/sandbox-audit-logger.js'

// ─── 测试辅助 ──────────────────────────────────────────────

/** 创建测试用审计条目 */
function createTestAuditEntry(overrides?: Partial<SandboxAuditEntry>): SandboxAuditEntry {
  return {
    timestamp: new Date().toISOString(),
    command: 'npm test',
    executionPath: 'sandbox',
    hookRunMode: 'sandbox',
    isSandboxable: true,
    fallbackReason: null,
    exitCode: 0,
    duration: 100,
    ...overrides,
  }
}

/** 创建测试用审计事件 */
function createTestAuditEvent(overrides?: Partial<AuditEvent>): AuditEvent {
  return {
    event: 'sandbox_fallback',
    command: 'npm test',
    reason: 'Sandbox unavailable',
    source: 'evolution',
    timestamp: new Date().toISOString(),
    ...overrides,
  }
}

/** 读取 JSONL 文件内容并解析为对象数组 */
function readJsonlFile(filePath: string): object[] {
  const content = fs.readFileSync(filePath, 'utf-8')
  return content
    .split('\n')
    .filter(line => line.trim().length > 0)
    .map(line => JSON.parse(line))
}

// ─── 测试套件 ────────────────────────────────────────────────

describe('SandboxAuditLogger', () => {
  let tempDir: string
  let logPath: string
  let logger: SandboxAuditLogger

  beforeEach(() => {
    // 创建临时目录
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-audit-test-'))
    logPath = path.join(tempDir, 'audit.jsonl')

    // 使用极短的刷写间隔，确保测试快速执行
    logger = new SandboxAuditLogger(logPath, 10)
  })

  afterEach(async () => {
    // 关闭 logger，确保所有日志都已刷写
    await logger.close()

    // 清理临时目录
    try {
      fs.rmSync(tempDir, { recursive: true, force: true })
    } catch {
      // 忽略清理失败
    }
  })

  // ─── logRoutingDecision() 正确记录路由决策 ────────────────

  describe('logRoutingDecision() 正确记录路由决策', () => {
    it('记录单条路由决策', async () => {
      const entry = createTestAuditEntry({
        command: 'npm install',
        executionPath: 'sandbox',
      })

      logger.logRoutingDecision(entry)
      await logger.close()

      const records = readJsonlFile(logPath)
      assert.strictEqual(records.length, 1)

      const record = records[0] as SandboxAuditEntry
      assert.strictEqual(record.command, 'npm install')
      assert.strictEqual(record.executionPath, 'sandbox')
      assert.strictEqual(record.hookRunMode, 'sandbox')
      assert.strictEqual(record.isSandboxable, true)
      assert.strictEqual(record.fallbackReason, null)
    })

    it('记录回退到本地执行的路由决策', async () => {
      const entry = createTestAuditEntry({
        command: 'git commit',
        executionPath: 'local-fallback',
        hookRunMode: 'sandbox',
        isSandboxable: false,
        fallbackReason: 'command_not_sandboxable',
      })

      logger.logRoutingDecision(entry)
      await logger.close()

      const records = readJsonlFile(logPath)
      assert.strictEqual(records.length, 1)

      const record = records[0] as SandboxAuditEntry
      assert.strictEqual(record.executionPath, 'local-fallback')
      assert.strictEqual(record.fallbackReason, 'command_not_sandboxable')
    })

    it('记录本地执行的路由决策', async () => {
      const entry = createTestAuditEntry({
        command: 'echo hello',
        executionPath: 'local',
        hookRunMode: 'local',
        isSandboxable: true,
      })

      logger.logRoutingDecision(entry)
      await logger.close()

      const records = readJsonlFile(logPath)
      const record = records[0] as SandboxAuditEntry
      assert.strictEqual(record.executionPath, 'local')
      assert.strictEqual(record.hookRunMode, 'local')
    })
  })

  // ─── logExecutionResult() 正确记录执行结果 ────────────────

  describe('logExecutionResult() 正确记录执行结果', () => {
    it('记录成功的执行结果', async () => {
      const entry = createTestAuditEntry({
        command: 'npm test',
        executionPath: 'sandbox',
        exitCode: 0,
        duration: 1500,
      })

      logger.logExecutionResult(entry)
      await logger.close()

      const records = readJsonlFile(logPath)
      assert.strictEqual(records.length, 1)

      const record = records[0] as SandboxAuditEntry
      assert.strictEqual(record.exitCode, 0)
      assert.strictEqual(record.duration, 1500)
    })

    it('记录失败的执行结果', async () => {
      const entry = createTestAuditEntry({
        command: 'npm build',
        executionPath: 'local-fallback',
        exitCode: 1,
        fallbackReason: 'sandbox_unavailable',
        duration: 500,
      })

      logger.logExecutionResult(entry)
      await logger.close()

      const records = readJsonlFile(logPath)
      const record = records[0] as SandboxAuditEntry
      assert.strictEqual(record.exitCode, 1)
      assert.strictEqual(record.fallbackReason, 'sandbox_unavailable')
    })
  })

  // ─── log() 方法记录通用审计事件 ──────────────────────────

  describe('log() 方法记录通用审计事件', () => {
    it('记录通用审计事件', async () => {
      const event = createTestAuditEvent({
        event: 'sandbox_fallback',
        command: 'npm test',
        reason: 'Sandbox crashed',
      })

      await logger.log(event)
      await logger.close()

      const records = readJsonlFile(logPath)
      assert.strictEqual(records.length, 1)

      const record = records[0] as AuditEvent
      assert.strictEqual(record.event, 'sandbox_fallback')
      assert.strictEqual(record.command, 'npm test')
      assert.strictEqual(record.reason, 'Sandbox crashed')
    })

    it('记录包含额外字段的审计事件', async () => {
      const event = createTestAuditEvent({
        event: 'sandbox_boot',
        command: '',
        customField: 'custom-value',
      })

      await logger.log(event)
      await logger.close()

      const records = readJsonlFile(logPath)
      const record = records[0] as Record<string, unknown>
      assert.strictEqual(record.customField, 'custom-value')
    })

    it('log() 返回的 Promise 在事件入队后立即 resolve', async () => {
      const event = createTestAuditEvent()

      // log() 应立即返回，不等刷写
      const start = Date.now()
      await logger.log(event)
      const elapsed = Date.now() - start

      // 入队操作应该是毫秒级的
      assert.ok(elapsed < 100, `log() 应立即返回，实际耗时 ${elapsed}ms`)
    })
  })

  // ─── 日志文件正确创建和写入（JSONL 格式）───────────────

  describe('日志文件正确创建和写入（JSONL 格式）', () => {
    it('自动创建日志文件所在目录', async () => {
      const nestedDir = path.join(tempDir, 'nested', 'deep', 'dir')
      const nestedLogPath = path.join(nestedDir, 'audit.jsonl')
      const nestedLogger = new SandboxAuditLogger(nestedLogPath, 10)

      try {
        nestedLogger.logRoutingDecision(createTestAuditEntry())
        await nestedLogger.close()

        assert.ok(fs.existsSync(nestedLogPath), '应自动创建嵌套目录和日志文件')
      } finally {
        await nestedLogger.close()
      }
    })

    it('写入的日志为有效的 JSONL 格式', async () => {
      logger.logRoutingDecision(createTestAuditEntry({ command: 'cmd1' }))
      logger.logRoutingDecision(createTestAuditEntry({ command: 'cmd2' }))
      await logger.close()

      const content = fs.readFileSync(logPath, 'utf-8')
      const lines = content.split('\n').filter(line => line.trim().length > 0)

      // 每行应为有效的 JSON
      for (const line of lines) {
        assert.doesNotThrow(() => JSON.parse(line), `行不是有效的 JSON: ${line}`)
      }
    })

    it('日志文件为追加写入模式', async () => {
      // 第一次写入
      logger.logRoutingDecision(createTestAuditEntry({ command: 'first' }))
      await logger.close()

      // 重新创建 logger，追加写入
      const logger2 = new SandboxAuditLogger(logPath, 10)
      logger2.logRoutingDecision(createTestAuditEntry({ command: 'second' }))
      await logger2.close()

      const records = readJsonlFile(logPath)
      assert.strictEqual(records.length, 2)
      assert.strictEqual((records[0] as SandboxAuditEntry).command, 'first')
      assert.strictEqual((records[1] as SandboxAuditEntry).command, 'second')
    })
  })

  // ─── 文件写入失败时不抛出异常（静默失败）─────────────────

  describe('文件写入失败时不抛出异常（静默失败）', () => {
    it('写入到不可写路径时不抛出异常', async () => {
      // 使用一个不存在的根路径，模拟写入失败
      const invalidPath = '/nonexistent-root-dir/impossible/path/audit.jsonl'
      const invalidLogger = new SandboxAuditLogger(invalidPath, 10)

      // 不应抛出异常
      assert.doesNotThrow(() => {
        invalidLogger.logRoutingDecision(createTestAuditEntry())
      })

      await invalidLogger.close()
    })

    it('close() 在写入失败时不抛出异常', async () => {
      const invalidPath = '/nonexistent-root-dir/impossible/path/audit.jsonl'
      const invalidLogger = new SandboxAuditLogger(invalidPath, 10)

      invalidLogger.logRoutingDecision(createTestAuditEntry())

      // close() 内部会调用 flush()，写入失败不应抛出异常
      await assert.doesNotReject(async () => {
        await invalidLogger.close()
      })
    })
  })

  // ─── flush() 方法正确刷新缓冲区 ──────────────────────────

  describe('flush() 方法正确刷新缓冲区', () => {
    it('close() 触发 flush 将队列中的日志写入文件', async () => {
      logger.logRoutingDecision(createTestAuditEntry({ command: 'cmd1' }))
      logger.logRoutingDecision(createTestAuditEntry({ command: 'cmd2' }))

      // 日志可能还在队列中
      await logger.close()

      // close() 后所有日志应已写入
      const records = readJsonlFile(logPath)
      assert.strictEqual(records.length, 2)
    })

    it('空队列时 flush 不报错', async () => {
      // 不记录任何日志，直接关闭
      await assert.doesNotReject(async () => {
        await logger.close()
      })

      // 日志文件不应存在（没有内容写入）
      assert.ok(!fs.existsSync(logPath), '空队列不应创建日志文件')
    })
  })

  // ─── 多条日志批量写入 ────────────────────────────────────

  describe('多条日志批量写入', () => {
    it('多条路由决策日志批量写入', async () => {
      const count = 10
      for (let i = 0; i < count; i++) {
        logger.logRoutingDecision(createTestAuditEntry({
          command: `cmd-${i}`,
          duration: i * 100,
        }))
      }

      await logger.close()

      const records = readJsonlFile(logPath)
      assert.strictEqual(records.length, count)

      for (let i = 0; i < count; i++) {
        const record = records[i] as SandboxAuditEntry
        assert.strictEqual(record.command, `cmd-${i}`)
        assert.strictEqual(record.duration, i * 100)
      }
    })

    it('混合类型的日志批量写入', async () => {
      logger.logRoutingDecision(createTestAuditEntry({ command: 'route-cmd' }))
      logger.logExecutionResult(createTestAuditEntry({ command: 'exec-cmd', exitCode: 1 }))
      await logger.log(createTestAuditEvent({ event: 'custom-event' }))

      await logger.close()

      const records = readJsonlFile(logPath)
      assert.strictEqual(records.length, 3)

      // 第一条：路由决策
      assert.strictEqual((records[0] as SandboxAuditEntry).command, 'route-cmd')

      // 第二条：执行结果
      assert.strictEqual((records[1] as SandboxAuditEntry).exitCode, 1)

      // 第三条：通用事件
      assert.strictEqual((records[2] as AuditEvent).event, 'custom-event')
    })

    it('大量日志批量写入', async () => {
      const count = 100
      for (let i = 0; i < count; i++) {
        logger.logRoutingDecision(createTestAuditEntry({
          command: `batch-cmd-${i}`,
        }))
      }

      await logger.close()

      const records = readJsonlFile(logPath)
      assert.strictEqual(records.length, count)
    })
  })

  // ─── 审计条目字段完整性 ──────────────────────────────────

  describe('审计条目字段完整性', () => {
    it('路由决策日志包含所有必要字段', async () => {
      const entry = createTestAuditEntry({
        timestamp: '2025-01-01T00:00:00.000Z',
        command: 'npm test',
        executionPath: 'sandbox',
        hookRunMode: 'sandbox',
        isSandboxable: true,
        fallbackReason: null,
        exitCode: 0,
        duration: 100,
      })

      logger.logRoutingDecision(entry)
      await logger.close()

      const records = readJsonlFile(logPath)
      const record = records[0] as SandboxAuditEntry

      assert.strictEqual(record.timestamp, '2025-01-01T00:00:00.000Z')
      assert.strictEqual(record.command, 'npm test')
      assert.strictEqual(record.executionPath, 'sandbox')
      assert.strictEqual(record.hookRunMode, 'sandbox')
      assert.strictEqual(record.isSandboxable, true)
      assert.strictEqual(record.fallbackReason, null)
      assert.strictEqual(record.exitCode, 0)
      assert.strictEqual(record.duration, 100)
    })

    it('通用审计事件保留所有字段', async () => {
      const event: AuditEvent = {
        event: 'sandbox_fallback',
        command: 'npm test',
        reason: 'Sandbox crashed',
        source: 'evolution',
        timestamp: '2025-01-01T00:00:00.000Z',
        extraField: 'extra-value',
        nestedField: { key: 'value' },
      }

      await logger.log(event)
      await logger.close()

      const records = readJsonlFile(logPath)
      const record = records[0] as Record<string, unknown>

      assert.strictEqual(record.event, 'sandbox_fallback')
      assert.strictEqual(record.reason, 'Sandbox crashed')
      assert.strictEqual(record.source, 'evolution')
      assert.strictEqual(record.extraField, 'extra-value')
      assert.deepStrictEqual(record.nestedField, { key: 'value' })
    })
  })

  // ─── 定时刷写机制 ────────────────────────────────────────

  describe('定时刷写机制', () => {
    it('日志在刷写间隔后自动写入', async () => {
      logger.logRoutingDecision(createTestAuditEntry())

      // 等待超过刷写间隔
      await new Promise(resolve => setTimeout(resolve, 50))

      // 日志应已自动写入
      const records = readJsonlFile(logPath)
      assert.strictEqual(records.length, 1, '刷写间隔后日志应自动写入')

      await logger.close()
    })

    it('多次快速调用只触发一次定时器', async () => {
      // 快速连续记录多条日志
      for (let i = 0; i < 5; i++) {
        logger.logRoutingDecision(createTestAuditEntry({ command: `cmd-${i}` }))
      }

      // 等待刷写
      await new Promise(resolve => setTimeout(resolve, 50))

      const records = readJsonlFile(logPath)
      assert.strictEqual(records.length, 5, '所有日志应批量写入')

      await logger.close()
    })
  })

  // ─── 并发写入测试 ────────────────────────────────────────

  describe('并发写入测试', () => {
    it('多个 log() 调用同时触发 flush() 时不丢失日志', async () => {
      const concurrency = 20
      const events: AuditEvent[] = []

      // 创建 20 个并发 log() 调用
      for (let i = 0; i < concurrency; i++) {
        const event = createTestAuditEvent({
          event: 'concurrent_test',
          command: `concurrent-cmd-${i}`,
          reason: `concurrent reason ${i}`,
        })
        events.push(event)
        logger.log(event)
      }

      // 等待刷写完成
      await logger.close()

      // 验证所有日志都已写入
      const records = readJsonlFile(logPath)
      assert.strictEqual(records.length, concurrency, `应写入 ${concurrency} 条日志，实际 ${records.length} 条`)

      // 验证每条日志的内容
      const commands = records.map(r => (r as AuditEvent).command)
      for (let i = 0; i < concurrency; i++) {
        assert.ok(
          commands.includes(`concurrent-cmd-${i}`),
          `应包含 concurrent-cmd-${i}`,
        )
      }
    })

    it('genericEventQueue 和 writeQueue 混合并发写入', async () => {
      const count = 10

      // 同时写入 writeQueue（logRoutingDecision）和 genericEventQueue（log）
      const promises: Promise<void>[] = []

      for (let i = 0; i < count; i++) {
        // 写入 writeQueue
        logger.logRoutingDecision(createTestAuditEntry({
          command: `route-cmd-${i}`,
        }))

        // 写入 genericEventQueue
        promises.push(logger.log(createTestAuditEvent({
          event: 'generic_event',
          command: `generic-cmd-${i}`,
        })))
      }

      // 等待所有 log() Promise resolve
      await Promise.all(promises)

      // 等待刷写完成
      await logger.close()

      // 验证所有日志都已写入
      const records = readJsonlFile(logPath)
      assert.strictEqual(records.length, count * 2, `应写入 ${count * 2} 条日志，实际 ${records.length} 条`)

      // 验证两种类型的日志都存在
      const routeEntries = records.filter(r => 'executionPath' in r)
      const genericEntries = records.filter(r => 'event' in r && (r as AuditEvent).event === 'generic_event')

      assert.strictEqual(routeEntries.length, count, `应有 ${count} 条路由决策日志`)
      assert.strictEqual(genericEntries.length, count, `应有 ${count} 条通用事件日志`)
    })

    it('高频并发 log() + logRoutingDecision() 不丢失日志', async () => {
      const iterations = 50

      // 交替快速写入两种队列
      for (let i = 0; i < iterations; i++) {
        if (i % 2 === 0) {
          logger.logRoutingDecision(createTestAuditEntry({
            command: `mixed-route-${i}`,
          }))
        } else {
          logger.log(createTestAuditEvent({
            event: 'mixed_event',
            command: `mixed-generic-${i}`,
          }))
        }
      }

      await logger.close()

      const records = readJsonlFile(logPath)
      assert.strictEqual(records.length, iterations, `应写入 ${iterations} 条日志，实际 ${records.length} 条`)
    })
  })
})