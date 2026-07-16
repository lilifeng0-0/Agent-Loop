/**
 * SkillDiscovery — 远程技能发现与拉取服务
 *
 * 从远程 URL 拉取 index.json 技能索引，并发下载技能文件到本地缓存目录。
 * 支持并发控制、错误容忍、版本缓存管理。
 *
 * 核心能力：
 * 1. fetchIndex — 从远程 URL 拉取并解析技能索引 JSON
 * 2. pullSkill — 并发下载单个技能的所有文件到本地缓存
 * 3. pullAll — 批量拉取，使用 maxConcurrency 控制并发数
 * 4. 缓存管理 — getCachedSkills / clearCache / isUpToDate
 *
 * 设计约束：
 * - 使用 Node.js 原生 fetch，不引入额外 HTTP 库
 * - 并发控制默认最多 5 个并发下载
 * - 单个文件下载失败不阻塞其他文件（错误容忍）
 * - 每个技能目录下有 .version 文件记录版本号
 *
 * @module skills/skill-discovery
 */

import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import * as path from 'node:path'

import * as url from 'node:url'
import { createHash } from 'node:crypto'
import { createLogger } from '../utils/logger.js'
import { PATHS } from '../config/index.js'
import { isUrlAllowed } from '../utils/ssrf-protection.js'

const logger = createLogger('SkillDiscovery')

// ─── 类型定义 ──────────────────────────────────────────────

/** 远程技能索引条目 */
export interface RemoteSkillEntry {
  /** 技能名称 */
  name: string
  /** 技能描述 */
  description: string
  /** 相对路径列表，如 ["SKILL.md", "scripts/helper.py"] */
  files: string[]
  /** 版本号（可选） */
  version?: string
  /** 作者（可选） */
  author?: string
  /** 文件 SHA-256 哈希映射（可选），键为相对路径，值为预期哈希值 */
  fileHashes?: Record<string, string>
}

/** 远程技能索引 */
export interface RemoteSkillIndex {
  /** 索引格式版本 */
  version: number
  /** 技能文件基础 URL */
  baseUrl: string
  /** 技能条目列表 */
  skills: RemoteSkillEntry[]
}

/** 拉取结果 */
export interface PullResult {
  /** 技能名称 */
  skillName: string
  /** 本地缓存目录 */
  localDir: string
  /** 成功下载的文件数 */
  filesDownloaded: number
  /** 版本号 */
  version?: string
  /** 是否整体成功 */
  success: boolean
  /** 失败时的错误信息 */
  error?: string
}

// ─── 并发控制器 ────────────────────────────────────────────

/**
 * 简易并发控制器
 *
 * 控制异步任务的最大并发数，当并发数达到上限时，
 * 新任务排队等待直到有任务完成。
 */
class ConcurrencyLimiter {
  private running = 0
  private queue: Array<() => void> = []

  constructor(private readonly max: number) {}

  /**
   * 包装异步任务，使其受并发控制
   *
   * @param task - 需要执行的异步函数
   * @returns 异步函数的返回值
   */
  async run<T>(task: () => Promise<T>): Promise<T> {
    // 超过并发上限时排队等待
    if (this.running >= this.max) {
      await new Promise<void>(resolve => this.queue.push(resolve))
    }

    this.running++
    try {
      return await task()
    } finally {
      this.running--
      // 唤醒排队中的下一个任务
      const next = this.queue.shift()
      if (next) next()
    }
  }
}

// ─── 远程技能发现服务 ──────────────────────────────────────

/**
 * SkillDiscovery — 远程技能发现与拉取服务
 *
 * 从远程 URL 拉取 index.json 技能索引，并发下载技能文件到本地缓存。
 * 缓存目录默认为 ~/.evo-forge/cache/skills/。
 *
 * @example
 * ```typescript
 * const discovery = new SkillDiscovery()
 *
 * // 拉取索引
 * const index = await discovery.fetchIndex('https://example.com/skills/index.json')
 *
 * // 拉取单个技能
 * const result = await discovery.pullSkill(index.baseUrl, index.skills[0])
 *
 * // 批量拉取
 * const results = await discovery.pullAll('https://example.com/skills/index.json')
 *
 * // 检查缓存
 * const cached = discovery.getCachedSkills()
 * ```
 */
export class SkillDiscovery {
  private readonly cacheDir: string
  private readonly maxConcurrency: number

  /** HTTP 请求超时时间（毫秒），默认 30 秒 */
  private readonly fetchTimeout: number

