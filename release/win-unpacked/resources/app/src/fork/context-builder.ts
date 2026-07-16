/**
 * ForkContextBuilder — ForkContext 构建器
 *
 * 在 Fork Agent spawn 时构建完整的 ForkContext，包含：
 * - 快照 system prompt
 * - 快照 tool schema
 * - 快照权限规则集
 * - 深拷贝消息列表
 * - 生成 watermarkMsgID
 * - 验证工具不变量
 * - 配置 cache breakpoint
 * - Session Resume：从 checkpoint 加载恢复对话上下文
 *
 * 构建时间不超过 1 秒，使用构建开始时刻的快照确保一致性。
 *
 * @module fork/context-builder
 */

import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import * as fs from 'node:fs/promises'

import * as path from 'node:path'
import type { Message, ToolDefinition } from '../types/message.js'
import type { RebuildResult } from '../engine/session-resume.js'
import type {
  AgentLoopState,
  CacheBreakpointConfig,
  ForkContext,
  ForkIsolationMode,
  ModelIdentifier,
  PermissionRuleSet,
  WorktreeCreateResult,
  WorktreeInfo,
  WorktreeMergeResult,
} from './types.js'
import { createLogger } from '../utils/logger.js'

/** Git 命令超时时间（10 秒） */
const GIT_COMMAND_TIMEOUT_MS = 10_000

/** Git 合并超时时间（30 秒） */
const GIT_MERGE_TIMEOUT_MS = 30_000

const logger = createLogger('ForkContextBuilder')

/** execFile 的 Promise 版本 */
const execFileAsync = promisify(execFile)

/** SessionResume 实例类型（避免循环依赖，仅导入类型） */
type SessionResumeInstance = import('../engine/session-resume.js').SessionResume

/**
 * ForkContext 构建器
 *
 * 从父 Agent 的运行状态构建 ForkContext，
 * 确保子 Agent 获得完整且一致的启动上下文。
 *
 * 同时支持 Session Resume：从 checkpoint 加载恢复对话上下文，
 * 注入 rebuild boundary 合成消息，让 LLM 在新 session 中恢复上下文。
 */
export class ForkContextBuilder {
  /** SessionResume 实例（可选，用于从 checkpoint 恢复） */
  private sessionResume: SessionResumeInstance | null = null

  /** A8: 活跃的 worktree 映射 */
  private activeWorktrees: Map<string, WorktreeInfo> = new Map()

  /** A8: 默认隔离模式 */
  private defaultIsolation: ForkIsolationMode = 'logical'

  /** P2-28 修复：进程退出清理钩子是否已注册 */
  private exitHandlerRegistered = false

  /**
   * 设置 SessionResume 实例
   *
   * 注入 SessionResume 以启用从 checkpoint 恢复对话上下文的能力。
   * 必须在调用 buildResumeContext() 之前设置。
   *
   * @param sessionResume - SessionResume 实例
   */
  setSessionResume(sessionResume: SessionResumeInstance): void {
    this.sessionResume = sessionResume
  }

  /**
   * A8: 设置默认隔离模式
   *
   * @param isolation - 隔离模式
   */
  setDefaultIsolation(isolation: ForkIsolationMode): void {
    this.defaultIsolation = isolation
  }

  /**
   * 从 checkpoint 恢复构建 ForkContext
   *
   * 调用 SessionResume.resumeFromCheckpoint() 获取重建后的消息，
   * 然后构建 ForkContext 用于新 session。
   *
   * 如果 SessionResume 未设置或恢复失败，返回空 ForkContext。
   *
   * @param sessionId - 要恢复的 Session ID
   * @param parentState - 父 Agent 的运行状态（用于 system prompt、tools、权限等）
   * @param delegationOptions - 委托控制选项（可选，包含 currentDepth 和 agentRole）
   * @returns 包含重建结果和 ForkContext 的对象
   */
  async buildResumeContext(
    sessionId: string,
    parentState: AgentLoopState,
    delegationOptions?: { currentDepth?: number; agentRole?: 'leaf' | 'orchestrator' },
  ): Promise<{ result: RebuildResult; context: ForkContext | null }> {
    if (!this.sessionResume) {
      return {
        result: {
          messages: [],
          summary: '',
          preservedCount: 0,
          success: false,
          error: 'SessionResume 未设置，请先调用 setSessionResume()',
        },
        context: null,
      }
    }

    // 从 checkpoint 恢复消息
    const result = await this.sessionResume.resumeFromCheckpoint(sessionId)

    if (!result.success || result.messages.length === 0) {
      return { result, context: null }
    }

    // 使用恢复后的消息构建 ForkContext
    const context = this.buildFromResumedMessages(result.messages, parentState, delegationOptions)

    return { result, context }
  }

