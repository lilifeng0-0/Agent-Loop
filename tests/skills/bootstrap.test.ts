/**
 * Bootstrap 启动引导单元测试
 *
 * 测试内容：
 * - bootstrap：完整启动流程（扫描→注册→配置→返回 Registry）
 * - 内置 Skill 优先注册
 * - 用户 Skill 目录不存在时正常启动
 * - 配置文件不存在时正常启动
 * - 配置文件存在时正确应用
 * - 用户 Skill 与内置 Skill ID 冲突处理
 */

import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import * as path from 'node:path'
import * as os from 'node:os'
import { bootstrap } from '../../src/skills/bootstrap.js'

// ─── 辅助函数 ──────────────────────────────────────────────

/** 创建临时目录 */
async function createTempDir(prefix: string): Promise<string> {
  return mkdir(path.join(os.tmpdir()!, `${prefix}-${Date.now()}`), { recursive: true }) as Promise<string>
}

/** 在指定目录下创建 Skill 子目录和 SKILL.md */
async function createSkillDir(
  baseDir: string,
  skillId: string,
  skillMdContent: string,
  extraFiles: Record<string, string> = {},
): Promise<string> {
  const skillDir = path.join(baseDir, skillId)
  await mkdir(skillDir, { recursive: true })
  await writeFile(path.join(skillDir, 'SKILL.md'), skillMdContent, 'utf-8')
  for (const [name, content] of Object.entries(extraFiles)) {
    const filePath = path.join(skillDir, name)
    const dir = path.dirname(filePath)
    await mkdir(dir, { recursive: true })
    await writeFile(filePath, content, 'utf-8')
  }
  return skillDir
}

/** 含 front matter 的 SKILL.md 模板 */
function skillMd(
  id: string,
  label: string,
  description: string,
  type: 'prompt' | 'rules' = 'prompt',
): string {
  return `---
id: ${id}
version: 1
type: ${type}
label: ${label}
description: ${description}
category: strategy
---

# ${label}
`
}

// ─── 测试 ──────────────────────────────────────────────────

