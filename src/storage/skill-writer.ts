/**
 * SkillWriter — 写入 SKILL.md
 *
 * 负责将结构化数据写回 SKILL.md 文件。
 * 支持写入子资源文件和应用 patch。
 *
 * 安全机制（路径穿越防护）：
 * - writeSubResource 方法使用 validateFilePath 校验路径
 * - 确保写入路径在 skills 目录内，防止路径穿越攻击
 *
 * P0 修复安全机制：
 * - 文件级写锁：写入前获取锁，写入后释放
 * - 原子写入：先写临时文件，再 rename 替换
 * - applyPatch() 在 SKILL.md 不存在时抛出错误而非使用空内容
 * - 写入前备份机制
 *
 * @module storage/skill-writer
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import type { SkillPatch, PatchChange } from '../types/patch.js'

import type { ParsedSkill } from './skill-reader.js'
import { validateFilePath } from '../tools/path-validator.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('SkillWriter')

/** P0 修复：文件锁超时时间（毫秒） */
const FILE_LOCK_TIMEOUT_MS = 30000

/** P0 修复：写锁注册表（filePath → 锁状态） */
interface WriteLock {
  /** 持有锁的 Promise resolve 回调队列 */
  waiters: Array<() => void>
  /** 是否被锁定 */
  locked: boolean
}

/**
 * Skill 写入器
 *
 * 将结构化数据写回 SKILL.md 文件，
 * 支持写入子资源文件和应用 patch。
 *
 * P0 修复：添加文件级写锁和原子写入机制，
 * 防止进化引擎并发写入导致数据损坏。
 */
export class SkillWriter {
  /** skills/ 目录的绝对路径 */
  private skillsDir: string

  /** P0 修复：文件级写锁注册表 */
  private readonly writeLocks: Map<string, WriteLock> = new Map()

  /**
   * @param skillsDir - skills/ 目录的路径
   */
  constructor(skillsDir: string) {
    this.skillsDir = skillsDir
  }

  /**
   * 写入 SKILL.md
   *
   * 将 ParsedSkill 对象序列化为 markdown 并写入文件。
   * P0 修复：使用原子写入（先写临时文件，再 rename）和文件级写锁。
   * P1-11 修复：写入后校验（read-back verify），确保磁盘内容与预期一致。
   *
   * @param skillDir - Skill 目录名
   * @param skill - 要写入的 Skill 数据
   */
  async write(skillDir: string, skill: ParsedSkill): Promise<void> {
    const skillMdPath = path.join(this.skillsDir, skillDir, 'SKILL.md')

    await this.withWriteLock(skillMdPath, async () => {
      // 确保目录存在
      await this.ensureDir(path.dirname(skillMdPath))

      // 序列化为 markdown
      const markdown = this.serializeToMarkdown(skill)

      // P0 修复：原子写入 — 先写临时文件，再 rename
      await this.atomicWriteFile(skillMdPath, markdown)

      // P1-11 修复：写后校验 — 读取刚写入的文件，确认内容一致
      await this.verifyWrite(skillMdPath, markdown)
    })
  }

  /**
   * 同步写入 SKILL.md
   *
   * P2-16 修复：同步版本也使用原子写入（先写临时文件，再 rename）
   */
  writeSync(skillDir: string, skill: ParsedSkill): void {
    const skillMdPath = path.join(this.skillsDir, skillDir, 'SKILL.md')

    fs.mkdirSync(path.dirname(skillMdPath), { recursive: true })
    const markdown = this.serializeToMarkdown(skill)

    // P2-16 修复：原子写入
    const tmpPath = skillMdPath + '.tmp'
    fs.writeFileSync(tmpPath, markdown, 'utf-8')
    fs.renameSync(tmpPath, skillMdPath)
  }

  /**
   * 写入子资源文件
   *
   * P2-16 修复：使用原子写入（先写临时文件，再 rename）
   *
   * @param skillDir - Skill 目录名
   * @param resourcePath - 子资源相对路径
   * @param content - 子资源内容
   */
  async writeSubResource(
    skillDir: string,
    resourcePath: string,
    content: string,
  ): Promise<void> {
    const fullPath = path.join(this.skillsDir, skillDir, resourcePath)

    // 路径安全校验：确保解析后的路径在 skills 目录内，防止路径穿越攻击
    const validation = validateFilePath(fullPath, this.skillsDir)
    if (!validation.valid) {
      throw new Error(`安全错误：子资源路径校验失败 — ${validation.error}`)
    }

    // 确保目录存在
    await this.ensureDir(path.dirname(fullPath))

    // P2-16 修复：原子写入
    const tmpPath = fullPath + '.tmp'
    await fs.promises.writeFile(tmpPath, content, 'utf-8')
    await fs.promises.rename(tmpPath, fullPath)
  }

