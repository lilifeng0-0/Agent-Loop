/**
 * MEMORY.md 记忆读取器
 *
 * 从 MEMORY.md 文件读取项目记忆，供 Agent Loop 注入到上下文中。
 * 支持从 CWD 向上遍历查找 MEMORY.md（与 CLAUDE.md 相同的遍历逻辑），
 * 并加载用户主目录下的 ~/.skill-canvas/MEMORY.md 作为全局记忆。
 *
 * 记忆层级：
 * - session: CWD 下的 MEMORY.md
 * - project: 父目录的 MEMORY.md
 * - global: ~/.skill-canvas/MEMORY.md
 *
 * 文件不存在时返回空数组，不阻塞系统运行。
 *
 * @module context/memory-reader
 */

import * as path from 'node:path'
import type { MemoryFile, MemoryScope } from './types'
import { MAX_CONTEXT_FILE_SIZE } from './types'
import { PATHS } from '../config/paths'
import { traverseUp, loadFileWithLimit } from '../utils/file-utils.js'
import { createLogger } from '../utils/logger'

const logger = createLogger('MemoryReader')


/** MemoryReader 配置 */
export interface MemoryReaderConfig {
  /** 单文件大小上限（字节），默认 50KB */
  maxFileSize?: number
}

/** 记忆读取结果 */
export interface MemoryReadResult {
  /** 加载的记忆文件列表 */
  memories: MemoryFile[]
  /** 格式化后的注入文本 */
  injectionText: string
  /** 加载耗时（毫秒） */
  duration: number
}

/**
 * MEMORY.md 记忆读取器
 *
 * 从 CWD 向上遍历查找 MEMORY.md 文件，同时加载全局记忆。
 * CWD 下的 MEMORY.md 标记为 session scope，
 * 父目录的 MEMORY.md 标记为 project scope，
 * 用户主目录下的 ~/.skill-canvas/MEMORY.md 标记为 global scope。
 * 文件不存在时返回空数组，不阻塞系统运行。
 */
export class MemoryReader {
  /** 单文件大小上限（字节） */
  private readonly maxFileSize: number

  constructor(config?: MemoryReaderConfig) {
    this.maxFileSize = config?.maxFileSize ?? MAX_CONTEXT_FILE_SIZE
  }

  /**
   * 读取记忆文件
   *
   * 从指定工作目录向上遍历查找 MEMORY.md，并加载全局记忆。
   * 返回加载的记忆文件列表和格式化后的注入文本。
   *
   * @param cwd - 当前工作目录
   * @returns 记忆读取结果
   */
  async read(cwd: string): Promise<MemoryReadResult> {
    const startTime = Date.now()

    const memories = await this.findMemoryFiles(cwd)
    const injectionText = this.formatMemoryInjection(memories)
    const duration = Date.now() - startTime

    return {
      memories,
      injectionText,
      duration,
    }
  }

  /**
   * 从 CWD 向上查找 MEMORY.md
   *
   * 从 CWD 向上遍历到文件系统根目录，收集路径上所有存在的 MEMORY.md 文件。
   * 越靠近 CWD 的文件在数组中越靠前（优先级越高）。
   * 同时加载用户主目录下的 ~/.skill-canvas/MEMORY.md 作为全局记忆。
   *
   * @param cwd - 当前工作目录
   * @returns 记忆文件列表（按距离 CWD 由近到远排序，全局记忆在最后）
   */
  private async findMemoryFiles(cwd: string): Promise<MemoryFile[]> {
    const results: MemoryFile[] = []
    const directories = traverseUp(cwd)

    logger.debug(`开始查找 MEMORY.md，工作目录: ${cwd}`)
    logger.debug(`遍历目录列表（共 ${directories.length} 个）: ${directories.join(', ')}`)

    for (let i = 0; i < directories.length; i++) {
      const dir = directories[i]!
      const filePath = path.join(dir, 'MEMORY.md')
      const content = await this.loadFile(filePath)

      if (content) {
        const scope: MemoryScope = i === 0 ? 'session' : 'project'
        results.push({
          filePath,
          scope,
          body: content.body,
          size: content.size,
        })
        logger.info(`找到 MEMORY.md [${scope}]: ${filePath} (${content.size} 字节)`)
      }
    }

    const globalMemoryPath = PATHS.MEMORY_FILE
    const globalContent = await this.loadFile(globalMemoryPath)
    if (globalContent) {
      results.push({
        filePath: globalMemoryPath,
        scope: 'global',
        body: globalContent.body,
        size: globalContent.size,
      })
      logger.info(`找到全局 MEMORY.md: ${globalMemoryPath} (${globalContent.size} 字节)`)
    }

    if (results.length === 0) {
      logger.warn(`未找到任何 MEMORY.md 文件，工作目录: ${cwd}`)
    }

    return results
  }

  /**
   * 加载单个 MEMORY.md 文件
   *
   * 读取文件内容，检查大小限制。
   * 文件不存在时返回 null，不抛出异常。
   * 文件大小超过限制时截断内容。
   *
   * @param filePath - 文件绝对路径
   * @returns 文件内容，文件不存在或读取失败时返回 null
   */
  private async loadFile(filePath: string): Promise<{ body: string; size: number } | null> {
    const result = await loadFileWithLimit(filePath, this.maxFileSize)

    if (!result) {
      return null
    }

    return {
      body: result.body,
      size: result.size,
    }
  }

  /**
   * 格式化为 system-reminder 注入文本
   *
   * 将记忆文件内容格式化为 `<system-reminder>[MEMORY.md scope]\ncontent\n</system-reminder>` 格式。
   * 多个记忆文件按顺序拼接。
   *
   * @param memories - 记忆文件列表
   * @returns 格式化后的注入文本
   */
  private formatMemoryInjection(memories: MemoryFile[]): string {
    const parts: string[] = []

    for (const memory of memories) {
      if (memory.body.trim()) {
        const source = `MEMORY.md (${memory.scope})`
        parts.push(
          `<system-reminder>\n[${source}]\n${memory.body}\n</system-reminder>`,
        )
      }
    }

    return parts.join('\n\n')
  }
}