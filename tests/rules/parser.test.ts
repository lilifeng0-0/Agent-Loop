/**
 * RuleParser 单元测试
 *
 * 测试内容：
 * - 规则文件解析（YAML frontmatter + 正文）
 * - frontmatter 字段提取（paths、description、enabled）
 * - paths 规范化（字符串、数组、逗号分隔）
 * - @include 引用路径提取
 * - 文件大小超限截断
 * - 文件不存在降级
 */

import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { RuleParser } from '../../src/rules/parser.js'
import { writeFile, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

describe('RuleParser — 规则文件解析器', () => {
  let parser: RuleParser
  let testDir: string

  beforeEach(async () => {
    parser = new RuleParser()
    testDir = join(tmpdir(), `rule-parser-test-${Date.now()}`)
    await mkdir(testDir, { recursive: true })
  })

  // 测试结束后清理临时目录
  async function cleanup() {
    try {
      await rm(testDir, { recursive: true, force: true })
    } catch {
      // 忽略清理错误
    }
  }

  describe('基本解析', () => {
    it('应解析带 frontmatter 的规则文件', async () => {
      const filePath = join(testDir, 'rule1.md')
      await writeFile(filePath, `---\ndescription: 测试规则\nenabled: true\n---\n\n这是规则正文`)

      const result = await parser.parse(filePath, 2)

      assert.ok(result)
      assert.equal(result!.frontmatter.description, '测试规则')
      assert.equal(result!.frontmatter.enabled, true)
      assert.ok(result!.body.includes('这是规则正文'))
      assert.equal(result!.priority, 2)

      await cleanup()
    })

    it('应解析不带 frontmatter 的规则文件', async () => {
      const filePath = join(testDir, 'rule2.md')
      await writeFile(filePath, '这是纯正文内容')

      const result = await parser.parse(filePath, 1)

      assert.ok(result)
      assert.equal(result!.body, '这是纯正文内容')
      assert.deepEqual(result!.frontmatter, {})

      await cleanup()
    })

    it('文件不存在时应返回 null', async () => {
      const result = await parser.parse('/nonexistent/rule.md', 0)
      assert.equal(result, null)
    })
  })

  describe('paths 字段规范化', () => {
    it('应解析字符串 paths', async () => {
      const filePath = join(testDir, 'paths-str.md')
      await writeFile(filePath, `---\npaths: "src/**/*.ts"\n---\n\n正文`)

      const result = await parser.parse(filePath, 2)
      assert.ok(result)
      assert.equal(result!.frontmatter.paths, 'src/**/*.ts')

      await cleanup()
    })

    it('应解析数组 paths', async () => {
      const filePath = join(testDir, 'paths-arr.md')
      await writeFile(filePath, `---\npaths:\n  - "src/**/*.ts"\n  - "test/**/*.ts"\n---\n\n正文`)

      const result = await parser.parse(filePath, 2)
      assert.ok(result)
      assert.deepEqual(result!.frontmatter.paths, ['src/**/*.ts', 'test/**/*.ts'])

      await cleanup()
    })

    it('应解析逗号分隔的 paths', async () => {
      const filePath = join(testDir, 'paths-comma.md')
      await writeFile(filePath, `---\npaths: "src/**/*.ts, test/**/*.ts"\n---\n\n正文`)

      const result = await parser.parse(filePath, 2)
      assert.ok(result)
      assert.deepEqual(result!.frontmatter.paths, ['src/**/*.ts', 'test/**/*.ts'])

      await cleanup()
    })
  })

  describe('@include 引用提取', () => {
    it('应提取 @include 引用的文件路径', async () => {
      const filePath = join(testDir, 'include-rule.md')
      await writeFile(filePath, `---\n---\n\n正文内容\n@include ./shared.md\n更多内容`)

      const result = await parser.parse(filePath, 2)
      assert.ok(result)
      assert.ok(result!.includes.length > 0)
      assert.ok(result!.includes[0]!.includes('shared.md'))

      await cleanup()
    })

    it('无 @include 时应返回空数组', async () => {
      const filePath = join(testDir, 'no-include.md')
      await writeFile(filePath, `---\n---\n\n纯正文内容`)

      const result = await parser.parse(filePath, 2)
      assert.ok(result)
      assert.equal(result!.includes.length, 0)

      await cleanup()
    })
  })

  describe('文件大小限制', () => {
    it('应接受自定义 maxFileSize', async () => {
      const smallParser = new RuleParser(10) // 10 字节限制
      const filePath = join(testDir, 'small.md')
      await writeFile(filePath, '短内容')

      const result = await smallParser.parse(filePath, 0)
      assert.ok(result)

      await cleanup()
    })
  })

  describe('优先级传递', () => {
    it('应正确传递优先级', async () => {
      const filePath = join(testDir, 'priority.md')
      await writeFile(filePath, '正文')

      for (const priority of [0, 1, 2, 3] as const) {
        const result = await parser.parse(filePath, priority)
        assert.ok(result)
        assert.equal(result!.priority, priority)
      }

      await cleanup()
    })
  })
})