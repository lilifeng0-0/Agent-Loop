/**
 * Edit 工具 — 精确字符串替换编辑文件
 *
 * 读取文件内容，查找精确匹配的字符串并替换为新字符串，
 * 然后写回文件。支持单次替换、全局替换和批量多编辑操作。
 *
 * @module tools/edit
 */

import { readFile, writeFile } from 'node:fs/promises'

import type { ToolExecutor, ToolExecutionResult, ToolExecutionContext } from './types.js'
import { validateFilePath } from './path-validator.js'
import { truncateOutput } from '../utils/truncate.js'

/** 单个编辑操作 */
export interface EditOperation {
  /** 要替换的精确字符串 */
  old_string: string
  /** 替换后的字符串 */
  new_string: string
  /** 是否替换所有匹配（默认 false） */
  replace_all?: boolean
}

/** 单个编辑操作的结果 */
interface EditResult {
  /** 是否成功 */
  success: boolean
  /** 描述信息 */
  message: string
  /** 替换次数 */
  replacements: number
}

/**
 * Edit 工具实现
 *
 * 通过精确字符串匹配替换文件内容，确保编辑操作的确定性和安全性。
 * 支持单次替换、全局替换和批量多编辑操作。
 * 写操作，不并发安全。
 */
export class EditTool implements ToolExecutor {
  name = 'edit'
  description = '通过精确字符串匹配替换编辑文件内容，支持单次替换和批量多编辑'
  concurrentSafe = false
  inputSchema = {
    type: 'object' as const,
    properties: {
      file_path: { type: 'string', description: '要编辑的文件的绝对路径' },
      old_string: { type: 'string', description: '要替换的精确字符串' },
      new_string: { type: 'string', description: '替换后的字符串' },
      replace_all: { type: 'boolean', description: '是否替换所有匹配（默认 false）' },
      edits: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            old_string: { type: 'string', description: '要替换的精确字符串' },
            new_string: { type: 'string', description: '替换后的字符串' },
            replace_all: { type: 'boolean', description: '是否替换所有匹配（默认 false）' },
          },
          required: ['old_string', 'new_string'],
        },
        description: '多个编辑操作（与 file_path 配合使用）',
      },
    },
    required: ['file_path'],
  }

  async execute(input: Record<string, unknown>, context: ToolExecutionContext): Promise<ToolExecutionResult> {
    const startTime = Date.now()
    const filePath = input.file_path as string | undefined

    // 参数验证：file_path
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

    // 检查是否提供了 edits 数组
    const edits = input.edits as EditOperation[] | undefined

    if (edits && Array.isArray(edits) && edits.length > 0) {
      // 批量多编辑模式
      return this.executeMultiEdit(resolvedPath, edits, context, startTime)
    }

    // 单次编辑模式（兼容旧接口）
    const oldString = input.old_string as string | undefined
    const newString = input.new_string as string | undefined
    const replaceAll = (input.replace_all as boolean | undefined) ?? false

    if (oldString === undefined || oldString === null) {
      return {
        success: false,
        output: '错误：缺少必需参数 old_string',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    if (newString === undefined || newString === null) {
      return {
        success: false,
        output: '错误：缺少必需参数 new_string',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // old_string 不能为空
    if (oldString === '') {
      return {
        success: false,
        output: '错误：old_string 不能为空字符串',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    try {
      // 读取文件内容
      const content = await readFile(resolvedPath, 'utf-8')

      // 执行单次编辑
      const result = this.applyEdit(content, oldString, newString, replaceAll, resolvedPath)

      if (!result.success) {
        return {
          success: false,
          output: result.message,
          isError: true,
          duration: Date.now() - startTime,
        }
      }

      // 写回文件
      if (result.content === undefined) {
        return {
          success: false,
          output: '错误：编辑后内容为空',
          isError: true,
          duration: Date.now() - startTime,
        }
      }
      await writeFile(resolvedPath, result.content, 'utf-8')

      const output = truncateOutput(
        `成功编辑文件 ${resolvedPath}（替换了 ${result.replacements} 处匹配）`,
        context.maxOutputLength,
      )

      return {
        success: true,
        output,
        isError: false,
        duration: Date.now() - startTime,
      }
    } catch (error: unknown) {
      return this.handleError(error, resolvedPath, startTime)
    }
  }

  /**
   * 批量多编辑模式
   *
   * 对同一文件依次执行多个替换操作。
   *
   * P2-20 修复：先验证所有编辑操作，全部通过后再统一写回文件。
   * 原实现在部分编辑失败时仍将已成功的编辑写回磁盘，导致文件处于不一致状态。
   * 修复后采用"先验证、后执行"的事务性模式：
   * 1. 第一遍：在内存中依次验证所有编辑，记录结果
   * 2. 如果所有编辑都验证通过，执行写回
   * 3. 如果任一编辑验证失败，不写回文件，返回所有错误信息
   */
  private async executeMultiEdit(
    resolvedPath: string,
    edits: EditOperation[],
    context: ToolExecutionContext,
    startTime: number,
  ): Promise<ToolExecutionResult> {
    try {
      // 读取文件内容
      let content = await readFile(resolvedPath, 'utf-8')

      const results: EditResult[] = []
      let totalReplacements = 0
      let hasErrors = false

      // P2-20 修复：第一阶段 - 验证所有编辑操作（在内存中模拟，不写磁盘）
      let simulatedContent = content
      const validatedEdits: Array<{
        index: number
        oldString: string
        newString: string
        replaceAll: boolean
        replacements: number
      }> = []

      for (let i = 0; i < edits.length; i++) {
        const edit = edits[i]
        if (!edit) continue
        const oldString = edit.old_string
        const newString = edit.new_string
        const replaceAll = edit.replace_all ?? false

        // 验证 old_string 不为空
        if (!oldString || oldString === '') {
          results.push({
            success: false,
            message: `编辑 #${i + 1}：old_string 不能为空字符串`,
            replacements: 0,
          })
          hasErrors = true
          continue
        }

        // 在模拟内容上验证编辑
        const result = this.applyEdit(simulatedContent, oldString, newString, replaceAll, resolvedPath)

        if (!result.success) {
          results.push({
            success: false,
            message: `编辑 #${i + 1}：${result.message}`,
            replacements: 0,
          })
          hasErrors = true
          continue
        }

        // 记录验证通过的编辑
        validatedEdits.push({
          index: i,
          oldString,
          newString,
          replaceAll,
          replacements: result.replacements,
        })

        // 更新模拟内容（后续编辑基于新内容验证）
        if (result.content !== undefined) {
          simulatedContent = result.content
        }

        results.push({
          success: true,
          message: `编辑 #${i + 1}：验证通过，将替换 ${result.replacements} 处匹配`,
          replacements: result.replacements,
        })
      }

      // P2-20 修复：如果有验证失败的编辑，不写回文件，直接返回错误
      if (hasErrors) {
        const lines: string[] = [
          `多编辑操作验证失败：${resolvedPath}`,
          `部分编辑验证未通过，文件未被修改。请修正后重试。`,
        ]

        for (const result of results) {
          lines.push(result.message)
        }

        const output = truncateOutput(lines.join('\n'), context.maxOutputLength)

        return {
          success: false,
          output,
          isError: true,
          duration: Date.now() - startTime,
        }
      }

      // P2-20 修复：第二阶段 - 所有编辑验证通过，在内存中依次执行
      for (const validated of validatedEdits) {
        const result = this.applyEdit(content, validated.oldString, validated.newString, validated.replaceAll, resolvedPath)
        if (result.success && result.content !== undefined) {
          content = result.content
          totalReplacements += result.replacements
        }
      }

      // 写回文件（所有编辑验证通过后才写磁盘）
      await writeFile(resolvedPath, content, 'utf-8')

      // 构建结果摘要

      const lines: string[] = [
        `多编辑操作完成：${resolvedPath}`,
        `总计 ${edits.length} 个编辑，全部验证通过并执行，共替换 ${totalReplacements} 处匹配`,
      ]

      for (const result of results) {
        lines.push(result.message)
      }

      const output = truncateOutput(lines.join('\n'), context.maxOutputLength)

      return {
        success: true,
        output,
        isError: false,
        duration: Date.now() - startTime,
      }
    } catch (error: unknown) {
      return this.handleError(error, resolvedPath, startTime)
    }
  }

  /**
   * 应用单个编辑操作到内容
   *
   * @returns 编辑结果，包含新内容、是否成功和替换次数
   */
  private applyEdit(
    content: string,
    oldString: string,
    newString: string,
    replaceAll: boolean,
    resolvedPath: string,
  ): { success: boolean; message: string; replacements: number; content?: string } {
    // 检查 old_string 是否存在
    if (!content.includes(oldString)) {
      return {
        success: false,
        message: `在文件 ${resolvedPath} 中未找到要替换的字符串。请确保 old_string 与文件中的内容完全匹配（包括空格和缩进）`,
        replacements: 0,
      }
    }

    // 检查匹配次数
    const matchCount = this.countOccurrences(content, oldString)

    if (matchCount > 1 && !replaceAll) {
      return {
        success: false,
        message: `在文件 ${resolvedPath} 中找到 ${matchCount} 处匹配。请提供更多上下文使 old_string 唯一，或设置 replace_all=true 替换所有匹配`,
        replacements: 0,
      }
    }

    // 执行替换
    let newContent: string
    if (replaceAll) {
      newContent = content.split(oldString).join(newString)
    } else {
      const index = content.indexOf(oldString)
      newContent = content.slice(0, index) + newString + content.slice(index + oldString.length)
    }

    const actualReplacements = replaceAll ? matchCount : 1

    return {
      success: true,
      message: '',
      replacements: actualReplacements,
      content: newContent,
    }
  }

  /**
   * 处理文件操作错误
   */
  private handleError(error: unknown, resolvedPath: string, startTime: number): ToolExecutionResult {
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
        output: `错误：没有权限编辑文件 ${resolvedPath}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 其他错误
    return {
      success: false,
      output: `错误：编辑文件失败 — ${nodeError.message}`,
      isError: true,
      duration: Date.now() - startTime,
    }
  }

  /**
   * 计算字符串在目标字符串中出现的次数
   */
  private countOccurrences(content: string, search: string): number {
    if (search.length === 0) return 0
    let count = 0
    let pos = 0
    while ((pos = content.indexOf(search, pos)) !== -1) {
      count++
      pos += search.length
    }
    return count
  }


}