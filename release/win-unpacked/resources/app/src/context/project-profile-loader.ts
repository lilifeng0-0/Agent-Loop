/**
 * ProjectProfileLoader — 项目画像加载器
 *
 * 从项目根目录加载 Snapshot.md 文件。
 * 仅在项目目录中查找（不向上遍历），与 CLAUDE.md 的遍历策略不同。
 *
 * 项目画像包含项目的技术栈、架构模式、代码约定、关键决策等信息，
 * 在每个新会话开始时注入到 Agent 上下文中。
 *
 * @module context/project-profile-loader
 */

import * as path from 'node:path'
import { readFile, stat } from 'node:fs/promises'
import { parseFrontmatter } from './frontmatter-parser.js'
import type { ContextFileContent } from './types.js'
import { MAX_CONTEXT_FILE_SIZE } from './types.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('ProjectProfileLoader')

/** 项目画像加载器配置 */
export interface ProjectProfileLoaderConfig {
  /** 文件名（默认 Snapshot.md） */
  filename?: string
  /** 单文件大小上限（字节），默认 50KB */
  maxFileSize?: number
}

/**
 * 项目画像加载器
 *
 * 从项目根目录加载 Snapshot.md。
 * 与 ClaudeMdLoader 不同，不向上遍历——项目画像仅存于项目根目录。
 * 文件不存在时返回 null，不阻塞系统运行。
 */
export class ProjectProfileLoader {
  private readonly filename: string
  private readonly maxFileSize: number

  constructor(config?: ProjectProfileLoaderConfig) {
    this.filename = config?.filename ?? 'Snapshot.md'
    this.maxFileSize = config?.maxFileSize ?? MAX_CONTEXT_FILE_SIZE
  }

  /**
   * 加载项目画像
   *
   * 从指定项目根目录读取 Snapshot.md。
   * 仅查找项目根目录下的文件，不向上遍历。
   *
   * @param projectRoot - 项目根目录绝对路径
   * @returns 文件内容，文件不存在时返回 null
   */
  async load(projectRoot: string): Promise<ContextFileContent | null> {
    const filePath = path.join(projectRoot, this.filename)

    try {
      const fileStat = await stat(filePath)
      if (!fileStat.isFile()) return null
    } catch {
      return null
    }

    try {
      const content = await readFile(filePath, 'utf-8')
      const byteLength = Buffer.byteLength(content, 'utf-8')
      let truncated = false
      let body = content

      if (byteLength > this.maxFileSize) {
        truncated = true
        body = content.substring(0, Math.floor(content.length * this.maxFileSize / byteLength))
        logger.warn(`项目画像文件超过 ${this.maxFileSize} 字节，已截断`)
      }

      const { frontmatter, content: parsedBody } = parseFrontmatter(body)

      return {
        type: 'Snapshot.md',
        filePath,
        frontmatter,
        body: parsedBody,
        size: byteLength,
        truncated,
      }
    } catch (error) {
      logger.warn(`读取项目画像失败: ${error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }

  /**
   * 检查项目画像文件是否存在
   */
  async exists(projectRoot: string): Promise<boolean> {
    const filePath = path.join(projectRoot, this.filename)
    try {
      const fileStat = await stat(filePath)
      return fileStat.isFile()
    } catch {
      return false
    }
  }
}
