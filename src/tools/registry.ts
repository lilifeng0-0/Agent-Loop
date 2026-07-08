/**
 * ToolRegistry — 工具注册表
 *
 * 管理所有工具执行器的注册、查询和执行，
 * 是工具系统的核心调度中心。
 *
 * 审计日志：记录所有工具执行情况，包括工具名、参数摘要、
 * 执行时间、结果状态等，便于安全审计和问题排查。
 *
 * @module tools/registry
 */

import type { ToolDefinition } from '../types/message'
import type { ToolExecutor, ToolExecutionResult, ToolExecutionContext } from './types'
import type { MCPClientManager } from '../mcp/client-manager.js'
import type { SqliteStore } from '../storage/sqlite-store.js'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { BashTool } from './bash'
import { ReadTool } from './read'
import { WriteTool } from './write'
import { EditTool } from './edit'
import { GlobTool } from './glob'
import { GrepTool } from './grep'
import { TodoTool } from './todo'
import { WebFetchTool } from './web-fetch'
import { WebSearchTool } from './web-search'
import { DuckDuckGoSearchBackend } from './duckduckgo-search-backend'
import { TaskOutputTool } from './task-output'
import { LspQueryTool } from './lsp-query'
import { HistoryQueryTool } from './history-query'
import { SkillTool } from './skill-tool'
import { SkillInstallTool } from './skill-install'
import { SessionSearchTool } from './session-search-tool'
import type { ForkAgentManager } from '../fork/agent-manager'
import type { SkillRegistry } from '../types/skill'
import { FineGrainedPermission, type PermissionRule } from '../skills/fine-grained-permission'

// ─── 审计日志类型 ─────────────────────────────────────────

/** 审计日志条目 */
export interface AuditLogEntry {
  /** 工具名称 */
  toolName: string
  /** 执行时间戳 */
  timestamp: number
  /** 参数摘要（截断后的关键参数信息） */
  paramSummary: string
  /** 执行耗时（毫秒） */
  duration: number
  /** 是否成功 */
  success: boolean
  /** 错误信息（失败时） */
  error?: string
}

/** 审计日志最大条目数 */
const MAX_AUDIT_LOG_ENTRIES = 1000

/** 参数摘要最大长度 */
const PARAM_SUMMARY_MAX_LENGTH = 200

/** P1-8 修复：审计日志持久化文件路径（默认 ~/.skill-canvas/data/tool-audit.jsonl） */
const DEFAULT_AUDIT_LOG_PATH = () => {
  try {
    const { PATHS } = require('../config')
    return path.join(PATHS.DATA_DIR, 'tool-audit.jsonl')
  } catch {
    return path.join(process.env.HOME ?? process.env.USERPROFILE ?? '/tmp', '.skill-canvas', 'data', 'tool-audit.jsonl')
  }
}

/**
 * 工具注册表
 *
 * 集中管理工具的注册、查询和执行，
 * 提供 ToolDefinition 列表供 LLM 使用。
 *
 * 审计日志记录所有工具执行情况，支持安全审计和问题排查。
 */
export class ToolRegistry {
  /** 已注册的工具执行器映射 */
  private executors: Map<string, ToolExecutor> = new Map()

  /** 工具执行审计日志 */
  private auditLog: AuditLogEntry[] = []

  /** P1-8 修复：审计日志持久化文件路径 */
  private readonly auditLogPath: string

  /** 细粒度权限评估器 — 用于权限驱动的工具列表过滤 */
  private fineGrainedPermission: FineGrainedPermission

  constructor() {
    this.fineGrainedPermission = new FineGrainedPermission()
    // P1-8 修复：初始化审计日志持久化路径
    this.auditLogPath = DEFAULT_AUDIT_LOG_PATH()
  }

  /**
   * 注册工具
   *
   * @param executor 工具执行器实例
   */
  register(executor: ToolExecutor): void {
    if (this.executors.has(executor.name)) {
      // 幂等处理：工具已注册时跳过，不抛异常
      // 这在多个 AgentLoop 共享同一个 ToolRegistry 时是正常情况
      return
    }
    this.executors.set(executor.name, executor)
  }

  /**
   * 获取工具
   *
   * @param name 工具名称
   * @returns 工具执行器，不存在则返回 undefined
   */
  get(name: string): ToolExecutor | undefined {
    return this.executors.get(name)
  }

  /**
   * 获取所有已注册的工具
   */
  getAll(): ToolExecutor[] {
    return Array.from(this.executors.values())
  }

  /**
   * 获取所有工具的 ToolDefinition 列表
   *
   * 生成供 LLM 使用的工具定义列表，
   * 包含工具名称、描述和输入 Schema。
   *
   * 权限驱动过滤：调用 FineGrainedPermission.filterDeniedTools()
   * 从返回给 LLM 的工具列表中移除被拒绝的工具。
   * 被拒绝的工具不会出现在 LLM 的可用工具列表中，
   * 从根本上防止 LLM 尝试调用被拒绝的工具。
   */
  getToolDefinitions(): ToolDefinition[] {
    const allTools = this.getAll().map(executor => ({
      name: executor.name,
      description: executor.description,
      inputSchema: executor.inputSchema,
    }))

    // 权限驱动过滤：移除被拒绝的工具
    return this.fineGrainedPermission.filterDeniedTools(allTools)
  }