  /**
   * @param cacheDir - 缓存目录路径，默认 ~/.evo-forge/cache/skills/
   * @param maxConcurrency - 最大并发下载数，默认 5
   * @param fetchTimeout - HTTP 请求超时毫秒数，默认 30000
   */
  constructor(cacheDir?: string, maxConcurrency?: number, fetchTimeout?: number) {
    this.cacheDir = cacheDir ?? path.join(PATHS.EVO_FORGE_DIR, 'cache', 'skills')
    this.maxConcurrency = maxConcurrency ?? 5
    this.fetchTimeout = fetchTimeout ?? 30_000
  }

  // ─── 公开 API ──────────────────────────────────────────

  /**
   * 从 URL 拉取技能索引
   *
   * 发起 HTTP GET 请求获取 index.json，解析为 RemoteSkillIndex。
   * 校验索引格式版本和必要字段。
   *
   * @param url - 远程索引 JSON 的 URL
   * @returns 解析后的远程技能索引
   * @throws 网络请求失败、JSON 解析失败、格式校验失败时抛出错误
   */
  async fetchIndex(indexUrl: string): Promise<RemoteSkillIndex> {
    // P0 #5 修复：SSRF 防护 — 校验索引 URL 是否为内网/受限地址
    const urlValidation = await isUrlAllowed(indexUrl)
    if (!urlValidation.allowed) {
      throw new Error(`SSRF 防护：${urlValidation.reason}`)
    }

    // P1-11 修复：添加 AbortController 超时，防止网络不可达时永久挂起
    const abortController = new AbortController()
    const timeoutId = setTimeout(() => abortController.abort(), this.fetchTimeout)

    let response: Response
    try {
      response = await fetch(indexUrl, { signal: abortController.signal })
    } catch (err) {
      // P1-B 同类修复：安全处理非 Error 类型异常
      const errorName = err instanceof Error ? err.name : ''
      if (errorName === 'AbortError') {
        throw new Error(`拉取技能索引超时 (${this.fetchTimeout}ms): ${indexUrl}`)
      }
      // 铁律5 修复：处理 Node.js fetch 网络错误（TypeError: fetch failed）
      // 根因：TypeError 的 message 是 "fetch failed"，不够友好，
      // 需要提取 cause.message 提供更详细的错误信息（如 ECONNREFUSED、ENOTFOUND 等）
      if (err instanceof TypeError) {
        const cause = (err as TypeError & { cause?: Error }).cause
        throw new Error(`拉取技能索引网络错误: ${cause?.message ?? err.message} (${indexUrl})`)
      }
      const errorMessage = err instanceof Error ? err.message : String(err)
      throw new Error(`拉取技能索引网络错误: ${errorMessage} (${indexUrl})`)
    } finally {
      clearTimeout(timeoutId)
    }

    if (!response.ok) {
      throw new Error(
        `拉取技能索引失败: HTTP ${response.status} ${response.statusText} (${indexUrl})`,
      )
    }

    let data: unknown
    try {
      data = await response.json()
    } catch (err) {
      // P1-B 同类修复：安全处理非 Error 类型异常
      const errorMessage = err instanceof Error ? err.message : String(err)
      throw new Error(`技能索引 JSON 解析失败: ${errorMessage}`)
    }

    return this.validateIndex(data, indexUrl)
  }

