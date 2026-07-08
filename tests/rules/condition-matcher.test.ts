/**
 * RuleConditionMatcher 单元测试
 *
 * 测试内容：
 * - 无 paths 字段的规则无条件匹配
 * - enabled: false 的规则不匹配
 * - glob 模式匹配（字符串和数组）
 * - 文件路径匹配
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { RuleConditionMatcher } from '../../src/rules/condition-matcher.js'
import type { ParsedRule } from '../../src/rules/types.js'

describe('RuleConditionMatcher — 条件规则匹配引擎', () => {
  const matcher = new RuleConditionMatcher()

  /** 创建测试规则 */
  function createRule(overrides: Partial<ParsedRule['frontmatter']> = {}): ParsedRule {
    return {
      filePath: '/test/rule.md',
      priority: 2,
      frontmatter: {
        ...overrides,
      },
      body: '规则正文',
      size: 100,
      includes: [],
    }
  }

  describe('无条件匹配', () => {
    it('无 paths 字段的规则应始终匹配', () => {
      const rule = createRule()
      assert.equal(matcher.match(rule, '/project/src'), true)
    })

    it('无 paths 字段但 enabled: true 应匹配', () => {
      const rule = createRule({ enabled: true })
      assert.equal(matcher.match(rule, '/project/src'), true)
    })
  })

  describe('enabled: false 规则', () => {
    it('enabled: false 的规则不应匹配', () => {
      const rule = createRule({ enabled: false })
      assert.equal(matcher.match(rule, '/project/src'), false)
    })

    it('enabled: false 即使有 paths 也不应匹配', () => {
      const rule = createRule({ enabled: false, paths: 'src/**/*.ts' })
      assert.equal(matcher.match(rule, '/project/src'), false)
    })
  })

  describe('paths 字符串匹配', () => {
    it('paths 匹配时应返回 true', () => {
      const rule = createRule({ paths: '*.ts' })
      // matchBase: true，所以 *.ts 匹配以 .ts 结尾的路径
      assert.equal(matcher.match(rule, '/project/src/utils.ts'), true)
    })

    it('paths 不匹配时应返回 false', () => {
      const rule = createRule({ paths: '*.rs' })
      assert.equal(matcher.match(rule, '/project/src/utils.ts'), false)
    })
  })

  describe('paths 数组匹配', () => {
    it('数组中任一模式匹配即返回 true', () => {
      const rule = createRule({ paths: ['*.rs', '*.ts'] })
      assert.equal(matcher.match(rule, '/project/src/utils.ts'), true)
    })

    it('数组中无模式匹配应返回 false', () => {
      const rule = createRule({ paths: ['*.rs', '*.go'] })
      assert.equal(matcher.match(rule, '/project/src/utils.ts'), false)
    })
  })

  describe('matchFile 文件路径匹配', () => {
    it('应匹配指定文件路径', () => {
      const rule = createRule({ paths: '*.ts' })
      assert.equal(matcher.matchFile(rule, '/project/src/utils.ts'), true)
    })

    it('enabled: false 时 matchFile 也应返回 false', () => {
      const rule = createRule({ enabled: false })
      assert.equal(matcher.matchFile(rule, '/project/src/utils.ts'), false)
    })

    it('无 paths 字段时 matchFile 应返回 true', () => {
      const rule = createRule()
      assert.equal(matcher.matchFile(rule, '/project/src/utils.ts'), true)
    })
  })
})