  /**
   * 执行工具
   *
   * 根据工具名称查找执行器并执行，返回执行结果。
   * 如果工具不存在，返回错误结果。
   * 每次执行都会记录审计日志。
   *
   * P1-7 修复：如果 context 中包含 __denyList，在执行前检查
   * 工具是否在拒绝列表中，强制执行权限继承。
   *
   * @param name 工具名称
   * @param input 工具输入参数
   * @param context 工具执行上下文
   */
  async execute(
    name: string,
    input: Record<string, unknown>,
    context: ToolExecutionContext,
  ): Promise<ToolExecutionResult> {
    const executor = this.executors.get(name)
    const timestamp = Date.now()
    const paramSummary = this.summarizeParams(name, input)

    if (!executor) {
      // 记录审计日志：未知工具
      this.logToolExecution({
        toolName: name,
        timestamp,
        paramSummary,
        duration: 0,
        success: false,
        error: `未知工具 "${name}"`,
      })

      return {
        success: false,
        output: `错误：未知工具 "${name}"，可用工具：${this.getAvailableToolNames()}`,
        isError: true,
        duration: 0,
      }
    }

    // P1-7 修复：检查 denyList，强制执行权限继承
    const denyList = (context as unknown as Record<string, unknown>).__denyList as string[] | undefined
    if (denyList && denyList.includes(name)) {
      this.logToolExecution({
        toolName: name,
        timestamp,
        paramSummary,
        duration: 0,
        success: false,
        error: `权限拒绝：工具 "${name}" 在父 Agent 的 deny 列表中，禁止执行`,
      })

      return {
        success: false,
        output: `权限拒绝：工具 "${name}" 在父 Agent 的 deny 列表中，禁止执行`,
        isError: true,
        duration: 0,
      }
    }

    // 执行工具并记录审计日志
    try {
      const result = await executor.execute(input, context)

      this.logToolExecution({
        toolName: name,
        timestamp,
        paramSummary,
        duration: result.duration,
        success: result.success,
        error: result.success ? undefined : (result.isError ? result.output : undefined),
      })

      return result
    } catch (err) {
      const error = err as Error

      this.logToolExecution({
        toolName: name,
        timestamp,
        paramSummary,
        duration: Date.now() - timestamp,
        success: false,
        error: error.message,
      })

      return {
        success: false,
        output: `工具执行异常：${error.message}`,
        isError: true,
        duration: Date.now() - timestamp,
      }
    }
  }

  /**
   * 获取审计日志
   *
   * 返回所有工具执行的审计记录，按时间倒序排列（最新的在前）。
   *
   * @returns 审计日志条目数组
   */
  getAuditLog(): AuditLogEntry[] {
    return [...this.auditLog].reverse()
  }

  /**
   * 清除审计日志
   */
  clearAuditLog(): void {
    this.auditLog = []
  }

  /**
   * 记录工具执行审计日志
   *
   * 当日志条目超过最大数量时，自动移除最旧的条目。
   * P1-8 修复：默认持久化审计日志到 JSONL 文件。
   *
   * @param entry 审计日志条目
   */
  private logToolExecution(entry: AuditLogEntry): void {
    this.auditLog.push(entry)

    // 超过最大条目数时移除最旧的
    if (this.auditLog.length > MAX_AUDIT_LOG_ENTRIES) {
      this.auditLog.shift()
    }

    // P1-8 修复：持久化到 JSONL 文件
    this.persistAuditEntry(entry)
  }

