/**
 * LSP 查询工具 — 通过 MCP 桥接 LSP 服务器查询代码结构信息
 *
 * 支持定义跳转、引用查找、悬停信息、补全和工作区符号查询。
 * LSP 通信通过 MCP 协议桥接，如果 MCP 没有连接 LSP 服务器，
 * 降级为基于文本的简单搜索（grep 替代）。
 *
 * @module tools/lsp-query
 */

import { isAbsolute, resolve } from 'node:path'
import { readFile, stat } from 'node:fs/promises'
import type { ToolExecutor, ToolExecutionResult, ToolExecutionContext } from './types.js'
import type { MCPClientManager } from '../mcp/client-manager.js'
import { truncateOutput } from '../utils/truncate.js'
import { createLogger } from '../utils/logger.js'
const logger = createLogger('LspQuery')

/** 合法的 action 值 */
const VALID_ACTIONS = ['definitions', 'references', 'hover', 'completions', 'symbols'] as const
type LspAction = typeof VALID_ACTIONS[number]

/** LSP MCP 服务器名称约定 */
const LSP_SERVER_NAME = 'lsp'

/** LSP 查询工具输入参数 */
export interface LspQueryInput {
  action: LspAction
  file_path: string
  line?: number
  column?: number
  query?: string
}

/**
 * LSP 查询工具实现
 *
 * 通过 MCP 协议桥接 LSP 服务器，查询代码结构信息。
 * 只读操作，并发安全。
 */
export class LspQueryTool implements ToolExecutor {
  name = 'lsp_query'
  description = '通过 LSP 查询代码结构信息：定义跳转/引用查找/悬停信息/补全/工作区符号'
  concurrentSafe = true
  inputSchema = {
    type: 'object' as const,
    properties: {
      action: {
        type: 'string' as const,
        enum: VALID_ACTIONS,
        description: '查询类型：定义跳转/引用查找/悬停信息/补全/工作区符号',
      },
      file_path: {
        type: 'string',
        description: '文件路径',
      },
      line: {
        type: 'number',
        description: '行号（1-indexed）',
      },
      column: {
        type: 'number',
        description: '列号（1-indexed）',
      },
      query: {
        type: 'string',
        description: '符号查询词（symbols action 使用）',
      },
    },
    required: ['action', 'file_path'],
  }

  /** MCP 客户端管理器（可选） */
  private readonly mcpClientManager: MCPClientManager | null

  /**
   * @param mcpClientManager MCP 客户端管理器（可选，为 null 时降级为文本搜索）
   */
  constructor(mcpClientManager?: MCPClientManager | null) {
    this.mcpClientManager = mcpClientManager ?? null
  }

