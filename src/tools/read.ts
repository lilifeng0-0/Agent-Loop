/**
 * Read 工具 — 读取文件内容
 *
 * 使用 fs 异步 API 读取文件，支持行号范围和行号格式化输出。
 *
 * @module tools/read
 */

import { readFile } from 'node:fs/promises'
import type { ToolExecutor, ToolExecutionResult, ToolExecutionContext } from './types.js'
import { validateFilePath } from './path-validator.js'
import { truncateOutput } from '../utils/truncate.js'
import { getConfig } from '../config/loader.js'
import { createLogger } from '../utils/logger.js'
const logger = createLogger('Read')

const DEFAULT_LIMIT = getConfig().tools.readLimit

/**
 * Read 工具实现
 *
 * 读取文件内容并带行号格式化输出，支持 offset 和 limit 参数。
 * 只读操作，并发安全。
 */
export class ReadTool implements ToolExecutor {
  name = 'read'
  description = '读取文件内容，支持行号范围和行号格式化输出'
  concurrentSafe = true
  inputSchema = {
    type: 'object' as const,
    properties: {
      file_path: { type: 'string', description: '要读取的文件的绝对路径' },
      offset: { type: 'number', description: '起始行号（1-indexed，默认 1）' },
      limit: { type: 'number', description: '最大读取行数（默认 2000）' },
    },
    required: ['file_path'],
  }

  async execute(input: Record<string, unknown>, context: ToolExecutionContext): Promise<ToolExecutionResult> {
    const startTime = Date.now()
    const filePath = input.file_path as string | undefined

    // 参数验证
    if (!filePath || typeof filePath !== 'string') {
      return {
        success: false,
        output: '错误：缺少必需参数 file_path',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 路径安全校验：防止路径穿越
    const pathValidation = validateFilePath(filePath, context.workingDirectory)
    if (!pathValidation.valid) {
      return {
        success: false,
        output: pathValidation.error,
        isError: true,
        duration: Date.now() - startTime,
      }
    }
    const resolvedPath = pathValidation.resolvedPath

    // 解析行号范围
    const offset = (input.offset as number | undefined) ?? 1
    const limit = (input.limit as number | undefined) ?? DEFAULT_LIMIT

    if (offset < 1) {
      return {
        success: false,
        output: `错误：offset 必须 >= 1，当前值 ${offset}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    if (limit < 1) {
      return {
        success: false,
        output: `错误：limit 必须 >= 1，当前值 ${limit}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    try {
      const content = await readFile(resolvedPath, 'utf-8')

      // 按行分割
      const lines = content.split('\n')

      // 处理末尾空行（文件末尾换行符产生的空行）
      if (lines.length > 0 && lines[lines.length - 1] === '') {
        lines.pop()
      }

      // 计算行号范围（1-indexed → 0-indexed）
      const startLine = offset - 1
      const endLine = Math.min(startLine + limit, lines.length)

      // 如果起始行超出文件范围
      if (startLine >= lines.length) {
        return {
          success: true,
          output: `文件 ${resolvedPath} 共 ${lines.length} 行，offset ${offset} 超出范围`,
          isError: false,
          duration: Date.now() - startTime,
        }
      }

      // 提取指定范围的行并添加行号
      const selectedLines = lines.slice(startLine, endLine)
      const formatted = selectedLines
        .map((line, idx) => `${startLine + idx + 1}: ${line}`)
        .join('\n')

      // 截断超长输出
      const output = truncateOutput(formatted, context.maxOutputLength)

      return {
        success: true,
        output,
        isError: false,
        duration: Date.now() - startTime,
      }
    } catch (error: unknown) {
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      const nodeError = error as NodeJS.ErrnoException

      // 文件不存在
      if (nodeError.code === 'ENOENT') {
        return {
          success: false,
          output: `错误：文件不存在 ${resolvedPath}`,
          isError: true,
          duration: Date.now() - startTime,
        }
      }

      // 权限不足
      if (nodeError.code === 'EACCES') {
        return {
          success: false,
          output: `错误：没有权限读取文件 ${resolvedPath}`,
          isError: true,
          duration: Date.now() - startTime,
        }
      }

      // 目录而非文件
      if (nodeError.code === 'EISDIR') {
        return {
          success: false,
          output: `错误：${resolvedPath} 是一个目录，不是文件`,
          isError: true,
          duration: Date.now() - startTime,
        }
      }

      // 其他错误
      return {
        success: false,
        output: `错误：读取文件失败 — ${nodeError.message}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }
  }


}