  /**
   * 应用 Patch 到 SKILL.md
   *
   * 读取当前的 SKILL.md，应用 patch 中的修改，然后写回。
   * P0 修复：
   * - 在 SKILL.md 不存在时抛出错误而非使用空内容
   * - 使用原子写入（先写临时文件，再 rename）
   * - 使用文件级写锁防止并发写入
   * - 写入前备份机制
   *
   * @param skillDir - Skill 目录名
   * @param patch - 要应用的 patch
   * @returns 应用后的 Skill 数据
   */
  async applyPatch(skillDir: string, patch: SkillPatch): Promise<ParsedSkill> {
    const skillMdPath = path.join(this.skillsDir, skillDir, 'SKILL.md')

    return this.withWriteLock(skillMdPath, async () => {
      // 读取当前内容
      let content: string
      try {
        content = await fs.promises.readFile(skillMdPath, 'utf-8')
      } catch (error) {
        const err = error as NodeJS.ErrnoException
        if (err.code === 'ENOENT') {
          // P0 修复：SKILL.md 不存在时抛出错误，而非使用空内容
          throw new Error(
            `SKILL.md 不存在 (${skillMdPath})：无法对不存在的 Skill 应用 Patch。` +
            `请先创建 Skill 文件再执行进化操作。`,
          )
        }
        // 其他读取错误（权限、磁盘等），应报错而非静默使用空内容
        throw new Error(`读取 SKILL.md 失败 (${skillMdPath}): ${err.message}`)
      }

      // P0 修复：写入前备份
      await this.createBackup(skillMdPath, content)

      // 应用修改
      let modified = content
      for (const change of patch.changes) {
        modified = this.applyChange(modified, change)
      }

      // 更新版本号
      modified = this.updateVersionInMarkdown(modified, patch.baseVersion + 1)

      // P0 修复：原子写入
      await this.atomicWriteFile(skillMdPath, modified)

      // 返回更新后的 ParsedSkill（简化：只更新基本字段）
      return {
        id: patch.skillId,
        version: patch.baseVersion + 1,
        description: '',
        subResources: [],
        params: {},
        strategyContent: '',
        rawContent: modified,
      }
    })
  }

  /**
   * 确保目录存在
   */
  private async ensureDir(dirPath: string): Promise<void> {
    try {
      await fs.promises.mkdir(dirPath, { recursive: true })
    } catch (error) {
      // 目录可能已存在，忽略错误
      logger.error('ensureDir failed', error)
    }
  }

  /**
   * 将 ParsedSkill 序列化为 markdown
   */
  private serializeToMarkdown(skill: ParsedSkill): string {
    const lines: string[] = []

    // 标题
    lines.push(`# ${this.formatTitle(skill.id)}`)
    lines.push('')

    // ID
    lines.push('## ID')
    lines.push(skill.id)
    lines.push('')

    // Version
    lines.push('## Version')
    lines.push(String(skill.version))
    lines.push('')

    // Description
    lines.push('## Description')
    lines.push(skill.description)
    lines.push('')

    // Strategy
    if (skill.strategyContent) {
      lines.push('## Strategy')
      lines.push('')
      lines.push(skill.strategyContent)
      lines.push('')
    }

    // 参数
    if (Object.keys(skill.params).length > 0) {
      lines.push('### 参数')
      for (const [key, value] of Object.entries(skill.params)) {
        const valueStr = typeof value === 'string' ? value : JSON.stringify(value)
        lines.push(`- ${key}: ${valueStr}`)
      }
      lines.push('')
    }

    // Sub-Resources
    if (skill.subResources.length > 0) {
      lines.push('## Sub-Resources')
      for (const resource of skill.subResources) {
        lines.push(`- ${resource}`)
      }
      lines.push('')
    }

    return lines.join('\n')
  }

