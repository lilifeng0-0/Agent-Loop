/**
 * HookRegistry 单元测试
 *
 * 测试内容：
 * - Hook 注册和查询
 * - 按事件类型获取 Hook
 - 按 matcher 匹配 Hook
 * - 从 hooks.json 文件加载
 * - 文件不存在/格式错误降级
 * - 简单 glob 模式匹配
 */

import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { HookRegistry } from '../../src/hooks/registry.js'
import type { HookConfig } from '../../src/hooks/types.js'
import { writeFile, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

describe('HookRegistry — Hook 注册表', () => {
  let registry: HookRegistry

  beforeEach(() => {
    registry = new HookRegistry()
  })

  describe('Hook 注册', () => {
    it('应注册单个 Hook', () => {
      const config: HookConfig = {
        event: 'PreToolUse',
        type: 'command',
        command: { script: 'echo allow' },
      }

      registry.register(config)
      assert.equal(registry.size, 1)
    })

    it('应注册多个 Hook', () => {
      const configs: HookConfig[] = [
        { event: 'PreToolUse', type: 'command', command: { script: 'echo allow' } },
        { event: 'PostToolUse', type: 'http', http: { url: 'http://localhost:8080' } },
        { event: 'SessionStart', type: 'command', command: { script: 'echo start' } },
      ]

      for (const config of configs) {
        registry.register(config)
      }

      assert.equal(registry.size, 3)
    })

    it('同一事件类型应注册多个 Hook', () => {
      const configs: HookConfig[] = [
        { event: 'PreToolUse', type: 'command', command: { script: 'echo a' } },
        { event: 'PreToolUse', type: 'command', command: { script: 'echo b' } },
      ]

      for (const config of configs) {
        registry.register(config)
      }

      const hooks = registry.getHooks('PreToolUse')
      assert.equal(hooks.length, 2)
    })
  })

  describe('按事件类型查询', () => {
    it('应返回指定事件类型的 Hook', () => {
      registry.register({ event: 'PreToolUse', type: 'command', command: { script: 'echo a' } })
      registry.register({ event: 'SessionStart', type: 'command', command: { script: 'echo b' } })

      const hooks = registry.getHooks('PreToolUse')
      assert.equal(hooks.length, 1)
      assert.equal(hooks[0]!.event, 'PreToolUse')
    })

    it('无匹配事件时应返回空数组', () => {
      registry.register({ event: 'PreToolUse', type: 'command', command: { script: 'echo a' } })

      const hooks = registry.getHooks('SessionEnd')
      assert.equal(hooks.length, 0)
    })
  })

  describe('按 matcher 匹配', () => {
    it('无 matcher 的 Hook 应匹配所有工具', () => {
      registry.register({ event: 'PreToolUse', type: 'command', command: { script: 'echo a' } })

      const hooks = registry.getMatchingHooks('PreToolUse', 'bash')
      assert.equal(hooks.length, 1)
    })

    it('有 matcher 的 Hook 应按 glob 模式匹配', () => {
      registry.register({
        event: 'PreToolUse',
        type: 'command',
        matcher: 'bash',
        command: { script: 'echo a' },
      })

      // 匹配
      assert.equal(registry.getMatchingHooks('PreToolUse', 'bash').length, 1)
      // 不匹配
      assert.equal(registry.getMatchingHooks('PreToolUse', 'read').length, 0)
    })

    it('通配符 matcher 应匹配多个工具', () => {
      registry.register({
        event: 'PreToolUse',
        type: 'command',
        matcher: 'mcp__*',
        command: { script: 'echo a' },
      })

      assert.equal(registry.getMatchingHooks('PreToolUse', 'mcp__server__tool').length, 1)
      assert.equal(registry.getMatchingHooks('PreToolUse', 'bash').length, 0)
    })

    it('不传 toolName 时应返回所有 Hook', () => {
      registry.register({
        event: 'PreToolUse',
        type: 'command',
        matcher: 'bash',
        command: { script: 'echo a' },
      })

      const hooks = registry.getMatchingHooks('PreToolUse')
      assert.equal(hooks.length, 1)
    })
  })

  describe('从 hooks.json 加载', () => {
    let testDir: string

    beforeEach(async () => {
      testDir = join(tmpdir(), `hook-registry-test-${Date.now()}`)
      await mkdir(testDir, { recursive: true })
    })

    async function cleanup() {
      try {
        await rm(testDir, { recursive: true, force: true })
      } catch {
        // 忽略
      }
    }

    it('应从 hooks.json 加载配置', async () => {
      const filePath = join(testDir, 'hooks.json')
      await writeFile(filePath, JSON.stringify({
        hooks: [
          { event: 'PreToolUse', type: 'command', command: { script: 'echo allow' } },
        ],
      }))

      await registry.loadFromFile(filePath)

      assert.equal(registry.isLoaded(), true)
      assert.equal(registry.size, 1)
      assert.equal(registry.getLoadError(), null)

      await cleanup()
    })

    it('hooks.json 不存在时应正常降级', async () => {
      await registry.loadFromFile(join(testDir, 'nonexistent.json'))

      assert.equal(registry.isLoaded(), true)
      assert.equal(registry.size, 0)
      assert.equal(registry.getLoadError(), null)

      await cleanup()
    })

    it('hooks.json 格式错误时应记录错误', async () => {
      const filePath = join(testDir, 'bad-hooks.json')
      await writeFile(filePath, 'not valid json {{{')

      await registry.loadFromFile(filePath)

      assert.ok(registry.getLoadError() !== null)

      await cleanup()
    })

    it('hooks 字段不是数组时应记录错误', async () => {
      const filePath = join(testDir, 'bad-hooks2.json')
      await writeFile(filePath, JSON.stringify({ hooks: 'not an array' }))

      await registry.loadFromFile(filePath)

      assert.ok(registry.getLoadError() !== null)

      await cleanup()
    })
  })

  describe('clear', () => {
    it('应清空所有已注册的 Hook', () => {
      registry.register({ event: 'PreToolUse', type: 'command', command: { script: 'echo a' } })
      registry.register({ event: 'SessionStart', type: 'command', command: { script: 'echo b' } })

      assert.equal(registry.size, 2)

      registry.clear()

      assert.equal(registry.size, 0)
      assert.equal(registry.isLoaded(), false)
    })
  })
})