  /**
   * 从恢复的消息构建 ForkContext
   *
   * 使用 SessionResume 重建后的消息列表替代父 Agent 的原始消息，
   * 其余字段（system prompt、tools、权限等）从父 Agent 状态快照。
   *
   * @param resumedMessages - SessionResume 重建后的消息列表
   * @param parentState - 父 Agent 的运行状态
   * @param delegationOptions - 委托控制选项（可选，包含 currentDepth 和 agentRole）
   * @returns ForkContext 实例
   */
  private buildFromResumedMessages(
    resumedMessages: Message[],
    parentState: AgentLoopState,
    delegationOptions?: { currentDepth?: number; agentRole?: 'leaf' | 'orchestrator' },
  ): ForkContext {
    // 1. 快照 system prompt
    const system = this.snapshotSystemPrompt(parentState)

    // 2. 快照 tool schema
    const tools = this.snapshotTools(parentState)

    // 3. 快照权限规则集
    const parentPermission = this.extractPermissionRules(parentState)

    // 4. 使用恢复后的消息（深拷贝，确保隔离）
    // P2-24 修复：structuredClone 降级方案
    let inheritedMessages: Message[]
    try {
      inheritedMessages = structuredClone(resumedMessages)
    } catch {
      try {
        inheritedMessages = JSON.parse(JSON.stringify(resumedMessages)) as Message[]
      } catch {
        logger.warn('P2-24: 恢复消息深拷贝失败，使用原始引用')
        inheritedMessages = [...resumedMessages]
      }
    }

    // 5. 生成 watermarkMsgID
    const watermarkMsgID = this.generateWatermarkMsgID()

    // 6. 验证工具不变量
    this.validateToolsInvariant(tools, parentState)

    // 7. 配置 cache breakpoint
    const cacheBreakpoints: CacheBreakpointConfig = {
      systemPromptBreakpoint: true,
      messageBreakpointCount: 2,
    }

    // 8. 模型标识
    const model: ModelIdentifier = {
      providerID: parentState.modelConfig.provider,
      modelID: parentState.modelConfig.model,
    }

    // 9. 注入权限拒绝列表
    const injectedPermissionDenyList = [...parentState.denyList]

    return {
      system,
      tools,
      parentPermission,
      inheritedMessages,
      watermarkMsgID,
      model,
      cacheBreakpoints,
      injectedPermissionDenyList,
      currentDepth: delegationOptions?.currentDepth,
      agentRole: delegationOptions?.agentRole,
    }
  }

