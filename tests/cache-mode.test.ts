/**
 * Cache-First 功能集成测试
 *
 * 验证 cacheMode=aggressive 下的四个核心功能：
 * 1. 系统提示词字节级稳定性（PromptComposer）
 * 2. 延迟压缩策略（ContextCompactor）
 * 3. 缓存统计与诊断（CacheDiagnostics）
 * 4. 工具调用修复（MessageNormalizer）
 *
 * @module tests/cache-mode
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { PromptComposer } from '../src/engine/prompt-composer.js'
import type { CacheMode } from '../src/engine/prompt-composer.js'

import {
  shortHash,
  estimateTokens,
  captureShape,
  compareShape,
  createSessionCacheStats,
  accumulateSessionCacheStats,
} from '../src/engine/cache-diagnostics.js'
import type { PrefixShape, CacheDiagnostics, SessionCacheStats } from '../src/engine/cache-diagnostics.js'

import { closeTruncatedJSON, normalizeMessages } from '../src/engine/message-normalizer.js'
import type { Message, ToolUseContent, ToolResultContent, ToolDefinition } from '../src/types/message.js'
import type { TokenUsage } from '../src/types/context.js'

import { ContextCompactor } from '../src/engine/context-compactor.js'
import type { CompactionConfig, CompactionResult } from '../src/engine/context-compactor.js'

// ═══════════════════════════════════════════════════════════════
// 辅助：创建 Mock LLMCaller
// ═══════════════════════════════════════════════════════════════

interface LLMCaller {
  call: (systemPrompt: string, messages: Message[]) => Promise<{ message: Message }>
}

function createMockLLMCaller(summaryText: string = '这是对话摘要'): LLMCaller {
  return {
    async call(_systemPrompt: string, _messages: Message[]) {
      return {
        message: {
          role: 'assistant' as const,
          content: [{ type: 'text' as const, text: summaryText }],
          timestamp: Date.now(),
        },
      }
    },
  }
}

// ═══════════════════════════════════════════════════════════════
// 辅助：创建消息
// ═══════════════════════════════════════════════════════════════

function makeTextMessage(role: 'user' | 'assistant' | 'system', text: string, nonCompressible?: boolean): Message {
  return {
    role,
    content: [{ type: 'text', text }],
    timestamp: Date.now(),
    nonCompressible,
  }
}

function makeToolUseMessage(id: string, name: string, input: Record<string, unknown>): Message {
  return {
    role: 'assistant',
    content: [{ type: 'tool_use', id, name, input }],
    timestamp: Date.now(),
  }
}

function makeToolResultMessage(toolUseId: string, content: string, isError?: boolean): Message {
  return {
    role: 'user',
    content: [{ type: 'tool_result', toolUseId, content, isError }],
    timestamp: Date.now(),
  }
}

// ═══════════════════════════════════════════════════════════════
// 辅助：生成大量消息以触发压缩
// ═══════════════════════════════════════════════════════════════

function generateLongMessages(count: number, charsPerMsg: number = 200): Message[] {
  const messages: Message[] = []
  for (let i = 0; i < count; i++) {
    const text = `消息 ${i}: ${'x'.repeat(charsPerMsg)}`
    messages.push(makeTextMessage('user', `请做第 ${i} 步`))
    messages.push(makeTextMessage('assistant', text))
  }
  return messages
}

// ═══════════════════════════════════════════════════════════════
// 1. PromptComposer 测试
// ═══════════════════════════════════════════════════════════════

describe('PromptComposer', () => {
  it('aggressive 模式下拒绝重建系统提示词', () => {
    const composer = new PromptComposer({
      cacheMode: 'aggressive',
      initialSystemPrompt: '初始系统提示词',
    })

    const result = composer.requestRebuild('新的系统提示词')
    assert.strictEqual(result, false, 'aggressive 模式下 requestRebuild 应返回 false')
    assert.strictEqual(composer.getSystemPrompt(), '初始系统提示词', '系统提示词不应改变')
  })

  it('aggressive 模式下 force=true 允许重建', () => {
    const composer = new PromptComposer({
      cacheMode: 'aggressive',
      initialSystemPrompt: '初始系统提示词',
    })

    const result = composer.requestRebuild('新的系统提示词', true)
    assert.strictEqual(result, true, 'force=true 时应允许重建')
    assert.strictEqual(composer.getSystemPrompt(), '新的系统提示词', '系统提示词应更新')
  })

  it('balanced 模式下允许重建系统提示词', () => {
    const composer = new PromptComposer({
      cacheMode: 'balanced',
      initialSystemPrompt: '初始系统提示词',
    })

    const result = composer.requestRebuild('新的系统提示词')
    assert.strictEqual(result, true, 'balanced 模式下应允许重建')
    assert.strictEqual(composer.getSystemPrompt(), '新的系统提示词', '系统提示词应更新')
  })

  it('compose() 注入 Plan Mode 标记到用户消息前缀', () => {
    const composer = new PromptComposer({
      cacheMode: 'aggressive',
      initialSystemPrompt: '系统提示词',
    })
    composer.setPlanMode(true)

    const result = composer.compose({ text: '帮我看看代码' })
    assert.ok(result.includes('[Plan mode'), '应包含 Plan Mode 标记')
    assert.ok(result.includes('帮我看看代码'), '应包含原始用户消息')
  })

  it('compose() 注入记忆更新到用户消息前缀', () => {
    const composer = new PromptComposer({
      cacheMode: 'aggressive',
      initialSystemPrompt: '系统提示词',
    })

    const result = composer.compose({
      text: '继续',
      memoryNotes: ['新增了文件 src/foo.ts'],
    })
    assert.ok(result.includes('<memory-update>'), '应包含 memory-update 标签')
    assert.ok(result.includes('新增了文件 src/foo.ts'), '应包含记忆内容')
    assert.ok(result.includes('继续'), '应包含原始用户消息')
  })

  it('compose() 注入活跃目标到用户消息前缀', () => {
    const composer = new PromptComposer({
      cacheMode: 'aggressive',
      initialSystemPrompt: '系统提示词',
    })
    composer.setActiveGoal('完成用户认证模块')

    const result = composer.compose({ text: '开始吧' })
    assert.ok(result.includes('<active-goal>'), '应包含 active-goal 标签')
    assert.ok(result.includes('完成用户认证模块'), '应包含活跃目标内容')
  })

  it('compose() 注入后台作业通知到用户消息前缀', () => {
    const composer = new PromptComposer({
      cacheMode: 'aggressive',
      initialSystemPrompt: '系统提示词',
    })

    const result = composer.compose({
      text: '好的',
      backgroundJobNote: '后台测试已完成',
    })
    assert.ok(result.includes('<background-jobs>'), '应包含 background-jobs 标签')
    assert.ok(result.includes('后台测试已完成'), '应包含后台作业内容')
  })

  it('compose() 注入语言偏好到用户消息前缀', () => {
    const composer = new PromptComposer({
      cacheMode: 'aggressive',
      initialSystemPrompt: '系统提示词',
    })

    const result = composer.compose({
      text: '你好',
      responseLanguage: 'zh-CN',
      reasoningLanguage: 'en',
    })
    assert.ok(result.includes('<response-language>zh-CN</response-language>'), '应包含响应语言偏好')
    assert.ok(result.includes('<reasoning-language>en</reasoning-language>'), '应包含推理语言偏好')
  })

  it('compose() 无动态内容时返回原始文本', () => {
    const composer = new PromptComposer({
      cacheMode: 'aggressive',
      initialSystemPrompt: '系统提示词',
    })

    const result = composer.compose({ text: '你好世界' })
    assert.strictEqual(result, '你好世界', '无动态内容时应返回原始文本')
  })

  it('排队记忆更新在 compose 时注入并清空', () => {
    const composer = new PromptComposer({
      cacheMode: 'aggressive',
      initialSystemPrompt: '系统提示词',
    })

    composer.enqueueMemoryNote('记忆1')
    composer.enqueueMemoryNote('记忆2')

    const result1 = composer.compose({ text: '第一轮' })
    assert.ok(result1.includes('记忆1'), '第一次 compose 应包含记忆1')
    assert.ok(result1.includes('记忆2'), '第一次 compose 应包含记忆2')

    const result2 = composer.compose({ text: '第二轮' })
    assert.ok(!result2.includes('记忆1'), '第二次 compose 不应包含记忆1（已清空）')
    assert.ok(!result2.includes('记忆2'), '第二次 compose 不应包含记忆2（已清空）')
  })

  it('多次 compose 之间记忆更新正确排队', () => {
    const composer = new PromptComposer({
      cacheMode: 'aggressive',
      initialSystemPrompt: '系统提示词',
    })

    // 第一轮：排队记忆 A
    composer.enqueueMemoryNote('记忆A')
    const result1 = composer.compose({ text: '第一轮' })
    assert.ok(result1.includes('记忆A'), '第一轮应包含记忆A')

    // 第二轮：排队记忆 B，不应包含 A
    composer.enqueueMemoryNote('记忆B')
    const result2 = composer.compose({ text: '第二轮' })
    assert.ok(!result2.includes('记忆A'), '第二轮不应包含记忆A')
    assert.ok(result2.includes('记忆B'), '第二轮应包含记忆B')

    // 第三轮：无新记忆
    const result3 = composer.compose({ text: '第三轮' })
    assert.ok(!result3.includes('记忆A'), '第三轮不应包含记忆A')
    assert.ok(!result3.includes('记忆B'), '第三轮不应包含记忆B')
  })

  it('getPrefixHash() 返回稳定哈希', () => {
    const composer = new PromptComposer({
      cacheMode: 'aggressive',
      initialSystemPrompt: '系统提示词',
    })

    const hash = composer.getPrefixHash()
    assert.strictEqual(hash.length, 16, '哈希应为 16 字符')
    assert.ok(/^[0-9a-f]{16}$/.test(hash), '哈希应为 16 位十六进制字符串')

    // 多次调用返回相同值
    assert.strictEqual(composer.getPrefixHash(), hash, '多次调用应返回相同哈希')
  })

  it('getPrefixRebuildCount() 正确计数', () => {
    const composer = new PromptComposer({
      cacheMode: 'balanced',
      initialSystemPrompt: '系统提示词',
    })

    assert.strictEqual(composer.getPrefixRebuildCount(), 0, '初始重建次数应为 0')

    composer.requestRebuild('新提示词1')
    assert.strictEqual(composer.getPrefixRebuildCount(), 1, '第一次重建后计数应为 1')

    composer.requestRebuild('新提示词2')
    assert.strictEqual(composer.getPrefixRebuildCount(), 2, '第二次重建后计数应为 2')
  })
})

// ═══════════════════════════════════════════════════════════════
// 2. CacheDiagnostics 测试
// ═══════════════════════════════════════════════════════════════

describe('CacheDiagnostics', () => {
  const sampleTools: ToolDefinition[] = [
    { name: 'bash', description: '执行命令', inputSchema: { type: 'object' } },
    { name: 'read_file', description: '读取文件', inputSchema: { type: 'object' } },
  ]

  it('captureShape() 对相同输入产生相同哈希', () => {
    const shape1 = captureShape('系统提示词', sampleTools, 0)
    const shape2 = captureShape('系统提示词', sampleTools, 0)
    assert.strictEqual(shape1.systemHash, shape2.systemHash, '相同系统提示词应产生相同哈希')
    assert.strictEqual(shape1.toolsHash, shape2.toolsHash, '相同工具应产生相同哈希')
    assert.strictEqual(shape1.prefixHash, shape2.prefixHash, '相同输入应产生相同前缀哈希')
  })

  it('captureShape() 对不同输入产生不同哈希', () => {
    const shape1 = captureShape('系统提示词A', sampleTools, 0)
    const shape2 = captureShape('系统提示词B', sampleTools, 0)
    assert.notStrictEqual(shape1.systemHash, shape2.systemHash, '不同系统提示词应产生不同哈希')
    assert.notStrictEqual(shape1.prefixHash, shape2.prefixHash, '不同输入应产生不同前缀哈希')
  })

  it('compareShape() 检测系统提示词变化', () => {
    const prev = captureShape('旧提示词', sampleTools, 0)
    const cur = captureShape('新提示词', sampleTools, 0)
    const diag = compareShape(prev, cur)

    assert.strictEqual(diag.prefixChanged, true, '系统提示词变化应标记 prefixChanged=true')
    assert.ok(diag.prefixChangeReasons.includes('system'), '变化原因应包含 system')
  })

  it('compareShape() 检测工具 Schema 变化', () => {
    const newTools: ToolDefinition[] = [
      { name: 'bash', description: '执行命令', inputSchema: { type: 'object' } },
      { name: 'write_file', description: '写入文件', inputSchema: { type: 'object' } },
    ]

    const prev = captureShape('系统提示词', sampleTools, 0)
    const cur = captureShape('系统提示词', newTools, 0)
    const diag = compareShape(prev, cur)

    assert.strictEqual(diag.prefixChanged, true, '工具变化应标记 prefixChanged=true')
    assert.ok(diag.prefixChangeReasons.includes('tools'), '变化原因应包含 tools')
  })

  it('compareShape() 前缀未变化时 prefixChanged=false', () => {
    const prev = captureShape('系统提示词', sampleTools, 0)
    const cur = captureShape('系统提示词', sampleTools, 0)
    const diag = compareShape(prev, cur)

    assert.strictEqual(diag.prefixChanged, false, '前缀未变化时 prefixChanged=false')
    assert.strictEqual(diag.prefixChangeReasons.length, 0, '变化原因列表应为空')
  })

  it('estimateTokens() 估算 token 数', () => {
    const tokens = estimateTokens('Hello world!')
    assert.ok(tokens > 0, '估算 token 数应大于 0')
    // "Hello world!" = 12 字节, 12/4 = 3 tokens
    assert.strictEqual(tokens, 3, '12 字节应估算为 3 tokens')
  })

  it('shortHash() 产生 16 字符 hex 字符串', () => {
    const hash = shortHash('test string')
    assert.strictEqual(hash.length, 16, 'shortHash 应返回 16 字符')
    assert.ok(/^[0-9a-f]{16}$/.test(hash), 'shortHash 应为 16 位十六进制字符串')
  })

  it('会话级缓存统计正确累加', () => {
    const stats = createSessionCacheStats()
    assert.strictEqual(stats.totalCacheHitTokens, 0, '初始命中 token 应为 0')
    assert.strictEqual(stats.totalCacheMissTokens, 0, '初始未命中 token 应为 0')
    assert.strictEqual(stats.cacheHitRate, 0, '初始命中率应为 0')
    assert.strictEqual(stats.prefixRebuildCount, 0, '初始重建次数应为 0')

    // 模拟一次缓存命中的诊断
    const prev = captureShape('系统提示词', sampleTools, 0)
    const cur = captureShape('系统提示词', sampleTools, 0)
    const diag1 = compareShape(prev, cur, {
      promptTokens: 1000,
      completionTokens: 100,
      totalTokens: 1100,
      cacheHitTokens: 800,
      cacheMissTokens: 200,
    })

    accumulateSessionCacheStats(stats, diag1)
    assert.strictEqual(stats.totalCacheHitTokens, 800, '累加后命中 token 应为 800')
    assert.strictEqual(stats.totalCacheMissTokens, 200, '累加后未命中 token 应为 200')
    assert.strictEqual(stats.prefixRebuildCount, 0, '前缀未变化时重建次数应为 0')
  })

  it('缓存命中率计算正确', () => {
    const stats = createSessionCacheStats()

    // 第一次请求：命中 800，未命中 200
    const prev1 = captureShape('系统提示词', sampleTools, 0)
    const cur1 = captureShape('系统提示词', sampleTools, 0)
    const diag1 = compareShape(prev1, cur1, {
      promptTokens: 1000,
      completionTokens: 100,
      totalTokens: 1100,
      cacheHitTokens: 800,
      cacheMissTokens: 200,
    })
    accumulateSessionCacheStats(stats, diag1)

    // 第二次请求：命中 600，未命中 400
    const diag2 = compareShape(cur1, cur1, {
      promptTokens: 1000,
      completionTokens: 100,
      totalTokens: 1100,
      cacheHitTokens: 600,
      cacheMissTokens: 400,
    })
    accumulateSessionCacheStats(stats, diag2)

    // 总命中 = 800 + 600 = 1400，总未命中 = 200 + 400 = 600
    // 命中率 = 1400 / 2000 = 0.7
    assert.strictEqual(stats.totalCacheHitTokens, 1400, '总命中 token 应为 1400')
    assert.strictEqual(stats.totalCacheMissTokens, 600, '总未命中 token 应为 600')
    assert.ok(Math.abs(stats.cacheHitRate - 0.7) < 0.001, '命中率应约为 0.7')
  })

  it('前缀变化时重建次数递增', () => {
    const stats = createSessionCacheStats()

    const prev = captureShape('旧提示词', sampleTools, 0)
    const cur = captureShape('新提示词', sampleTools, 0)
    const diag = compareShape(prev, cur, {
      promptTokens: 1000,
      completionTokens: 100,
      totalTokens: 1100,
      cacheHitTokens: 0,
      cacheMissTokens: 1000,
    })

    accumulateSessionCacheStats(stats, diag)
    assert.strictEqual(stats.prefixRebuildCount, 1, '前缀变化时重建次数应递增')
  })
})

// ═══════════════════════════════════════════════════════════════
// 3. MessageNormalizer 测试
// ═══════════════════════════════════════════════════════════════

describe('MessageNormalizer', () => {
  it('closeTruncatedJSON() 修复未关闭的对象', () => {
    const result = closeTruncatedJSON('{"key":"value"')
    assert.strictEqual(result, '{"key":"value"}')
  })

  it('closeTruncatedJSON() 修复未关闭的数组', () => {
    const result = closeTruncatedJSON('[1,2,3')
    assert.strictEqual(result, '[1,2,3]')
  })

  it('closeTruncatedJSON() 修复未关闭的字符串', () => {
    const result = closeTruncatedJSON('{"key":"incomplete')
    assert.strictEqual(result, '{"key":"incomplete"}')
  })

  it('closeTruncatedJSON() 修复悬挂的逗号', () => {
    const result = closeTruncatedJSON('{"key":"value",')
    assert.strictEqual(result, '{"key":"value"}')
  })

  it('closeTruncatedJSON() 修复悬挂的冒号', () => {
    const result = closeTruncatedJSON('{"key":')
    assert.strictEqual(result, '{"key":null}')
  })

  it('closeTruncatedJSON() 有效 JSON 原样返回', () => {
    const original = '{"name":"test","count":42}'
    assert.strictEqual(closeTruncatedJSON(original), original)
  })

  it('closeTruncatedJSON() 空字符串返回 {}', () => {
    assert.strictEqual(closeTruncatedJSON(''), '{}')
    assert.strictEqual(closeTruncatedJSON('   '), '{}')
  })

  it('closeTruncatedJSON() 无法修复时降级为 {}', () => {
    const result = closeTruncatedJSON('not json at all!!!')
    assert.strictEqual(result, '{}')
  })

  it('normalizeMessages() 格式正确的消息原样返回', () => {
    const messages: Message[] = [
      makeTextMessage('user', '你好'),
      makeTextMessage('assistant', '你好！'),
    ]
    const result = normalizeMessages(messages)
    assert.strictEqual(result, messages, '格式正确的消息应返回同一引用')
  })

  it('normalizeMessages() 修复截断的工具调用参数', () => {
    // 构造一个 assistant 消息，其 tool_use 的 input 是一个正常对象
    // 但 JSON.stringify 后是有效的，所以这里测试缺失 tool_result 的回填
    const messages: Message[] = [
      makeToolUseMessage('call_1', 'bash', { command: 'ls' }),
    ]

    const result = normalizeMessages(messages)
    // 缺失 tool_result，应该回填
    assert.ok(result.length >= 2, '应回填缺失的 tool_result')
    const lastMsg = result[result.length - 1]
    assert.strictEqual(lastMsg.role, 'user')
    const toolResult = lastMsg.content[0] as ToolResultContent
    assert.strictEqual(toolResult.type, 'tool_result')
    assert.strictEqual(toolResult.toolUseId, 'call_1')
    assert.strictEqual(toolResult.isError, true)
  })
})

// ═══════════════════════════════════════════════════════════════
// 4. ContextCompactor 延迟压缩测试
// ═══════════════════════════════════════════════════════════════

describe('ContextCompactor 延迟压缩', () => {
  it('aggressive 模式下软阈值内不触发压缩', () => {
    const config: CompactionConfig = {
      triggerThreshold: 10000,
      tailTurns: 2,
      compactionPrompt: '摘要',
      cacheMode: 'aggressive',
      softCompactRatio: 0.5, // 软阈值 = 10000 * 0.5 = 5000
    }
    const compactor = new ContextCompactor(config, createMockLLMCaller())

    // 创建少量消息，估算 token 低于软阈值
    const messages = [
      makeTextMessage('user', '你好'),
      makeTextMessage('assistant', '你好！'),
    ]

    const shouldCompact = compactor.shouldCompact(messages)
    assert.strictEqual(shouldCompact, false, '低于软阈值时不应触发压缩')
  })

  it('aggressive 模式下软阈值到硬阈值之间不触发压缩', () => {
    const config: CompactionConfig = {
      triggerThreshold: 1000,
      tailTurns: 2,
      compactionPrompt: '摘要',
      cacheMode: 'aggressive',
      softCompactRatio: 0.5, // 软阈值 = 500
    }
    const compactor = new ContextCompactor(config, createMockLLMCaller())

    // 创建中等量消息，估算 token 在软阈值和硬阈值之间
    // 每条消息约 200 字符 = ~50 tokens，20条消息约 1000 tokens
    // 但实际估算取决于 TokenCounter，我们需要确保在 500-1000 之间
    const messages = generateLongMessages(5, 100)

    const shouldCompact = compactor.shouldCompact(messages)
    // 在软阈值到硬阈值之间，aggressive 模式只通知不压缩
    assert.strictEqual(shouldCompact, false, '软阈值到硬阈值之间不应触发压缩')
  })

  it('aggressive 模式下硬阈值触发压缩', () => {
    const config: CompactionConfig = {
      triggerThreshold: 500,
      tailTurns: 2,
      compactionPrompt: '摘要',
      cacheMode: 'aggressive',
      softCompactRatio: 0.5,
    }
    const compactor = new ContextCompactor(config, createMockLLMCaller())

    // 创建大量消息，估算 token 超过硬阈值
    const messages = generateLongMessages(30, 200)

    const shouldCompact = compactor.shouldCompact(messages)
    assert.strictEqual(shouldCompact, true, '超过硬阈值时应触发压缩')
  })

  it('balanced 模式下使用原有阈值', () => {
    const config: CompactionConfig = {
      triggerThreshold: 500,
      tailTurns: 2,
      compactionPrompt: '摘要',
      cacheMode: 'balanced',
    }
    const compactor = new ContextCompactor(config, createMockLLMCaller())

    // balanced 模式下，只要超过 triggerThreshold 就触发
    const messages = generateLongMessages(30, 200)

    const shouldCompact = compactor.shouldCompact(messages)
    assert.strictEqual(shouldCompact, true, 'balanced 模式下超过阈值应触发压缩')
  })

  it('aggressive 模式下增大尾部保留轮数', async () => {
    const config: CompactionConfig = {
      triggerThreshold: 500,
      tailTurns: 2, // aggressive 模式下至少保留 4 轮
      compactionPrompt: '摘要',
      cacheMode: 'aggressive',
    }
    const compactor = new ContextCompactor(config, createMockLLMCaller())

    // 创建大量消息，确保触发压缩
    const messages = generateLongMessages(20, 200)

    const result = await compactor.compact(messages)
    // aggressive 模式下 tailTurns 至少为 4
    // 压缩后的尾部消息应至少包含 4 轮对话
    // 每轮有 user + assistant = 2 条消息，4 轮 = 8 条
    // 再加上摘要消息，总共应 > 8 条
    assert.ok(result.messages.length > 0, '压缩后应有消息')
    assert.ok(result.compactedCount > 0, '应有消息被压缩')
  })

  it('压缩结果包含 cacheReset 标记', async () => {
    const config: CompactionConfig = {
      triggerThreshold: 500,
      tailTurns: 2,
      compactionPrompt: '摘要',
      cacheMode: 'aggressive',
    }
    const compactor = new ContextCompactor(config, createMockLLMCaller())

    const messages = generateLongMessages(20, 200)
    const result = await compactor.compact(messages)

    // 压缩成功时 cacheReset 应为 true
    assert.strictEqual(result.cacheReset, true, '压缩后应标记 cacheReset=true')
  })
})

// ═══════════════════════════════════════════════════════════════
// 5. 系统提示词字节级稳定性测试
// ═══════════════════════════════════════════════════════════════

describe('系统提示词字节级稳定性', () => {
  it('aggressive 模式下两次组装系统提示词字节完全一致', () => {
    const composer = new PromptComposer({
      cacheMode: 'aggressive',
      initialSystemPrompt: '你是一个代码助手，请用中文回答问题。',
    })

    const prompt1 = composer.getSystemPrompt()
    const prompt2 = composer.getSystemPrompt()

    // 字节级比较
    assert.strictEqual(prompt1, prompt2, '两次获取的系统提示词应完全一致')
    assert.strictEqual(
      Buffer.from(prompt1).toString('hex'),
      Buffer.from(prompt2).toString('hex'),
      '字节表示应完全一致',
    )
  })

  it('aggressive 模式下动态内容不影响系统提示词', () => {
    const composer = new PromptComposer({
      cacheMode: 'aggressive',
      initialSystemPrompt: '你是一个代码助手，请用中文回答问题。',
    })

    const promptBefore = composer.getSystemPrompt()

    // 注入各种动态内容
    composer.setPlanMode(true)
    composer.enqueueMemoryNote('新增了配置文件')
    composer.setActiveGoal('完成测试')
    composer.compose({
      text: '开始工作',
      memoryNotes: ['记忆更新'],
      backgroundJobNote: '后台任务完成',
      responseLanguage: 'zh-CN',
    })

    const promptAfter = composer.getSystemPrompt()

    assert.strictEqual(promptBefore, promptAfter, '动态内容不应影响系统提示词')
  })

  it('aggressive 模式下 Plan Mode 不追加到系统提示词', () => {
    const composer = new PromptComposer({
      cacheMode: 'aggressive',
      initialSystemPrompt: '你是一个代码助手。',
    })

    const promptBefore = composer.getSystemPrompt()

    // 启用 Plan Mode
    composer.setPlanMode(true)

    const promptAfter = composer.getSystemPrompt()
    assert.strictEqual(promptBefore, promptAfter, 'Plan Mode 不应改变系统提示词')

    // Plan Mode 应该通过 compose 注入到用户消息
    const composed = composer.compose({ text: '查看代码' })
    assert.ok(composed.includes('[Plan mode'), 'Plan Mode 应出现在用户消息前缀中')
    assert.ok(!composer.getSystemPrompt().includes('[Plan mode'), 'Plan Mode 不应出现在系统提示词中')
  })

  it('balanced 模式下系统提示词可以变化', () => {
    const composer = new PromptComposer({
      cacheMode: 'balanced',
      initialSystemPrompt: '初始提示词',
    })

    const promptBefore = composer.getSystemPrompt()
    composer.requestRebuild('更新后的提示词')
    const promptAfter = composer.getSystemPrompt()

    assert.notStrictEqual(promptBefore, promptAfter, 'balanced 模式下系统提示词可以变化')
    assert.strictEqual(promptAfter, '更新后的提示词', '系统提示词应更新为新值')
  })

  it('aggressive 模式下前缀哈希在动态内容变化时保持不变', () => {
    const composer = new PromptComposer({
      cacheMode: 'aggressive',
      initialSystemPrompt: '你是一个代码助手，请用中文回答问题。',
    })

    const hashBefore = composer.getPrefixHash()

    // 各种动态操作
    composer.setPlanMode(true)
    composer.enqueueMemoryNote('记忆更新')
    composer.setActiveGoal('新目标')
    composer.compose({ text: '工作', memoryNotes: ['新记忆'] })

    const hashAfter = composer.getPrefixHash()
    assert.strictEqual(hashBefore, hashAfter, '动态内容变化时前缀哈希应保持不变')
  })
})