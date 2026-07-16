/**
 * Grep 工具 — 文件内容搜索
 *
 * 使用正则表达式递归搜索目录中的文件内容，
 * 返回匹配的文件名、行号和内容。
 *
 * @module tools/grep
 */

import { readdir, stat, readFile } from 'node:fs/promises'
import { isAbsolute, resolve, join } from 'node:path'
import type { ToolExecutor, ToolExecutionResult, ToolExecutionContext } from './types.js'
import { validateFilePath } from './path-validator.js'
import { truncateOutput } from '../utils/truncate.js'
import { createLogger } from '../utils/logger.js'
const logger = createLogger('Grep')

/** 最大返回结果数量 */
const MAX_RESULTS = 200

/** 最大搜索文件数量 */
const MAX_FILES = 1000

/** 默认的 include 模式 */
const DEFAULT_INCLUDE = '*'

/**
 * Grep 工具实现
 *
 * 递归搜索目录中的文件内容，使用正则表达式匹配。
 * 只读操作，并发安全。
 */
export class GrepTool implements ToolExecutor {
  name = 'grep'
  description = '使用正则表达式搜索文件内容'
  concurrentSafe = true
  inputSchema = {
    type: 'object' as const,
    properties: {
      pattern: { type: 'string', description: '要搜索的正则表达式模式' },
      path: { type: 'string', description: '搜索目录（默认为工作目录）' },
      include: { type: 'string', description: '文件匹配模式（如 "*.ts"），默认匹配所有文件' },
    },
    required: ['pattern'],
  }

