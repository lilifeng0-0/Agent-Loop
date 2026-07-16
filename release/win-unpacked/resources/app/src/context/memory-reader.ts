/**
 * MEMORY.md 记忆读取器
 *
 * 从 MEMORY.md 文件读取项目记忆，供 Agent Loop 注入到上下文中。
 * 支持从 CWD 向上遍历查找 MEMORY.md（与 CLAUDE.md 相同的遍历逻辑），
 * 并加载用户主目录下的 ~/.evo-forge/MEMORY.md 作为全局记忆。
 *
 * 记忆层级：
 * - session: CWD 下的 MEMORY.md
 * - project: 父目录的 MEMORY.md
 * - global: ~/.evo-forge/MEMORY.md
 *
 * P2-39 修复：记忆内容注入 LLM 前过滤敏感信息（API Key、密码、Token 等），
 * 防止敏感信息泄露到 LLM 上下文中。
 *
 * 文件不存在时返回空数组，不阻塞系统运行。
 *
 * @module context/memory-reader
 */

import * as path from 'node:path'
import type { MemoryFile, MemoryScope } from './types.js'
import { MAX_CONTEXT_FILE_SIZE } from './types.js'
import { PATHS } from '../config/paths.js'
import { traverseUp, loadFileWithLimit } from '../utils/file-utils.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('MemoryReader')

/**
 * P2-39 修复：敏感信息过滤模式
 *
 * 匹配常见的敏感信息模式，如 API Key、密码、Token 等。
 * 与 bash.ts 的 SENSITIVE_ENV_VAR_PATTERNS 类似，但针对自由文本格式。
 * 匹配到的值将被替换为 ****。
 */
const SENSITIVE_VALUE_PATTERNS: ReadonlyArray<{
  /** 匹配模式（含捕获组） */
  pattern: RegExp
  /** 描述（用于日志） */
  description: string
}> = [
  {
    // API Key 值：sk-xxx, key-xxx 等（至少 20 字符的 key 值）
    pattern: /((?:api[_-]?key|access[_-]?key|secret[_-]?key|private[_-]?key)\s*[:=]\s*)["']?([a-zA-Z0-9_\-]{20,})["']?/gi,
    description: 'API Key',
  },
  {
    // Token 值：Bearer xxx, token=xxx 等
    pattern: /((?:bearer|token|auth[_-]?token|access[_-]?token|refresh[_-]?token)\s*[:=]\s*)["']?([a-zA-Z0-9_\-\.]{20,})["']?/gi,
    description: 'Token',
  },
  {
    // 密码值：password=xxx, passwd:xxx 等
    pattern: /((?:password|passwd|pwd|secret)\s*[:=]\s*)["']?([^\s"']{8,})["']?/gi,
    description: 'Password',
  },
  {
    // 连接字符串中的密码：mongodb://user:pass@host, postgres://user:pass@host 等
    pattern: /(\/\/[^:]+:)([^@]+)(@)/g,
    description: 'Connection string password',
  },
  {
    // AWS Access Key ID（AKIA 开头的 20 字符）
    pattern: /(AKIA[A-Z0-9]{16})/g,
    description: 'AWS Access Key',
  },
  {
    // Anthropic API Key（sk-ant- 开头）
    pattern: /(sk-ant-[a-zA-Z0-9\-]{20,})/g,
    description: 'Anthropic API Key',
  },
  {
    // OpenAI API Key（sk- 开头，非 sk-ant-）
    pattern: /(sk-(?!ant-)[a-zA-Z0-9]{20,})/g,
    description: 'OpenAI API Key',
  },
  {
    // 通用高熵字符串（看起来像密钥的长 base64/hex 字符串）
    pattern: /((?:key|secret|token|credential|password|apikey)\s*[:=]\s*)["']?([A-Za-z0-9+/=]{40,})["']?/gi,
    description: 'High-entropy secret',
  },
]

/**
 * P2-39 修复：过滤记忆内容中的敏感信息
 *
 * 扫描文本中的敏感信息模式（API Key、密码、Token 等），
 * 将匹配到的值替换为 ****，防止敏感信息泄露到 LLM 上下文中。
 *
 * 过滤策略：
 * 1. 逐模式匹配并替换敏感值为 ****
 * 2. 保留键名（如 "API_KEY=****"），便于调试
 * 3. 记录过滤审计日志
 *
 * @param content - 原始记忆内容
 * @returns 过滤后的安全内容
 */
function filterSensitiveContent(content: string): string {
  let filtered = content
  let totalRedactions = 0

  for (const { pattern, description } of SENSITIVE_VALUE_PATTERNS) {
    // 重置正则 lastIndex
    pattern.lastIndex = 0

    const matches = filtered.match(pattern)
    if (matches && matches.length > 0) {
      totalRedactions += matches.length
      // 替换：保留前缀（键名），值替换为 ****
      filtered = filtered.replace(pattern, (_, prefix, _value, suffix) => {
        if (suffix !== undefined) {
          // 连接字符串格式：保留前缀和后缀
          return `${prefix}****${suffix}`
        }
        // 键值对格式：保留键名
        return `${prefix}****`
      })
    }
  }

  if (totalRedactions > 0) {
    logger.info(
      `P2-39: 记忆内容过滤了 ${totalRedactions} 处敏感信息`
    )
  }

  return filtered
}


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
 * 用户主目录下的 ~/.evo-forge/MEMORY.md 标记为 global scope。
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
   * 同时加载用户主目录下的 ~/.evo-forge/MEMORY.md 作为全局记忆。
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
   * P2-39 修复：加载后过滤敏感信息，防止 API Key、密码等泄露到 LLM。
   *
   * @param filePath - 文件绝对路径
   * @returns 文件内容，文件不存在或读取失败时返回 null
   */
  private async loadFile(filePath: string): Promise<{ body: string; size: number } | null> {
    const result = await loadFileWithLimit(filePath, this.maxFileSize)

    if (!result) {
      return null
    }

    // P2-39 修复：过滤敏感信息后再注入 LLM
    const filteredBody = filterSensitiveContent(result.body)

    return {
      body: filteredBody,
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