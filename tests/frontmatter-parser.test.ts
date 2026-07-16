/**
 * Frontmatter 解析器单元测试
 *
 * 测试 parseFrontmatter 函数的多行值解析能力，
 * 包括多行纯文本标量值、含冒号续行、数组/嵌套对象向后兼容等场景。
 *
 * @module tests/frontmatter-parser
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { parseFrontmatter } from '../src/context/frontmatter-parser.js'

describe('parseFrontmatter', () => {
  // ─── 1. 多行纯文本标量值（核心修复场景） ─────────────────

  describe('多行纯文本标量值', () => {
    it('应将缩进续行合并为单行字符串，用空格连接', () => {
      const input = `---
name: Test
description: This is a long description that
             spans multiple lines with indentation
             and should be joined with spaces.
color: "#123456"
---`

      const result = parseFrontmatter(input)

      assert.strictEqual(result.hasFrontmatter, true)
      assert.strictEqual(result.parseError, undefined)
      assert.strictEqual(result.frontmatter!.name, 'Test')
      assert.strictEqual(
        result.frontmatter!.description,
        'This is a long description that spans multiple lines with indentation and should be joined with spaces.'
      )
      assert.strictEqual(result.frontmatter!.color, '#123456')
    })
  })

  // ─── 2. 多行值中包含冒号（不应被误判为新键值对） ─────────────────

  describe('多行值中包含冒号', () => {
    it('续行中的冒号不应被误判为新键值对', () => {
      const input = `---
name: Test
description: Operating at the intersection of clinical
             credibility: healthcare finance and policy
color: "#123456"
---`

      const result = parseFrontmatter(input)

      assert.strictEqual(result.hasFrontmatter, true)
      assert.strictEqual(result.parseError, undefined)
      assert.strictEqual(
        result.frontmatter!.description,
        'Operating at the intersection of clinical credibility: healthcare finance and policy'
      )
      assert.strictEqual(result.frontmatter!.name, 'Test')
      assert.strictEqual(result.frontmatter!.color, '#123456')
    })
  })

  // ─── 3. Healthcare agent 实际格式 ─────────────────

  describe('Healthcare agent 实际格式', () => {
    it('应正确解析含多空格对齐的 frontmatter', () => {
      const input = `---
name:        Clinical Evidence Agent
description: Evidence standards and clinical credibility framework for AI agents
             operating in healthcare contexts. Defines how to distinguish validated
             from unvalidated clinical claims.
color:       "#1A5276"
emoji:       🩺
---`

      const result = parseFrontmatter(input)

      assert.strictEqual(result.hasFrontmatter, true)
      assert.strictEqual(result.parseError, undefined)
      assert.strictEqual(result.frontmatter!.name, 'Clinical Evidence Agent')
      assert.strictEqual(
        result.frontmatter!.description,
        'Evidence standards and clinical credibility framework for AI agents operating in healthcare contexts. Defines how to distinguish validated from unvalidated clinical claims.'
      )
      assert.strictEqual(result.frontmatter!.color, '#1A5276')
      assert.strictEqual(result.frontmatter!.emoji, '🩺')
    })
  })

  // ─── 4. 单行键值对（向后兼容） ─────────────────

  describe('单行键值对', () => {
    it('应正确解析简单键值对', () => {
      const input = `---
name: Simple
version: 1.0
active: true
---`

      const result = parseFrontmatter(input)

      assert.strictEqual(result.hasFrontmatter, true)
      assert.strictEqual(result.parseError, undefined)
      assert.strictEqual(result.frontmatter!.name, 'Simple')
      assert.strictEqual(result.frontmatter!.version, 1.0)
      assert.strictEqual(result.frontmatter!.active, true)
    })
  })

  // ─── 5. 数组值不受影响（向后兼容） ─────────────────

  describe('数组值', () => {
    it('应正确解析多行数组，不受续行逻辑影响', () => {
      const input = `---
name: Test
tags:
  - tag1
  - tag2
---`

      const result = parseFrontmatter(input)

      assert.strictEqual(result.hasFrontmatter, true)
      assert.strictEqual(result.parseError, undefined)
      assert.strictEqual(result.frontmatter!.name, 'Test')
      assert.deepStrictEqual(result.frontmatter!.tags, ['tag1', 'tag2'])
    })
  })

  // ─── 6. 嵌套对象不受影响（向后兼容） ─────────────────

  describe('嵌套对象', () => {
    it('应正确解析嵌套对象，不受续行逻辑影响', () => {
      const input = `---
name: Test
config:
  timeout: 30
  retry: true
---`

      const result = parseFrontmatter(input)

      assert.strictEqual(result.hasFrontmatter, true)
      assert.strictEqual(result.parseError, undefined)
      assert.strictEqual(result.frontmatter!.name, 'Test')
      assert.deepStrictEqual(result.frontmatter!.config, { timeout: 30, retry: true })
    })
  })

  // ─── 7. 无 frontmatter 的内容 ─────────────────

  describe('无 frontmatter 的内容', () => {
    it('应返回 hasFrontmatter=false 且 frontmatter=undefined', () => {
      const input = 'This is just content without frontmatter.'

      const result = parseFrontmatter(input)

      assert.strictEqual(result.hasFrontmatter, false)
      assert.strictEqual(result.frontmatter, undefined)
      assert.strictEqual(result.content, input)
    })
  })

  // ─── 8. 引号字符串值不触发续行 ─────────────────

  describe('引号字符串值', () => {
    it('引号字符串不应触发续行检测', () => {
      const input = `---
name: "Quoted value"
description: "Also quoted"
---`

      const result = parseFrontmatter(input)

      assert.strictEqual(result.hasFrontmatter, true)
      assert.strictEqual(result.parseError, undefined)
      assert.strictEqual(result.frontmatter!.name, 'Quoted value')
      assert.strictEqual(result.frontmatter!.description, 'Also quoted')
    })
  })

  // ─── 9. 多行值后紧跟数组 ─────────────────

  describe('多行值后紧跟数组', () => {
    it('应正确区分多行续行文本和后续数组', () => {
      const input = `---
description: A long description that
             spans multiple lines
tags:
  - tag1
  - tag2
---`

      const result = parseFrontmatter(input)

      assert.strictEqual(result.hasFrontmatter, true)
      assert.strictEqual(result.parseError, undefined)
      assert.strictEqual(
        result.frontmatter!.description,
        'A long description that spans multiple lines'
      )
      assert.deepStrictEqual(result.frontmatter!.tags, ['tag1', 'tag2'])
    })
  })
})