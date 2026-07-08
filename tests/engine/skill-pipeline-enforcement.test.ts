/**
 * skill-pipeline EnforcementOutput 单元测试
 *
 * 测试内容：
 * - isEnforcementOutput 类型守卫
 * - validateSkillOutput 处理 EnforcementOutput
 * - validateSkillOutput 兼容性（PermissionSkillOutput / MessagesSkillOutput）
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  isEnforcementOutput,
  validateSkillOutput,
  isPermissionOutput,
} from '../../src/engine/skill-pipeline.js'
import type { EnforcementOutput, PermissionSkillOutput, MessagesSkillOutput } from '../../src/engine/skill-pipeline.js'

// ─── 测试 ──────────────────────────────────────────────────

describe('isEnforcementOutput 类型守卫', () => {
  it('有效的 EnforcementOutput 应返回 true', () => {
    const output: EnforcementOutput = { decision: 'allow', reason: 'ok' }
    assert.equal(isEnforcementOutput(output), true)
  })

  it('decision=deny 的 EnforcementOutput 应返回 true', () => {
    const output: EnforcementOutput = { decision: 'deny', reason: 'blocked' }
    assert.equal(isEnforcementOutput(output), true)
  })

  it('decision=confirm 的 EnforcementOutput 应返回 true', () => {
    const output: EnforcementOutput = { decision: 'confirm', reason: 'needs approval' }
    assert.equal(isEnforcementOutput(output), true)
  })

  it('decision=modify 的 EnforcementOutput 应返回 true', () => {
    const output: EnforcementOutput = { decision: 'modify', reason: 'sanitized', modifiedData: { cmd: 'ls' } }
    assert.equal(isEnforcementOutput(output), true)
  })

  it('包含额外字段的 EnforcementOutput 应返回 true', () => {
    const output = { decision: 'allow', reason: 'ok', blockedItems: ['rm'], extra: 'field' }
    assert.equal(isEnforcementOutput(output), true)
  })

  it('缺少 decision 字段应返回 false', () => {
    const output = { reason: 'no decision' }
    assert.equal(isEnforcementOutput(output), false)
  })

  it('null 应返回 false', () => {
    assert.equal(isEnforcementOutput(null), false)
  })

  it('字符串应返回 false', () => {
    assert.equal(isEnforcementOutput('allow'), false)
  })

  it('空对象应返回 false', () => {
    assert.equal(isEnforcementOutput({}), false)
  })

  it('undefined 应返回 false', () => {
    assert.equal(isEnforcementOutput(undefined), false)
  })

  it('数字应返回 false', () => {
    assert.equal(isEnforcementOutput(42), false)
  })

  it('数组应返回 false', () => {
    assert.equal(isEnforcementOutput([1, 2, 3]), false)
  })

  // P0 #9 修复：非法 decision 值应返回 false
  it('非法 decision 值应返回 false（安全默认值）', () => {
    assert.equal(isEnforcementOutput({ decision: 'hack', reason: 'bypass' }), false)
    assert.equal(isEnforcementOutput({ decision: '', reason: 'empty' }), false)
    assert.equal(isEnforcementOutput({ decision: 'ALLOW', reason: 'uppercase' }), false)
    assert.equal(isEnforcementOutput({ decision: 123, reason: 'number' }), false)
    assert.equal(isEnforcementOutput({ decision: null, reason: 'null' }), false)
    assert.equal(isEnforcementOutput({ decision: undefined, reason: 'undefined' }), false)
  })
})

describe('validateSkillOutput 处理 EnforcementOutput', () => {
  it('decision=allow 的 EnforcementOutput 应透传', () => {
    const enforcementOutput: EnforcementOutput = {
      decision: 'allow',
      reason: 'all checks passed',
    }

    const result = validateSkillOutput('script-guard', enforcementOutput)

    // EnforcementOutput 被透传，应包含 decision 字段
    const obj = result as Record<string, unknown>
    assert.equal(obj.decision, 'allow')
    assert.equal(obj.reason, 'all checks passed')
  })

  it('decision=deny 的 EnforcementOutput 应透传', () => {
    const enforcementOutput: EnforcementOutput = {
      decision: 'deny',
      reason: 'dangerous operation detected',
      blockedItems: ['rm -rf /'],
    }

    const result = validateSkillOutput('script-guard', enforcementOutput)

    const obj = result as Record<string, unknown>
    assert.equal(obj.decision, 'deny')
    assert.equal(obj.reason, 'dangerous operation detected')
    assert.deepEqual(obj.blockedItems, ['rm -rf /'])
  })

  it('decision=modify 的 EnforcementOutput 应透传', () => {
    const enforcementOutput: EnforcementOutput = {
      decision: 'modify',
      reason: 'command sanitized',
      modifiedData: { command: 'ls -la' },
    }

    const result = validateSkillOutput('script-guard', enforcementOutput)

    const obj = result as Record<string, unknown>
    assert.equal(obj.decision, 'modify')
    assert.ok(obj.modifiedData)
    assert.deepEqual((obj.modifiedData as Record<string, unknown>).command, 'ls -la')
  })

  it('decision=confirm 的 EnforcementOutput 应透传', () => {
    const enforcementOutput: EnforcementOutput = {
      decision: 'confirm',
      reason: 'requires user approval',
    }

    const result = validateSkillOutput('script-guard', enforcementOutput)

    const obj = result as Record<string, unknown>
    assert.equal(obj.decision, 'confirm')
    assert.equal(obj.reason, 'requires user approval')
  })

  it('EnforcementOutput 不受 skillId 影响', () => {
    const enforcementOutput: EnforcementOutput = {
      decision: 'allow',
      reason: 'test',
    }

    // 即使 skillId 是 'permission'，EnforcementOutput 也应透传
    const result = validateSkillOutput('permission', enforcementOutput)

    const obj = result as Record<string, unknown>
    assert.equal(obj.decision, 'allow')
  })
})

describe('validateSkillOutput 兼容性', () => {
  it('PermissionSkillOutput 仍应正确处理', () => {
    const permOutput: PermissionSkillOutput = {
      allowed: ['bash', 'read'],
      confirmRequired: ['write'],
      denied: ['rm'],
    }

    const result = validateSkillOutput('permission', permOutput)

    assert.ok(isPermissionOutput(result as PermissionSkillOutput | MessagesSkillOutput))
    const perm = result as PermissionSkillOutput
    assert.deepEqual(perm.allowed, ['bash', 'read'])
    assert.deepEqual(perm.confirmRequired, ['write'])
    assert.deepEqual(perm.denied, ['rm'])
  })

  it('MessagesSkillOutput 仍应正确处理', () => {
    const msgOutput: MessagesSkillOutput = {
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'hello' }] },
      ],
    }

    const result = validateSkillOutput('compression', msgOutput)

    const msg = result as MessagesSkillOutput
    assert.ok(msg.messages)
    assert.equal(msg.messages!.length, 1)
  })

  it('blast-radius-permission 的 PermissionSkillOutput 应正确处理', () => {
    const permOutput: PermissionSkillOutput = {
      allowed: ['bash'],
      confirmRequired: ['write'],
      denied: ['rm'],
    }

    const result = validateSkillOutput('blast-radius-permission', permOutput)

    assert.ok(isPermissionOutput(result as PermissionSkillOutput | MessagesSkillOutput))
    const perm = result as PermissionSkillOutput
    assert.deepEqual(perm.allowed, ['bash'])
    assert.deepEqual(perm.confirmRequired, ['write'])
    assert.deepEqual(perm.denied, ['rm'])
  })

  it('非 EnforcementOutput 的输出不受影响', () => {
    // 一个既不是 EnforcementOutput 也不是 PermissionSkillOutput 的普通对象
    const customOutput = {
      customField: 'value',
      count: 42,
    }

    const result = validateSkillOutput('custom-skill', customOutput)

    const obj = result as Record<string, unknown>
    assert.equal(obj.customField, 'value')
    assert.equal(obj.count, 42)
  })

  it('null 输入对 permission skill 应返回安全默认值', () => {
    const result = validateSkillOutput('permission', null)

    assert.ok(isPermissionOutput(result as PermissionSkillOutput | MessagesSkillOutput))
    const perm = result as PermissionSkillOutput
    assert.deepEqual(perm.allowed, [])
    assert.deepEqual(perm.confirmRequired, ['*'])
    assert.deepEqual(perm.denied, [])
  })

  it('null 输入对非 permission skill 应返回空对象', () => {
    const result = validateSkillOutput('compression', null)

    assert.deepEqual(result, {})
  })

  it('blast-radius-permission 的空 allowed + 空 confirmRequired 应默认全部需确认', () => {
    const permOutput = {
      allowed: [],
      confirmRequired: [],
      denied: [],
    }

    const result = validateSkillOutput('blast-radius-permission', permOutput)

    assert.ok(isPermissionOutput(result as PermissionSkillOutput | MessagesSkillOutput))
    const perm = result as PermissionSkillOutput
    // 空 allowed + 空 confirmRequired → 默认 confirmRequired: ['*']
    assert.deepEqual(perm.confirmRequired, ['*'])
  })
})