/**
 * SkillScanner — 目录扫描器
 *
 * 扫描 skills/ 和 user-skills/ 目录，解析每个 Skill 的 SKILL.md，
 * 生成 SkillManifest 列表，用于后续的 Skill 动态注册。
 *
 * 核心能力：
 * 1. 扫描内置 Skill 目录（skills/）和用户 Skill 目录（user-skills/）
 * 2. 解析 SKILL.md 的 YAML front matter（轻量正则实现，不引入 yaml 依赖）
 * 3. 无 front matter 时从一级标题推断 label
 * 4. 路径安全约束：消除 .. 路径遍历，校验路径前缀
 *
 * @module skills/skill-scanner
 */

import { readFile, readdir, stat } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import * as path from 'node:path'
import { homedir } from 'node:os'
import type { SkillManifest, AgentLoopPhase } from './skill-manifest.js'
import { isValidSkillId, SKILL_ID_PATTERN } from './skill-id-utils.js'
import { BUILTIN_PHASE_MAP, DEFAULT_USER_PHASE } from './builtin-phase-map.js'
import { createLogger } from '../utils/logger.js'
import { getConfig } from '../config/loader.js'

const logger = createLogger('SkillScanner')
const appConfig = getConfig()

// ─── 外部 AI 工具技能目录常量 ────────────────────────────────

/** 外部 AI 工具技能目录（项目级相对路径） */
const EXTERNAL_SKILL_DIRS = [
  '.claude/skills',
  '.agents/skills',
  '.codex/skills',
  '.opencode/skills',
] as const

/** 全局外部目录（用户主目录下） */
const GLOBAL_EXTERNAL_DIRS = [
  '.claude/skills',
  '.opencode/skills',
] as const

/** 外部来源类型 */
type ExternalSource = 'external-claude' | 'external-agents' | 'external-codex' | 'external-opencode'

/** 技能来源类型（含外部来源） */
export type SkillSource = 'builtin' | 'user' | ExternalSource

/** 外部目录 → 来源标记映射 */
const EXTERNAL_DIR_SOURCE_MAP: Record<string, ExternalSource> = {
  '.claude/skills': 'external-claude',
  '.agents/skills': 'external-agents',
  '.codex/skills': 'external-codex',
  '.opencode/skills': 'external-opencode',
}

// ─── 扫描结果类型 ──────────────────────────────────────────

/**
 * 扫描结果 — 单个 Skill 目录的扫描产物
 */
export interface ScannedSkill {
  /** 解析后的元数据 */
  manifest: SkillManifest
  /** Skill 来源 */
  source: SkillSource
  /** Skill 目录绝对路径 */
  dirPath: string
  /** SKILL.md 文件绝对路径 */
  skillFilePath: string
  /** strategies 目录绝对路径（若存在） */
  strategiesDirPath: string | null
  /** 扫描过程中的警告信息（不阻止注册，但需记录） */
  warnings: string[]
}

// ─── 目录扫描器实现 ────────────────────────────────────────

/**
 * 目录扫描器 — 扫描并解析 Skill 目录
 *
 * 负责遍历 skills/ 和 user-skills/ 目录下的所有子目录，
 * 对每个包含 SKILL.md 的子目录解析其元数据，生成 ScannedSkill 列表。
 *
 * @example
 * ```typescript
 * const scanner = new SkillScannerImpl()
 * const builtinSkills = await scanner.scanBuiltinSkills(baseDir)
 * const userSkills = await scanner.scanUserSkills(baseDir)
 * ```
 */