  /**
   * P1-8 修复：将审计日志条目追加到 JSONL 文件
   */
  private persistAuditEntry(entry: AuditLogEntry): void {
    try {
      const dir = path.dirname(this.auditLogPath)
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true })
      }
      const line = JSON.stringify(entry) + '\n'
      fs.appendFileSync(this.auditLogPath, line, 'utf-8')
    } catch {
      // 持久化失败不影响主流程
    }
  }

  /**
   * 生成参数摘要
   *
   * 将工具输入参数转换为简短的摘要字符串，
   * 避免在审计日志中记录完整的参数内容（可能包含敏感信息）。
   *
   * @param toolName 工具名称
   * @param input 工具输入参数
   * @returns 参数摘要字符串
   */
  private summarizeParams(_toolName: string, input: Record<string, unknown>): string {
    const keys = Object.keys(input)
    if (keys.length === 0) return '{}'

    // 对不同工具生成有意义的摘要
    const parts: string[] = []
    for (const key of keys) {
      const value = input[key]
      if (typeof value === 'string') {
        // 字符串值截断
        const truncated = value.length > 50 ? value.slice(0, 50) + '...' : value
        parts.push(`${key}="${truncated}"`)
      } else if (typeof value === 'number' || typeof value === 'boolean') {
        parts.push(`${key}=${String(value)}`)
      } else if (Array.isArray(value)) {
        parts.push(`${key}=[${value.length} items]`)
      } else if (value === null || value === undefined) {
        parts.push(`${key}=null`)
      } else {
        parts.push(`${key}=<object>`)
      }
    }

    const summary = parts.join(', ')
    return summary.length > PARAM_SUMMARY_MAX_LENGTH
      ? summary.slice(0, PARAM_SUMMARY_MAX_LENGTH) + '...'
      : summary
  }

  /**
   * 检查工具是否为并发安全
   *
   * @param name 工具名称
   */
  isConcurrentSafe(name: string): boolean {
    const executor = this.executors.get(name)
    return executor?.concurrentSafe ?? false
  }

  /**
   * 注册默认工具集
   *
   * 注册 Bash、Read、Write、Edit、Glob、Grep、Todo、WebFetch、WebSearch、HistoryQuery 十个核心工具。
   * WebSearchTool 未配置 SearchBackend 时降级为不可用状态（execute 返回错误提示），不阻塞服务器启动。
   */
  registerDefaults(): void {
    this.register(new BashTool())
    this.register(new ReadTool())
    this.register(new WriteTool())
    this.register(new EditTool())
    this.register(new GlobTool())
    this.register(new GrepTool())
    this.register(new TodoTool())
    this.register(new WebFetchTool())
    this.register(new WebSearchTool(new DuckDuckGoSearchBackend()))
    this.register(new HistoryQueryTool())
  }

  /**
   * 注册 LSP 查询工具
   *
   * 需要传入 MCPClientManager 实例以桥接 LSP 服务器。
   * 如果 mcpClientManager 为 null，LSP 工具将降级为文本搜索模式。
   *
   * @param mcpClientManager MCP 客户端管理器（可选）
   */
  registerLspQueryTool(mcpClientManager?: MCPClientManager | null): void {
    this.register(new LspQueryTool(mcpClientManager))
  }

  /**
   * 注册 TaskOutput 工具
   *
   * 需要传入 ForkAgentManager 实例，用于查询后台任务状态。
   *
   * @param manager - ForkAgentManager 实例
   */
  registerTaskOutputTool(manager: ForkAgentManager): void {
    this.register(new TaskOutputTool(manager))
  }

  /**
   * 注册 Skill 加载工具
   *
   * 需要传入 SkillRegistry 实例和技能目录路径，
   * 让 LLM 可以通过 skill 工具按需加载技能内容。
   *
   * @param skillRegistry - Skill 注册表实例
   * @param skillsDir - 技能目录根路径（绝对路径）
   */
  registerSkillTool(skillRegistry: SkillRegistry, skillsDir: string): void {
    this.register(new SkillTool(skillRegistry, skillsDir))
  }

  /**
   * 注册技能安装工具
   *
   * 需要传入 SkillRegistryImpl 实例（非 SkillRegistry 接口），
   * 因为安装工具需要调用 register() 方法动态注册新技能。
   *
   * @param skillRegistry - SkillRegistryImpl 实例
   */
  registerSkillInstallTool(skillRegistry: import('../skills/skill-registry').SkillRegistryImpl): void {
    this.register(new SkillInstallTool(skillRegistry))
  }

  /**
   * 注册会话全文搜索工具
   *
   * 需要传入 SqliteStore 实例，用于搜索历史会话内容。
   * 这是进化引擎 Dream/Distill 的数据输入通道。
   *
   * @param store - SqliteStore 实例
   */
  registerSessionSearchTool(store: SqliteStore): void {
    this.register(new SessionSearchTool(store))
  }

  /**
   * 设置细粒度权限规则
   *
   * 替换当前所有权限规则，用于从外部（如 BlastRadiusPermissionSkill）
   * 注入权限规则到 ToolRegistry。
   *
   * @param rules - 权限规则数组
   */
  setPermissionRules(rules: PermissionRule[]): void {
    this.fineGrainedPermission = new FineGrainedPermission(rules)
  }

  /**
   * 添加单条细粒度权限规则
   *
   * @param rule - 权限规则
   */
  addPermissionRule(rule: PermissionRule): void {
    this.fineGrainedPermission.addRule(rule)
  }

  /**
   * 从配置加载细粒度权限规则
   *
   * 支持简单格式、细粒度格式和规则数组格式。
   *
   * @param config - 配置对象
   */
  loadPermissionConfig(config: Record<string, unknown>): void {
    this.fineGrainedPermission = FineGrainedPermission.fromConfig(config)
  }

  /**
   * 获取细粒度权限评估器实例
   *
   * 用于外部代码访问 FineGrainedPermission，
   * 例如 BlastRadiusPermissionSkill 同步权限状态。
   */
  getFineGrainedPermission(): FineGrainedPermission {
    return this.fineGrainedPermission
  }

  /**
   * 获取可用工具名称列表（用于错误提示）
   */
   private getAvailableToolNames(): string {
    return Array.from(this.executors.keys()).join(', ')
  }
}