  /**
   * 构建 ForkContext
   *
   * 从父 Agent 的当前状态快照构建完整的 ForkContext。
   * 所有数据在构建开始时刻冻结，确保一致性。
   *
   * A8: 支持 isolation 选项，当 isolation='worktree' 时创建 git worktree。
   *
   * P2-17 修复：build() 改为异步方法。
   * 原实现使用 require('node:child_process').execFileSync 同步调用 git，
   * 违反项目编码规范（5.4 异步模式：异步优先，所有 I/O 操作使用 async/await），
   * 且同步调用会阻塞 Node.js 事件循环。
   * 修复后使用已有的 execFileAsync（promisify(execFile)）异步创建 worktree。
   *
   * @param parentState - 父 Agent 的运行状态
   * @param isolation - A8: 隔离模式（可选，默认使用 defaultIsolation）
   * @param delegationOptions - 委托控制选项（可选，包含 currentDepth 和 agentRole）
   * @returns ForkContext 实例
   * @throws 工具不变量验证失败时抛出错误
   */
  async build(
    parentState: AgentLoopState,
    isolation?: ForkIsolationMode,
    delegationOptions?: { currentDepth?: number; agentRole?: 'leaf' | 'orchestrator' },
  ): Promise<ForkContext> {
    const effectiveIsolation = isolation ?? this.defaultIsolation

    // 1. 快照 system prompt
    const system = this.snapshotSystemPrompt(parentState)

    // 2. 快照 tool schema
    const tools = this.snapshotTools(parentState)

    // 3. 快照权限规则集
    const parentPermission = this.extractPermissionRules(parentState)

    // 4. 深拷贝消息列表
    const inheritedMessages = this.snapshotMessages(parentState)

    // 5. 生成 watermarkMsgID
    const watermarkMsgID = this.generateWatermarkMsgID()

    // 6. 验证工具不变量
    this.validateToolsInvariant(tools, parentState)

    // 7. 配置 cache breakpoint
    const cacheBreakpoints: CacheBreakpointConfig = {
      systemPromptBreakpoint: true,
      messageBreakpointCount: 2,
    }

    // 8. 模型标识
    const model: ModelIdentifier = {
      providerID: parentState.modelConfig.provider,
      modelID: parentState.modelConfig.model,
    }

    // 9. 注入权限拒绝列表（从父 Agent 的 denyList 继承）
    const injectedPermissionDenyList = [...parentState.denyList]

    // A8: Worktree 隔离处理
    let worktreePath: string | undefined
    let worktreeNotice: string | undefined

    if (effectiveIsolation === 'worktree') {
      // P2-17 修复：使用异步 createWorktree 替代同步 createWorktreeSync
      const worktreeResult = await this.createWorktree(parentState.workingDirectory, watermarkMsgID)
      if (worktreeResult.success && worktreeResult.worktree) {
        worktreePath = worktreeResult.worktree.path
        worktreeNotice = this.buildWorktreeNotice(worktreeResult.worktree)
        this.activeWorktrees.set(watermarkMsgID, worktreeResult.worktree)
      } else {
        // worktree 创建失败，回退到逻辑隔离
        logger.warn(
          `Worktree 创建失败，回退到逻辑隔离: ${worktreeResult.error}`,
        )
      }
    }

    return {
      system,
      tools,
      parentPermission,
      inheritedMessages,
      watermarkMsgID,
      model,
      cacheBreakpoints,
      injectedPermissionDenyList,
      isolation: worktreePath ? 'worktree' : 'logical',
      worktreePath,
      worktreeNotice,
      currentDepth: delegationOptions?.currentDepth,
      agentRole: delegationOptions?.agentRole,
    }
  }

  /**
   * 快照 system prompt
   *
   * 将 system prompt 包装为字符串数组。
   */
  private snapshotSystemPrompt(parentState: AgentLoopState): string[] {
    return [parentState.systemPrompt]
  }

  /**
   * 快照 tool schema
   *
   * 将可用工具列表转换为 Map<string, ToolDefinition>。
   */
  private snapshotTools(parentState: AgentLoopState): Map<string, ToolDefinition> {
    const tools = new Map<string, ToolDefinition>()
    for (const tool of parentState.availableTools) {
      tools.set(tool.name, tool)
    }
    return tools
  }

  /**
   * 提取权限规则
   *
   * 从父 Agent 状态中提取权限允许、拒绝和确认列表。
   */
  private extractPermissionRules(parentState: AgentLoopState): PermissionRuleSet {
    return {
      allow: [...parentState.allowList],
      deny: [...parentState.denyList],
      ask: [...parentState.confirmList],
    }
  }

  /**
   * 快照消息列表
   *
   * 深拷贝父 Agent 的消息列表，确保子 Agent 修改不影响父 Agent。
   *
   * P2-24 修复：structuredClone 对包含函数、Symbol 等不可克隆对象时会抛出异常。
   * 添加 try-catch 降级方案：先尝试 structuredClone，失败则使用 JSON 序列化。
   */
  private snapshotMessages(parentState: AgentLoopState): AgentLoopState['messages'] {
    try {
      return structuredClone(parentState.messages)
    } catch (error) {
      // P2-24 修复：structuredClone 失败时降级为 JSON 序列化
      logger.warn(
        `P2-24: structuredClone 失败，降级为 JSON 序列化: ${error instanceof Error ? error.message : String(error)}`
      )
      try {
        return JSON.parse(JSON.stringify(parentState.messages)) as AgentLoopState['messages']
      } catch (jsonError) {
        // JSON 序列化也失败（极罕见），返回空数组防止崩溃
        logger.error(
          `P2-24: JSON 序列化也失败，返回空消息列表: ${jsonError instanceof Error ? jsonError.message : String(jsonError)}`
        )
        return []
      }
    }
  }

