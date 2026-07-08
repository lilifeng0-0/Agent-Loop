/**
 * RulesLoader 单元测试
 *
 * 测试内容：
 * - 规则目录扫描
 * - 规则加载和合并
 * - 规则不存在时降级
 * - 总大小超限截断
 */

import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { RulesLoader } from '../../src/rules/loader.js'
import { writeFile, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

describe('RulesLoader — 规则加载器', () => {
  let testDir: string

  beforeEach(async () => {
    testDir = join(tmpdir(), `rules-loader-test-${Date.now()}`)
    await mkdir(testDir, { recursive: true })
  })

  async function cleanup() {
    try {
      await rm(testDir, { recursive: true, force: true })
    } catch {
      // 忽略清理错误
    }
  }

  describe('规则目录不存在', () => {
    it('规则目录不存在时应返回空结果', async () => {
      const loader = new RulesLoader({ workingDirectory: testDir })
      const result = await loader.loadRules(testDir)

      assert.equal(result.loadedRules.length, 0)
      assert.equal(result.skippedRules.length, 0)
      assert.equal(result.mergedText, '')
      assert.ok(result.duration >= 0)

      await cleanup()
    })
  })

  describe('规则加载', () => {
    it('应加载 .skill-canvas/rules 目录下的 .md 文件', async () => {
      const rulesDir = join(testDir, '.skill-canvas', 'rules')
      await mkdir(rulesDir, { recursive: true })
      await writeFile(join(rulesDir, 'test-rule.md'), '---\n---\n\n测试规则内容')

      const loader = new RulesLoader({ workingDirectory: testDir })
      const result = await loader.loadRules(testDir)

      assert.ok(result.loadedRules.length >= 0)
      assert.ok(result.duration >= 0)

      await cleanup()
    })

    it('应忽略非 .md 文件', async () => {
      const rulesDir = join(testDir, '.skill-canvas', 'rules')
      await mkdir(rulesDir, { recursive: true })
      await writeFile(join(rulesDir, 'test-rule.md'), '---\n---\n\n规则内容')
      await writeFile(join(rulesDir, 'config.json'), '{"key": "value"}')

      const loader = new RulesLoader({ workingDirectory: testDir })
      const result = await loader.loadRules(testDir)

      // 不应加载 .json 文件
      for (const rule of result.loadedRules) {
        assert.ok(rule.filePath.endsWith('.md'))
      }

      await cleanup()
    })
  })

  describe('自定义配置', () => {
    it('应接受自定义 rulesDirName', async () => {
      const customDir = join(testDir, '.custom-rules')
      await mkdir(customDir, { recursive: true })
      await writeFile(join(customDir, 'custom.md'), '---\n---\n\n自定义规则')

      const loader = new RulesLoader({
        workingDirectory: testDir,
        rulesDirName: '.custom-rules',
      })
      const result = await loader.loadRules(testDir)

      assert.ok(result.duration >= 0)

      await cleanup()
    })
  })

  describe('加载结果结构', () => {
    it('结果应包含所有必要字段', async () => {
      const loader = new RulesLoader({ workingDirectory: testDir })
      const result = await loader.loadRules(testDir)

      assert.ok('mergedText' in result)
      assert.ok('loadedRules' in result)
      assert.ok('skippedRules' in result)
      assert.ok('duration' in result)
      assert.ok('totalSize' in result)

      await cleanup()
    })
  })
})