  /**

   * 拉取指定技能到本地缓存
   *
   * 并发下载 entry.files 中列出的所有文件到 cacheDir/{skillName}/ 目录。
   * 单个文件下载失败不阻塞其他文件，但会记录在结果中。
   * 下载完成后写入 .version 文件记录版本号。
   *
   * @param baseUrl - 技能文件基础 URL
   * @param entry - 远程技能索引条目
   * @returns 拉取结果
   */
  async pullSkill(baseUrl: string, entry: RemoteSkillEntry): Promise<PullResult> {
    // P0 #5 修复：SSRF 防护 — 校验 baseUrl 是否为内网/受限地址
    const baseUrlValidation = await isUrlAllowed(baseUrl)
    if (!baseUrlValidation.allowed) {
      return {
        skillName: entry.name,
        localDir: path.join(this.cacheDir, entry.name),
        filesDownloaded: 0,
        version: entry.version,
        success: false,
        error: `SSRF 防护：${baseUrlValidation.reason}`,
      }
    }

    const skillDir = path.join(this.cacheDir, entry.name)
    const limiter = new ConcurrencyLimiter(this.maxConcurrency)

    // 确保技能目录存在
    await mkdir(skillDir, { recursive: true })

    // 构建基础 URL：baseUrl/{skillName}/
    const skillBaseUrl = this.buildSkillBaseUrl(baseUrl, entry.name)

    // 并发下载所有文件
    const downloadResults = await Promise.all(
      entry.files.map(file =>
        limiter.run(() => this.downloadFile(skillBaseUrl, file, skillDir, entry.fileHashes)),
      ),
    )

    // 统计成功下载数
    const filesDownloaded = downloadResults.filter(r => r.success).length
    const failedFiles = downloadResults.filter(r => !r.success)

    // 至少有一个文件下载成功视为整体成功
    const success = filesDownloaded > 0

    // 写入 .version 文件
    if (success && entry.version) {
      try {
        await writeFile(
          path.join(skillDir, '.version'),
          entry.version,
          'utf-8',
        )
      } catch (error) {
        // .version 写入失败不影响整体结果
        logger.error('.version file write failed:', error)
      }
    }

    // 构建错误信息
    let error: string | undefined
    if (failedFiles.length > 0) {
      const details = failedFiles
        .map(f => `${f.file}: ${f.error}`)
        .join('; ')
      error = `${failedFiles.length} 个文件下载失败: ${details}`
    }

    if (filesDownloaded === 0) {
      error = `技能 "${entry.name}" 所有文件下载失败`
    }

    return {
      skillName: entry.name,
      localDir: skillDir,
      filesDownloaded,
      version: entry.version,
      success,
      error,
    }
  }

  /**
   * 批量拉取（并发控制）
   *
   * 从指定 URL 拉取索引，然后并发拉取所有（或过滤后的）技能。
   * 使用 maxConcurrency 控制技能级别的并发数。
   *
   * @param url - 远程索引 JSON 的 URL
   * @param options - 可选配置
   * @param options.filter - 技能过滤函数，返回 true 表示需要拉取
   * @returns 所有技能的拉取结果列表
   */
  async pullAll(
    indexUrl: string,
    options?: { filter?: (entry: RemoteSkillEntry) => boolean },
  ): Promise<PullResult[]> {
    const index = await this.fetchIndex(indexUrl)

    // 过滤技能列表
    const entries = options?.filter
      ? index.skills.filter(options.filter)
      : index.skills

    if (entries.length === 0) return []

    // 技能级别并发控制
    const limiter = new ConcurrencyLimiter(this.maxConcurrency)

    const results = await Promise.all(
      entries.map(entry =>
        limiter.run(() => this.pullSkill(index.baseUrl, entry)),
      ),
    )

    return results
  }

  /**
   * 获取已缓存的技能目录名称列表
   *
   * 扫描缓存目录下的所有子目录，返回目录名列表。
   *
   * @returns 技能名称列表
   */
  async getCachedSkills(): Promise<string[]> {
    try {
      const entries = await readdir(this.cacheDir)
      const dirs: string[] = []

      for (const entry of entries) {
        const entryPath = path.join(this.cacheDir, entry)
        try {
          const entryStat = await stat(entryPath)
          if (entryStat.isDirectory()) {
            dirs.push(entry)
          }
        } catch (error) {
          // P0 修复：区分 ENOENT 和其他错误
          const errorCode = (error as NodeJS.ErrnoException).code
          if (errorCode === 'ENOENT') {
            logger.debug(`cache entry not found (may have been deleted): ${entryPath}`)
          } else {
            logger.error('cache entry stat failed:', error)
          }
        }
      }

      return dirs
    } catch (error) {
      // 缓存目录不存在时返回空数组
      logger.error('cache directory read failed:', error)
      return []
    }
  }

  /**
   * 获取缓存目录路径
   *
   * @returns 缓存目录的绝对路径
   */
  getCacheDir(): string {
    return this.cacheDir
  }

  /**
   * 清除缓存
   *
   * 递归删除整个缓存目录。
   *
   * @throws 删除失败时抛出错误
   */
  async clearCache(): Promise<void> {
    try {
      await rm(this.cacheDir, { recursive: true, force: true })
    } catch (err) {
      // P1-B 同类修复：安全处理非 Error 类型异常
      const errorMessage = err instanceof Error ? err.message : String(err)
      throw new Error(`清除缓存失败: ${errorMessage}`)
    }
  }

