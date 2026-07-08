/**
 * ExecutionLogger → ExecutionLogStore 数据通道测试
 *
 * 验证 AgentLoop 执行 Skill 后，ExecutionLogStore 中有对应的条目，
 * 事件格式映射正确，sessionId 正确传递，向后兼容。
 *
 * 使用内存中的 ExecutionLogStore（不需要 JSONL 文件）。
 * 直接测试 mapToLogStoreEntry 映射函数 + ExecutionLogStore 集成，
 * 模拟 AgentLoop.executeSkill() 中的写入行为。
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as os from 'node:os'
import * as path from 'node:path'
import { ExecutionLogStore } from '../../src/evolution/execution-log-store.js'
import { mapToLogStoreEntry } from '../../src/engine/execution-log-mapper.js'
import type { ExecutionEvent } from '../../src/types/context.js'

// ─── 辅助函数 ───────────────────────────────────────────────

/** 创建内存中的 ExecutionLogStore（写入临时目录，测试后自动忽略） */
function createInMemoryLogStore(): ExecutionLogStore {
  return new ExecutionLogStore({
    filePath: path.join(os.tmpdir(), `skill-canvas-test-${Date.now()}.jsonl`),
    maxCacheSize: 1000,
  })
}

/**
 * 模拟 AgentLoop.executeSkill() 中的写入行为
 *
 * 复刻 AgentLoop.executeSkill() 中对 ExecutionLogStore 的两次写入：
 * 1. skill-execute-start → skill_start
 * 2. skill-execute-end → skill_complete
 */
async function simulateSkillExecution(
  logStore: ExecutionLogStore,
  sessionId: string,
  skillId: string,
  params: Record<string, unknown>,
  result: { success: boolean; duration: number; error?: unknown },
): Promise<void> {
  // 模拟 AgentLoop.executeSkill() 中的第一次写入（skill-execute-start）
  const startEvent: ExecutionEvent = {
    timestamp: Date.now(),
    skillId,
    eventType: 'skill-execute-start',
    input: { params },
  }
  await logStore.log(mapToLogStoreEntry(startEvent, sessionId))

  // 模拟 AgentLoop.executeSkill() 中的第二次写入（skill-execute-end）
  const endEvent: ExecutionEvent = {
    timestamp: Date.now(),
    skillId,
    eventType: 'skill-execute-end',
    output: { success: result.success, error: result.error },
    duration: result.duration,
  }
  await logStore.log(mapToLogStoreEntry(endEvent, sessionId))
}

// ─── 测试 ───────────────────────────────────────────────────

