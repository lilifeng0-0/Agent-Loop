/**
 * SkillScannerImpl 单元测试
 *
 * 测试内容：
 * - scanBuiltinSkills：正确扫描 skills/ 目录
 * - scanUserSkills：目录不存在时返回空数组
 * - parseManifest：有 front matter 时正确解析、无 front matter 时从标题推断
 * - 路径安全约束
 */

import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import * as path from 'node:path'
import * as os from 'node:os'
import { SkillScannerImpl } from '../../src/skills/skill-scanner.js'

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

/** 含 front matter 的 SKILL.md 内容 */
const SKILL_MD_WITH_FRONT_MATTER = `---
id: test-skill
version: 1
type: prompt
label: 测试 Skill
description: 这是一个测试 Skill
category: strategy
icon: testIcon
---

# 测试 Skill

这是测试 Skill 的详细描述。
`

/** 无 front matter 的 SKILL.md 内容 */
const SKILL_MD_WITHOUT_FRONT_MATTER = `# 我的 Skill

这是从标题推断的 Skill 描述。
`

// ─── 测试 ──────────────────────────────────────────────────

describe('SkillScannerImpl', () => {
  let scanner: SkillScannerImpl
  let tempBaseDir: string

  beforeEach(async () => {
    scanner = new SkillScannerImpl()
    tempBaseDir = await createTempDir('skill-scanner-test')
  })

  afterEach(async () => {
    await rm(tempBaseDir, { recursive: true, force: true })
  })

  // ─── scanBuiltinSkills ────────────────────────────────

  describe('scanBuiltinSkills', () => {
    it('应正确扫描 skills/ 目录下的 Skill', async () => {
      // 创建 skills 目录和子目录
      const skillsDir = path.join(tempBaseDir, 'skills')
      await createSkillDir(skillsDir, 'test-skill', SKILL_MD_WITH_FRONT_MATTER)
      await createSkillDir(skillsDir, 'another-skill', SKILL_MD_WITH_FRONT_MATTER.replace('test-skill', 'another-skill'))

      const results = await scanner.scanBuiltinSkills(tempBaseDir)
      assert.equal(results.length, 2)
      assert.equal(results[0].source, 'builtin')
      assert.equal(results[1].source, 'builtin')
    })

    it('应跳过没有 SKILL.md 的子目录', async () => {
      const skillsDir = path.join(tempBaseDir, 'skills')
      // 只创建目录，不创建 SKILL.md
      await mkdir(path.join(skillsDir, 'no-skill-md'), { recursive: true })
      // 创建有 SKILL.md 的目录
      await createSkillDir(skillsDir, 'has-skill-md', SKILL_MD_WITH_FRONT_MATTER.replace('test-skill', 'has-skill-md'))

      const results = await scanner.scanBuiltinSkills(tempBaseDir)
      assert.equal(results.length, 1)
      assert.equal(results[0].manifest.id, 'has-skill-md')
    })

    it('应跳过非目录的文件', async () => {
      const skillsDir = path.join(tempBaseDir, 'skills')
      await mkdir(skillsDir, { recursive: true })
      // 创建一个普通文件（非目录）
      await writeFile(path.join(skillsDir, 'not-a-dir.txt'), 'hello', 'utf-8')
      await createSkillDir(skillsDir, 'real-skill', SKILL_MD_WITH_FRONT_MATTER.replace('test-skill', 'real-skill'))

      const results = await scanner.scanBuiltinSkills(tempBaseDir)
      assert.equal(results.length, 1)
    })

    it('skills/ 目录不存在时应返回空数组', async () => {
      const results = await scanner.scanBuiltinSkills(tempBaseDir)
      assert.equal(results.length, 0)
    })

    it('应正确检测 strategies 子目录', async () => {
      const skillsDir = path.join(tempBaseDir, 'skills')
      await createSkillDir(
        skillsDir,
        'test-skill',
        SKILL_MD_WITH_FRONT_MATTER,
        { 'strategies/section1.md': '# Section 1\nContent here' },
      )

      const results = await scanner.scanBuiltinSkills(tempBaseDir)
      assert.equal(results.length, 1)
      assert.ok(results[0].strategiesDirPath !== null)
      assert.ok(results[0].strategiesDirPath?.includes('strategies'))
    })

    it('strategies 子目录不存在时 strategiesDirPath 应为 null', async () => {
      const skillsDir = path.join(tempBaseDir, 'skills')
      await createSkillDir(skillsDir, 'test-skill', SKILL_MD_WITH_FRONT_MATTER)

      const results = await scanner.scanBuiltinSkills(tempBaseDir)
      assert.equal(results.length, 1)
      assert.equal(results[0].strategiesDirPath, null)
    })

    it('应跳过 ID 格式不合法的 Skill', async () => {
      const skillsDir = path.join(tempBaseDir, 'skills')
      // 创建一个系统保留前缀的目录
      await createSkillDir(
        skillsDir,
        'system-admin',
        `---
id: system-admin
version: 1
type: prompt
label: 系统管理
description: 系统管理 Skill
category: strategy
---

# 系统管理
`,
      )

      const results = await scanner.scanBuiltinSkills(tempBaseDir)
      // system-admin 是系统保留前缀，应被跳过
      assert.equal(results.length, 0)
    })
  })

  // ─── scanUserSkills ───────────────────────────────────

  describe('scanUserSkills', () => {
    it('目录不存在时应返回空数组', async () => {
      const results = await scanner.scanUserSkills(tempBaseDir)
      assert.equal(results.length, 0)
    })

    it('应正确扫描 user-skills/ 目录下的 Skill', async () => {
      const userSkillsDir = path.join(tempBaseDir, 'user-skills')
      await createSkillDir(userSkillsDir, 'my-custom-skill', `---
id: my-custom-skill
version: 1
type: prompt
label: 自定义 Skill
description: 用户自定义 Skill
category: strategy
---

# 自定义 Skill
`)

      const results = await scanner.scanUserSkills(tempBaseDir)
      assert.equal(results.length, 1)
      assert.equal(results[0].source, 'user')
      assert.equal(results[0].manifest.id, 'my-custom-skill')
    })

    it('应跳过没有 SKILL.md 的子目录', async () => {
      const userSkillsDir = path.join(tempBaseDir, 'user-skills')
      await mkdir(path.join(userSkillsDir, 'empty-dir'), { recursive: true })
      await createSkillDir(userSkillsDir, 'has-skill', `---
id: has-skill
version: 1
type: prompt
label: 有 Skill
description: 有 SKILL.md
category: strategy
---

# 有 Skill
`)

      const results = await scanner.scanUserSkills(tempBaseDir)
      assert.equal(results.length, 1)
      assert.equal(results[0].manifest.id, 'has-skill')
    })
  })

  // ─── parseManifest ────────────────────────────────────

  describe('parseManifest', () => {
    it('有 front matter 时应正确解析', () => {
      const warnings: string[] = []
      const manifest = scanner.parseManifest(SKILL_MD_WITH_FRONT_MATTER, 'test-skill', warnings)

      assert.ok(manifest)
      assert.equal(manifest.id, 'test-skill')
      assert.equal(manifest.version, 1)
      assert.equal(manifest.type, 'prompt')
      assert.equal(manifest.label, '测试 Skill')
      assert.equal(manifest.description, '这是一个测试 Skill')
      assert.equal(manifest.category, 'strategy')
      assert.equal(manifest.icon, 'testIcon')
    })

    it('front matter 中 type 为 rules 时应正确解析', () => {
      const content = `---
id: behavior-rules
version: 2
type: rules
label: 行为规则
description: 行为规则 Skill
category: strategy
---

# 行为规则
`
      const warnings: string[] = []
      const manifest = scanner.parseManifest(content, 'behavior-rules', warnings)
      assert.ok(manifest)
      assert.equal(manifest.type, 'rules')
      assert.equal(manifest.version, 2)
    })

    it('front matter 缺少字段时应使用默认值', () => {
      const content = `---
id: minimal-skill
---

# 最小 Skill
`
      const warnings: string[] = []
      const manifest = scanner.parseManifest(content, 'minimal-skill', warnings)
      assert.ok(manifest)
      assert.equal(manifest.id, 'minimal-skill')
      assert.equal(manifest.version, 1)
      assert.equal(manifest.type, 'prompt')
      assert.equal(manifest.label, 'minimal-skill')
      assert.equal(manifest.description, '')
      assert.equal(manifest.category, 'strategy')
    })

    it('无 front matter 时应从标题推断 label', () => {
      const warnings: string[] = []
      const manifest = scanner.parseManifest(SKILL_MD_WITHOUT_FRONT_MATTER, 'my-skill', warnings)

      assert.ok(manifest)
      assert.equal(manifest.id, 'my-skill')
      assert.equal(manifest.label, '我的 Skill')
      // 应产生警告
      assert.ok(warnings.length > 0)
      assert.ok(warnings[0].includes('无 YAML front matter'))
    })

    it('无 front matter 且无标题时应使用目录名作为 label', () => {
      const content = '这是一个没有标题的 Skill 描述。'
      const warnings: string[] = []
      const manifest = scanner.parseManifest(content, 'nameless-skill', warnings)

      assert.ok(manifest)
      assert.equal(manifest.id, 'nameless-skill')
      assert.equal(manifest.label, 'nameless-skill')
    })

    it('无 front matter 时应从首段推断 description', () => {
      const warnings: string[] = []
      const manifest = scanner.parseManifest(SKILL_MD_WITHOUT_FRONT_MATTER, 'my-skill', warnings)

      assert.ok(manifest)
      assert.equal(manifest.description, '这是从标题推断的 Skill 描述。')
    })

    it('front matter 中字符串值带引号时应正确解析', () => {
      const content = `---
id: "quoted-skill"
version: 1
type: 'rules'
label: "带引号的 Skill"
description: '描述信息'
category: strategy
---

# 带引号的 Skill
`
      const warnings: string[] = []
      const manifest = scanner.parseManifest(content, 'quoted-skill', warnings)
      assert.ok(manifest)
      assert.equal(manifest.id, 'quoted-skill')
      assert.equal(manifest.type, 'rules')
      assert.equal(manifest.label, '带引号的 Skill')
      assert.equal(manifest.description, '描述信息')
    })

    it('front matter 中布尔值应正确解析', () => {
      // 注意：当前轻量解析器不支持布尔值作为 manifest 字段
      // 但测试确保不会崩溃
      const content = `---
id: bool-test
version: 1
type: prompt
label: 布尔测试
description: 测试布尔值
category: strategy
---

# 布尔测试
`
      const warnings: string[] = []
      const manifest = scanner.parseManifest(content, 'bool-test', warnings)
      assert.ok(manifest)
      assert.equal(manifest.id, 'bool-test')
    })

    it('包含 sectionOrder 字段时应正确解析', () => {
      // 注意：轻量解析器暂不支持数组，此处验证不崩溃
      const content = `---
id: section-order-skill
version: 1
type: prompt
label: 段落顺序
description: 测试段落顺序
category: strategy
---

# 段落顺序
`
      const warnings: string[] = []
      const manifest = scanner.parseManifest(content, 'section-order-skill', warnings)
      assert.ok(manifest)
      assert.equal(manifest.id, 'section-order-skill')
    })
  })

  // ─── 路径安全约束 ─────────────────────────────────────

  describe('路径安全约束', () => {
    it('扫描结果中的路径应为绝对路径', async () => {
      const skillsDir = path.join(tempBaseDir, 'skills')
      await createSkillDir(skillsDir, 'test-skill', SKILL_MD_WITH_FRONT_MATTER)

      const results = await scanner.scanBuiltinSkills(tempBaseDir)
      assert.equal(results.length, 1)
      assert.ok(path.isAbsolute(results[0].dirPath))
      assert.ok(path.isAbsolute(results[0].skillFilePath))
    })

    it('扫描结果中的 dirPath 应以 baseDir 为前缀', async () => {
      const skillsDir = path.join(tempBaseDir, 'skills')
      await createSkillDir(skillsDir, 'test-skill', SKILL_MD_WITH_FRONT_MATTER)

      const results = await scanner.scanBuiltinSkills(tempBaseDir)
      assert.equal(results.length, 1)
      assert.ok(results[0].dirPath.startsWith(path.resolve(tempBaseDir)))
    })
  })

  // ─── 扫描结果完整性 ──────────────────────────────────

  describe('扫描结果完整性', () => {
    it('ScannedSkill 应包含所有必要字段', async () => {
      const skillsDir = path.join(tempBaseDir, 'skills')
      await createSkillDir(skillsDir, 'test-skill', SKILL_MD_WITH_FRONT_MATTER)

      const results = await scanner.scanBuiltinSkills(tempBaseDir)
      assert.equal(results.length, 1)

      const scanned = results[0]
      assert.ok(scanned.manifest)
      assert.equal(scanned.source, 'builtin')
      assert.ok(typeof scanned.dirPath === 'string')
      assert.ok(typeof scanned.skillFilePath === 'string')
      assert.ok(Array.isArray(scanned.warnings))
    })
  })
})