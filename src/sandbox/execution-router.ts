/**
 * 执行路由服务
 *
 * 根据 hookRunMode 和命令可沙箱化判断结果，决定命令在沙箱还是本地执行。
 *
 * 路由策略：
 * - hookRunMode=local → 所有命令走本地执行
 * - hookRunMode=sandbox + 可沙箱化命令 → 路由到沙箱
 * - hookRunMode=sandbox + 不可沙箱化命令 → 回退本地，标记 local-fallback
 * - 沙箱不可用时自动回退，标记 local-fallback
 *
 * 每次路由决策都会记录审计日志，决策耗时超过阈值时输出警告。
 *
 * 用法：
 * ```ts
 * const router = new ExecutionRouter({
 *   judge,
 *   sandboxManager,
 *   auditLogger,
 *   settingsReader,
 * })
 *
 * const result = await router.routeCommand('npm test', {
 *   workingDirectory: '/project',
 *   timeout: 30000,
 * })
 * ```
 *
 * @module sandbox/execution-router
 */

import { exec } from 'node:child_process'
import type {
  ExecutionContext,
  ExecutionResult,
  ExecutionPath,
  FallbackReason,
  SandboxAuditEntry,
} from './types.js'
import type { SandboxableCommandJudge } from './sandboxable-judge.js'
import type { SandboxManager } from './sandbox-manager.js'
import type { SandboxAuditLogger } from './sandbox-audit-logger.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('ExecutionRouter')

/** 决策耗时警告阈值（毫秒） */
const DECISION_TIME_WARNING_THRESHOLD_MS = 5

/** 本地执行最大缓冲区大小（10MB） */
const LOCAL_EXEC_MAX_BUFFER = 10 * 1024 * 1024

/**
 * 用户设置读取器接口
 *
 * 提供当前 hookRunMode 配置，决定命令执行路径偏好。
 * 由外部模块实现，读取用户设置或配置文件。
 */
export interface UserSettingsReader {
  /** 获取当前 Hook 运行模式：sandbox（优先沙箱）或 local（仅本地） */
  getHookRunMode(): 'sandbox' | 'local'
}

/**
 * 执行路由器
 *
 * 根据 hookRunMode 和命令可沙箱化判断结果，决定命令在沙箱还是本地执行。
 * 核心职责是路由决策，不关心具体执行细节。
 *
 * 路由决策流程：
 * 1. 读取 hookRunMode 配置
 * 2. 判断命令是否可沙箱化
 * 3. 根据配置和判断结果选择执行路径
 * 4. 沙箱执行失败时自动回退到本地执行
 * 5. 记录审计日志
 * 6. 决策耗时超过阈值时输出警告
 */
export class ExecutionRouter {
  private readonly judge: SandboxableCommandJudge
  private readonly sandboxManager: SandboxManager
  private readonly auditLogger: SandboxAuditLogger
  private readonly settingsReader: UserSettingsReader

  /**
   * hookRunMode 临时覆盖值
   *
   * 当外部模块（如进化引擎）需要强制使用沙箱执行时，
   * 可通过 setHookRunMode() 临时覆盖配置。
   * 设置为 null 时使用 settingsReader 的默认值。
   */
  private hookRunModeOverride: 'sandbox' | 'local' | null = null

  /**
   * 沙箱模式覆盖引用计数
   *
   * 用于支持并发调用 setHookRunMode() 时的安全覆盖/恢复。
   * 每次传入非 null 值时计数递增，传入 null 时递减。
   * 仅当计数归零时才恢复到覆盖前的模式。
   */
  private sandboxOverrideCount: number = 0

  /**
   * 覆盖前的原始模式
   *
   * 当首次设置覆盖时保存当前模式，计数归零时恢复此值。
   */
  private preOverrideMode: 'sandbox' | 'local' | null = null

