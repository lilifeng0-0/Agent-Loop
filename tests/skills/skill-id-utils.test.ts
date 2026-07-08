/**
 * SkillId 工具函数单元测试
 *
 * 测试内容：
 * - isValidSkillId：合法 ID、非法 ID（含空格/大写/特殊字符）、系统保留前缀、边界长度
 * - kebabToCamel：标准转换、无短横线、多个短横线
 * - camelToKebab：标准转换、无大写、连续大写
 * - SUBTYPE_EXCEPTIONS：compression→compress、message-postprocess→postProcess
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  isValidSkillId,
  kebabToCamel,
  camelToKebab,
  SUBTYPE_EXCEPTIONS,
  SKILL_ID_PATTERN,
  SYSTEM_RESERVED_PREFIX,
} from '../../src/skills/skill-id-utils.js'

// ─── isValidSkillId ──────────────────────────────────────────

describe('isValidSkillId', () => {
  it('合法的 kebab-case ID 应返回 true', () => {
    assert.equal(isValidSkillId('compression'), true)
    assert.equal(isValidSkillId('error-recovery'), true)
    assert.equal(isValidSkillId('tool-execution'), true)
    assert.equal(isValidSkillId('prompt-optimize'), true)
    assert.equal(isValidSkillId('context-hygiene-system'), true)
  })

  it('纯数字开头的 ID 应返回 true', () => {
    assert.equal(isValidSkillId('2fa-verify'), true)
    assert.equal(isValidSkillId('3d-render'), true)
  })

  it('单个字符的 ID 应返回 true', () => {
    assert.equal(isValidSkillId('a'), true)
    assert.equal(isValidSkillId('x'), true)
  })

  it('含空格的 ID 应返回 false', () => {
    assert.equal(isValidSkillId('invalid name'), false)
    assert.equal(isValidSkillId('hello world'), false)
  })

  it('含大写字母的 ID 应返回 false', () => {
    assert.equal(isValidSkillId('Compression'), false)
    assert.equal(isValidSkillId('ErrorRecovery'), false)
    assert.equal(isValidSkillId('error-Recovery'), false)
  })

  it('含特殊字符的 ID 应返回 false', () => {
    assert.equal(isValidSkillId('invalid!'), false)
    assert.equal(isValidSkillId('skill@home'), false)
    assert.equal(isValidSkillId('test#1'), false)
  })

  it('系统保留前缀 system- 应返回 false', () => {
    assert.equal(isValidSkillId('system-admin'), false)
    assert.equal(isValidSkillId('system-debug'), false)
    assert.equal(isValidSkillId('system-'), false)
  })

  it('以连字符开头的 ID 应返回 false', () => {
    assert.equal(isValidSkillId('-leading'), false)
    assert.equal(isValidSkillId('--double'), false)
  })

  it('空字符串应返回 false', () => {
    assert.equal(isValidSkillId(''), false)
  })

  it('超过 64 字符的 ID 应返回 false', () => {
    const longId = 'a'.repeat(65)
    assert.equal(isValidSkillId(longId), false)
  })

  it('恰好 64 字符的 ID 应返回 true', () => {
    const id64 = 'a'.repeat(64)
    assert.equal(isValidSkillId(id64), true)
  })

  it('以下划线开头的 ID 应返回 false', () => {
    assert.equal(isValidSkillId('_private'), false)
  })
})

// ─── kebabToCamel ────────────────────────────────────────────

describe('kebabToCamel', () => {
  it('标准 kebab-case 转换', () => {
    assert.equal(kebabToCamel('error-recovery'), 'errorRecovery')
    assert.equal(kebabToCamel('tool-execution'), 'toolExecution')
    assert.equal(kebabToCamel('system-prompt'), 'systemPrompt')
  })

  it('无短横线时保持不变', () => {
    assert.equal(kebabToCamel('compression'), 'compression')
    assert.equal(kebabToCamel('permission'), 'permission')
  })

  it('多个短横线的转换', () => {
    assert.equal(kebabToCamel('context-hygiene-system'), 'contextHygieneSystem')
    assert.equal(kebabToCamel('multi-agent-orchestration'), 'multiAgentOrchestration')
    assert.equal(kebabToCamel('a-b-c-d'), 'aBCD')
  })

  it('空字符串应返回空字符串', () => {
    assert.equal(kebabToCamel(''), '')
  })
})

// ─── camelToKebab ────────────────────────────────────────────

describe('camelToKebab', () => {
  it('标准 camelCase 转换', () => {
    assert.equal(camelToKebab('errorRecovery'), 'error-recovery')
    assert.equal(camelToKebab('toolExecution'), 'tool-execution')
    assert.equal(camelToKebab('systemPrompt'), 'system-prompt')
  })

  it('无大写字母时保持不变', () => {
    assert.equal(camelToKebab('compression'), 'compression')
    assert.equal(camelToKebab('permission'), 'permission')
  })

  it('多个大写字母的转换', () => {
    assert.equal(camelToKebab('contextHygieneSystem'), 'context-hygiene-system')
    assert.equal(camelToKebab('multiAgentOrchestration'), 'multi-agent-orchestration')
  })

  it('空字符串应返回空字符串', () => {
    assert.equal(camelToKebab(''), '')
  })

  it('连续大写字母的转换', () => {
    // camelToKebab 对连续大写字母的处理：每个大写字母前插入连字符
    assert.equal(camelToKebab('XMLParser'), '-x-m-l-parser')
  })
})

// ─── SUBTYPE_EXCEPTIONS ──────────────────────────────────────

describe('SUBTYPE_EXCEPTIONS', () => {
  it('compression 应映射到 compress', () => {
    assert.equal(SUBTYPE_EXCEPTIONS['compression'], 'compress')
  })

  it('message-postprocess 应映射到 postProcess', () => {
    assert.equal(SUBTYPE_EXCEPTIONS['message-postprocess'], 'postProcess')
  })

  it('不存在的键应返回 undefined', () => {
    assert.equal(SUBTYPE_EXCEPTIONS['error-recovery'], undefined)
    assert.equal(SUBTYPE_EXCEPTIONS['nonexistent'], undefined)
  })
})

// ─── 常量导出 ────────────────────────────────────────────────

describe('导出常量', () => {
  it('SKILL_ID_PATTERN 应为正则表达式', () => {
    assert.ok(SKILL_ID_PATTERN instanceof RegExp)
  })

  it('SYSTEM_RESERVED_PREFIX 应为 system-', () => {
    assert.equal(SYSTEM_RESERVED_PREFIX, 'system-')
  })

  it('SKILL_ID_PATTERN 应匹配合法 ID', () => {
    assert.ok(SKILL_ID_PATTERN.test('compression'))
    assert.ok(SKILL_ID_PATTERN.test('error-recovery'))
    assert.ok(!SKILL_ID_PATTERN.test('System-Admin'))
  })
})

// ─── 往返转换一致性 ──────────────────────────────────────────

describe('kebabToCamel 与 camelToKebab 往返转换', () => {
  it('kebab→camel→kebab 应还原为原始值（标准 kebab-case）', () => {
    const ids = ['error-recovery', 'tool-execution', 'system-prompt', 'compression']
    for (const id of ids) {
      assert.equal(camelToKebab(kebabToCamel(id)), id)
    }
  })
})