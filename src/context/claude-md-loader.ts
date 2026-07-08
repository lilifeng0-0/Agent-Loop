/**
 * CLAUDE.md 加载器
 *
 * 从项目目录加载 CLAUDE.md 文件，支持从 CWD 向上遍历查找多个 CLAUDE.md，
 * 解析 YAML frontmatter，检查文件大小限制（50KB）。
 * 子目录 CLAUDE.md 仅在操作该子目录下的文件时生效（通过 frontmatter paths 字段控制）。
 *
 * @module context/claude-md-loader
 */

import * as path from 'node:path'
import { parseFrontmatter } from './frontmatter-parser'
import type { ContextFileContent } from './types'
import { MAX_CONTEXT_FILE_SIZE } from './types'
import { traverseUp, loadFileWithLimit } from '../utils/file-utils.js'


/** ClaudeMdLoader 配置 */
export interface ClaudeMdLoaderConfig {
  /** 单文件大小上限（字节），默认 50KB */
  maxFileSize?: number
}

/**
 * CLAUDE.md 加载器
 *
 * 从 CWD 向上遍历到项目根目录，查找所有 CLAUDE.md 文件。
 * 加载时解析 YAML frontmatter，检查文件大小限制。
 * CLAUDE.md 不存在时返回空数组，不阻塞系统运行。
 */
export class ClaudeMdLoader {
  /** 单文件大小上限（字节） */
  private readonly maxFileSize: number

  constructor(config?: ClaudeMdLoaderConfig) {
    this.maxFileSize = config?.maxFileSize ?? MAX_CONTEXT_FILE_SIZE
  }

  /**
   * 从 CWD 向上遍历加载 CLAUDE.md
   *
   * 从指定工作目录向上遍历到文件系统根目录，
   * 收集路径上所有存在的 CLAUDE.md 文件。
   * 越靠近 CWD 的文件在数组中越靠前（优先级越高）。
   *
   * @param cwd - 当前工作目录
   * @returns CLAUDE.md 文件内容列表（按距离 CWD 由近到远排序）
   */
  async load(cwd: string): Promise<ContextFileContent[]> {
    const results: ContextFileContent[] = []
    const directories = traverseUp(cwd)

    for (const dir of directories) {
      const filePath = path.join(dir, 'CLAUDE.md')
      const content = await this.loadFile(filePath)
      if (content) {
        results.push(content)
      }
    }

    return results
  }

  /**
   * 加载单个 CLAUDE.md 文件
   *
   * 读取文件内容，解析 YAML frontmatter，检查大小限制。
   * 文件不存在时返回 null，不抛出异常。
   * 文件大小超过限制时截断内容并标记 truncated=true。
   *
   * @param filePath - 文件绝对路径
   * @returns 文件内容，文件不存在或读取失败时返回 null
   */
  private async loadFile(filePath: string): Promise<ContextFileContent | null> {
    const result = await loadFileWithLimit(filePath, this.maxFileSize)

    if (!result) {
      return null
    }

    const { body, size, truncated } = result

    // 解析 YAML frontmatter
    const { frontmatter, content, parseError } = parseFrontmatter(body)

    // frontmatter 解析错误时仍加载正文，仅记录警告
    if (parseError) {
      // 注意：此处不抛出异常，系统正常运行
      // 调用方可通过 frontmatter === undefined 判断解析是否成功
    }

    return {
      type: 'CLAUDE.md',
      filePath,
      frontmatter,
      body: content,
      size,
      truncated,
    }
  }
}