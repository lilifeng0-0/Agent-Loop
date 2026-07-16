/**
 * Glob 工具 — 文件模式匹配搜索
 *
 * 使用递归目录遍历实现 glob 模式匹配，
 * 不依赖外部 glob 库。
 *
 * @module tools/glob
 */

import { readdir } from 'node:fs/promises'
import { isAbsolute, resolve, join, relative } from 'node:path'
import type { ToolExecutor, ToolExecutionResult, ToolExecutionContext } from './types.js'
import { validateFilePath } from './path-validator.js'
import { truncateOutput } from '../utils/truncate.js'
import { createLogger } from '../utils/logger.js'
const logger = createLogger('Glob')

/** 最大返回结果数量 */
const MAX_RESULTS = 1000

/**
 * Glob 工具实现
 *
 * 递归遍历目录，匹配 glob 模式并返回文件路径列表。
 * 只读操作，并发安全。
 */
export class GlobTool implements ToolExecutor {
  name = 'glob'
  description = '使用 glob 模式搜索匹配的文件路径'
  concurrentSafe = true
  inputSchema = {
    type: 'object' as const,
    properties: {
      pattern: { type: 'string', description: 'Glob 匹配模式（如 "**/*.ts"）' },
      path: { type: 'string', description: '搜索目录（默认为工作目录）' },
    },
    required: ['pattern'],
  }

  async execute(input: Record<string, unknown>, context: ToolExecutionContext): Promise<ToolExecutionResult> {
    const startTime = Date.now()
    const pattern = input.pattern as string | undefined
    const searchPath = (input.path as string | undefined) ?? context.workingDirectory

    // 参数验证
    if (!pattern || typeof pattern !== 'string') {
      return {
        success: false,
        output: '错误：缺少必需参数 pattern',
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

    try {
      // 将 glob 模式转换为正则表达式
      const regex = this.globToRegex(pattern)

      // 递归搜索匹配文件
      const matches = await this.searchDirectory(resolvedPath, resolvedPath, regex)

      // 限制结果数量
      const truncated = matches.length > MAX_RESULTS
      const results = matches.slice(0, MAX_RESULTS)

      // 格式化输出
      let output: string
      if (results.length === 0) {
        output = `在 ${resolvedPath} 中未找到匹配 "${pattern}" 的文件`
      } else {
        output = results.join('\n')
        if (truncated) {
          output += `\n...[结果已截断，共 ${matches.length} 个匹配，仅显示前 ${MAX_RESULTS} 个]`
        }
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

      // 目录不存在
      if (nodeError.code === 'ENOENT') {
        return {
          success: false,
          output: `错误：目录不存在 ${resolvedPath}`,
          isError: true,
          duration: Date.now() - startTime,
        }
      }

      // 权限不足
      if (nodeError.code === 'EACCES') {
        return {
          success: false,
          output: `错误：没有权限访问目录 ${resolvedPath}`,
          isError: true,
          duration: Date.now() - startTime,
        }
      }

      // 其他错误
      return {
        success: false,
        output: `错误：搜索文件失败 — ${nodeError.message}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }
  }

  /**
   * 递归搜索目录中匹配正则的文件
   *
   * @param currentDir 当前遍历的目录
   * @param baseDir 基准目录（用于计算相对路径）
   * @param regex 匹配正则
   */
  private async searchDirectory(
    currentDir: string,
    baseDir: string,
    regex: RegExp,
  ): Promise<string[]> {
    const results: string[] = []


    let entries
    try {
      entries = await readdir(currentDir, { withFileTypes: true })
    } catch {
      // 无法读取的目录跳过
      return results
    }

    for (const entry of entries) {
      // 跳过 node_modules 和 .git 目录
      if (entry.isDirectory() && (entry.name === 'node_modules' || entry.name === '.git')) {
        continue
      }

      const fullPath = join(currentDir, entry.name)
      const relativePath = relative(baseDir, fullPath).replace(/\\/g, '/')

      if (entry.isDirectory()) {
        // 递归搜索子目录
        const subResults = await this.searchDirectory(fullPath, baseDir, regex)
        results.push(...subResults)
      } else if (entry.isFile()) {
        // 检查文件路径是否匹配
        if (regex.test(relativePath)) {
          results.push(fullPath.replace(/\\/g, '/'))
        }
      }

      // 防止结果过多
      if (results.length >= MAX_RESULTS) {
        break
      }
    }

    return results
  }

  /**
   * 将 glob 模式转换为正则表达式
   *
   * 支持的 glob 语法：
   * - `*` 匹配任意非路径分隔符字符
   * - `**` 匹配任意路径（包括路径分隔符）
   * - `?` 匹配单个非路径分隔符字符
   * - `{a,b}` 匹配 a 或 b
   * - `[abc]` 匹配字符集
   */
  private globToRegex(pattern: string): RegExp {
    // 将 glob 模式按 `**` 和 `*` 分段处理
    let regexStr = ''
    let i = 0

    while (i < pattern.length) {
      const char = pattern[i]

      if (char === '*') {
        // 检查是否为 `**`
        if (i + 1 < pattern.length && pattern[i + 1] === '*') {
          // `**/` 或 `**` 匹配任意路径
          regexStr += '.*'
          i += 2
          // 跳过紧跟的 `/`
          if (i < pattern.length && pattern[i] === '/') {
            regexStr += '\\/?'
            i++
          }
        } else {
          // `*` 匹配非路径分隔符
          regexStr += '[^/]*'
          i++
        }
      } else if (char === '?') {
        // `?` 匹配单个非路径分隔符
        regexStr += '[^/]'
        i++
      } else if (char === '{') {
        // `{a,b}` 转换为 `(a|b)`
        const closeIndex = pattern.indexOf('}', i)
        if (closeIndex !== -1) {
          const inner = pattern.slice(i + 1, closeIndex)
          regexStr += '(' + inner.split(',').join('|') + ')'
          i = closeIndex + 1
        } else {
          regexStr += '\\{'
          i++
        }
      } else if (char === '[') {
        // `[abc]` 字符集直接传递
        const closeIndex = pattern.indexOf(']', i)
        if (closeIndex !== -1) {
          regexStr += pattern.slice(i, closeIndex + 1)
          i = closeIndex + 1
        } else {
          regexStr += '\\['
          i++
        }
      } else if ('.+^${}()|[]\\'.includes(char!)) {
        // 转义正则特殊字符
        regexStr += '\\' + char
        i++
      } else {
        regexStr += char
        i++
      }
    }

    return new RegExp('^' + regexStr + '$')
  }


}