  /**
   * 生成 watermarkMsgID
   *
   * 格式：wm-{timestamp}-{uuid}，用于标记 Fork Agent spawn 时刻的消息边界。
   */
  private generateWatermarkMsgID(): string {
    return `wm-${Date.now()}-${randomUUID()}`
  }

  /**
   * 验证工具不变量
   *
   * 确保子 Agent 的 tool schema 与父 Agent 完全一致。
   * 验证失败时中止 Fork，记录错误日志。
   *
   * @param tools - 快照的工具 Map
   * @param parentState - 父 Agent 状态
   * @throws 工具不变量验证失败时抛出错误
   */
  private validateToolsInvariant(
    tools: Map<string, ToolDefinition>,
    parentState: AgentLoopState,
  ): void {
    const parentToolNames = new Set(parentState.availableTools.map(t => t.name))

    for (const [name] of tools) {
      if (!parentToolNames.has(name)) {
        throw new Error(`工具不变量验证失败：${name} 不在父 Agent 工具列表中`)
      }
    }

    // 反向检查：父 Agent 的工具是否都在快照中
    for (const tool of parentState.availableTools) {
      if (!tools.has(tool.name)) {
        throw new Error(`工具不变量验证失败：${tool.name} 未包含在 ForkContext 快照中`)
      }
    }
  }

  // ─── A8: Worktree 方法 ──────────────────────────────────

  /**

   * A8: 构建 worktree 通知提示
   *
   * 注入到子 Agent 的 system prompt 中，提示路径翻译。
   *
   * @param worktree - Worktree 信息
   * @returns 通知提示文本
   */
  buildWorktreeNotice(worktree: WorktreeInfo): string {
    return [
      `⚠️ 你正在隔离的 git worktree 中工作。`,
      ``,
      `关键信息：`,
      `- 你的工作目录: ${worktree.path}`,
      `- 原始项目目录: ${worktree.originalWorkDir}`,
      `- 工作分支: ${worktree.branch}`,
      ``,
      `路径翻译规则：`,
      `- 当你需要引用原始项目中的文件时，请将路径从 ${worktree.originalWorkDir} 替换为 ${worktree.path}`,
      `- 你的所有文件修改都在 worktree 中，不会影响原始项目`,
      `- 完成后，变更将通过 git merge 合并回原始项目`,
      ``,
      // P2-23 修复：明确禁止修改 worktree 外的文件
      `⚠️ 安全约束：`,
      `- 你只能修改 ${worktree.path} 目录内的文件`,
      `- 禁止修改、创建或删除 worktree 目录外的任何文件`,
      `- 如果需要访问 worktree 外的文件，只能读取，不能写入`,
      `- 违反此约束将导致 fork 被强制终止`,
    ].join('\n')
  }

