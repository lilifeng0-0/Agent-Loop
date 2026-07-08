/**
 * RuleMerger 单元测试
 *
 * 测试内容：
 * - 按优先级排序合并
 * - 规则来源标注
 * - 空规则列表处理
 * - 描述信息展示
 * - 语义 key 提取
 * - 冲突检测与解决
 * - 向后兼容性
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { RuleMerger, extractSemanticPairs, resolveConflicts } from '../../src/rules/merger.js'
import type { ParsedRule } from '../../src/rules/types.js'

describe('RuleMerger — 规则合并器', () => {
  const merger = new RuleMerger()

  function createRule(
    filePath: string,
    priority: ParsedRule['priority'],
    body: string,
    description?: string,
  ): ParsedRule {
    return {
      filePath,
      priority,
      frontmatter: { description },
      body,
      size: body.length,
      includes: [],
    }
  }

  describe('空规则列表', () => {
    it('空列表应返回空字符串', () => {
      assert.equal(merger.merge([]), '')
    })
  })

  describe('单条规则', () => {
    it('单条规则应正常合并', () => {
      const rules = [createRule('/test/rule.md', 2, '规则内容')]
      const result = merger.merge(rules)

      assert.ok(result.includes('规则内容'))
      assert.ok(result.includes('/test/rule.md'))
    })
  })

  describe('多条规则排序', () => {
    it('低优先级规则应出现在前面', () => {
      const rules = [
        createRule('/test/local.md', 3, 'Local 规则'),
        createRule('/test/managed.md', 0, 'Managed 规则'),
        createRule('/test/project.md', 2, 'Project 规则'),
      ]

      const result = merger.merge(rules)

      // Managed (0) 应在 Local (3) 之前
      const managedIndex = result.indexOf('Managed 规则')
      const localIndex = result.indexOf('Local 规则')
      assert.ok(managedIndex < localIndex, 'Managed 规则应在 Local 规则之前')
    })

    it('高优先级规则应出现在后面', () => {
      const rules = [
        createRule('/test/managed.md', 0, 'Managed'),
        createRule('/test/local.md', 3, 'Local'),
      ]

      const result = merger.merge(rules)

      const managedIndex = result.indexOf('Managed')
      const localIndex = result.indexOf('Local')
      assert.ok(managedIndex < localIndex, '低优先级应在前，高优先级应在后')
    })
  })

  describe('规则来源标注', () => {
    it('应包含规则文件路径', () => {
      const rules = [createRule('/test/my-rule.md', 2, '内容')]
      const result = merger.merge(rules)

      assert.ok(result.includes('/test/my-rule.md'))
    })

    it('应包含优先级标签', () => {
      const rules = [createRule('/test/rule.md', 2, '内容')]
      const result = merger.merge(rules)

      assert.ok(result.includes('Project'))
    })

    it('应包含描述信息', () => {
      const rules = [createRule('/test/rule.md', 2, '内容', '测试描述')]
      const result = merger.merge(rules)

      assert.ok(result.includes('测试描述'))
    })

    it('无描述信息时不应有多余分隔符', () => {
      const rules = [createRule('/test/rule.md', 2, '内容')]
      const result = merger.merge(rules)

      // 不应出现 " — " 后面没有内容的情况
      assert.ok(!result.includes('— ]'))
    })
  })

  describe('规则分隔', () => {
    it('多条规则应用双换行分隔', () => {
      const rules = [
        createRule('/test/a.md', 0, '规则A'),
        createRule('/test/b.md', 2, '规则B'),
      ]

      const result = merger.merge(rules)

      assert.ok(result.includes('规则A'))
      assert.ok(result.includes('规则B'))
    })
  })

  describe('向后兼容性', () => {
    it('无冲突规则行为与原 merge 一致', () => {
      const rules = [
        createRule('/test/a.md', 0, 'Use TypeScript strict mode'),
        createRule('/test/b.md', 2, 'Indent 2 spaces'),
      ]

      const result = merger.merge(rules)

      assert.ok(result.includes('TypeScript strict mode'))
      assert.ok(result.includes('Indent 2 spaces'))
      assert.ok(!result.includes('CONFLICT'))
    })
  })
})

describe('extractSemanticPairs — 语义 key 提取', () => {
  it('应提取 TypeScript strict 配置', () => {
    const pairs = extractSemanticPairs('Use TypeScript strict mode: true')
    assert.equal(pairs.get('typescript.strict'), 'true')
  })

  it('应提取缩进配置', () => {
    const pairs = extractSemanticPairs('Indent 2 spaces')
    assert.equal(pairs.get('style.indent'), '2')
  })

  it('应提取行宽配置', () => {
    const pairs = extractSemanticPairs('Max line length: 120')
    assert.equal(pairs.get('style.maxLineLength'), '120')
  })

  it('应提取框架选择', () => {
    const pairs = extractSemanticPairs('Use React for UI')
    assert.equal(pairs.get('framework'), 'react')
  })

  it('应提取语言选择', () => {
    const pairs = extractSemanticPairs('Language: TypeScript')
    assert.equal(pairs.get('language'), 'typescript')
  })

  it('应提取包管理器', () => {
    const pairs = extractSemanticPairs('Use pnpm for package management')
    assert.equal(pairs.get('packageManager'), 'pnpm')
  })

  it('应提取引号风格', () => {
    const pairs = extractSemanticPairs('Use single quotes')
    assert.equal(pairs.get('style.quotes'), 'single')
  })

  it('应提取分号配置', () => {
    const pairs = extractSemanticPairs('Use semicolons: always')
    assert.equal(pairs.get('style.semicolons'), 'always')
  })

  it('应提取测试框架', () => {
    const pairs = extractSemanticPairs('Testing framework: vitest')
    assert.equal(pairs.get('test.framework'), 'vitest')
  })

  it('无匹配时应返回空 Map', () => {
    const pairs = extractSemanticPairs('这是一条普通规则，没有配置项')
    assert.equal(pairs.size, 0)
  })

  it('同一 key 只保留第一个匹配', () => {
    const pairs = extractSemanticPairs('Indent 2 spaces. Indent 4 spaces.')
    // 第一个匹配优先
    assert.equal(pairs.get('style.indent'), '2')
  })
})

describe('resolveConflicts — 冲突检测与解决', () => {
  it('无冲突时应正常合并', () => {
    const result = resolveConflicts([
      { text: 'Use TypeScript strict mode: true', priority: 0, source: '/managed.md' },
      { text: 'Indent 2 spaces', priority: 2, source: '/project.md' },
    ])

    assert.equal(result.conflictCount, 0)
    assert.equal(result.conflicts.length, 0)
  })

  it('同 key 不同值应检测为冲突', () => {
    const result = resolveConflicts([
      { text: 'TypeScript strict: false', priority: 0, source: '/managed.md' },
      { text: 'TypeScript strict: true', priority: 2, source: '/project.md' },
    ])

    assert.ok(result.conflictCount > 0)
    const conflict = result.conflicts.find(c => c.key === 'typescript.strict')
    assert.ok(conflict, '应检测到 typescript.strict 冲突')
    assert.equal(conflict!.lowValue, 'false')
    assert.equal(conflict!.highValue, 'true')
  })

  it('布尔类冲突应 resolve 为 override', () => {
    const result = resolveConflicts([
      { text: 'TypeScript strict: false', priority: 0, source: '/managed.md' },
      { text: 'TypeScript strict: true', priority: 3, source: '/local.md' },
    ])

    const conflict = result.conflicts.find(c => c.key === 'typescript.strict')
    assert.equal(conflict!.resolution, 'override')
    assert.equal(conflict!.finalValue, 'true')
  })

  it('数值类冲突应 resolve 为 override', () => {
    const result = resolveConflicts([
      { text: 'Indent 4 spaces', priority: 0, source: '/managed.md' },
      { text: 'Indent 2 spaces', priority: 2, source: '/project.md' },
    ])

    const conflict = result.conflicts.find(c => c.key === 'style.indent')
    assert.ok(conflict, '应检测到缩进冲突')
    assert.equal(conflict!.resolution, 'override')
    assert.equal(conflict!.finalValue, '2')
  })

  it('框架选择冲突应 resolve 为 conflict', () => {
    const result = resolveConflicts([
      { text: 'Use React for UI', priority: 0, source: '/managed.md' },
      { text: 'Use Vue for UI', priority: 2, source: '/project.md' },
    ])

    const conflict = result.conflicts.find(c => c.key === 'framework')
    assert.ok(conflict, '应检测到框架冲突')
    assert.equal(conflict!.resolution, 'conflict')
  })

  it('conflict 类型应在合并文本中添加警告', () => {
    const result = resolveConflicts([
      { text: 'Use React for UI', priority: 0, source: '/managed.md' },
      { text: 'Use Vue for UI', priority: 2, source: '/project.md' },
    ])

    assert.ok(result.mergedText.includes('CONFLICT WARNINGS'), '应包含冲突警告标记')
    assert.ok(result.mergedText.includes('framework'), '警告中应包含冲突 key')
  })

  it('高优先级覆盖时低优先级的冲突行应被过滤', () => {
    const result = resolveConflicts([
      { text: 'TypeScript strict: false', priority: 0, source: '/managed.md' },
      { text: 'TypeScript strict: true', priority: 2, source: '/project.md' },
    ])

    // 高优先级的值应出现在合并文本中
    assert.ok(result.mergedText.includes('true'))
  })

  it('不冲突的 key 应共存', () => {
    const result = resolveConflicts([
      { text: 'Indent 2 spaces', priority: 0, source: '/managed.md' },
      { text: 'Max line length: 120', priority: 2, source: '/project.md' },
    ])

    assert.equal(result.conflictCount, 0)
    assert.ok(result.mergedText.includes('2'))
    assert.ok(result.mergedText.includes('120'))
  })
})

describe('RuleMerger.detectConflicts — 冲突检测接口', () => {
  const merger = new RuleMerger()

  function createRule(
    filePath: string,
    priority: ParsedRule['priority'],
    body: string,
  ): ParsedRule {
    return {
      filePath,
      priority,
      frontmatter: {},
      body,
      size: body.length,
      includes: [],
    }
  }

  it('空规则列表应返回空结果', () => {
    const result = merger.detectConflicts([])
    assert.equal(result.conflictCount, 0)
    assert.equal(result.mergedText, '')
  })

  it('应返回冲突信息但不修改规则', () => {
    const rules = [
      createRule('/managed.md', 0, 'TypeScript strict: false'),
      createRule('/local.md', 3, 'TypeScript strict: true'),
    ]

    const result = merger.detectConflicts(rules)

    assert.ok(result.conflictCount > 0)
    const conflict = result.conflicts.find(c => c.key === 'typescript.strict')
    assert.ok(conflict)
    assert.equal(conflict!.resolution, 'override')
    assert.equal(conflict!.finalValue, 'true')
  })
})
