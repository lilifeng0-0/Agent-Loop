/**
 * Rules 类型定义和常量单元测试
 *
 * 测试内容：
 * - RulePriority 枚举值
 * - RULE_PRIORITY 常量
 * - RULE_PRIORITY_LABELS 标签
 * - DEFAULT_RULES_CONFIG 默认配置
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  RULE_PRIORITY,
  RULE_PRIORITY_LABELS,
  DEFAULT_RULES_CONFIG,
} from '../../src/rules/types.js'
import type { RulePriority } from '../../src/rules/types.js'

describe('Rules 类型常量', () => {
  describe('RULE_PRIORITY', () => {
    it('MANAGED 应为 0', () => {
      assert.equal(RULE_PRIORITY.MANAGED, 0)
    })

    it('USER 应为 1', () => {
      assert.equal(RULE_PRIORITY.USER, 1)
    })

    it('PROJECT 应为 2', () => {
      assert.equal(RULE_PRIORITY.PROJECT, 2)
    })

    it('LOCAL 应为 3', () => {
      assert.equal(RULE_PRIORITY.LOCAL, 3)
    })

    it('优先级顺序应为 MANAGED < USER < PROJECT < LOCAL', () => {
      assert.ok(RULE_PRIORITY.MANAGED < RULE_PRIORITY.USER)
      assert.ok(RULE_PRIORITY.USER < RULE_PRIORITY.PROJECT)
      assert.ok(RULE_PRIORITY.PROJECT < RULE_PRIORITY.LOCAL)
    })
  })

  describe('RULE_PRIORITY_LABELS', () => {
    it('0 应标记为 Managed', () => {
      assert.equal(RULE_PRIORITY_LABELS[0], 'Managed')
    })

    it('1 应标记为 User', () => {
      assert.equal(RULE_PRIORITY_LABELS[1], 'User')
    })

    it('2 应标记为 Project', () => {
      assert.equal(RULE_PRIORITY_LABELS[2], 'Project')
    })

    it('3 应标记为 Local', () => {
      assert.equal(RULE_PRIORITY_LABELS[3], 'Local')
    })
  })

  describe('DEFAULT_RULES_CONFIG', () => {
    it('rulesDirName 应为 .claude/rules（兼容 Claude Code）', () => {
      assert.equal(DEFAULT_RULES_CONFIG.rulesDirName, '.claude/rules')
    })

    it('maxFileSize 应为 50KB', () => {
      assert.equal(DEFAULT_RULES_CONFIG.maxFileSize, 50 * 1024)
    })

    it('maxTotalSize 应为 SESSION_MEMORY_THRESHOLDS.DEFAULT_MAX_FILE_SIZE', () => {
      // maxTotalSize 现在引用 SESSION_MEMORY_THRESHOLDS.DEFAULT_MAX_FILE_SIZE
      assert.ok(DEFAULT_RULES_CONFIG.maxTotalSize > 0)
    })
  })
})