export class SkillScannerImpl {
  /**
   * P1-4 修复：扫描锁，防止并发扫描导致重复注册
   *
   * 当 scanAll() 被并发调用时（如多个初始化路径同时触发扫描），
   * 使用 Promise 链确保同一时刻只有一个扫描在进行，
   * 后续的并发调用会等待前一个扫描完成后复用其结果。
   */
  private scanLock: Promise<ScannedSkill[]> | null = null
  /**
   * 扫描内置 Skill 目录
   *
   * 遍历 baseDir/skills/ 下的所有子目录，
   * 对每个含 SKILL.md 的子目录解析元数据。
   *
   * @param baseDir - EvoForge 根目录路径
   * @returns 扫描结果列表
   */
  async scanBuiltinSkills(baseDir: string): Promise<ScannedSkill[]> {
    const skillsDir = path.join(baseDir, 'skills')
    return this.scanDirectory(skillsDir, 'builtin', baseDir)
  }

  /**
   * 扫描用户 Skill 目录
   *
   * 遍历 baseDir/user-skills/ 下的所有子目录，
   * 对每个含 SKILL.md 的子目录解析元数据。
   * 目录不存在时返回空数组，不抛异常。
   *
   * @param baseDir - EvoForge 根目录路径
   * @returns 扫描结果列表（目录不存在时返回空数组）
   */
  async scanUserSkills(baseDir: string): Promise<ScannedSkill[]> {
    const userSkillsDir = path.join(baseDir, 'user-skills')
    try {
      await stat(userSkillsDir)
    } catch (error) {
      // 用户 Skill 目录不存在时返回空数组
      logger.error('user skills directory stat failed:', error)
      return []
    }
    logger.info(`扫描用户技能目录: ${userSkillsDir}, baseDir=${baseDir}`)
    const results = await this.scanDirectory(userSkillsDir, 'user', baseDir)
    logger.info(`用户技能扫描结果: 数量=${results.length}, 技能IDs=${results.map(s => s.manifest.id).join(',')}`)
    return results
  }

  /**
   * 扫描外部 AI 工具技能目录（项目级）
   *
   * 遍历 baseDir 下的 .claude/skills、.agents/skills、.codex/skills、.opencode/skills
   * 目录，对每个含 SKILL.md 的子目录解析元数据。
   * 目录不存在时静默跳过，不抛异常。
   *
   * 可通过环境变量控制：
   * - DISABLE_EXTERNAL_SKILLS=true 时跳过所有外部目录扫描
   * - DISABLE_CLAUDE_CODE_SKILLS=true 时跳过 .claude 目录
   * - DISABLE_CODEX_SKILLS=true 时跳过 .codex 目录
   * - DISABLE_OPENCODE_SKILLS=true 时跳过 .opencode 目录
   *
   * @param baseDir - 项目根目录路径
   * @returns 扫描结果列表
   */
  async scanExternalSkills(baseDir: string): Promise<ScannedSkill[]> {
    if (this.isExternalSkillsDisabled()) return []

    const results: ScannedSkill[] = []

    for (const dir of EXTERNAL_SKILL_DIRS) {
      const source = EXTERNAL_DIR_SOURCE_MAP[dir]
      if (!source) continue
      if (this.isSpecificExternalDisabled(source)) continue

      const dirPath = path.join(baseDir, dir)
      const skills = await this.scanDirectory(dirPath, source, baseDir)
      results.push(...skills)
    }

    return results
  }

  /**
   * 扫描全局外部目录
   *
   * 遍历用户主目录下的 .claude/skills、.opencode/skills 目录，
   * 对每个含 SKILL.md 的子目录解析元数据。
   * 目录不存在时静默跳过，不抛异常。
   *
   * @returns 扫描结果列表
   */
  async scanGlobalExternalSkills(): Promise<ScannedSkill[]> {
    if (this.isExternalSkillsDisabled()) return []

    const home = homedir()
    const results: ScannedSkill[] = []

    for (const dir of GLOBAL_EXTERNAL_DIRS) {
      const source = EXTERNAL_DIR_SOURCE_MAP[dir]
      if (!source) continue
      if (this.isSpecificExternalDisabled(source)) continue

      const dirPath = path.join(home, dir)
      // 全局目录使用 homedir 作为路径校验基准
      const skills = await this.scanDirectory(dirPath, source, home, home)
      results.push(...skills)
    }

    return results
  }