  /**
   * A8: 异步创建 git worktree
   *
   * 使用 git worktree add 创建隔离工作副本。
   * 异步版本，适用于非 build() 调用场景。
   *
   * P2-21 修复：创建失败后清理残留目录
   *
   * @param workDir - 原始工作目录
   * @param watermarkId - 水印 ID（用于分支名）
   * @returns 创建结果
   */
  async createWorktree(workDir: string, watermarkId: string): Promise<WorktreeCreateResult> {
    const branchName = `fork-${watermarkId.substring(0, 16)}`
    const worktreeDir = path.join(path.dirname(workDir), `.worktree-${branchName}`)

    try {
      await execFileAsync('git', [
        'worktree', 'add',
        worktreeDir,
        '-b', branchName,
        'HEAD',
      ], {
        cwd: workDir,
        timeout: GIT_COMMAND_TIMEOUT_MS,
      })

      const worktreeInfo: WorktreeInfo = {
        path: worktreeDir,
        branch: branchName,
        originalWorkDir: workDir,
        createdAt: Date.now(),
        isMerged: false,
      }

      this.activeWorktrees.set(watermarkId, worktreeInfo)

      // P2-28 修复：注册进程退出清理钩子，确保 worktree 在异常退出时被清理
      this.registerExitHandler()

      return { success: true, worktree: worktreeInfo }
    } catch (error) {
      // P2-21 修复：创建失败后清理残留目录和分支
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      try {
        // 尝试清理可能残留的 worktree 目录
        await fs.rm(worktreeDir, { recursive: true, force: true })
      } catch {
        // 目录清理失败不影响主流程
      }

      try {
        // 尝试清理可能残留的分支
        await execFileAsync('git', ['branch', '-D', branchName], {
          cwd: workDir,
          timeout: 5_000,
        })
      } catch {
        // 分支清理失败不影响主流程
      }

      return {
        success: false,
        error: `git worktree 创建失败: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  }

  /**
   * A8: 合并 worktree 变更回原始项目
   *
   * 检测 worktree 中的变更，通过 git merge 合并。
   *
   * @param watermarkId - 水印 ID
   * @returns 合并结果
   */
  async mergeWorktree(watermarkId: string): Promise<WorktreeMergeResult> {
    const worktree = this.activeWorktrees.get(watermarkId)
    if (!worktree) {
      return {
        success: false,
        hasConflicts: false,
        error: `Worktree "${watermarkId}" 不存在`,
      }
    }

    try {
      // 切换到原始工作目录并合并
      await execFileAsync('git', [
        'merge',
        worktree.branch,
        '--no-edit',
      ], {
        cwd: worktree.originalWorkDir,
        timeout: GIT_MERGE_TIMEOUT_MS,
      })

      // 获取合并提交哈希
      const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
        cwd: worktree.originalWorkDir,
      })

      const commitHash = stdout.trim()

      // 清理 worktree
      await this.removeWorktree(watermarkId)

      worktree.isMerged = true
      worktree.mergeCommitHash = commitHash

      return {
        success: true,
        commitHash,
        hasConflicts: false,
      }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error)

      // 检查是否有冲突
      const hasConflicts = errorMsg.includes('CONFLICT') || errorMsg.includes('conflict')

      if (hasConflicts) {
        // 尝试获取冲突文件列表
        let conflictFiles: string[] = []
        try {
          const { stdout } = await execFileAsync('git', ['diff', '--name-only', '--diff-filter=U'], {
            cwd: worktree.originalWorkDir,
          })
          conflictFiles = stdout.trim().split('\n').filter(Boolean)
        } catch (error) {
          // 获取冲突文件列表失败
          logger.error('conflict files list failed:', error)
        }

        // P2-25 修复：合并冲突时增强用户通知
        logger.warn(
          `P2-25: 合并冲突检测到 ${conflictFiles.length} 个冲突文件: ${conflictFiles.join(', ')}。` +
          `请手动解决冲突后执行 git add + git commit。` +
          `冲突文件列表: ${conflictFiles.length > 0 ? conflictFiles.join(', ') : '（无法获取列表）'}`
        )

        return {
          success: false,
          hasConflicts: true,
          conflictFiles,
          error: `合并冲突: ${errorMsg}`,
        }
      }

      return {
        success: false,
        hasConflicts: false,
        error: `合并失败: ${errorMsg}`,
      }
    }
  }

  /**
   * A8: 移除 worktree
   *
   * 清理 git worktree 和对应分支。
   *
   * @param watermarkId - 水印 ID
   */
  async removeWorktree(watermarkId: string): Promise<void> {
    const worktree = this.activeWorktrees.get(watermarkId)
    if (!worktree) return

    try {
      // 移除 worktree
      await execFileAsync('git', [
        'worktree', 'remove',
        worktree.path,
        '--force',
      ], {
        cwd: worktree.originalWorkDir,
        timeout: 10_000,
      })

      // 删除分支
      try {
        await execFileAsync('git', [
          'branch', '-D',
          worktree.branch,
        ], {
          cwd: worktree.originalWorkDir,
          timeout: 5_000,
        })
      } catch (error) {
        // 分支删除失败不影响主流程
        logger.error('branch deletion failed:', error)
      }
    } catch (error) {
      logger.warn(
        `Worktree 清理失败: ${error instanceof Error ? error.message : String(error)}`,
      )
    } finally {
      this.activeWorktrees.delete(watermarkId)
    }
  }

  /**
   * A8: 获取活跃的 worktree 列表
   */
  getActiveWorktrees(): WorktreeInfo[] {
    return Array.from(this.activeWorktrees.values())
  }

  /**
   * A8: 清理所有活跃的 worktree
   */
  async cleanupAllWorktrees(): Promise<number> {
    let count = 0
    for (const [watermarkId] of this.activeWorktrees) {
      await this.removeWorktree(watermarkId)
      count++
    }
    return count
  }

  /**
   * P2-28 修复：注册进程退出时的 worktree 清理钩子
   *
   * 在进程正常退出或 SIGINT/SIGTERM 时清理所有活跃的 worktree，
   * 防止 worktree 目录残留。
   * 使用 beforeExit 事件（可异步）和 SIGINT/SIGTERM 信号处理。
   */
  private registerExitHandler(): void {
    if (this.exitHandlerRegistered) return
    this.exitHandlerRegistered = true

    const cleanupHandler = () => {
      // 同步清理 worktree（在信号处理中不能使用异步操作）
      for (const [watermarkId, worktree] of this.activeWorktrees) {
        try {
          const { execFileSync } = require('node:child_process') as typeof import('node:child_process')
          execFileSync('git', ['worktree', 'remove', worktree.path, '--force'], {
            cwd: worktree.originalWorkDir,
            timeout: 5000,
          })
        } catch {
          // 信号处理中清理失败，只能记录
        }
        this.activeWorktrees.delete(watermarkId)
      }
    }

    // beforeExit：进程事件循环空闲时触发（可异步）
    process.on('beforeExit', async () => {
      await this.cleanupAllWorktrees()
    })

    // SIGINT/SIGTERM：进程被信号中断时触发（必须同步）
    process.on('SIGINT', () => {
      cleanupHandler()
      process.exit(130) // 128 + SIGINT(2)
    })

    process.on('SIGTERM', () => {
      cleanupHandler()
      process.exit(143) // 128 + SIGTERM(15)
    })
  }

  /**
   * P1-9 修复：清理过期 worktree 目录
   *
   * 扫描工作目录下的 .worktree-* 目录，如果创建时间超过指定超时时间，
   * 则自动清理。防止合并失败或忘记调用 merge 时 worktree 目录永久残留。
   *
   * @param workDir - 工作目录
   * @param maxAgeMs - 最大存活时间（毫秒，默认 24 小时）
   * @returns 清理的目录数量
   */
  async cleanupStaleWorktrees(workDir: string, maxAgeMs: number = 24 * 60 * 60 * 1000): Promise<number> {
    let cleanedCount = 0
    const parentDir = path.dirname(workDir)

    try {
      const entries = await fs.readdir(parentDir, { withFileTypes: true })
      const now = Date.now()

      for (const entry of entries) {
        if (entry.isDirectory() && entry.name.startsWith('.worktree-')) {
          const worktreePath = path.join(parentDir, entry.name)

          try {
            const stat = await fs.stat(worktreePath)
            const age = now - stat.birthtimeMs

            if (age > maxAgeMs) {
              // 尝试通过 git worktree remove 清理
              try {
                await execFileAsync('git', [
                  'worktree', 'remove',
                  worktreePath,
                  '--force',
                ], {
                  cwd: workDir,
                  timeout: 10_000,
                })
              } catch {
                // git worktree remove 失败，尝试直接删除目录
                await fs.rm(worktreePath, { recursive: true, force: true })
              }

              // 尝试删除对应的分支
              const branchName = entry.name.replace('.worktree-', 'fork-')
              try {
                await execFileAsync('git', ['branch', '-D', branchName], {
                  cwd: workDir,
                  timeout: 5_000,
                })
              } catch {
                // 分支删除失败不影响主流程
              }

              cleanedCount++
              logger.info(`清理过期 worktree: ${worktreePath}（已存在 ${Math.round(age / 3600000)} 小时）`)
            }
          } catch {
            // stat 失败，跳过
          }
        }
      }
    } catch {
      // readdir 失败，跳过
    }

    return cleanedCount
  }
}