  /**
   * 检查技能是否已缓存且为最新版本
   *
   * 如果本地缓存中存在该技能目录，且 .version 文件内容
   * 与传入的 version 一致，则视为最新。
   * 未指定 version 时，仅检查技能目录是否存在。
   *
   * @param skillName - 技能名称
   * @param version - 期望的版本号（可选）
   * @returns 是否为最新版本
   */
  async isUpToDate(skillName: string, version?: string): Promise<boolean> {
    const skillDir = path.join(this.cacheDir, skillName)

    // 检查目录是否存在
    try {
      const dirStat = await stat(skillDir)
      if (!dirStat.isDirectory()) return false
    } catch (error) {
      logger.error('skill directory stat failed:', error)
      return false
    }

    // 无版本号要求时，目录存在即视为最新
    if (!version) return true

    // 比对 .version 文件
    try {
      const cachedVersion = await readFile(
        path.join(skillDir, '.version'),
        'utf-8',
      )
      return cachedVersion.trim() === version.trim()
    } catch (error) {
      // .version 文件不存在或读取失败
      logger.error('.version file read failed:', error)
      return false
    }
  }

  // ─── 内部方法 ──────────────────────────────────────────

  /**
   * 校验远程技能索引数据
   */
  private validateIndex(data: unknown, indexUrl: string): RemoteSkillIndex {
    if (!data || typeof data !== 'object') {
      throw new Error(`技能索引格式错误: 期望对象，得到 ${typeof data} (${indexUrl})`)
    }

    const obj = data as Record<string, unknown>

    // 校验 version 字段
    if (typeof obj.version !== 'number') {
      throw new Error(`技能索引缺少有效的 version 字段 (${indexUrl})`)
    }

    // 校验 baseUrl 字段
    if (typeof obj.baseUrl !== 'string' || obj.baseUrl.trim().length === 0) {
      throw new Error(`技能索引缺少有效的 baseUrl 字段 (${indexUrl})`)
    }

    // 校验 skills 字段
    if (!Array.isArray(obj.skills)) {
      throw new Error(`技能索引缺少有效的 skills 数组 (${indexUrl})`)
    }

    // 逐条校验技能条目
    const skills: RemoteSkillEntry[] = []
    for (let i = 0; i < obj.skills.length; i++) {
      const raw = obj.skills[i]
      if (!raw || typeof raw !== 'object') {
        throw new Error(`技能索引 skills[${i}] 格式错误 (${indexUrl})`)
      }

      const entry = raw as Record<string, unknown>

      if (typeof entry.name !== 'string' || entry.name.trim().length === 0) {
        throw new Error(`技能索引 skills[${i}] 缺少有效的 name 字段 (${indexUrl})`)
      }

      if (typeof entry.description !== 'string') {
        throw new Error(`技能索引 skills[${i}] 缺少有效的 description 字段 (${indexUrl})`)
      }

      if (!Array.isArray(entry.files) || entry.files.length === 0) {
        throw new Error(`技能索引 skills[${i}] 缺少有效的 files 数组 (${indexUrl})`)
      }

      // 校验 files 数组中的每个元素是否为字符串
      for (let j = 0; j < entry.files.length; j++) {
        if (typeof entry.files[j] !== 'string') {
          throw new Error(`技能索引 skills[${i}].files[${j}] 不是字符串 (${indexUrl})`)
        }
      }

      skills.push({
        name: entry.name,
        description: entry.description,
        files: entry.files as string[],
        version: typeof entry.version === 'string' ? entry.version : undefined,
        author: typeof entry.author === 'string' ? entry.author : undefined,
        // P0 #5 修复：解析可选的 fileHashes 字段，用于下载后哈希校验
        fileHashes: typeof entry.fileHashes === 'object' && entry.fileHashes !== null
          ? entry.fileHashes as Record<string, string>
          : undefined,
      })
    }

    return {
      version: obj.version,
      baseUrl: obj.baseUrl,
      skills,
    }
  }