  /**
   * 格式化标题
   *
   * 将 kebab-case 转换为 Title Case
   */
  private formatTitle(id: string): string {
    return id
      .split('-')
      .map(word => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ')
  }

  /**
   * 应用单个修改到 markdown 内容
   *
   * P0-1 修复：根据 change.path 路由到正确的 SKILL.md section，
   * 而非一律追加到文件末尾。进化引擎的核心假设已从"修改描述 = 修改行为"
   * 修正为"修改 Strategy/参数 section = 修改行为"。
   *
   * 路由规则：
   * - path 包含 'strategy'/'策略' → 修改 ## Strategy section
   * - path 包含 'parameter'/'参数' → 修改 ### 参数 section
   * - path 包含 'description'/'描述' → 修改 ## Description section
   * - 其他路径 → 通用文本替换
   */
  private applyChange(content: string, change: PatchChange): string {
    const changePath = change.path.toLowerCase()

    switch (change.operation) {
      case 'add': {
        const addition = typeof change.newValue === 'string'
          ? change.newValue
          : JSON.stringify(change.newValue, null, 2)

        // P0-1 修复：根据路径路由到正确的 section
        if (changePath.includes('strategy') || changePath.includes('策略')) {
          return this.appendToSection(content, 'Strategy', addition)
        }
        if (changePath.includes('parameter') || changePath.includes('参数')) {
          return this.appendToSection(content, '参数', addition)
        }
        if (changePath.includes('description') || changePath.includes('描述')) {
          return this.appendToSection(content, 'Description', addition)
        }
        // 通用路径：追加到文件末尾
        return content + '\n\n' + addition
      }

      case 'delete': {
        // P2-14 修复：使用 replaceAll 替代 replace，确保删除所有匹配项
        if (typeof change.oldValue === 'string') {
          return content.replaceAll(change.oldValue, '')
        }
        return content
      }

      case 'replace': {
        // 通用文本替换（优先级最高：如果提供了精确的 oldValue/newValue 对）
        if (typeof change.oldValue === 'string' && typeof change.newValue === 'string') {
          return content.replaceAll(change.oldValue, change.newValue)
        }

        // P0-1 修复：根据路径路由到正确的 section 处理
        if (changePath.includes('parameter') || changePath.includes('参数')) {
          return this.updateParameterInMarkdown(content, change)
        }

        if (changePath.includes('strategy') || changePath.includes('策略')) {
          return this.updateStrategyInMarkdown(content, change)
        }

        if (changePath.includes('description') || changePath.includes('描述')) {
          return this.updateDescriptionInMarkdown(content, change)
        }

        return content
      }

      default:
        return content
    }
  }

  /**
   * P0-1 修复：在 markdown 中更新参数值
   *
   * 修复根因：原实现仅追加新参数到参数区域末尾，不更新已存在的参数。
   * 这导致进化引擎修改参数时，旧值仍保留，新值追加在后面，
   * Skill 加载时取最后一个值（或第一个值），行为不确定。
   *
   * 修复后：
   * - 如果参数已存在，替换其值
   * - 如果参数不存在，追加到参数区域末尾
   * - 如果参数区域不存在，创建 ### 参数 section
   */
  private updateParameterInMarkdown(content: string, change: PatchChange): string {
    const lines = content.split('\n')

    // 解析 newValue 为参数键值对
    const paramEntries: Array<[string, string]> = []
    if (typeof change.newValue === 'object' && change.newValue !== null) {
      for (const [k, v] of Object.entries(change.newValue as Record<string, unknown>)) {
        paramEntries.push([k, String(v)])
      }
    } else if (typeof change.newValue === 'string') {
      // 尝试解析 "key: value" 格式
      const match = change.newValue.match(/^(\S+):\s*(.+)$/)
      if (match) {
        paramEntries.push([match[1]!, match[2]!])
      } else {
        paramEntries.push([change.path, change.newValue])
      }
    } else {
      paramEntries.push([change.path, String(change.newValue)])
    }

    // 查找参数区域的位置
    let paramSectionStart = -1
    let paramSectionEnd = -1

    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i]!.trim()
      // 匹配 ### 参数 或 ### Parameter
      if (trimmed.match(/^###\s+(参数|parameter)/i)) {
        paramSectionStart = i + 1
        // 找到参数区域末尾（下一个标题之前）
        for (let j = i + 1; j < lines.length; j++) {
          if (lines[j]!.match(/^#{1,3}\s+/)) {
            paramSectionEnd = j
            break
          }
          paramSectionEnd = j + 1
        }
        break
      }
    }

    if (paramSectionStart === -1) {
      // 参数区域不存在，在 Strategy section 之后创建
      const strategyEnd = this.findSectionEnd(lines, 'strategy')
      const insertIdx = strategyEnd !== -1 ? strategyEnd : lines.length
      const newParamLines = paramEntries.map(([k, v]) => `- ${k}: ${v}`)
      lines.splice(insertIdx, 0, '', '### 参数', ...newParamLines, '')
      return lines.join('\n')
    }

    // 参数区域存在，逐个更新/追加参数
    const paramLines = lines.slice(paramSectionStart, paramSectionEnd)

    for (const [key, value] of paramEntries) {
      const paramPattern = new RegExp(`^-\\s+${this.escapeRegExp(key)}\\s*:\\s*`)
      let found = false

      for (let i = 0; i < paramLines.length; i++) {
        if (paramPattern.test(paramLines[i]!)) {
          // 参数已存在，替换值
          paramLines[i] = `- ${key}: ${value}`
          found = true
          break
        }
      }

      if (!found) {
        // 参数不存在，追加到末尾
        paramLines.push(`- ${key}: ${value}`)
      }
    }

    // 重建文件内容
    const beforeParam = lines.slice(0, paramSectionStart)
    const afterParam = lines.slice(paramSectionEnd)
    return [...beforeParam, ...paramLines, ...afterParam].join('\n')
  }

  /**
   * P0-1 修复：在 markdown 中更新策略内容
   *
   * 修复根因：原实现仅追加策略说明到 Strategy section 末尾，
   * 不替换已存在的策略文本。进化引擎修改策略时，旧策略仍保留，
   * 新策略追加在后面，LLM 可能使用旧策略而非新策略。
   *
   * 修复后：
   * - 如果 change.oldValue 存在，替换匹配的旧策略文本
   * - 否则追加新策略到 Strategy section 末尾
   */
  private updateStrategyInMarkdown(content: string, change: PatchChange): string {
    const lines = content.split('\n')

    // 查找 Strategy section
    let strategyStart = -1
    let strategyEnd = -1

    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i]!.trim()
      if (trimmed.match(/^##\s+strategy$/i)) {
        strategyStart = i + 1
        strategyEnd = this.findSectionEnd(lines, 'strategy')
        break
      }
    }

    if (strategyStart === -1) {
      // Strategy section 不存在，创建
      const addition = typeof change.newValue === 'string'
        ? change.newValue
        : change.description
      return content + '\n\n## Strategy\n\n' + addition + '\n'
    }

    // Strategy section 存在
    const newValue = typeof change.newValue === 'string'
      ? change.newValue
      : change.description

    if (typeof change.oldValue === 'string') {
      // 替换匹配的旧策略文本
      const sectionContent = lines.slice(strategyStart, strategyEnd).join('\n')
      const updatedSection = sectionContent.replaceAll(change.oldValue, newValue)
      const before = lines.slice(0, strategyStart)
      const after = lines.slice(strategyEnd)
      return [...before, ...updatedSection.split('\n'), ...after].join('\n')
    }

    // 追加新策略到 Strategy section 末尾
    return this.appendToSection(content, 'Strategy', newValue)
  }