  /**
   * @param deps - 依赖注入对象
   * @param deps.judge - 命令可沙箱化判断器
   * @param deps.sandboxManager - 沙箱实例管理器
   * @param deps.auditLogger - 审计日志记录器
   * @param deps.settingsReader - 用户设置读取器
   */
  constructor(deps: {
    judge: SandboxableCommandJudge
    sandboxManager: SandboxManager
    auditLogger: SandboxAuditLogger
    settingsReader: UserSettingsReader
  }) {
    this.judge = deps.judge
    this.sandboxManager = deps.sandboxManager
    this.auditLogger = deps.auditLogger
    this.settingsReader = deps.settingsReader
  }

  /**
   * 动态设置 Hook 运行模式（引用计数安全版本）
   *
   * 允许外部模块（如进化引擎）临时覆盖 hookRunMode 配置。
   * 使用引用计数机制确保并发调用时不会互相干扰：
   *
   * - 传入非 null 值时：如果是首次覆盖，保存当前模式到 preOverrideMode；
   *   sandboxOverrideCount 递增；设置覆盖值
   * - 传入 null 时：sandboxOverrideCount 递减；如果计数归零，
   *   恢复 preOverrideMode 并重置计数
   *
   * @param mode - 运行模式，传 null 表示释放一次覆盖（计数递减）
   */
  setHookRunMode(mode: 'sandbox' | 'local' | null): void {
    if (mode !== null) {
      // 首次覆盖：保存当前模式
      if (this.sandboxOverrideCount === 0) {
        this.preOverrideMode = this.hookRunModeOverride ?? this.settingsReader.getHookRunMode()
      }
      this.sandboxOverrideCount++
      this.hookRunModeOverride = mode
    } else {
      // 释放覆盖：计数递减
      this.sandboxOverrideCount--
      if (this.sandboxOverrideCount <= 0) {
        // 计数归零：恢复覆盖前的模式
        this.hookRunModeOverride = this.preOverrideMode
        this.preOverrideMode = null
        this.sandboxOverrideCount = 0
      }
    }
  }

  /**
   * 获取当前生效的 Hook 运行模式
   *
   * 优先返回 setHookRunMode() 设置的覆盖值，
   * 如果未设置覆盖，返回 settingsReader 的默认值。
   *
   * @returns 当前生效的运行模式
   */
  getHookRunMode(): 'sandbox' | 'local' {
    return this.hookRunModeOverride ?? this.settingsReader.getHookRunMode()
  }

  /**
   * 简化的路由执行方法
   *
   * routeCommand() 的便捷封装，仅需命令和可选的工作目录。
   * 适用于不需要完整 ExecutionContext 的简单场景。
   *
   * @param command - 要执行的命令字符串
   * @param cwd - 工作目录（可选，默认为 process.cwd()）
   * @returns 执行结果
   */
  async route(command: string, cwd?: string): Promise<ExecutionResult> {
    return this.routeCommand(command, {
      workingDirectory: cwd ?? process.cwd(),
    })
  }

