/**
 * MCP Prompt 模板
 *
 * 实现从 MCP 服务器获取 Prompt 模板列表、获取模板内容、
 * 参数化填充，并将模板内容注入到当前对话上下文中。
 *
 * @module mcp/prompt-template
 */

import type { MCPClientManager } from './client-manager.js'
import type { MCPPromptTemplate, MCPPromptGetRequest, MCPPromptMessage } from './types.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('MCPPromptTemplate')

/**
 * MCP Prompt 模板管理器
 *
 * 提供统一的 MCP Prompt 模板获取和填充接口，
 * 支持参数化填充和必填参数校验。
 */
export class MCPPromptTemplateManager {
  /** MCP 客户端管理器 */
  private readonly clientManager: MCPClientManager

  constructor(clientManager: MCPClientManager) {
    this.clientManager = clientManager
  }

  /**
   * 获取指定 MCP 服务器的 Prompt 模板列表
   *
   * @param serverName 服务器名称
   * @returns Prompt 模板列表，失败时返回空数组
   */
  async listPrompts(serverName: string): Promise<MCPPromptTemplate[]> {
    try {
      return await this.clientManager.listPrompts(serverName)
    } catch (error) {
      logger.warn(`Prompt 模板列表获取失败 [${serverName}]:`, error)
      return []
    }
  }

  /**
   * 获取所有已连接 MCP 服务器的 Prompt 模板列表
   *
   * @returns 所有服务器的 Prompt 模板列表（含服务器名称标识）
   */
  async listAllPrompts(): Promise<Array<MCPPromptTemplate & { serverName: string }>> {
    const serverNames = this.clientManager.getConnectedServerNames()
    const allPrompts: Array<MCPPromptTemplate & { serverName: string }> = []

    for (const serverName of serverNames) {
      const prompts = await this.listPrompts(serverName)
      for (const prompt of prompts) {
        allPrompts.push({ ...prompt, serverName })
      }
    }

    return allPrompts
  }

  /**
   * 获取 Prompt 模板内容
   *
   * 获取指定 MCP Prompt 模板的内容，支持参数化填充。
   * 必填参数未提供时抛出错误。
   *
   * @param request Prompt 获取请求
   * @returns Prompt 模板内容文本
   * @throws 必填参数缺失时抛出错误
   */
  async getPrompt(request: MCPPromptGetRequest): Promise<string> {
    // 校验必填参数
    this.validateRequiredArguments(request)

    try {
      return await this.clientManager.getPrompt(
        request.serverName,
        request.name,
        request.arguments,
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logger.warn(`Prompt 模板获取失败 [${request.serverName}/${request.name}]: ${message}`)
      throw new Error(`Prompt 模板获取失败: ${message}`)
    }
  }

  /**
   * 获取 Prompt 模板内容并解析为消息列表
   *
   * @param request Prompt 获取请求
   * @returns Prompt 消息列表
   */
  async getPromptAsMessages(request: MCPPromptGetRequest): Promise<MCPPromptMessage[]> {
    const content = await this.getPrompt(request)

    // 将 Prompt 内容解析为消息列表
    // MCP SDK 返回的 getPrompt 结果包含 messages 数组，
    // 这里简化处理：将整个内容作为单条用户消息
    return [
      {
        role: 'user',
        content,
      },
    ]
  }

  /**
   * 填充 Prompt 模板参数
   *
   * 检查模板参数是否完整，返回缺失的必填参数名称列表。
   *
   * @param serverName 服务器名称
   * @param promptName 模板名称
   * @param providedArgs 已提供的参数
   * @returns 缺失的必填参数名称列表
   */
  async getMissingRequiredArguments(
    serverName: string,
    promptName: string,
    providedArgs?: Record<string, string>,
  ): Promise<string[]> {
    const prompts = await this.listPrompts(serverName)
    const template = prompts.find(p => p.name === promptName)

    if (!template?.arguments) {
      return []
    }

    const missing: string[] = []
    for (const arg of template.arguments) {
      if (arg.required && (!providedArgs || !(arg.name in providedArgs))) {
        missing.push(arg.name)
      }
    }

    return missing
  }

  // ─── 私有方法 ─────────────────────────────────────────────

  /**
   * 校验 Prompt 模板必填参数
   *
   * 先获取模板定义，检查必填参数是否已提供。
   *
   * @throws 必填参数缺失时抛出错误
   */
  private async validateRequiredArguments(request: MCPPromptGetRequest): Promise<void> {
    const missingArgs = await this.getMissingRequiredArguments(
      request.serverName,
      request.name,
      request.arguments,
    )

    if (missingArgs.length > 0) {
      throw new Error(
        `Prompt 模板 "${request.name}" 缺少必填参数: ${missingArgs.join(', ')}。` +
        '请提供所有必填参数后重试。',
      )
    }
  }
}