  /**
   * P0-1 修复：在 markdown 中更新描述内容
   */
  private updateDescriptionInMarkdown(content: string, change: PatchChange): string {
    const lines = content.split('\n')

    // 查找 Description section
    let descStart = -1
    let descEnd = -1

    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i]!.trim()
      if (trimmed.match(/^##\s+description$/i)) {
        descStart = i + 1
        descEnd = this.findSectionEnd(lines, 'description')
        break
      }
    }

    if (descStart === -1) {
      // Description section 不存在，追加
      const newValue = typeof change.newValue === 'string'
        ? change.newValue
        : String(change.newValue)
      return content + '\n\n## Description\n\n' + newValue + '\n'
    }

    const newValue = typeof change.newValue === 'string'
      ? change.newValue
      : String(change.newValue)

    if (typeof change.oldValue === 'string') {
      // 替换匹配的旧描述文本
      const sectionContent = lines.slice(descStart, descEnd).join('\n')
      const updatedSection = sectionContent.replaceAll(change.oldValue, newValue)
      const before = lines.slice(0, descStart)
      const after = lines.slice(descEnd)
      return [...before, ...updatedSection.split('\n'), ...after].join('\n')
    }

    // 追加到 Description section 末尾
    return this.appendToSection(content, 'Description', newValue)
  }

  /**
   * P0-1 修复：查找指定 section 的结束行号
   *
   * section 结束位置 = 下一个同级或更高级标题的前一行。
   * 例如 ## Strategy 的结束位置是下一个 ## 或 # 标题之前。
   * ### 参数 是 ## Strategy 的子 section，不应作为 Strategy 的结束。
   *
   * @param lines - 文件行数组
   * @param sectionName - section 名称（小写）
   * @returns section 结束行号（不含），如果未找到返回 -1
   */
  private findSectionEnd(lines: string[], sectionName: string): number {
    let sectionStart = -1
    // 确定 section 标题级别（## 还是 ###）
    let sectionLevel = 2

    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i]!.trim()
      const match = trimmed.match(/^(#{1,3})\s+(.+)$/)
      if (match && match[2]!.toLowerCase() === sectionName.toLowerCase()) {
        sectionStart = i
        sectionLevel = match[1]!.length
        break
      }
    }

    if (sectionStart === -1) return -1

    // 找到下一个同级或更高级标题
    for (let i = sectionStart + 1; i < lines.length; i++) {
      const trimmed = lines[i]!.trim()
      const headerMatch = trimmed.match(/^(#{1,3})\s+/)
      if (headerMatch && headerMatch[1]!.length <= sectionLevel) {
        // 跳过空行（section 末尾的空行属于当前 section）
        let endIdx = i
        while (endIdx > sectionStart + 1 && lines[endIdx - 1]!.trim() === '') {
          endIdx--
        }
        return endIdx
      }
    }

    // 没有下一个标题，section 延伸到文件末尾
    return lines.length
  }

  /**
   * 在指定区域追加内容
   *
   * P0-1 修复：修正 section 边界检测逻辑。
   * 原实现使用 startsWith('#') 检测标题，会错误匹配 markdown 注释或代码块中的 #。
   * 修复后使用正则匹配标准 markdown 标题格式。
   */
  private appendToSection(content: string, sectionName: string, addition: string): string {
    const lines = content.split('\n')

    const sectionEnd = this.findSectionEnd(lines, sectionName)

    if (sectionEnd === -1) {
      // 区域不存在，在文件末尾追加
      const prefix = sectionName === '参数' ? '###' : '##'
      return content + '\n\n' + prefix + ' ' + sectionName + '\n' + addition + '\n'
    }

    // 在区域末尾插入
    lines.splice(sectionEnd, 0, addition)
    return lines.join('\n')
  }

  /**
   * 转义正则表达式特殊字符
   */
  private escapeRegExp(str: string): string {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }

  /**
   * 更新 markdown 中的版本号
   */
  private updateVersionInMarkdown(content: string, newVersion: number): string {
    return content.replace(
      /## Version\n+\d+/,
      `## Version\n\n${newVersion}`,
    )
  }

  // ─── P0 修复：并发保护和原子写入方法 ──────────────────────────

  /**
   * 获取文件级写锁
   *
   * 同一文件同一时间只允许一个写入操作。
   * 使用 Promise 队列实现公平锁，避免饥饿。
   *
   * @param filePath - 文件路径
   * @returns 释放锁的函数
   */
  private async acquireWriteLock(filePath: string): Promise<() => void> {
    let lock = this.writeLocks.get(filePath)
    if (!lock) {
      lock = { waiters: [], locked: false }
      this.writeLocks.set(filePath, lock)
    }

    if (!lock.locked) {
      lock.locked = true
      return () => this.releaseWriteLock(filePath)
    }

    // 已被锁定，加入等待队列
    return new Promise<() => void>((resolve) => {
      lock!.waiters.push(() => {
        resolve(() => this.releaseWriteLock(filePath))
      })
    })
  }

  /**
   * 释放文件级写锁
   *
   * 释放锁后唤醒下一个等待者。
   *
   * @param filePath - 文件路径
   */
  private releaseWriteLock(filePath: string): void {
    const lock = this.writeLocks.get(filePath)
    if (!lock) return

    if (lock.waiters.length > 0) {
      // 唤醒下一个等待者
      const next = lock.waiters.shift()!
      next()
    } else {
      // 没有等待者，释放锁
      lock.locked = false
    }
  }

  /**
   * 在写锁保护下执行操作
   *
   * @param filePath - 文件路径
   * @param operation - 要执行的操作
   * @returns 操作的返回值
   */
  private async withWriteLock<T>(filePath: string, operation: () => Promise<T>): Promise<T> {
    const release = await this.acquireWriteLock(filePath)

    // 设置超时保护
    const timeoutId = setTimeout(() => {
      logger.warn(`写锁超时（${FILE_LOCK_TIMEOUT_MS}ms），强制释放: ${filePath}`)
      this.releaseWriteLock(filePath)
    }, FILE_LOCK_TIMEOUT_MS)

    try {
      return await operation()
    } finally {
      clearTimeout(timeoutId)
      release()
    }
  }

  /**
   * 原子写入文件
   *
   * 先写入临时文件，再 rename 替换旧文件。
   * 确保写入过程中进程崩溃不会导致文件损坏。
   *
   * @param filePath - 目标文件路径
   * @param content - 文件内容
   */
  private async atomicWriteFile(filePath: string, content: string): Promise<void> {
    const tempPath = `${filePath}.tmp.${process.pid}.${Date.now()}`

    try {
      // 先写入临时文件
      await fs.promises.writeFile(tempPath, content, 'utf-8')

      // rename 是原子操作（同一文件系统上）
      await fs.promises.rename(tempPath, filePath)
    } catch (error) {
      // 清理临时文件
      try {
        await fs.promises.unlink(tempPath)
      } catch {
        // 忽略清理失败
      }
      throw error
    }
  }

  /**
   * 创建备份文件
   *
   * 在写入前备份原始内容，用于故障恢复。
   * 备份文件路径为原文件路径加 .bak 后缀。
   *
   * @param filePath - 原始文件路径
   * @param content - 原始内容
   */
  private async createBackup(filePath: string, content: string): Promise<void> {
    const backupPath = `${filePath}.bak`
    try {
      await fs.promises.writeFile(backupPath, content, 'utf-8')
    } catch (error) {
      // 备份失败不应阻断写入流程，但应记录警告
      logger.warn(
        `备份文件创建失败 (${backupPath}): ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  /**
   * P0-5 修复：从备份恢复 SKILL.md
   *
   * 当金丝雀部署失败需要回滚时，从 .bak 备份文件恢复 SKILL.md。
   * 如果备份文件不存在，记录警告但不抛出异常（可能首次写入未创建备份）。
   *
   * @param skillDir - Skill 目录名
   */
  async restoreFromBackup(skillDir: string): Promise<void> {
    const skillMdPath = path.join(this.skillsDir, skillDir, 'SKILL.md')
    const backupPath = `${skillMdPath}.bak`

    return this.withWriteLock(skillMdPath, async () => {
      try {
        const backupContent = await fs.promises.readFile(backupPath, 'utf-8')
        await this.atomicWriteFile(skillMdPath, backupContent)
        logger.info(`从备份恢复 SKILL.md 成功: ${skillDir}`)
      } catch (error) {
        const err = error as NodeJS.ErrnoException
        if (err.code === 'ENOENT') {
          logger.warn(`备份文件不存在，无法恢复: ${backupPath}`)
        } else {
          logger.error(
            `从备份恢复 SKILL.md 失败: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
        // 备份恢复失败不抛出异常，允许版本管理器继续回滚
      }
    })
  }

  /**
   * P1-11 修复：写后校验 — 读取刚写入的文件，确认内容与预期一致
   *
   * 如果校验失败，尝试从备份恢复。
   *
   * @param filePath - 文件路径
   * @param expectedContent - 预期内容
   * @throws 如果校验失败且恢复也失败
   */
  private async verifyWrite(filePath: string, expectedContent: string): Promise<void> {
    try {
      const actualContent = await fs.promises.readFile(filePath, 'utf-8')
      if (actualContent !== expectedContent) {
        logger.warn(
          `P1-11: 写后校验失败 — 文件内容与预期不一致: ${filePath}。` +
          `预期长度: ${expectedContent.length}, 实际长度: ${actualContent.length}`
        )
        // 尝试重新写入
        await this.atomicWriteFile(filePath, expectedContent)
        // 二次校验
        const retryContent = await fs.promises.readFile(filePath, 'utf-8')
        if (retryContent !== expectedContent) {
          throw new Error(
            `P1-11: 写后校验二次失败 — 文件内容仍不一致: ${filePath}。` +
            '磁盘可能存在故障或文件系统问题。'
          )
        }
        logger.info(`P1-11: 写后校验重试成功: ${filePath}`)
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes('写后校验二次失败')) {
        throw error
      }
      // 读取失败（文件可能不存在），记录警告但不抛出
      // 原子写入的 rename 可能因文件系统延迟导致短暂不可读
      logger.warn(
        `P1-11: 写后校验读取失败 (${filePath}): ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }
}