  /**
   * 路由并执行命令
   *
   * 根据 hookRunMode 和命令可沙箱化判断结果，决定执行路径：
   * 1. hookRunMode=local → 本地执行
   * 2. hookRunMode=sandbox + 可沙箱化 → 沙箱执行
   * 3. hookRunMode=sandbox + 不可沙箱化 → 回退本地执行（local-fallback）
   * 4. 沙箱执行失败 → 回退本地执行（local-fallback）
   *
   * @param command - 要执行的命令字符串
   * @param context - 执行上下文（工作目录、环境变量、超时等）
   * @returns 执行结果（包含 stdout、stderr、exitCode、执行路径、回退原因、总耗时）
   */
  async routeCommand(command: string, context: ExecutionContext): Promise<ExecutionResult> {
    const startTime = Date.now()

    // ─── 路由决策 ──────────────────────────────────────────
    const hookRunMode = this.getHookRunMode()
    const isSandboxable = this.judge.isSandboxable(command)

    // 决策耗时：仅包含读取配置和判断可沙箱化的时间
    const decisionTime = Date.now() - startTime

    let executionPath: ExecutionPath = 'local'
    let fallbackReason: FallbackReason = null
    let stdout = ''
    let stderr = ''
    let exitCode = 0

    // ─── 执行命令 ──────────────────────────────────────────
    if (hookRunMode === 'local') {
      // 本地模式：所有命令直接本地执行
      executionPath = 'local'
      const result = await this.executeLocal(command, context)
      stdout = result.stdout
      stderr = result.stderr
      exitCode = result.exitCode
    } else {
      // 沙箱模式：根据可沙箱化判断结果路由
      if (isSandboxable) {
        try {
          const result = await this.sandboxManager.execute(command, {
            cwd: context.workingDirectory,
            env: context.env,
            timeout: context.timeout,
          })
          executionPath = 'sandbox'
          stdout = result.stdout
          stderr = result.stderr
          exitCode = result.exitCode
        } catch (error) {
          // 沙箱不可用或执行失败，回退到本地执行
          executionPath = 'local-fallback'
          fallbackReason = 'sandbox_unavailable'
          const errorMsg = error instanceof Error ? error.message : String(error)
          logger.warn(`沙箱执行失败，回退到本地执行: ${errorMsg}`)

          const result = await this.executeLocal(command, context)
          stdout = result.stdout
          stderr = result.stderr
          exitCode = result.exitCode
        }
      } else {
        // 命令不可沙箱化，回退到本地执行
        executionPath = 'local-fallback'
        fallbackReason = 'command_not_sandboxable'
        logger.debug(`命令不可沙箱化，回退到本地执行: ${command.substring(0, 50)}`)

        const result = await this.executeLocal(command, context)
        stdout = result.stdout
        stderr = result.stderr
        exitCode = result.exitCode
      }
    }

    const duration = Date.now() - startTime

    // ─── 记录审计日志 ──────────────────────────────────────
    const auditEntry: SandboxAuditEntry = {
      timestamp: new Date().toISOString(),
      command,
      executionPath,
      hookRunMode,
      isSandboxable,
      fallbackReason,
      exitCode,
      duration,
    }
    this.auditLogger.logRoutingDecision(auditEntry)

    // ─── 决策耗时警告 ──────────────────────────────────────
    if (decisionTime > DECISION_TIME_WARNING_THRESHOLD_MS) {
      logger.warn(
        `Execution routing decision took ${decisionTime}ms for command: ${command.substring(0, 50)}`,
      )
    }

    return { stdout, stderr, exitCode, executionPath, fallbackReason, duration }
  }

  /**
   * 本地执行命令
   *
   * 使用 child_process.exec 在本地执行命令，
   * 支持工作目录、环境变量、超时等选项。
   *
   * 退出码提取策略（优先级从高到低）：
   * - 命令成功执行 → exitCode = 0
   * - error.status（数字类型，Node.js exec 回调中的进程退出码）→ 优先使用
   * - error.code（数字类型，少数情况下的退出码）→ 次优先
   * - 其他错误（如命令未找到 error.code='ENOENT'、缓冲区溢出）→ exitCode = 1
   *
   * @param command - 要执行的命令字符串
   * @param context - 执行上下文
   * @returns 执行结果（stdout、stderr、exitCode）
   */
  private async executeLocal(
    command: string,
    context: ExecutionContext,
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    return new Promise((resolve) => {
      exec(
        command,
        {
          cwd: context.workingDirectory,
          env: { ...process.env, ...context.env },
          timeout: context.timeout,
          maxBuffer: LOCAL_EXEC_MAX_BUFFER,
        },
        (error, stdout, stderr) => {
          if (error) {
            // Node.js exec 错误：退出码提取优先级 error.status > error.code(数字) > 默认 1
            // error.status 是进程退出码（数字），error.code 可能是字符串系统错误码（如 'ENOENT'）
            const exitCode = typeof (error as any).status === 'number'
              ? (error as any).status
              : typeof (error as any).code === 'number'
                ? (error as any).code
                : 1
            resolve({
              stdout: stdout || '',
              stderr: stderr || '',
              exitCode,
            })
          } else {
            resolve({
              stdout: stdout || '',
              stderr: stderr || '',
              exitCode: 0,
            })
          }
        },
      )
    })
  }
}