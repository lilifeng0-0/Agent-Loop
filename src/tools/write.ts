/**
 * Write 工具 — 写入文件
 *
 * 使用 fs 异步 API 写入文件内容，自动创建不存在的父目录。
 *
 * @module tools/write
 */

import { writeFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { ToolExecutor, ToolExecutionResult, ToolExecutionContext } from './types.js'
import { validateFilePath } from './path-validator.js'
import { createLogger } from '../utils/logger.js'
const logger = createLogger('Write')

/**
 * Write 工具实现
 *
 * 将内容写入指定文件，自动创建不存在的父目录。
 * 写操作，不并发安全。
 */
export class WriteTool implements ToolExecutor {
  name = 'write'
  description = '将内容写入文件，自动创建不存在的父目录'
  concurrentSafe = false
  inputSchema = {
    type: 'object' as const,
    properties: {
      file_path: { type: 'string', description: '要写入的文件的绝对路径' },
      content: { type: 'string', description: '要写入的文件内容' },
    },
    required: ['file_path', 'content'],
  }

  async execute(input: Record<string, unknown>, context: ToolExecutionContext): Promise<ToolExecutionResult> {
    const startTime = Date.now()
    const filePath = input.file_path as string | undefined
    const content = input.content as string | undefined

    // 参数验证
    if (!filePath || typeof filePath !== 'string') {
      return {
        success: false,
        output: '错误：缺少必需参数 file_path',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    if (content === undefined || content === null) {
      return {
        success: false,
        output: '错误：缺少必需参数 content',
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

    try {
      // 自动创建父目录
      const dir = dirname(resolvedPath)
      await mkdir(dir, { recursive: true })

      // 写入文件
      await writeFile(resolvedPath, content, 'utf-8')

      // 计算写入信息
      const lineCount = content.split('\n').length
      const byteSize = Buffer.byteLength(content, 'utf-8')

      return {
        success: true,
        output: `成功写入文件 ${resolvedPath}（${lineCount} 行，${byteSize} 字节）`,
        isError: false,
        duration: Date.now() - startTime,
      }
    } catch (error: unknown) {
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      const nodeError = error as NodeJS.ErrnoException

      // 权限不足
      if (nodeError.code === 'EACCES') {
        return {
          success: false,
          output: `错误：没有权限写入文件 ${resolvedPath}`,
          isError: true,
          duration: Date.now() - startTime,
        }
      }

      // 其他错误
      return {
        success: false,
        output: `错误：写入文件失败 — ${nodeError.message}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }
  }
}