describe('bootstrap', () => {
  let tempBaseDir: string

  beforeEach(async () => {
    tempBaseDir = await createTempDir('bootstrap-test')
  })

  afterEach(async () => {
    await rm(tempBaseDir, { recursive: true, force: true })
  })

  it('完整启动流程应返回 SkillRegistryImpl 实例', async () => {
    // 创建 skills 目录和内置 Skill
    const skillsDir = path.join(tempBaseDir, 'skills')
    await createSkillDir(skillsDir, 'compression', skillMd('compression', '压缩', '压缩上下文窗口'))

    const registry = await bootstrap(tempBaseDir)

    assert.ok(registry)
    assert.equal(typeof registry.get, 'function')
    assert.equal(typeof registry.list, 'function')
    assert.equal(typeof registry.listAvailable, 'function')
  })

  it('内置 Skill 应正确注册', async () => {
    const skillsDir = path.join(tempBaseDir, 'skills')
    await createSkillDir(skillsDir, 'compression', skillMd('compression', '压缩', '压缩上下文窗口'))
    await createSkillDir(skillsDir, 'error-recovery', skillMd('error-recovery', '错误恢复', '错误检测与恢复'))

    const registry = await bootstrap(tempBaseDir)

    const skill = registry.get('compression')
    assert.equal(skill.id, 'compression')

    const skill2 = registry.get('error-recovery')
    assert.equal(skill2.id, 'error-recovery')
  })

  it('用户 Skill 目录不存在时应正常启动', async () => {
    // 只创建 skills 目录
    const skillsDir = path.join(tempBaseDir, 'skills')
    await createSkillDir(skillsDir, 'compression', skillMd('compression', '压缩', '压缩上下文窗口'))

    // 不创建 user-skills 目录
    const registry = await bootstrap(tempBaseDir)

    assert.ok(registry)
    assert.equal(registry.listAvailable().length, 1)
  })

  it('配置文件不存在时应正常启动', async () => {
    const skillsDir = path.join(tempBaseDir, 'skills')
    await createSkillDir(skillsDir, 'compression', skillMd('compression', '压缩', '压缩上下文窗口'))

    // 不创建 skill-registry.json
    const registry = await bootstrap(tempBaseDir)

    assert.ok(registry)
    assert.equal(registry.listAvailable().length, 1)
  })

  it('配置文件存在时应正确应用 disabled 配置', async () => {
    const skillsDir = path.join(tempBaseDir, 'skills')
    await createSkillDir(skillsDir, 'compression', skillMd('compression', '压缩', '压缩上下文窗口'))
    await createSkillDir(skillsDir, 'error-recovery', skillMd('error-recovery', '错误恢复', '错误检测与恢复'))

    // 创建配置文件，禁用 error-recovery
    const configPath = path.join(tempBaseDir, 'skill-registry.json')
    await writeFile(configPath, JSON.stringify({
      version: 1,
      skills: {
        'error-recovery': { disabled: true },
      },
    }, null, 2), 'utf-8')

    const registry = await bootstrap(tempBaseDir)

    // error-recovery 应被禁用
    assert.throws(
      () => registry.get('error-recovery'),
      /Skill is disabled/,
    )
    // compression 应正常
    const skill = registry.get('compression')
    assert.equal(skill.id, 'compression')
  })

  it('配置文件存在时应正确应用 label 覆盖', async () => {
    const skillsDir = path.join(tempBaseDir, 'skills')
    await createSkillDir(skillsDir, 'compression', skillMd('compression', '压缩', '压缩上下文窗口'))

    // 创建配置文件，覆盖 label
    const configPath = path.join(tempBaseDir, 'skill-registry.json')
    await writeFile(configPath, JSON.stringify({
      version: 1,
      skills: {
        compression: { label: '上下文压缩' },
      },
    }, null, 2), 'utf-8')

    const registry = await bootstrap(tempBaseDir)

    const entry = registry.listEntries().get('compression')
    assert.equal(entry?.manifest.label, '上下文压缩')
  })

  it('用户 Skill 与内置 Skill ID 冲突时默认阻止', async () => {
    // 创建内置 Skill
    const skillsDir = path.join(tempBaseDir, 'skills')
    await createSkillDir(skillsDir, 'compression', skillMd('compression', '压缩', '内置压缩'))

    // 创建用户 Skill（同名 ID）
    const userSkillsDir = path.join(tempBaseDir, 'user-skills')
    await createSkillDir(userSkillsDir, 'compression', skillMd('compression', '自定义压缩', '用户自定义压缩'))

    const registry = await bootstrap(tempBaseDir)

    // 内置 Skill 应保持不变
    const entry = registry.listEntries().get('compression')
    assert.equal(entry?.source, 'builtin')
    assert.equal(entry?.manifest.label, '压缩')
  })

  it('配置允许覆盖时用户 Skill 可替换内置 Skill', async () => {
    // bootstrap 时序：先注册内置 Skill → 加载配置（含 override） → 注册用户 Skill
    // 配置中的 override: true 在用户 Skill 注册之前已生效，
    // 因此用户 Skill 可以成功覆盖同名内置 Skill。

    // 创建内置 Skill
    const skillsDir = path.join(tempBaseDir, 'skills')
    await createSkillDir(skillsDir, 'compression', skillMd('compression', '压缩', '内置压缩'))

    // 创建用户 Skill（同名 ID）
    const userSkillsDir = path.join(tempBaseDir, 'user-skills')
    await createSkillDir(userSkillsDir, 'compression', skillMd('compression', '自定义压缩', '用户自定义压缩'))

    // 创建配置文件，允许覆盖
    const configPath = path.join(tempBaseDir, 'skill-registry.json')
    await writeFile(configPath, JSON.stringify({
      version: 1,
      skills: {
        compression: { override: true },
      },
    }, null, 2), 'utf-8')

    const registry = await bootstrap(tempBaseDir)

    // 配置 override: true 在用户 Skill 注册之前已生效，
    // 用户 Skill 成功覆盖内置 Skill
    const entry = registry.listEntries().get('compression')
    assert.equal(entry?.source, 'user')
    assert.equal(entry?.manifest.label, '自定义压缩')
  })

  it('用户 Skill 应正确注册', async () => {
    // 创建内置 Skill
    const skillsDir = path.join(tempBaseDir, 'skills')
    await createSkillDir(skillsDir, 'compression', skillMd('compression', '压缩', '压缩上下文窗口'))

    // 创建用户 Skill（不同 ID）
    const userSkillsDir = path.join(tempBaseDir, 'user-skills')
    await createSkillDir(userSkillsDir, 'my-custom-skill', skillMd('my-custom-skill', '自定义', '我的自定义 Skill'))

    const registry = await bootstrap(tempBaseDir)

    // 两个 Skill 都应注册成功
    assert.equal(registry.listAvailable().length, 2)
    assert.ok(registry.listEntries().get('compression'))
    assert.ok(registry.listEntries().get('my-custom-skill'))
  })

  it('listAvailable 应返回所有可用 Skill（不含禁用的）', async () => {
    const skillsDir = path.join(tempBaseDir, 'skills')
    await createSkillDir(skillsDir, 'compression', skillMd('compression', '压缩', '压缩上下文窗口'))
    await createSkillDir(skillsDir, 'error-recovery', skillMd('error-recovery', '错误恢复', '错误检测与恢复'))
    await createSkillDir(skillsDir, 'tool-execution', skillMd('tool-execution', '工具执行', '执行工具调用'))

    // 创建配置文件，禁用 error-recovery
    const configPath = path.join(tempBaseDir, 'skill-registry.json')
    await writeFile(configPath, JSON.stringify({
      version: 1,
      skills: {
        'error-recovery': { disabled: true },
      },
    }, null, 2), 'utf-8')

    const registry = await bootstrap(tempBaseDir)

    const available = registry.listAvailable()
    assert.equal(available.length, 2)
    const availableIds = available.map(e => e.manifest.id)
    assert.ok(availableIds.includes('compression'))
    assert.ok(availableIds.includes('tool-execution'))
    assert.ok(!availableIds.includes('error-recovery'))
  })

  it('空 skills 目录应返回空的 Registry', async () => {
    // 创建空的 skills 目录
    await mkdir(path.join(tempBaseDir, 'skills'), { recursive: true })

    const registry = await bootstrap(tempBaseDir)

    assert.ok(registry)
    assert.equal(registry.listAvailable().length, 0)
    assert.equal(registry.list().size, 0)
  })

  it('配置文件格式错误时应正常启动', async () => {
    const skillsDir = path.join(tempBaseDir, 'skills')
    await createSkillDir(skillsDir, 'compression', skillMd('compression', '压缩', '压缩上下文窗口'))

    // 创建格式错误的配置文件
    const configPath = path.join(tempBaseDir, 'skill-registry.json')
    await writeFile(configPath, '{ invalid json }', 'utf-8')

    const registry = await bootstrap(tempBaseDir)

    // 应正常启动，忽略配置文件
    assert.ok(registry)
    assert.equal(registry.listAvailable().length, 1)
  })

  it('内置 Skill 应优先于用户 Skill 注册', async () => {
    // 创建内置 Skill
    const skillsDir = path.join(tempBaseDir, 'skills')
    await createSkillDir(skillsDir, 'builtin-skill', skillMd('builtin-skill', '内置', '内置 Skill'))

    // 创建用户 Skill
    const userSkillsDir = path.join(tempBaseDir, 'user-skills')
    await createSkillDir(userSkillsDir, 'user-skill', skillMd('user-skill', '用户', '用户 Skill'))

    const registry = await bootstrap(tempBaseDir)

    // 两个 Skill 都应注册
    const builtinEntry = registry.listEntries().get('builtin-skill')
    const userEntry = registry.listEntries().get('user-skill')

    assert.equal(builtinEntry?.source, 'builtin')
    assert.equal(userEntry?.source, 'user')
  })
})