  /**
   * 扫描所有 Skill 目录
   *
   * 按顺序扫描：内置 → 用户 → 项目级外部 → 全局外部。
   * 后扫描的同 ID Skill 会覆盖先扫描的（由注册中心处理）。
   *
   * P1-4 修复：添加扫描锁，防止并发调用导致重复扫描。
   * 并发调用会等待前一个扫描完成后复用其结果。
   *
   * @param baseDir - EvoForge 根目录路径
   * @returns 所有扫描结果列表
   */
  async scanAll(baseDir: string): Promise<ScannedSkill[]> {
    // 如果已有扫描在进行，等待其完成并复用结果
    if (this.scanLock) {
      logger.info('扫描已在进行中，等待当前扫描完成')
      return this.scanLock
    }

    // 创建新的扫描 Promise 并加锁
    this.scanLock = (async () => {
      try {
        const builtinSkills = await this.scanBuiltinSkills(baseDir)
        const userSkills = await this.scanUserSkills(baseDir)
        const externalSkills = await this.scanExternalSkills(baseDir)
        const globalExternalSkills = await this.scanGlobalExternalSkills()

        return [...builtinSkills, ...userSkills, ...externalSkills, ...globalExternalSkills]
      } finally {
        // 扫描完成（无论成功或失败），释放锁
        this.scanLock = null
      }
    })()

    return this.scanLock
  }

  // ─── 环境变量控制 ──────────────────────────────────────

  /**
   * 检查是否禁用所有外部技能扫描
   */
  private isExternalSkillsDisabled(): boolean {
    return process.env.DISABLE_EXTERNAL_SKILLS === 'true' || appConfig.skills.disableExternal
  }

  /**
   * 检查特定外部来源是否被禁用
   */
  private isSpecificExternalDisabled(source: ExternalSource): boolean {
    switch (source) {
      case 'external-claude':
        return process.env.DISABLE_CLAUDE_CODE_SKILLS === 'true' || appConfig.skills.disableClaudeCode
      case 'external-codex':
        return process.env.DISABLE_CODEX_SKILLS === 'true' || appConfig.skills.disableCodex
      case 'external-opencode':
        return process.env.DISABLE_OPENCODE_SKILLS === 'true' || appConfig.skills.disableOpenCode
      default:
        return false
    }
  }

  // ─── 内部方法 ──────────────────────────────────────────