  /**
   * 构建技能文件基础 URL
   *
   * 将 baseUrl 和 skillName 拼接为完整的技能文件基础路径。
   * 处理尾部斜杠，确保 URL 格式正确。
   */
  private buildSkillBaseUrl(baseUrl: string, skillName: string): string {
    const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`
    return `${base}${skillName}/`
  }

  /**
   * 下载单个文件
   *
   * 从远程 URL 下载文件并写入本地路径。
   * 自动创建父目录，支持错误容忍。
   *
   * P0 #5 修复增强：
   * - SSRF 防护：校验下载 URL 是否为内网/受限地址
   * - SHA-256 哈希校验：下载后验证文件完整性
   * - 增强路径遍历防护：URL 解析后再次校验路径
   */
  private async downloadFile(
    skillBaseUrl: string,
    relativePath: string,
    skillDir: string,
    fileHashes?: Record<string, string>,
  ): Promise<{ file: string; success: boolean; error?: string }> {
    // 路径安全：消除 .. 路径遍历
    const normalizedRelative = path.normalize(relativePath).replace(/^(\.\.[/\\])+/, '')
    // P1-12 修复：检测到路径遍历时直接拒绝，不继续使用 normalize 后的路径
    if (normalizedRelative !== relativePath.replace(/[/\\]+/g, '/')) {
      return {
        file: relativePath,
        success: false,
        error: `路径遍历攻击检测：文件路径 "${relativePath}" 包含可疑的 ".." 路径遍历，已拒绝`,
      }
    }

    // P0 #5 修复：增强路径遍历防护 — 校验解析后的目标路径仍在技能目录内
    const destPath = path.resolve(skillDir, normalizedRelative)
    const resolvedSkillDir = path.resolve(skillDir)
    if (!destPath.startsWith(resolvedSkillDir + path.sep) && destPath !== resolvedSkillDir) {
      return {
        file: relativePath,
        success: false,
        error: `路径遍历防护：解析后的路径 "${destPath}" 超出技能目录 "${resolvedSkillDir}"`,
      }
    }

    const fileUrl = new url.URL(normalizedRelative, skillBaseUrl).href

    // P0 #5 修复：SSRF 防护 — 校验文件下载 URL
    const fileUrlValidation = await isUrlAllowed(fileUrl)
    if (!fileUrlValidation.allowed) {
      return {
        file: relativePath,
        success: false,
        error: `SSRF 防护：${fileUrlValidation.reason}`,
      }
    }

    // P0 #5 修复：增强路径遍历防护 — 校验 URL 解析后的路径不包含路径遍历
    try {
      const parsedFileUrl = new URL(fileUrl)
      const urlPath = decodeURIComponent(parsedFileUrl.pathname)
      if (urlPath.includes('..')) {
        return {
          file: relativePath,
          success: false,
          error: `路径遍历防护：URL 路径包含 ".." 遍历: ${fileUrl}`,
        }
      }
    } catch {
      return {
        file: relativePath,
        success: false,
        error: `URL 解析失败: ${fileUrl}`,
      }
    }

    try {
      // 确保父目录存在
      const parentDir = path.dirname(destPath)
      await mkdir(parentDir, { recursive: true })

      // 下载文件
      // P1-11 修复：添加 AbortController 超时，防止下载永久挂起
      const downloadAbortController = new AbortController()
      const downloadTimeoutId = setTimeout(() => downloadAbortController.abort(), this.fetchTimeout)

      let response: Response
      try {
        response = await fetch(fileUrl, { signal: downloadAbortController.signal })
      } catch (err) {
        logger.warn('操作失败，返回降级结果', { error: err instanceof Error ? err.message : String(err) })
        clearTimeout(downloadTimeoutId)
        // P1-B 同类修复：安全处理非 Error 类型异常
        const errorName = err instanceof Error ? err.name : ''
        if (errorName === 'AbortError') {
          return {
            file: relativePath,
            success: false,
            error: `下载超时 (${this.fetchTimeout}ms)`,
          }
        }
        const errorMessage = err instanceof Error ? err.message : String(err)
        return {
          file: relativePath,
          success: false,
          error: errorMessage,
        }
      }
      clearTimeout(downloadTimeoutId)

      if (!response.ok) {
        return {
          file: relativePath,
          success: false,
          error: `HTTP ${response.status} ${response.statusText}`,
        }
      }

      // 读取响应体为 ArrayBuffer
      const arrayBuffer = await response.arrayBuffer()
      const buffer = Buffer.from(arrayBuffer)

      // P0 #5 修复：SHA-256 哈希校验 — 验证下载文件完整性
      if (fileHashes && fileHashes[relativePath]) {
        const expectedHash = fileHashes[relativePath]
        const actualHash = createHash('sha256').update(new Uint8Array(buffer)).digest('hex')
        if (actualHash !== expectedHash) {
          return {
            file: relativePath,
            success: false,
            error: `文件完整性校验失败：SHA-256 不匹配（预期: ${expectedHash.substring(0, 16)}..., 实际: ${actualHash.substring(0, 16)}...）`,
          }
        }
      }

      // 写入文件
      await writeFile(destPath, new Uint8Array(buffer))

      return { file: relativePath, success: true }
    } catch (err) {
      logger.warn('操作失败，返回降级结果', { error: err instanceof Error ? err.message : String(err) })
      // P1-B 同类修复：安全处理非 Error 类型异常
      const errorMessage = err instanceof Error ? err.message : String(err)
      return {
        file: relativePath,
        success: false,
        error: errorMessage,
      }
    }
  }
}