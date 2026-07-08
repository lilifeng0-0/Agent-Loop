/**
 * 4 种 Hook 执行器单元测试
 *
 * 测试内容：
 * - CommandHookExecutor：shell 命令执行、输出解析
 * - PromptHookExecutor：LLM 评估（降级测试）
 * - HttpHookExecutor：HTTP POST（降级测试）
 * - AgentHookExecutor：子 Agent 验证（降级测试）
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { CommandHookExecutor } from '../../src/hooks/executors/command-hook.js'
import { PromptHookExecutor } from '../../src/hooks/executors/prompt-hook.js'
import { HttpHookExecutor } from '../../src/hooks/executors/http-hook.js'
import { AgentHookExecutor } from '../../src/hooks/executors/agent-hook.js'
import type { HookConfig, HookExecutionContext } from '../../src/hooks/types.js'

/** 创建测试上下文 */
function createContext(overrides: Partial<HookExecutionContext> = {}): HookExecutionContext {
  return {
    event: 'PreToolUse',
    toolName: 'bash',
    sessionId: 'test-session',
    workingDirectory: process.cwd(),
    ...overrides,
  }
}

// ─── CommandHookExecutor 测试 ──────────────────────────────

describe('CommandHookExecutor — Command 类型 Hook 执行器', () => {
  const executor = new CommandHookExecutor()

  describe('基本执行', () => {
    it('应执行 shell 命令并解析 allow 决策', async () => {
      const hook: HookConfig = {
        event: 'PreToolUse',
        type: 'command',
        command: { script: 'echo allow', timeout: 5000 },
      }

      const result = await executor.execute(hook, createContext())
      assert.equal(result.decision, 'allow')
      assert.equal(result.timedOut, false)
    })

    it('应解析 deny 决策', async () => {
      const hook: HookConfig = {
        event: 'PreToolUse',
        type: 'command',
        command: { script: 'echo deny', timeout: 5000 },
      }

      const result = await executor.execute(hook, createContext())
      assert.equal(result.decision, 'deny')
    })

    it('应解析 modify 决策', async () => {
      const hook: HookConfig = {
        event: 'PreToolUse',
        type: 'command',
        command: { script: 'echo modify', timeout: 5000 },
      }

      const result = await executor.execute(hook, createContext())
      assert.equal(result.decision, 'modify')
    })

    it('应解析 none 决策', async () => {
      const hook: HookConfig = {
        event: 'PreToolUse',
        type: 'command',
        command: { script: 'echo unknown_output', timeout: 5000 },
      }

      const result = await executor.execute(hook, createContext())
      assert.equal(result.decision, 'none')
    })

    it('应解析 yes/true 为 allow', async () => {
      const hook: HookConfig = {
        event: 'PreToolUse',
        type: 'command',
        command: { script: 'echo yes', timeout: 5000 },
      }

      const result = await executor.execute(hook, createContext())
      assert.equal(result.decision, 'allow')
    })

    it('应解析 no/false 为 deny', async () => {
      const hook: HookConfig = {
        event: 'PreToolUse',
        type: 'command',
        command: { script: 'echo false', timeout: 5000 },
      }

      const result = await executor.execute(hook, createContext())
      assert.equal(result.decision, 'deny')
    })
  })

  describe('deny 时提取拒绝原因', () => {
    it('deny 时第二行应为拒绝原因', async () => {
      const hook: HookConfig = {
        event: 'PreToolUse',
        type: 'command',
        command: { script: 'echo deny && echo 安全风险', timeout: 5000 },
      }

      const result = await executor.execute(hook, createContext())
      assert.equal(result.decision, 'deny')
      // error 字段应包含拒绝原因
      assert.ok(result.error !== undefined)
    })
  })

  describe('modify 时提取修改内容', () => {
    it('modify 时第二行应为修改内容', async () => {
      const hook: HookConfig = {
        event: 'PreToolUse',
        type: 'command',
        command: { script: 'echo modify && echo 修改后的内容', timeout: 5000 },
      }

      const result = await executor.execute(hook, createContext())
      assert.equal(result.decision, 'modify')
      assert.ok(result.modifiedContent !== undefined)
    })
  })

  describe('缺少 script 配置', () => {
    it('缺少 script 时应返回 none', async () => {
      const hook: HookConfig = {
        event: 'PreToolUse',
        type: 'command',
      }

      const result = await executor.execute(hook, createContext())
      assert.equal(result.decision, 'none')
      assert.ok(result.error)
    })
  })

  describe('执行耗时', () => {
    it('应记录执行耗时', async () => {
      const hook: HookConfig = {
        event: 'PreToolUse',
        type: 'command',
        command: { script: 'echo allow', timeout: 5000 },
      }

      const result = await executor.execute(hook, createContext())
      assert.ok(result.duration >= 0)
    })
  })
})

// ─── PromptHookExecutor 测试 ──────────────────────────────

describe('PromptHookExecutor — Prompt 类型 Hook 执行器', () => {
  const executor = new PromptHookExecutor()

  describe('缺少 prompt 配置', () => {
    it('缺少 prompt 时应返回 none', async () => {
      const hook: HookConfig = {
        event: 'PreToolUse',
        type: 'prompt',
      }

      const result = await executor.execute(hook, createContext())
      assert.equal(result.decision, 'none')
      assert.ok(result.error)
    })
  })

  describe('缺少 LLM 客户端', () => {
    it('无 LLM 客户端时应返回 none', async () => {
      const hook: HookConfig = {
        event: 'PreToolUse',
        type: 'prompt',
        prompt: { prompt: '评估这个操作是否安全' },
      }

      const result = await executor.execute(hook, createContext())
      assert.equal(result.decision, 'none')
      assert.ok(result.error?.includes('LLM'))
    })
  })
})

// ─── HttpHookExecutor 测试 ──────────────────────────────

describe('HttpHookExecutor — HTTP 类型 Hook 执行器', () => {
  const executor = new HttpHookExecutor()

  describe('缺少 url 配置', () => {
    it('缺少 url 时应返回 none', async () => {
      const hook: HookConfig = {
        event: 'PreToolUse',
        type: 'http',
      }

      const result = await executor.execute(hook, createContext())
      assert.equal(result.decision, 'none')
      assert.ok(result.error)
    })
  })

  describe('目标不可达', () => {
    it('不可达的 URL 应返回 none', async () => {
      const hook: HookConfig = {
        event: 'PreToolUse',
        type: 'http',
        http: { url: 'http://localhost:1/nonexistent', timeout: 1000 },
      }

      const result = await executor.execute(hook, createContext())
      assert.equal(result.decision, 'none')
      assert.ok(result.error)
    })
  })
})

// ─── AgentHookExecutor 测试 ──────────────────────────────

describe('AgentHookExecutor — Agent 类型 Hook 执行器', () => {
  const executor = new AgentHookExecutor()

  describe('缺少 instruction 配置', () => {
    it('缺少 instruction 时应返回 none', async () => {
      const hook: HookConfig = {
        event: 'PreToolUse',
        type: 'agent',
      }

      const result = await executor.execute(hook, createContext())
      assert.equal(result.decision, 'none')
      assert.ok(result.error)
    })
  })

  describe('缺少 LLM 客户端', () => {
    it('无 LLM 客户端时应返回 none', async () => {
      const hook: HookConfig = {
        event: 'PreToolUse',
        type: 'agent',
        agent: { instruction: '验证这个操作' },
      }

      const result = await executor.execute(hook, createContext())
      assert.equal(result.decision, 'none')
      assert.ok(result.error?.includes('LLM'))
    })
  })
})