  /**
   * 扫描指定目录下的所有 Skill 子目录
   *
   * @param dirPath - 要扫描的目录路径
   * @param source - 技能来源标记
   * @param baseDir - EvoForge 根目录路径（向后兼容参数）
   * @param validationBase - 路径安全校验的基础目录（默认使用 baseDir）
   */
  private async scanDirectory(
    dirPath: string,
    source: SkillSource,
    baseDir: string,
    validationBase?: string,
  ): Promise<ScannedSkill[]> {
    const effectiveValidationBase = validationBase ?? baseDir

    // 路径安全约束：规范化并校验前缀
    const normalizedDir = this.normalizeAndValidate(dirPath, effectiveValidationBase)

    let entries: string[]
    try {
      entries = await readdir(normalizedDir)
    } catch (error) {
      // P0 修复：目录读取失败时区分 ENOENT 和其他错误
      const errorCode = (error as NodeJS.ErrnoException).code
      if (errorCode === 'ENOENT') {
        logger.debug(`扫描目录不存在，跳过：${normalizedDir}`)
      } else {
        logger.error('directory read failed:', error)
      }
      return []
    }

    const results: ScannedSkill[] = []

    for (const entry of entries) {
      const entryPath = path.join(normalizedDir, entry)

      // 检查是否为目录
      try {
        const entryStat = await stat(entryPath)
        if (!entryStat.isDirectory()) continue
      } catch (error) {
        logger.error('entry stat check failed:', error)
        continue
      }

      // 路径安全约束：校验子目录路径
      const normalizedEntryPath = this.normalizeAndValidate(entryPath, effectiveValidationBase)

      // 检查 SKILL.md 是否存在
      const skillFilePath = path.join(normalizedEntryPath, 'SKILL.md')
      try {
        const skillFileStat = await stat(skillFilePath)
        if (!skillFileStat.isFile()) continue
      } catch (error) {
        // SKILL.md 不存在，跳过
        logger.error('SKILL.md stat check failed:', error)
        continue
      }

      // 读取并解析 SKILL.md
      try {
        const content = await readFile(skillFilePath, 'utf-8')
        const dirName = path.basename(normalizedEntryPath)
        const warnings: string[] = []

        // 解析 manifest
        const manifest = this.parseManifest(content, dirName, warnings, source)
        if (!manifest) {
          warnings.push(`Skill "${dirName}" 的 SKILL.md 解析失败，跳过注册`)
          continue
        }

        // 校验 SkillId 格式
         if (!isValidSkillId(manifest.id)) {
           // 内置技能允许 system- 前缀（如 system-prompt），仅对用户技能强制校验
           if (source !== 'builtin' || !SKILL_ID_PATTERN.test(manifest.id)) {
            warnings.push(`Skill ID "${manifest.id}" 格式不合法，跳过注册`)
            continue
           }
          }

         // 脚本 Skill：检查 script 字段指向的文件是否存在
         if (manifest.type === 'script' && manifest.script) {
           const scriptAbsPath = path.join(normalizedEntryPath, manifest.script)
           try {
             const scriptStat = await stat(scriptAbsPath)
             if (!scriptStat.isFile()) {
               warnings.push(`脚本 Skill "${dirName}" 的脚本文件不是有效文件: ${manifest.script}`)
             }
           } catch (_error) {
             logger.warn('操作失败', { error: _error instanceof Error ? _error.message : String(_error) })
             warnings.push(`脚本 Skill "${dirName}" 的脚本文件不存在: ${manifest.script}`)
           }
         } else if (manifest.type === 'script' && !manifest.script) {
           warnings.push(`脚本 Skill "${dirName}" 缺少 script 字段，跳过注册`)
           continue
         }

        // 检查 strategies/ 子目录是否存在
        let strategiesDirPath: string | null = null
        const strategiesPath = path.join(normalizedEntryPath, 'strategies')
        try {
          const strategiesStat = await stat(strategiesPath)
          if (strategiesStat.isDirectory()) {
            strategiesDirPath = strategiesPath
          }
        } catch (_error) {
          // strategies 目录不存在是正常情况，降级为 null
          logger.debug('strategies 目录不存在，跳过', { path: strategiesPath })
        }

        results.push({
          manifest,
          source,
          dirPath: normalizedEntryPath,
          skillFilePath,
          strategiesDirPath,
          warnings,
        })
      } catch (err) {
        // 读取 SKILL.md 失败，跳过该 Skill
        // P1-B 同类修复：安全处理非 Error 类型异常
        const errorMessage = err instanceof Error ? err.message : String(err)
        logger.warn(`读取 SKILL.md 失败: ${skillFilePath}: ${errorMessage}`)
      }
    }

    return results
  }

  /**
   * 解析 SKILL.md 的元数据
   *
   * 支持两种格式：
   * 1. YAML front matter（--- 包裹的 YAML 块）
   * 2. 无 front matter 时从标题和内容推断
   *
   * @param content - SKILL.md 文件内容
   * @param dirName - 目录名（作为默认 id）
   * @param warnings - 警告收集器
   * @returns 解析后的 SkillManifest，解析失败返回 null
   */
  parseManifest(
    content: string,
    dirName: string,
    warnings: string[] = [],
    source: SkillSource = 'user',
  ): SkillManifest | null {
    // 尝试提取 YAML front matter
    const frontMatterResult = this.extractFrontMatter(content)

    if (frontMatterResult) {
      try {
        const parsed = this.parseYamlFrontMatter(frontMatterResult.yaml, dirName, warnings, source)
        return parsed
      } catch (err) {
        logger.warn('操作失败', { error: err instanceof Error ? err.message : String(err) })
        // P1-B 同类修复：安全处理非 Error 类型异常
        const errorMessage = err instanceof Error ? err.message : String(err)
        warnings.push(`YAML front matter 解析失败: ${errorMessage}`)
        // 解析失败时回退到从内容推断
      }
    }

    // 无 front matter 或解析失败，从内容推断
    return this.inferManifestFromContent(content, dirName, warnings)
  }