describe('ExecutionLogger → ExecutionLogStore 数据通道', () => {
  it('模拟 Skill 执行后，ExecutionLogStore 中有对应的条目', async () => {
    const logStore = createInMemoryLogStore()
    const sessionId = 'session-test-001'

    await simulateSkillExecution(logStore, sessionId, 'test-skill', { testParam: 'value' }, { success: true, duration: 10 })

    const entries = await logStore.query({})
    assert.ok(entries.length >= 2, `期望至少 2 条记录（start + end），实际 ${entries.length}`)

    // 验证 skill_start 和 skill_complete 都存在
    const startEntry = entries.find(e => e.event === 'skill_start')
    const completeEntry = entries.find(e => e.event === 'skill_complete')
    assert.ok(startEntry, '应有 skill_start 事件')
    assert.ok(completeEntry, '应有 skill_complete 事件')
  })

  it('事件格式映射正确：skill-execute-start → skill_start', async () => {
    const logStore = createInMemoryLogStore()
    const sessionId = 'session-format-test'

    await simulateSkillExecution(logStore, sessionId, 'format-test', {}, { success: true, duration: 10 })

    const entries = await logStore.query({})
    const startEntry = entries.find(e => e.event === 'skill_start')
    const completeEntry = entries.find(e => e.event === 'skill_complete')

    // 验证映射正确
    assert.ok(startEntry, 'skill-execute-start 应映射为 skill_start')
    assert.ok(completeEntry, 'skill-execute-end 应映射为 skill_complete')

    // 验证 skillId 正确
    assert.strictEqual(startEntry!.skillId, 'format-test')
    assert.strictEqual(completeEntry!.skillId, 'format-test')
  })

  it('sessionId 正确传递', async () => {
    const logStore = createInMemoryLogStore()
    const sessionId = 'session-verify-123'

    await simulateSkillExecution(logStore, sessionId, 'session-test', {}, { success: true, duration: 10 })

    const entries = await logStore.query({})
    assert.ok(entries.length >= 2, '应有至少 2 条记录')

    // 所有条目的 sessionId 应该与传入的一致
    for (const entry of entries) {
      assert.strictEqual(entry.sessionId, sessionId, `sessionId 应为 ${sessionId}，实际: ${entry.sessionId}`)
    }
  })

  it('无 executionLogStore 时不报错（向后兼容）', () => {
    // 模拟不传 executionLogStore 的情况
    // AgentLoop 中 if (this.executionLogStore) 保护了这一点
    // 这里验证 mapToLogStoreEntry 本身不会抛异常
    const event: ExecutionEvent = {
      timestamp: Date.now(),
      skillId: 'compat-test',
      eventType: 'skill-execute-start',
      input: { params: {} },
    }

    // 应正常执行，不抛异常
    const entry = mapToLogStoreEntry(event, 'session-compat')
    assert.ok(entry, '映射应正常完成')
    assert.strictEqual(entry.event, 'skill_start')
  })

  it('多次执行后，ExecutionLogStore 有多条记录', async () => {
    const logStore = createInMemoryLogStore()
    const sessionId = 'session-multi'

    // 执行 3 次
    await simulateSkillExecution(logStore, sessionId, 'multi-test-1', {}, { success: true, duration: 10 })
    await simulateSkillExecution(logStore, sessionId, 'multi-test-2', {}, { success: true, duration: 20 })
    await simulateSkillExecution(logStore, sessionId, 'multi-test-1', {}, { success: true, duration: 15 })

    const entries = await logStore.query({})
    // 每次 executeSkill 产生 2 条记录（start + complete），3 次共 6 条
    assert.strictEqual(entries.length, 6, `期望 6 条记录，实际 ${entries.length}`)

    // 验证 skill_start 事件数量
    const startEntries = entries.filter(e => e.event === 'skill_start')
    assert.strictEqual(startEntries.length, 3, '应有 3 条 skill_start 事件')

    // 验证 skill_complete 事件数量
    const completeEntries = entries.filter(e => e.event === 'skill_complete')
    assert.strictEqual(completeEntries.length, 3, '应有 3 条 skill_complete 事件')
  })

  it('失败的 Skill 执行也写入 ExecutionLogStore', async () => {
    const logStore = createInMemoryLogStore()
    const sessionId = 'session-fail'

    await simulateSkillExecution(
      logStore, sessionId, 'fail-skill', {},
      { success: false, duration: 5, error: { code: 'MOCK_ERROR', message: 'Mock failed' } },
    )

    const entries = await logStore.query({})
    assert.ok(entries.length >= 2, '即使失败也应有记录')

    // skill_complete 事件应存在（表示执行结束，不论成功或失败）
    const completeEntry = entries.find(e => e.event === 'skill_complete')
    assert.ok(completeEntry, '失败执行也应有 skill_complete 事件')
    assert.strictEqual(completeEntry!.success, false, 'success 应为 false')
  })

  it('ExecutionLogStore 条目包含正确的 durationMs', async () => {
    const logStore = createInMemoryLogStore()
    const sessionId = 'session-duration'

    await simulateSkillExecution(logStore, sessionId, 'duration-test', {}, { success: true, duration: 42 })

    const entries = await logStore.query({})
    const completeEntry = entries.find(e => e.event === 'skill_complete')
    assert.ok(completeEntry, '应有 skill_complete 事件')
    assert.strictEqual(completeEntry!.durationMs, 42, 'durationMs 应为 42')
  })

  it('mapToLogStoreEntry 所有事件类型映射正确', () => {
    const testCases: Array<{ eventType: string; expected: string }> = [
      { eventType: 'skill-execute-start', expected: 'skill_start' },
      { eventType: 'skill-execute-end', expected: 'skill_complete' },
      { eventType: 'skill-error', expected: 'skill_error' },
      { eventType: 'tool-call', expected: 'tool_call' },
      { eventType: 'tool-result', expected: 'tool_result' },
      { eventType: 'llm-call-start', expected: 'tool_call' },
      { eventType: 'llm-call-end', expected: 'tool_result' },
    ]

    for (const { eventType, expected } of testCases) {
      const event: ExecutionEvent = {
        timestamp: Date.now(),
        skillId: 'mapping-test',
        eventType,
      }
      const entry = mapToLogStoreEntry(event, 'session-mapping')
      assert.strictEqual(entry.event, expected, `eventType '${eventType}' 应映射为 '${expected}'，实际: '${entry.event}'`)
    }
  })

  it('未知 eventType 映射为 skill_start（安全降级）', () => {
    const event: ExecutionEvent = {
      timestamp: Date.now(),
      skillId: 'unknown-test',
      eventType: 'unknown-event-type',
    }
    const entry = mapToLogStoreEntry(event, 'session-unknown')
    assert.strictEqual(entry.event, 'skill_start', '未知 eventType 应降级为 skill_start')
  })

  it('ExecutionLogStore 可按 skillId 查询', async () => {
    const logStore = createInMemoryLogStore()
    const sessionId = 'session-query'

    await simulateSkillExecution(logStore, sessionId, 'skill-a', {}, { success: true, duration: 10 })
    await simulateSkillExecution(logStore, sessionId, 'skill-b', {}, { success: true, duration: 20 })
    await simulateSkillExecution(logStore, sessionId, 'skill-a', {}, { success: false, duration: 5 })

    // 按 skillId 查询
    const skillAEntries = await logStore.query({ skillId: 'skill-a' })
    assert.strictEqual(skillAEntries.length, 4, 'skill-a 应有 4 条记录（2次执行 × 2条/次）')

    const skillBEntries = await logStore.query({ skillId: 'skill-b' })
    assert.strictEqual(skillBEntries.length, 2, 'skill-b 应有 2 条记录')
  })
})
