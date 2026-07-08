/**
 * 存储层集成测试
 *
 * 测试 Skill 的读写和版本管理：
 * 1. 写入 SKILL.md → 读取 → 验证内容一致
 * 2. 保存版本 → 获取活跃版本 → 验证版本号
 */

import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import { SkillReader } from '../src/storage/skill-reader.js'
import { SkillWriter } from '../src/storage/skill-writer.js'
import { VersionStore } from '../src/storage/version-store.js'
import type { ParsedSkill } from '../src/storage/skill-reader.js'
import type { SkillVersion } from '../src/types/version.js'
import type { SkillId } from '../src/types/skill.js'
import type { SkillPatch, PatchValidation } from '../src/types/patch.js'

/** 创建临时目录 */
function createTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'skill-canvas-test-'))
}

/** 递归删除目录 */
function removeDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true })
}

/** 创建测试用的 ParsedSkill */
function createTestSkill(): ParsedSkill {
  return {
    id: 'compression',
    version: 1,
    description: '管理对话上下文窗口，防止超出 token 限制。',
    subResources: [
      'strategies/budget.md',
      'strategies/snip.md',
      'strategies/micro-compact.md',
    ],
    params: {
      budgetThreshold: 30000,
      snipKeepHead: 3,
      snipKeepTail: 47,
    },
    strategyContent: '1. token < 50% → 不压缩\n2. token 50-80% → budget + snip\n3. token > 80% → + micro compact',
    rawContent: '',
  }
}

/** 创建测试用的 SkillVersion */
function createTestVersion(version: number, status: SkillVersion['status'] = 'active'): SkillVersion {
  return {
    skillId: 'compression',
    version,
    parentVersion: version > 1 ? version - 1 : undefined,
    createdAt: Date.now(),
    metrics: {
      successRate: 0.9,
      avgDuration: 50,
      avgTokenCost: 1000,
      sampleSize: 10,
      lastUpdated: Date.now(),
    },
    status,
  }
}

/** 创建测试用的 Patch */
function createTestPatch(baseVersion: number): SkillPatch {
  return {
    id: `test-patch-${baseVersion}`,
    skillId: 'compression',
    baseVersion,
    type: 'parameter-update',
    changes: [{
      path: 'skills/compression/SKILL.md#参数',
      operation: 'replace',
      oldValue: null,
      newValue: { budgetThreshold: 40000 },
      description: '调整预算阈值',
    }],
    editMagnitude: 0.2,
    diagnosis: {
      id: `test-diagnosis-${baseVersion}`,
      skillId: 'compression',
      problem: '压缩阈值配置不当',
      category: 'threshold-misconfigured',
      severity: 3,
      suggestedFix: '调整压缩阈值',
      evidence: [],
      feedbackSignals: [],
    },
    createdAt: Date.now(),
  }
}