  async execute(input: Record<string, unknown>, context: ToolExecutionContext): Promise<ToolExecutionResult> {
    const startTime = Date.now()
    const action = input.action as string | undefined
    const filePath = input.file_path as string | undefined

    // 参数验证：action
    if (!action || !VALID_ACTIONS.includes(action as LspAction)) {
      return {
        success: false,
        output: `错误：无效的 action "${action ?? ''}"，合法值为：${VALID_ACTIONS.join(', ')}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 参数验证：file_path
    if (!filePath || typeof filePath !== 'string') {
      return {
        success: false,
        output: '错误：缺少必需参数 file_path',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 解析路径
    const resolvedPath = isAbsolute(filePath)
      ? filePath
      : resolve(context.workingDirectory, filePath)

    // 检查文件是否存在
    try {
      const fileStat = await stat(resolvedPath)
      if (!fileStat.isFile()) {
        return {
          success: false,
          output: `错误：${resolvedPath} 不是文件`,
          isError: true,
          duration: Date.now() - startTime,
        }
      }
    } catch (error: unknown) {
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      const nodeError = error as NodeJS.ErrnoException
      if (nodeError.code === 'ENOENT') {
        return {
          success: false,
          output: `错误：文件不存在 ${resolvedPath}`,
          isError: true,
          duration: Date.now() - startTime,
        }
      }
      return {
        success: false,
        output: `错误：无法访问文件 ${resolvedPath}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 尝试通过 MCP 调用 LSP 服务器
    if (this.mcpClientManager) {
      const result = await this.queryViaMCP(action as LspAction, resolvedPath, input)
      if (result) {
        result.duration = Date.now() - startTime
        return result
      }
    }

    // 降级：基于文本的简单搜索
    return this.fallbackSearch(action as LspAction, resolvedPath, input, context, startTime)
  }

  /**
   * 通过 MCP 调用 LSP 服务器
   *
   * @returns ToolExecutionResult 或 null（MCP 不可用时）
   */
  private async queryViaMCP(
    action: LspAction,
    resolvedPath: string,
    input: Record<string, unknown>,
  ): Promise<ToolExecutionResult | null> {
    // 检查 LSP 服务器是否可用
    const connectedServers = this.mcpClientManager!.getConnectedServerNames()
    if (!connectedServers.includes(LSP_SERVER_NAME)) {
      // LSP 服务器不可用，返回 null 触发降级
      return null
    }

    // 构造 MCP 工具调用参数
    const toolName = this.getLspToolName(action)
    const args = this.buildLspArgs(action, resolvedPath, input)

    try {
      const response = await this.mcpClientManager!.callTool(LSP_SERVER_NAME, toolName, args)

      if (response.success) {
        return {
          success: true,
          output: response.output,
          isError: false,
          duration: 0, // 由调用方设置
        }
      }

      // MCP 调用失败，降级到文本搜索
      return null
    } catch {
      // MCP 调用异常，降级到文本搜索
      return null
    }
  }

  /**
   * 获取 LSP MCP 工具名称
   *
   * 将 action 映射为 LSP MCP 服务器提供的工具名称。
   */
  private getLspToolName(action: LspAction): string {
    const mapping: Record<LspAction, string> = {
      definitions: 'textDocument_definition',
      references: 'textDocument_references',
      hover: 'textDocument_hover',
      completions: 'textDocument_completion',
      symbols: 'workspace_symbol',
    }
    return mapping[action]
  }

  /**
   * 构建 LSP 工具调用参数
   */
  private buildLspArgs(
    action: LspAction,
    resolvedPath: string,
    input: Record<string, unknown>,
  ): Record<string, unknown> {
    const line = input.line as number | undefined
    const column = input.column as number | undefined
    const query = input.query as string | undefined

    // 位置类查询需要 line 和 column
    if (action === 'definitions' || action === 'references' || action === 'hover' || action === 'completions') {
      return {
        file_path: resolvedPath,
        line: line ?? 1,
        column: column ?? 1,
      }
    }

    // symbols 查询使用 query
    if (action === 'symbols') {
      return {
        query: query ?? '',
      }
    }

    return { file_path: resolvedPath }
  }

  /**
   * 降级搜索：基于文本的简单搜索
   *
   * 当 MCP LSP 服务器不可用时，使用文件内容搜索作为降级方案。
   */
  private async fallbackSearch(
    action: LspAction,
    resolvedPath: string,
    input: Record<string, unknown>,
    context: ToolExecutionContext,
    startTime: number,
  ): Promise<ToolExecutionResult> {
    const line = input.line as number | undefined
    const column = input.column as number | undefined
    const query = input.query as string | undefined

    // symbols 查询无法通过文本搜索降级
    if (action === 'symbols') {
      if (!query) {
        return {
          success: false,
          output: '错误：symbols 查询需要 query 参数',
          isError: true,
          duration: Date.now() - startTime,
        }
      }

      // 降级：在文件中搜索符号名
      return this.searchSymbolInFile(resolvedPath, query, context, startTime)
    }

    // 位置类查询的降级
    if (!line || !column) {
      return {
        success: true,
        output: `提示：LSP 服务器未连接，无法执行 ${action} 查询。请配置 MCP LSP 服务器以获得完整的代码智能功能。\n降级模式需要提供 line 和 column 参数。`,
        isError: false,
        duration: Date.now() - startTime,
      }
    }

    // 读取文件内容，返回指定行附近的上下文
    return this.getContextAroundPosition(resolvedPath, line, column, action, startTime)
  }

  /**
   * 在文件中搜索符号名（symbols 降级方案）
   */
  private async searchSymbolInFile(
    resolvedPath: string,
    query: string,
    context: ToolExecutionContext,
    startTime: number,
  ): Promise<ToolExecutionResult> {
    try {
      const content = await readFile(resolvedPath, 'utf-8')
      const lines = content.split('\n')
      const matches: string[] = []

      // 搜索包含查询词的行
      const queryLower = query.toLowerCase()
      for (let i = 0; i < lines.length && matches.length < 50; i++) {
        const line = lines[i]
        if (line !== undefined && line.toLowerCase().includes(queryLower)) {
          matches.push(`${resolvedPath}:${i + 1}:${line.trim()}`)
        }
      }

      let output: string
      if (matches.length === 0) {
        output = `（降级模式）在 ${resolvedPath} 中未找到符号 "${query}"。\n提示：配置 MCP LSP 服务器可获得更精确的工作区符号搜索。`
      } else {
        output = `（降级模式）在 ${resolvedPath} 中找到 ${matches.length} 处包含 "${query}" 的行：\n${matches.join('\n')}\n提示：配置 MCP LSP 服务器可获得更精确的符号搜索。`
      }

      return {
        success: true,
        output: truncateOutput(output, context.maxOutputLength, { mode: 'head-only' }),
        isError: false,
        duration: Date.now() - startTime,
      }
    } catch {
      return {
        success: false,
        output: `错误：无法读取文件 ${resolvedPath}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }
  }

  /**
   * 获取指定位置附近的代码上下文（位置类查询降级方案）
   */
  private async getContextAroundPosition(
    resolvedPath: string,
    line: number,
    column: number,
    action: LspAction,
    startTime: number,
  ): Promise<ToolExecutionResult> {
    try {
      const content = await readFile(resolvedPath, 'utf-8')
      const lines = content.split('\n')

      // 行号验证
      if (line < 1 || line > lines.length) {
        return {
          success: false,
          output: `错误：行号 ${line} 超出范围（文件共 ${lines.length} 行）`,
          isError: true,
          duration: Date.now() - startTime,
        }
      }

      // 获取目标行及上下文
      const contextRadius = 3
      const startLine = Math.max(1, line - contextRadius)
      const endLine = Math.min(lines.length, line + contextRadius)

      const contextLines: string[] = []
      for (let i = startLine; i <= endLine; i++) {
        const contextLine = lines[i - 1]
        const marker = i === line ? '>>>' : '   '
        contextLines.push(`${marker} ${i}: ${contextLine ?? ''}`)
      }

      // 提取目标行的单词
      const targetLine = lines[line - 1]
      const word = targetLine ? this.extractWordAtPosition(targetLine, column) : ''

      const actionDesc: Record<LspAction, string> = {
        definitions: '定义',
        references: '引用',
        hover: '类型信息',
        completions: '补全',
        symbols: '符号',
      }

      let output = `（降级模式）LSP 服务器未连接，无法执行 ${actionDesc[action]} 查询。\n`
      output += `文件：${resolvedPath}\n`
      output += `位置：行 ${line}，列 ${column}\n`
      if (word) {
        output += `光标处标识符：${word}\n`
      }
      output += `\n上下文代码：\n${contextLines.join('\n')}\n\n`
      output += `提示：配置 MCP LSP 服务器（名称为 "lsp"）可获得完整的代码智能功能。`

      return {
        success: true,
        output,
        isError: false,
        duration: Date.now() - startTime,
      }
    } catch {
      return {
        success: false,
        output: `错误：无法读取文件 ${resolvedPath}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }
  }

  /**
   * 提取指定位置的单词
   */
  private extractWordAtPosition(line: string, column: number): string {
    if (column < 1 || column > line.length) return ''

    // 标识符字符：字母、数字、下划线
    const isIdentChar = (ch: string | undefined) => ch !== undefined && /[a-zA-Z0-9_]/.test(ch)

    let start = column - 1
    let end = column - 1

    // 向左扩展
    while (start > 0 && isIdentChar(line[start - 1])) {
      start--
    }

    // 向右扩展
    while (end < line.length - 1 && isIdentChar(line[end + 1])) {
      end++
    }

    return line.slice(start, end + 1)
  }


}