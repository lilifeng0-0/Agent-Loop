/**
 * 命令可沙箱化判断器单元测试
 *
 * 测试 SandboxableCommandJudge 的三条判断规则：
 *   1. 命令前缀在白名单中
 *   2. 命令不包含管道到非 Node.js 命令
 *   3. 命令不包含原生二进制依赖关键词
 *
 * @module tests/sandboxable-judge
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { SandboxableCommandJudge } from '../src/sandbox/sandboxable-judge.js'
import type { SandboxConfig } from '../src/sandbox/types.js'

/** 构建测试用默认沙箱配置 */
function createTestConfig(overrides?: Partial<SandboxConfig>): SandboxConfig {
  return {
    bootTimeout: 30000,
    maxMemory: 512,
    rebuildDelay: 1000,
    maxRebuildAttempts: 3,
    syncExcludePatterns: [],
    sandboxableCommands: ['node', 'npm', 'npx', 'yarn', 'pnpm', 'tsx', 'ts-node', 'vite', 'vitest', 'eslint', 'prettier', 'tsc'],
    maxSyncFileSize: 10 * 1024 * 1024,
    statusCacheTtl: 5000,
    ...overrides,
  }
}

describe('SandboxableCommandJudge', () => {
  const judge = new SandboxableCommandJudge(createTestConfig())

  describe('isSandboxable - 规则 1：白名单检查', () => {
    it('npm install 应返回 true', () => {
      assert.strictEqual(judge.isSandboxable('npm install'), true)
    })

    it('node script.js 应返回 true', () => {
      assert.strictEqual(judge.isSandboxable('node script.js'), true)
    })

    it('npx vitest 应返回 true', () => {
      assert.strictEqual(judge.isSandboxable('npx vitest'), true)
    })

    it('git commit 应返回 false（不在白名单中）', () => {
      assert.strictEqual(judge.isSandboxable('git commit'), false)
    })

    it('docker build . 应返回 false（不在白名单中）', () => {
      assert.strictEqual(judge.isSandboxable('docker build .'), false)
    })

    it('python script.py 应返回 false（不在白名单中）', () => {
      assert.strictEqual(judge.isSandboxable('python script.py'), false)
    })

    it('空字符串应返回 false', () => {
      assert.strictEqual(judge.isSandboxable(''), false)
    })

    it('纯空格字符串应返回 false', () => {
      assert.strictEqual(judge.isSandboxable('   '), false)
    })

    it('未知命令应返回 false', () => {
      assert.strictEqual(judge.isSandboxable('unknown-command --flag'), false)
    })
  })

  describe('isSandboxable - 规则 2：管道到非 Node.js 命令', () => {
    it('npm build | grep error 应返回 false（grep 不在白名单中）', () => {
      assert.strictEqual(judge.isSandboxable('npm build | grep error'), false)
    })

    it('npm test | python process.py 应返回 false', () => {
      assert.strictEqual(judge.isSandboxable('npm test | python process.py'), false)
    })

    it('npm run build | node filter.js 应返回 true（node 在白名单中）', () => {
      assert.strictEqual(judge.isSandboxable('npm run build | node filter.js'), true)
    })

    it('npm test | npx prettier 应返回 true（npx 在白名单中）', () => {
      assert.strictEqual(judge.isSandboxable('npm test | npx prettier'), true)
    })

    it('多级管道：npm build | node a.js | npx b 应返回 true', () => {
      assert.strictEqual(judge.isSandboxable('npm build | node a.js | npx b'), true)
    })

    it('多级管道含非白名单命令：npm build | node a.js | grep err 应返回 false', () => {
      assert.strictEqual(judge.isSandboxable('npm build | node a.js | grep err'), false)
    })
  })

  describe('isSandboxable - 规则 3：原生二进制依赖关键词', () => {
    it('node script.js && git pull 应返回 false（含 git）', () => {
      assert.strictEqual(judge.isSandboxable('node script.js && git pull'), false)
    })

    it('npm install && docker build . 应返回 false（含 docker）', () => {
      assert.strictEqual(judge.isSandboxable('npm install && docker build .'), false)
    })

    it('npm run build && kubectl apply 应返回 false（含 kubectl）', () => {
      assert.strictEqual(judge.isSandboxable('npm run build && kubectl apply'), false)
    })

    it('npm test && cargo build 应返回 false（含 cargo）', () => {
      assert.strictEqual(judge.isSandboxable('npm test && cargo build'), false)
    })

    it('npm install && make build 应返回 false（含 make）', () => {
      assert.strictEqual(judge.isSandboxable('npm install && make build'), false)
    })

    it('node -e "console.log(java)" 应返回 false（含 java 关键词）', () => {
      assert.strictEqual(judge.isSandboxable('node -e "console.log(java)"'), false)
    })

    it('npm run lint 应返回 true（无原生关键词）', () => {
      assert.strictEqual(judge.isSandboxable('npm run lint'), true)
    })
  })

  describe('isSandboxable - 路径前缀命令', () => {
    it('/usr/bin/node script.js 应返回 true', () => {
      assert.strictEqual(judge.isSandboxable('/usr/bin/node script.js'), true)
    })

    it('./node_modules/.bin/vite build 应返回 true', () => {
      assert.strictEqual(judge.isSandboxable('./node_modules/.bin/vite build'), true)
    })

    it('/usr/local/bin/python 应返回 false（python 不在白名单）', () => {
      assert.strictEqual(judge.isSandboxable('/usr/local/bin/python'), false)
    })
  })

  describe('isSandboxable - 大小写处理', () => {
    it('NPM install 应返回 true（大小写不敏感）', () => {
      assert.strictEqual(judge.isSandboxable('NPM install'), true)
    })

    it('NODE script.js 应返回 true', () => {
      assert.strictEqual(judge.isSandboxable('NODE script.js'), true)
    })
  })

  describe('getSandboxableCommands', () => {
    it('应返回白名单的只读副本', () => {
      const commands = judge.getSandboxableCommands()
      assert.ok(Array.isArray(commands))
      assert.ok(commands.includes('npm'))
      assert.ok(commands.includes('node'))
      assert.ok(commands.includes('npx'))
    })

    it('返回的数组应为冻结的不可变副本', () => {
      const commands = judge.getSandboxableCommands()
      assert.throws(() => {
        (commands as string[]).push('should-not-be-added')
      })
    })
  })

  describe('性能要求', () => {
    it('单次判断耗时应 < 5ms', () => {
      const start = performance.now()
      for (let i = 0; i < 1000; i++) {
        judge.isSandboxable('npm install --save-dev typescript')
      }
      const elapsed = performance.now() - start
      // 1000 次判断总耗时 < 5000ms，即单次 < 5ms
      assert.ok(elapsed < 5000, `1000 次判断耗时 ${elapsed.toFixed(2)}ms，单次平均 ${(elapsed / 1000).toFixed(3)}ms`)
    })
  })

  describe('自定义白名单', () => {
    it('自定义白名单应生效', () => {
      const customConfig = createTestConfig({
        sandboxableCommands: ['node', 'npm'],
      })
      const customJudge = new SandboxableCommandJudge(customConfig)

      assert.strictEqual(customJudge.isSandboxable('npm install'), true)
      assert.strictEqual(customJudge.isSandboxable('node script.js'), true)
      // npx 不在自定义白名单中
      assert.strictEqual(customJudge.isSandboxable('npx vitest'), false)
    })
  })
})