describe('存储层集成测试', () => {
  let tempDir: string

  beforeEach(() => {
    tempDir = createTempDir()
  })

  afterEach(() => {
    removeDir(tempDir)
  })

  describe('SkillReader + SkillWriter — 读写一致性', () => {
    it('写入 SKILL.md 后读取，内容应一致', async () => {
      const skillsDir = path.join(tempDir, 'skills')
      const writer = new SkillWriter(skillsDir)
      const reader = new SkillReader(skillsDir)

      const original = createTestSkill()

      // 写入
      await writer.write('compression', original)

      // 读取
      const read = await reader.read('compression')

      // 验证关键字段一致
      assert.equal(read.id, original.id, 'ID 应一致')
      assert.equal(read.version, original.version, '版本号应一致')
      assert.equal(read.description, original.description, '描述应一致')
      assert.deepEqual(read.subResources, original.subResources, '子资源应一致')
    })

    it('参数应正确读写', async () => {
      const skillsDir = path.join(tempDir, 'skills')
      const writer = new SkillWriter(skillsDir)
      const reader = new SkillReader(skillsDir)

      const original = createTestSkill()

      await writer.write('compression', original)
      const read = await reader.read('compression')

      // 验证参数
      assert.equal(read.params.budgetThreshold, original.params.budgetThreshold, 'budgetThreshold 应一致')
      assert.equal(read.params.snipKeepHead, original.params.snipKeepHead, 'snipKeepHead 应一致')
      assert.equal(read.params.snipKeepTail, original.params.snipKeepTail, 'snipKeepTail 应一致')
    })

    it('同步读写应一致', () => {
      const skillsDir = path.join(tempDir, 'skills')
      const writer = new SkillWriter(skillsDir)
      const reader = new SkillReader(skillsDir)

      const original = createTestSkill()

      writer.writeSync('compression', original)
      const read = reader.readSync('compression')

      assert.equal(read.id, original.id)
      assert.equal(read.version, original.version)
      assert.equal(read.description, original.description)
    })

    it('应支持子资源读写', async () => {
      const skillsDir = path.join(tempDir, 'skills')
      const writer = new SkillWriter(skillsDir)
      const reader = new SkillReader(skillsDir)

      // 先写入主文件
      const skill = createTestSkill()
      await writer.write('compression', skill)

      // 写入子资源
      const resourceContent = '# Budget Strategy\n\n截断过长的工具结果。'
      await writer.writeSubResource('compression', 'strategies/budget.md', resourceContent)

      // 读取子资源
      const resource = await reader.readSubResource('compression', 'strategies/budget.md')
      assert.equal(resource.path, 'strategies/budget.md')
      assert.ok(resource.content.includes('Budget Strategy'), '子资源内容应正确')
    })

    it('应检测 Skill 目录是否存在', async () => {
      const skillsDir = path.join(tempDir, 'skills')
      const writer = new SkillWriter(skillsDir)
      const reader = new SkillReader(skillsDir)

      // 写入前不存在
      const existsBefore = await reader.exists('compression')
      assert.equal(existsBefore, false, '写入前应不存在')

      // 写入后存在
      await writer.write('compression', createTestSkill())
      const existsAfter = await reader.exists('compression')
      assert.equal(existsAfter, true, '写入后应存在')
    })

    it('应列出所有 Skill 目录', async () => {
      const skillsDir = path.join(tempDir, 'skills')
      const writer = new SkillWriter(skillsDir)
      const reader = new SkillReader(skillsDir)

      // 写入多个 Skill
      await writer.write('compression', createTestSkill())
      await writer.write('error-recovery', {
        ...createTestSkill(),
        id: 'error-recovery',
        description: '错误恢复策略',
      })

      const skillDirs = await reader.listSkills()
      assert.ok(skillDirs.length >= 2, '应至少有 2 个 Skill 目录')
      assert.ok(skillDirs.includes('compression'), '应包含 compression')
      assert.ok(skillDirs.includes('error-recovery'), '应包含 error-recovery')
    })

    it('应支持应用 Patch', async () => {
      const skillsDir = path.join(tempDir, 'skills')
      const writer = new SkillWriter(skillsDir)
      const reader = new SkillReader(skillsDir)

      // 先写入初始 Skill
      await writer.write('compression', createTestSkill())

      // 应用 Patch
      const patch = createTestPatch(1)
      const updated = await writer.applyPatch('compression', patch)

      assert.equal(updated.id, 'compression')
      assert.equal(updated.version, 2, '版本号应递增')

      // 重新读取验证
      const read = await reader.read('compression')
      assert.equal(read.version, 2, '读取的版本号也应为 2')
    })
  })

  describe('VersionStore — 版本持久化', () => {
    it('保存版本后应能获取活跃版本号', async () => {
      const store = new VersionStore(tempDir)

      const version = createTestVersion(1)
      await store.saveVersion('compression', version)
      await store.setActiveVersion('compression', 1)

      const activeVersion = await store.getActiveVersion('compression')
      assert.equal(activeVersion, 1, '活跃版本号应为 1')
    })

    it('应能获取所有版本', async () => {
      const store = new VersionStore(tempDir)

      // 保存多个版本
      await store.saveVersion('compression', createTestVersion(1))
      await store.saveVersion('compression', createTestVersion(2, 'superseded'))
      await store.saveVersion('compression', createTestVersion(3))

      const versions = await store.getVersions('compression')
      assert.equal(versions.length, 3, '应有 3 个版本')
    })

    it('应支持版本回滚', async () => {
      const store = new VersionStore(tempDir)

      // 保存版本
      await store.saveVersion('compression', createTestVersion(1))
      await store.saveVersion('compression', createTestVersion(2))
      await store.setActiveVersion('compression', 2)

      // 回滚到 v1
      await store.rollback('compression', 1)

      const activeVersion = await store.getActiveVersion('compression')
      assert.equal(activeVersion, 1, '回滚后活跃版本应为 1')

      // 验证版本状态
      const versions = await store.getVersions('compression')
      const v1 = versions.find(v => v.version === 1)
      const v2 = versions.find(v => v.version === 2)

      assert.equal(v1!.status, 'active', 'v1 应为 active')
      assert.equal(v2!.status, 'superseded', 'v2 应为 superseded')
    })

    it('应支持决策历史持久化', async () => {
      const store = new VersionStore(tempDir)

      const history = {
        skillId: 'compression' as const,
        entries: [
          {
            version: 1,
            timestamp: Date.now(),
            diagnosis: {
              id: 'diag-1',
              skillId: 'compression' as const,
              problem: '压缩阈值配置不当',
              category: 'threshold-misconfigured' as const,
              severity: 3,
              suggestedFix: '调整压缩阈值',
              evidence: [],
              feedbackSignals: [],
            },
            patch: createTestPatch(0),
            evidence: [],
            result: {
              passed: true,
              score: 0.8,
              details: {
                replayResults: [],
                hasRegression: false,
                withinBudget: true,
              },
            },
          },
        ],
      }

      await store.saveDecisionHistory('compression', history)

      const loaded = await store.getDecisionHistory('compression')
      assert.equal(loaded.skillId, 'compression')
      assert.equal(loaded.entries.length, 1)
      assert.equal(loaded.entries[0]!.version, 1)
    })

    it('不存在的 Skill 应返回空结果', async () => {
      const store = new VersionStore(tempDir)

      const activeVersion = await store.getActiveVersion('nonexistent')
      assert.equal(activeVersion, undefined, '不存在的 Skill 活跃版本应为 undefined')

      const versions = await store.getVersions('nonexistent')
      assert.deepEqual(versions, [], '不存在的 Skill 版本列表应为空')

      const history = await store.getDecisionHistory('nonexistent')
      assert.equal(history.entries.length, 0, '不存在的 Skill 决策历史应为空')
    })
  })

  describe('完整存储流程', () => {
    it('应完成 Skill 写入 → 读取 → 版本保存 → 版本获取的完整流程', async () => {
      const skillsDir = path.join(tempDir, 'skills')
      const writer = new SkillWriter(skillsDir)
      const reader = new SkillReader(skillsDir)
      const versionStore = new VersionStore(tempDir)

      // 1. 写入初始 Skill
      const original = createTestSkill()
      await writer.write('compression', original)

      // 2. 读取验证
      const read = await reader.read('compression')
      assert.equal(read.id, original.id)

      // 3. 保存版本
      const version = createTestVersion(1)
      await versionStore.saveVersion('compression', version)
      await versionStore.setActiveVersion('compression', 1)

      // 4. 获取活跃版本
      const activeVersion = await versionStore.getActiveVersion('compression')
      assert.equal(activeVersion, 1)

      // 5. 应用 Patch（模拟进化）
      const patch = createTestPatch(1)
      const updated = await writer.applyPatch('compression', patch)

      // 6. 保存新版本
      const newVersion = createTestVersion(2)
      await versionStore.saveVersion('compression', newVersion)
      await versionStore.setActiveVersion('compression', 2)

      // 7. 验证新版本
      const newActiveVersion = await versionStore.getActiveVersion('compression')
      assert.equal(newActiveVersion, 2, '活跃版本应为 2')

      // 8. 验证读取的版本号
      const readUpdated = await reader.read('compression')
      assert.equal(readUpdated.version, 2, '读取的版本号应为 2')
    })
  })
})