  /**
   * 提取 YAML front matter
   *
   * 匹配文件开头 --- ... --- 之间的内容
   *
   * @returns { yaml: string, content: string } 或 null
   */
  private extractFrontMatter(content: string): { yaml: string; content: string } | null {
    const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
    if (!match) return null

    return {
      yaml: match[1] ?? '',
      content: content.slice(match[0].length),
    }
  }

  /**
   * 解析 YAML front matter（轻量正则实现）
   *
   * 不引入 yaml 依赖，仅支持简单的 key: value 格式。
   * 支持的值类型：字符串、数字、布尔值。
   *
   * @param yaml - YAML 文本
   * @param dirName - 目录名（作为默认 id）
   * @param warnings - 警告收集器
   */
  private parseYamlFrontMatter(
    yaml: string,
    dirName: string,
    _warnings: string[],
    source: SkillSource = 'user',
  ): SkillManifest {
    const data: Record<string, unknown> = {}
    const lines = yaml.split('\n')

    let i = 0
    while (i < lines.length) {
      const trimmed = lines[i]!.trim()
      if (!trimmed || trimmed.startsWith('#')) {
        i++
        continue
      }

      // 匹配 key: value 格式
      const match = trimmed.match(/^(\w[\w-]*):\s*(.*)$/)
      if (!match) {
        i++
        continue
      }

      const key = match[1] ?? ''
      let value: unknown = (match[2] ?? '').trim()
      if (!key) {
        i++
        continue
      }

      // 处理行内数组格式：key: [a, b, c]
      if (typeof value === 'string' && value.startsWith('[') && value.endsWith(']')) {
        const items = value.slice(1, -1)
          .split(',')
          .map(item => item.trim().replace(/^['"]|['"]$/g, ''))
          .filter(item => item.length > 0)
        data[key] = items
        i++
        continue
      }

      // 处理多行数组格式：
      // key:
      //   - item1
      //   - item2
      if (value === '') {
        const arrayItems: string[] = []
        let j = i + 1
        while (j < lines.length) {
          const arrayLine = lines[j]!.trim()
          if (arrayLine.startsWith('- ')) {
            arrayItems.push(arrayLine.slice(2).trim().replace(/^['"]|['"]$/g, ''))
            j++
          } else {
            break
          }
        }
        if (arrayItems.length > 0) {
          data[key] = arrayItems
          i = j
          continue
        }
      }

      // 移除引号
      if (typeof value === 'string') {
        if ((value.startsWith('"') && value.endsWith('"')) ||
            (value.startsWith("'") && value.endsWith("'"))) {
          value = value.slice(1, -1)
        }
      }

      // 类型转换
      if (value === 'true') {
        value = true
      } else if (value === 'false') {
        value = false
      } else if (typeof value === 'string' && /^\d+$/.test(value)) {
        value = parseInt(value, 10)
      }

      data[key] = value
      i++
    }

    // 构建 SkillManifest
    const id = typeof data.id === 'string' ? data.id : dirName
    const version = typeof data.version === 'number' ? data.version : 1
    const type = (data.type === 'script' ? 'script' : data.type === 'rules' ? 'rules' : 'prompt') as 'prompt' | 'rules' | 'script'
    const label = typeof data.label === 'string' ? data.label : dirName
    const description = typeof data.description === 'string' ? data.description : ''
    const category = (typeof data.category === 'string' ? data.category : 'strategy') as SkillManifest['category']
    const icon = typeof data.icon === 'string' ? data.icon : undefined
    const strategiesDir = typeof data.strategiesDir === 'string' ? data.strategiesDir : undefined
    const sectionOrder = Array.isArray(data.sectionOrder) ? data.sectionOrder as string[] : undefined
    const boundaryMarker = typeof data.boundaryMarker === 'string' ? data.boundaryMarker : undefined

    // 脚本 Skill 字段解析
    const script = typeof data.script === 'string' ? data.script : undefined
    const runtime = typeof data.runtime === 'string' ? data.runtime : undefined
    const timeout = typeof data.timeout === 'number' ? data.timeout : undefined

    // S15: 解析条件激活路径模式
    const paths = Array.isArray(data.paths) ? data.paths as string[] : undefined

    // 注入阶段信息：内置 Skill 从 BUILTIN_PHASE_MAP 获取，用户/外部 Skill 默认 postprocess
    const phaseAssignment = source === 'builtin'
      ? BUILTIN_PHASE_MAP[id]
      : undefined

    const phase = (data.phase as AgentLoopPhase) ?? phaseAssignment?.phase ?? (source !== 'builtin' ? DEFAULT_USER_PHASE : undefined)
    const orderInPhase = typeof data.orderInPhase === 'number'
      ? data.orderInPhase
      : phaseAssignment?.orderInPhase

    return {
      id,
      version,
      type,
      label,
      description,
      category,
      icon,
      strategiesDir,
      sectionOrder,
      boundaryMarker,
      phase,
      orderInPhase,
      paths,
      script,
      runtime,
      timeout,
    }
  }

  /**
   * 从 SKILL.md 内容推断 manifest
   *
   * 当 SKILL.md 不包含 YAML front matter 时，
   * 从一级标题推断 label，从首段推断 description。
   */
  private inferManifestFromContent(
    content: string,
    dirName: string,
    warnings: string[],
  ): SkillManifest {
    warnings.push(`Skill "${dirName}" 的 SKILL.md 无 YAML front matter，从内容推断元数据`)

    // 从一级标题推断 label
    let label = dirName
    const h1Match = content.match(/^#\s+(.+)$/m)
    if (h1Match) {
      label = (h1Match[1] ?? '').trim()
    }

    // 从内容推断 description（取第一个非空段落）
    let description = ''
    const lines = content.split('\n')
    let foundDescription = false
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      if (!foundDescription) {
        description = trimmed
        foundDescription = true
        break
      }
    }

    // 检测策略类型：如果内容包含 "## Strategy" 或 "## 核心逻辑"，视为 rules 类型
    const type = /##\s+(Strategy|核心逻辑|规则)/.test(content) ? 'rules' : 'prompt'

    return {
      id: dirName,
      version: 1,
      type,
      label,
      description,
      category: 'strategy',
    }
  }

  /**
   * 扫描单个用户 Skill 目录
   *
   * 用于安装端点在写入文件后，对指定目录进行即时扫描和注册。
   * 与 scanUserSkills 不同，此方法只扫描指定的单个目录，
   * 不遍历整个 user-skills/ 目录。
   *
   * @param skillDirPath - Skill 目录绝对路径（需包含 SKILL.md）
   * @param baseDir - EvoForge 根目录路径（路径安全约束）
   * @returns 扫描结果，目录不存在或无 SKILL.md 时返回 null
   */
  async scanSingleUserSkill(skillDirPath: string, baseDir: string): Promise<ScannedSkill | null> {
    // 路径安全约束：规范化并校验前缀
    const normalizedDir = this.normalizeAndValidate(skillDirPath, baseDir)

    // 检查目录是否存在
    try {
      const dirStat = await stat(normalizedDir)
      if (!dirStat.isDirectory()) return null
    } catch (error) {
      logger.error('skill directory stat failed:', error)
      return null
    }

    // 检查 SKILL.md 是否存在
    const skillFilePath = path.join(normalizedDir, 'SKILL.md')
    try {
      const skillFileStat = await stat(skillFilePath)
      if (!skillFileStat.isFile()) return null
    } catch (error) {
      logger.error('SKILL.md file stat failed:', error)
      return null
    }

    // 读取并解析 SKILL.md
    try {
      const content = await readFile(skillFilePath, 'utf-8')
      const dirName = path.basename(normalizedDir)
      const warnings: string[] = []

      const manifest = this.parseManifest(content, dirName, warnings, 'user')
      if (!manifest) return null

      if (!isValidSkillId(manifest.id)) return null

      // 脚本 Skill：检查 script 字段指向的文件是否存在
      if (manifest.type === 'script' && manifest.script) {
        const scriptAbsPath = path.join(normalizedDir, manifest.script)
        try {
          const scriptStat = await stat(scriptAbsPath)
          if (!scriptStat.isFile()) {
            warnings.push(`脚本 Skill 的脚本文件不是有效文件: ${manifest.script}`)
          }
        } catch (_error) {
          logger.warn('操作失败', { error: _error instanceof Error ? _error.message : String(_error) })
          warnings.push(`脚本 Skill 的脚本文件不存在: ${manifest.script}`)
        }
      } else if (manifest.type === 'script' && !manifest.script) {
        return null
      }

      // 检查 strategies/ 子目录
      let strategiesDirPath: string | null = null
      const strategiesPath = path.join(normalizedDir, 'strategies')
      try {
        const strategiesStat = await stat(strategiesPath)
        if (strategiesStat.isDirectory()) {
            strategiesDirPath = strategiesPath
          }
        } catch (_error) {
          // strategies 目录不存在是正常情况，降级为 null
          logger.debug('strategies 目录不存在，跳过', { path: strategiesPath })
        }

      return {
        manifest,
        source: 'user',
        dirPath: normalizedDir,
        skillFilePath,
        strategiesDirPath,
        warnings,
      }
    } catch (error) {
      logger.error('SKILL.md read/parse failed:', error)
      return null
    }
  }

  /**
   * 路径安全约束：规范化路径并校验前缀
   *
   * 使用 path.normalize 消除 .. 路径遍历，
   * 使用 realpathSync 解析符号链接（防符号链接逃逸），
   * 使用 path.relative 校验路径在 baseDir 范围内（比 startsWith 更严格）。
   *
   * P2-9 修复：
   * - 添加 realpathSync 解析符号链接，防止通过符号链接逃逸目录约束
   * - 使用 path.relative 替代 startsWith，防止 /app/base 逃逸 /app/base-evil
   * - 错误消息中不暴露服务器绝对路径
   *
   * @param targetPath - 目标路径
   * @param baseDir - 基础目录（路径前缀约束）
   * @returns 规范化后的路径
   * @throws 路径不合法时抛出错误
   */
  private normalizeAndValidate(targetPath: string, baseDir: string): string {
    // Step 1: 规范化路径（消除 .. 和多余分隔符）
    const normalized = path.normalize(path.resolve(targetPath))
    const normalizedBase = path.normalize(path.resolve(baseDir))

    // Step 2: P2-9 修复：解析符号链接，防止通过符号链接逃逸目录约束
    let resolvedNormalized: string
    let resolvedBase: string
    try {
      resolvedNormalized = realpathSync(normalized)
      resolvedBase = realpathSync(normalizedBase)
    } catch {
      // 路径不存在时（如扫描前的目录检查），使用未解析的路径
      resolvedNormalized = normalized
      resolvedBase = normalizedBase
    }

    // Step 3: P2-9 修复：使用 path.relative 替代 startsWith
    // startsWith 有缺陷：/app/base-evil 会通过 /app/base 的 startsWith 检查
    // path.relative 返回的路径如果不以 .. 开头，说明是子目录
    const relativePath = path.relative(resolvedBase, resolvedNormalized)
    if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
      throw new Error(
        `路径安全约束违反: 目标路径不在允许的目录范围内`
      )
    }

    return resolvedNormalized
  }
}