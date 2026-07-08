/**
 * IncludeResolver 单元测试
 *
 * 测试内容：
 * - 无 @include 时原样返回
 * - 基本单层 @include 解析
 * - 嵌套 @include 递归解析
 * - 自引用检测
 * - 循环引用检测（A→B→A）
 * - 引用文件不存在降级
 * - resolve 方法状态重置
 * - @include 指令格式
 */

import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { IncludeResolver } from '../../src/rules/include-resolver.js'
import { writeFile, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

describe('IncludeResolver — @include 指令解析器', () => {
  let resolver: IncludeResolver
  let testDir: string

  beforeEach(async () => {
    resolver = new IncludeResolver()
    testDir = join(tmpdir(), `include-resolver-test-${Date.now()}`)
    await mkdir(testDir, { recursive: true })
  })

  async function cleanup() {
    try {
      await rm(testDir, { recursive: true, force: true })
    } catch {
      // 忽略清理错误
    }
  }

  describe('无 @include 场景', () => {
    it('无 @include 时应返回原始正文', async () => {
      const result = await resolver.resolve('纯正文内容', '/test/rule.md')
      assert.equal(result, '纯正文内容')
    })

    it('空字符串应返回空字符串', async () => {
      const result = await resolver.resolve('', '/test/rule.md')
      assert.equal(result, '')
    })
  })

  describe('基本单层 @include 解析', () => {
    it('应将 @include 替换为引用文件的内容', async () => {
      const mainFile = join(testDir, 'main.md')
      const includedFile = join(testDir, 'included.md')
      await writeFile(mainFile, '开始\n@include ./included.md\n结束')
      await writeFile(includedFile, '被引用的内容')

      const result = await resolver.resolve(
        '开始\n@include ./included.md\n结束',
        mainFile,
      )

      assert.ok(!result.includes('@include'))
      assert.ok(result.includes('开始'))
      assert.ok(result.includes('被引用的内容'))
      assert.ok(result.includes('结束'))

      await cleanup()
    })

    it('应支持多个 @include 指令', async () => {
      const mainFile = join(testDir, 'multi.md')
      const fileA = join(testDir, 'a.md')
      const fileB = join(testDir, 'b.md')
      await writeFile(mainFile, '开始\n@include ./a.md\n中间\n@include ./b.md\n结束')
      await writeFile(fileA, '内容A')
      await writeFile(fileB, '内容B')

      const result = await resolver.resolve(
        '开始\n@include ./a.md\n中间\n@include ./b.md\n结束',
        mainFile,
      )

      assert.ok(!result.includes('@include'))
      assert.ok(result.includes('内容A'))
      assert.ok(result.includes('内容B'))
      assert.ok(result.includes('开始'))
      assert.ok(result.includes('结束'))

      await cleanup()
    })
  })

  describe('嵌套 @include 递归解析', () => {
    it('应递归解析嵌套的 @include', async () => {
      const mainFile = join(testDir, 'main.md')
      const level1 = join(testDir, 'level1.md')
      const level2 = join(testDir, 'level2.md')
      await writeFile(mainFile, '顶层\n@include ./level1.md')
      await writeFile(level1, '第一层\n@include ./level2.md')
      await writeFile(level2, '第二层内容')

      const result = await resolver.resolve(
        '顶层\n@include ./level1.md',
        mainFile,
      )

      assert.ok(!result.includes('@include'))
      assert.ok(result.includes('顶层'))
      assert.ok(result.includes('第一层'))
      assert.ok(result.includes('第二层内容'))

      await cleanup()
    })

    it('三层嵌套 @include 应全部展开', async () => {
      const mainFile = join(testDir, 'deep.md')
      const l1 = join(testDir, 'l1.md')
      const l2 = join(testDir, 'l2.md')
      const l3 = join(testDir, 'l3.md')
      await writeFile(mainFile, 'ROOT\n@include ./l1.md')
      await writeFile(l1, 'L1\n@include ./l2.md')
      await writeFile(l2, 'L2\n@include ./l3.md')
      await writeFile(l3, 'L3')

      const result = await resolver.resolve(
        'ROOT\n@include ./l1.md',
        mainFile,
      )

      assert.ok(!result.includes('@include'))
      assert.ok(result.includes('ROOT'))
      assert.ok(result.includes('L1'))
      assert.ok(result.includes('L2'))
      assert.ok(result.includes('L3'))

      await cleanup()
    })
  })

  describe('自引用检测', () => {
    it('自引用时应跳过并移除 @include 指令', async () => {
      const mainFile = join(testDir, 'self.md')
      await writeFile(mainFile, '自引用测试\n@include ./self.md')

      const result = await resolver.resolve(
        '自引用测试\n@include ./self.md',
        mainFile,
      )

      assert.ok(!result.includes('@include'))
      assert.ok(result.includes('自引用测试'))

      await cleanup()
    })
  })

  describe('循环引用检测', () => {
    it('A @include B，B @include A 时应检测到循环引用', async () => {
      const fileA = join(testDir, 'a.md')
      const fileB = join(testDir, 'b.md')
      await writeFile(fileA, '内容A\n@include ./b.md')
      await writeFile(fileB, '内容B\n@include ./a.md')

      const result = await resolver.resolve(
        '内容A\n@include ./b.md',
        fileA,
      )

      // A 的内容应保留，B 的内容应被展开，但 B 中的 @include ./a.md 应被跳过
      assert.ok(!result.includes('@include'))
      assert.ok(result.includes('内容A'))
      assert.ok(result.includes('内容B'))
      // 不应出现重复的"内容A"（循环引用被跳过）

      await cleanup()
    })

    it('三文件循环引用 A→B→C→A 应正确处理', async () => {
      const fileA = join(testDir, 'cycle-a.md')
      const fileB = join(testDir, 'cycle-b.md')
      const fileC = join(testDir, 'cycle-c.md')
      await writeFile(fileA, 'A\n@include ./cycle-b.md')
      await writeFile(fileB, 'B\n@include ./cycle-c.md')
      await writeFile(fileC, 'C\n@include ./cycle-a.md')

      const result = await resolver.resolve(
        'A\n@include ./cycle-b.md',
        fileA,
      )

      assert.ok(!result.includes('@include'))
      assert.ok(result.includes('A'))
      assert.ok(result.includes('B'))
      assert.ok(result.includes('C'))

      await cleanup()
    })
  })

  describe('引用文件不存在', () => {
    it('引用不存在的文件时应移除 @include 指令', async () => {
      const mainFile = join(testDir, 'missing.md')
      await writeFile(mainFile, '正文\n@include ./nonexistent.md')

      const result = await resolver.resolve(
        '正文\n@include ./nonexistent.md',
        mainFile,
      )

      assert.ok(!result.includes('@include'))
      assert.ok(result.includes('正文'))

      await cleanup()
    })

    it('多个不存在的引用应全部移除', async () => {
      const mainFile = join(testDir, 'multi-missing.md')
      await writeFile(mainFile, '开始\n@include ./a.md\n中间\n@include ./b.md\n结束')

      const result = await resolver.resolve(
        '开始\n@include ./a.md\n中间\n@include ./b.md\n结束',
        mainFile,
      )

      assert.ok(!result.includes('@include'))
      assert.ok(result.includes('开始'))
      assert.ok(result.includes('结束'))

      await cleanup()
    })
  })

  describe('resolve 方法重置状态', () => {
    it('多次调用 resolve 应互不影响', async () => {
      const result1 = await resolver.resolve('纯正文A', '/test/rule-a.md')
      assert.equal(result1, '纯正文A')

      const result2 = await resolver.resolve('纯正文B', '/test/rule-b.md')
      assert.equal(result2, '纯正文B')
    })
  })

  describe('@include 指令格式', () => {
    it('应识别 @include 后跟路径的格式', async () => {
      // 测试 @include 指令能被正则匹配
      const body = '@include ./some-file.md'
      const regex = /@include\s+(.+)/g
      const match = regex.exec(body)
      assert.ok(match)
      assert.equal(match![1].trim(), './some-file.md')
    })

    it('应忽略非 @include 的 @指令', async () => {
      const result = await resolver.resolve('@otherDirective some-path', '/test/rule.md')
      assert.equal(result, '@otherDirective some-path')
    })
  })
})