  async execute(input: Record<string, unknown>, context: ToolExecutionContext): Promise<ToolExecutionResult> {
    const startTime = Date.now()
    const pattern = input.pattern as string | undefined
    const searchPath = (input.path as string | undefined) ?? context.workingDirectory
    const includePattern = (input.include as string | undefined) ?? DEFAULT_INCLUDE

    // 参数验证
    if (!pattern || typeof pattern !== 'string') {
      return {
        success: false,
        output: '错误：缺少必需参数 pattern',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 编译正则表达式
    let regex: RegExp
    try {
      regex = new RegExp(pattern, 'i')
    } catch {
      return {
        success: false,
        output: `错误：无效的正则表达式 "${pattern}"`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 解析搜索目录
    const resolvedPath = isAbsolute(searchPath)
      ? searchPath
      : resolve(context.workingDirectory, searchPath)

    // 路径安全校验：确保搜索路径在工作目录内
    const pathValidation = validateFilePath(resolvedPath, context.workingDirectory)
    if (!pathValidation.valid) {
      return {
        success: false,
        output: pathValidation.error,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 编译 include 模式为正则
    const includeRegex = this.globToRegex(includePattern)

    try {
      // 检查搜索路径是否为文件
      const pathStat = await stat(resolvedPath)
      if (pathStat.isFile()) {
        // 直接搜索单个文件
        const matches = await this.searchFile(resolvedPath, regex)
        const output = matches.length > 0
          ? matches.join('\n')
          : `在文件 ${resolvedPath} 中未找到匹配 "${pattern}" 的内容`

        return {
          success: true,
          output: truncateOutput(output, context.maxOutputLength),
          isError: false,
          duration: Date.now() - startTime,
        }
      }

      // 递归搜索目录
      const matches = await this.searchDirectory(resolvedPath, regex, includeRegex)

      // 格式化输出
      let output: string
      if (matches.length === 0) {
        output = `在 ${resolvedPath} 中未找到匹配 "${pattern}" 的内容`
      } else {
        output = matches.join('\n')
      }

      // 截断超长输出
      output = truncateOutput(output, context.maxOutputLength, { mode: 'head-only' })

      return {
        success: true,
        output,
        isError: false,
        duration: Date.now() - startTime,
      }
    } catch (error: unknown) {
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      const nodeError = error as NodeJS.ErrnoException

      // 路径不存在
      if (nodeError.code === 'ENOENT') {
        return {
          success: false,
          output: `错误：路径不存在 ${resolvedPath}`,
          isError: true,
          duration: Date.now() - startTime,
        }
      }

      // 权限不足
      if (nodeError.code === 'EACCES') {
        return {
          success: false,
          output: `错误：没有权限访问 ${resolvedPath}`,
          isError: true,
          duration: Date.now() - startTime,
        }
      }

      // 其他错误
      return {
        success: false,
        output: `错误：搜索内容失败 — ${nodeError.message}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }
  }

  /**
   * 递归搜索目录中的文件内容
   *
   * @param currentDir 当前遍历的目录
   * @param regex 搜索正则
   * @param includeRegex 文件名匹配正则
   */
  private async searchDirectory(
    currentDir: string,
    regex: RegExp,
    includeRegex: RegExp,
  ): Promise<string[]> {
    const results: string[] = []
    let fileCount = 0

    await this.walkDirectory(currentDir, regex, includeRegex, results, fileCount)
    return results
  }

  /**
   * 递归遍历目录
   */
  private async walkDirectory(
    currentDir: string,
    regex: RegExp,
    includeRegex: RegExp,
    results: string[],
    fileCount: number,
  ): Promise<number> {
    // 结果数和文件数限制
    if (results.length >= MAX_RESULTS || fileCount >= MAX_FILES) {
      return fileCount
    }

    let entries
    try {
      entries = await readdir(currentDir, { withFileTypes: true })
    } catch {
      // 无法读取的目录跳过
      return fileCount
    }

    for (const entry of entries) {
      // 跳过 node_modules 和 .git 目录
      if (entry.isDirectory() && (entry.name === 'node_modules' || entry.name === '.git')) {
        continue
      }

      const fullPath = join(currentDir, entry.name)

      if (entry.isDirectory()) {
        // 递归搜索子目录
        fileCount = await this.walkDirectory(fullPath, regex, includeRegex, results, fileCount)
      } else if (entry.isFile()) {
        // 检查文件名是否匹配 include 模式
        if (!includeRegex.test(entry.name)) {
          continue
        }

        fileCount++

        // 搜索文件内容
        const fileMatches = await this.searchFile(fullPath, regex)
        results.push(...fileMatches)

        // 结果数限制
        if (results.length >= MAX_RESULTS) {
          break
        }
      }

      // 文件数限制
      if (fileCount >= MAX_FILES) {
        break
      }
    }

    return fileCount
  }

  /**
   * 搜索单个文件中的匹配内容
   *
   * @param filePath 文件路径
   * @param regex 搜索正则
   * @returns 匹配行列表，格式为 "文件路径:行号:内容"
   */
  private async searchFile(filePath: string, regex: RegExp): Promise<string[]> {
    const matches: string[] = []

    try {
      const content = await readFile(filePath, 'utf-8')
      const lines = content.split('\n')

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        if (line !== undefined && regex.test(line)) {
          matches.push(`${filePath.replace(/\\/g, '/')}:${i + 1}:${line}`)

          // 单文件匹配数限制
          if (matches.length >= MAX_RESULTS) {
            break
          }
        }

        // 重置正则的 lastIndex（防止带 g 标志的正则出问题）
        regex.lastIndex = 0
      }
    } catch {
      // 无法读取的文件跳过（可能是二进制文件或权限问题）
    }

    return matches
  }

  /**
   * 将简单的 glob 模式转换为正则表达式
   *
   * 仅支持 `*` 和 `?` 通配符，用于文件名匹配。
   */
  private globToRegex(pattern: string): RegExp {
    let regexStr = ''

    for (let i = 0; i < pattern.length; i++) {
      const char = pattern[i]

      if (char === '*') {
        regexStr += '.*'
      } else if (char === '?') {
        regexStr += '.'
      } else if (char !== undefined && '.+^${}()|[]\\'.includes(char)) {
        regexStr += '\\' + char
      } else if (char !== undefined) {
        regexStr += char
      }
    }

    return new RegExp('^' + regexStr + '$', 'i')
  }


}