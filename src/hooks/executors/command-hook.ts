/**
 * CommandHookExecutor — Command 类型 Hook 执行器
 *
 * 在触发时执行 shell 命令，带超时控制（默认 30 秒）。
 * 通过环境变量注入上下文信息，解析命令输出为 Hook 决策。
 *
 * 安全机制：
 * - 命令白名单：只允许执行预定义的安全命令
 * - 命令黑名单：拒绝已知危险命令模式
 * - 不在白名单中的命令将被跳过并记录警告日志
 *
 * 命令输出格式约定：
 * - stdout 首行包含决策关键词（allow/deny/modify/none）
 * - deny 时 stdout 第二行为拒绝原因
 * - modify 时 stdout 第二行为修改后的内容
 *
 * @module hooks/executors/command-hook
 */

import { exec, type ChildProcess } from 'node:child_process'
import type { HookConfig, HookExecutionContext, HookResult } from '../types.js'
import { createLogger } from '../../utils/logger.js'
import { getConfig } from '../../config/loader.js'
import type { ExecutionRouter } from '../../sandbox/execution-router.js'
import type { ExecutionContext, ExecutionResult } from '../../sandbox/types.js'

const logger = createLogger('CommandHook')

const DEFAULT_COMMAND_TIMEOUT = getConfig().hooks.commandTimeout

/** P2-29 修复：SIGKILL 前等待 SIGTERM 生效的宽限时间（毫秒） */
const SIGKILL_GRACE_PERIOD_MS = 5000

/**
 * 允许的 Hook 命令白名单
 *
 * 只允许执行以这些命令开头的脚本，防止恶意命令注入。
 * 白名单包含常见的开发工具和安全命令。
 *
 * P0 #2 修复安全不变式：
 * - 解释器类命令（node/python/ruby/perl 等）已从白名单中移除，
 *   因为攻击者可通过 `node -e "恶意代码"` 等方式执行任意代码
 * - Docker 已移除，因为可通过 `docker run` 逃逸容器或执行任意命令
 * - npm/npx 保留但添加了参数级检查，拒绝 `npm eval` 等内联执行
 * - 所有白名单命令均需通过 isCommandSuspicious() 的内联执行标志检测
 */
export const ALLOWED_HOOK_COMMANDS: readonly string[] = [
  // 版本控制
  'git',
  // 包管理（受参数级检查约束，不允许 npm eval 等）
  'npm',
  'npx',
  'yarn',
  'pnpm',
  'bun',
  // 构建工具
  'echo',
  'cat',
  'head',
  'tail',
  'grep',
  'sed',
  'awk',
  'find',
  'ls',
  'pwd',
  'wc',
  'sort',
  'uniq',
  'diff',
  // 测试工具
  'jest',
  'vitest',
  'mocha',
  'pytest',
  // 项目脚本
  'make',
  'cargo',
  'go',
  // 安全命令
  'date',
  'whoami',
  'which',
  'env',
  'printenv',
  'basename',
  'dirname',
  'realpath',
  'readlink',
]

/**
 * 危险命令黑名单模式
 *
 * 匹配这些模式的命令将被直接拒绝，即使在白名单中也会被拦截。
 * 使用正则表达式匹配，支持管道、重定向等危险操作。
 */
export const DENIED_COMMAND_PATTERNS: readonly RegExp[] = [
  // 递归删除
  /\brm\s+(-\w*r\w*f\w*|--force).*\b/i,
  /\brm\s+-rf\b/i,
  /\brm\s+-fr\b/i,
  // curl/wget 管道到 shell
  /curl.*\|\s*(bash|sh|zsh|fish)/i,
  /wget.*\|\s*(bash|sh|zsh|fish)/i,
  // 从网络下载并执行
  /curl.*\|\s*\.?\//i,
  // 修改系统文件
  />\s*\/etc\//i,
  />>\s*\/etc\//i,
  // 危险的 shell 内建
  /\beval\s+/i,
  /\bexec\s+/i,
  // 环境变量覆盖
  /\bexport\s+PATH\s*=/i,
  // 磁盘操作
  /\bdd\s+if=/i,
  /\bmkfs\b/i,
  // 权限提升
  /\bsudo\s+/i,
  /\bchmod\s+777/i,
  /\bchown\s+/i,
  // 端口监听/网络后门
  /\bnc\s+-l/i,
  /\bncat\s+-l/i,
  /\bnetcat/i,
]

/**
 * 内联执行标志模式
 *
 * P0 #2 修复：检测解释器的内联代码执行参数（如 -e, -c, --eval 等），
 * 即使白名单命令也不允许使用这些标志，防止任意代码执行。
 * 参考 src/mcp/config-loader.ts 的 isCommandSuspicious 实现。
 */
const SUSPICIOUS_EXEC_FLAGS: RegExp[] = [
  /(^|\s)-e(\s|=|$)/,           // node -e, python -e
  /(^|\s)-c(\s|=|$)/,           // python -c, bash -c
  /(^|\s)--eval(\s|=|$)/,      // node --eval
  /(^|\s)--command(\s|=|$)/,   // node --command
  /(^|\s)--exec(\s|=|$)/,      // npm --exec
  /(^|\s)--require(\s|=|$)/,   // node --require（加载任意模块）
  /(^|\s)-r(\s|=|$)/,          // node -r（--require 的缩写）
  /(^|\s)--import(\s|=|$)/,    // node --import（ESM 模块加载）
  /(^|\s)--loader(\s|=|$)/,    // node --loader（自定义加载器）
  /(^|\s)-x(\s|$)/,            // npx -x
]

/**
 * 需要参数级检查的包管理命令
 *
 * 这些命令虽然在白名单中，但某些子命令可执行任意代码，
 * 需要额外检查参数中的危险标志。
 */
const PACKAGE_MANAGER_COMMANDS: readonly string[] = [
  'npm', 'npx', 'yarn', 'pnpm', 'bun',
]

/**
 * 检查命令是否包含可疑的内联执行标志
 *
 * P0 #2 修复：即使命令在白名单中，如果参数中包含内联执行标志
 * （如 -e, -c, --eval, --require 等），也应拒绝执行。
 * 这些标志允许直接执行代码字符串，可绕过所有安全检查。
 *
 * 对包管理命令（npm/npx 等），额外检查子命令是否为 eval 等危险操作。
 *
 * @param script 要检查的 shell 命令脚本
 * @returns 是否为可疑命令
 */
export function isCommandSuspicious(script: string): boolean {
  const trimmedScript = script.trimStart()
  const firstWord = trimmedScript.split(/\s+/)[0]?.toLowerCase() ?? ''

  // 1. 检查所有命令是否包含内联执行标志
  const hasSuspiciousFlag = SUSPICIOUS_EXEC_FLAGS.some(pattern => pattern.test(script))
  if (hasSuspiciousFlag) {
    return true
  }

  // 2. 对包管理命令，检查危险子命令
  if (PACKAGE_MANAGER_COMMANDS.includes(firstWord)) {
    const secondWord = trimmedScript.split(/\s+/)[1]?.toLowerCase() ?? ''
    // npm eval, npx eval 等可执行任意代码
    const dangerousSubcommands = ['eval', 'exec', 'run-script']
    if (dangerousSubcommands.includes(secondWord)) {
      return true
    }
  }

  return false
}

/**
 * Command Hook 执行器
 *
 * 执行 shell 命令并解析输出为 Hook 决策。
 * 命令在 Agent 工作目录下执行，上下文信息通过环境变量注入。
 * 安全机制：命令必须通过白名单和黑名单检查才能执行。
 *
 * 沙箱分流集成：
 * - 设置 executionRouter 后，安全检查通过后通过 ExecutionRouter 路由命令
 * - hookRunMode=local 时行为与修改前完全一致（本地执行）
 * - hookRunMode=sandbox 时根据命令可沙箱化判断结果路由到沙箱或本地
 * - 环境变量（EVO_FORGE_EVENT 等）正确注入到沙箱进程
 * - 未设置 executionRouter 时保持原有直接执行行为
 */
export class CommandHookExecutor {
  /** 执行路由器（可选，设置后启用沙箱分流） */
  private executionRouter: ExecutionRouter | null = null

  /**
   * 设置执行路由器
   *
   * 设置后，安全检查通过的命令将通过 ExecutionRouter 路由执行，
   * 根据 hookRunMode 和命令可沙箱化判断结果决定在沙箱还是本地执行。
   * 未设置时保持原有直接执行行为。
   *
   * @param router - 执行路由器实例，传入 null 关闭沙箱分流
   */
  setExecutionRouter(router: ExecutionRouter | null): void {
    this.executionRouter = router
    if (router) {
      logger.info('CommandHookExecutor: 执行路由器已设置，启用沙箱分流')
    } else {
      logger.info('CommandHookExecutor: 执行路由器已移除，恢复直接执行')
    }
  }

  /**
   * 执行 Command 类型 Hook
   *
   * @param hook - Hook 配置
   * @param context - Hook 执行上下文
   * @param timeout - 超时时间（毫秒）
   * @returns Hook 执行结果
   */
  async execute(
    hook: HookConfig,
    context: HookExecutionContext,
    timeout?: number,
  ): Promise<HookResult> {
    const actualTimeout = timeout
      ?? hook.command?.timeout
      ?? DEFAULT_COMMAND_TIMEOUT

    const startTime = Date.now()

    if (!hook.command?.script) {
      return {
        decision: 'none',
        duration: Date.now() - startTime,
        timedOut: false,
        error: 'command 类型 Hook 缺少 script 配置',
      }
    }

    // 安全检查：校验命令是否在白名单中且不在黑名单中
    if (!this.isCommandAllowed(hook.command.script)) {
      const deniedReason = this.getDeniedReason(hook.command.script)
      logger.warn(
        `命令被安全策略拒绝: ${hook.command.script}`,
        `\n拒绝原因: ${deniedReason}`,
      )
      return {
        decision: 'none',
        duration: Date.now() - startTime,
        timedOut: false,
        error: `命令被安全策略拒绝: ${deniedReason}`,
      }
    }

    // ─── 沙箱分流执行 ──────────────────────────────────────
    // 设置 executionRouter 后，通过路由器执行命令
    // hookRunMode=local 时路由器内部走本地执行，行为与修改前完全一致
    if (this.executionRouter) {
      return this.executeViaRouter(hook.command.script, context, actualTimeout, startTime)
    }

    // ─── 直接执行（无路由器时保持原有行为） ──────────────────
    try {
      const result = await this.execWithTimeout(
        hook.command.script,
        {
          timeout: actualTimeout,
          cwd: context.workingDirectory,
          env: this.buildEnv(context),
        },
      )

      return this.parseOutput(result, Date.now() - startTime)
    } catch (error) {
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      const duration = Date.now() - startTime

      // 超时错误
      if (error instanceof Error && error.message.includes('timed out')) {
        return {
          decision: 'none',
          duration,
          timedOut: true,
          error: `command hook 执行超时（${actualTimeout}ms）`,
        }
      }

      // 其他错误（非零退出码等）
      return {
        decision: 'none',
        duration,
        timedOut: false,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  /**
   * 构建环境变量
   *
   * 将上下文信息注入到命令执行的环境变量中。
   */
  private buildEnv(context: HookExecutionContext): NodeJS.ProcessEnv {
    return {
      ...process.env,
      EVO_FORGE_EVENT: context.event,
      EVO_FORGE_TOOL_NAME: context.toolName ?? '',
      EVO_FORGE_SESSION_ID: context.sessionId,
      EVO_FORGE_WORKING_DIR: context.workingDirectory,
    }
  }

  /**
   * 执行 shell 命令，带超时控制
   *
   * P1-1 修复：移除额外的 setTimeout，仅依赖 exec 的 timeout 参数。
   * 之前 exec 的 timeout 和 setTimeout 同时设置，导致 SIGKILL 后
   * setTimeout 仍触发 reject，造成双重超时处理。
   * exec 的 timeout 参数会在超时后自动发送 SIGTERM 并将 error.killed 设为 true，
   * 无需额外的 setTimeout 守卫。
   *
   * P2-29 修复：超时后 SIGTERM + 5秒宽限 + SIGKILL + 进程引用跟踪。
   * 之前超时后仅发送 SIGTERM，如果子进程忽略信号则继续运行导致资源泄漏。
   * 现在在 SIGTERM 后等待宽限期，若进程仍未退出则发送 SIGKILL 强制终止。
   */
  private execWithTimeout(
    script: string,
    options: {
      timeout: number
      cwd: string
      env: NodeJS.ProcessEnv
    },
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    return new Promise((resolve, reject) => {
      let childProcess: ChildProcess | null = null
      let sigkillTimer: ReturnType<typeof setTimeout> | undefined
      let settled = false

      childProcess = exec(
        script,
        {
          timeout: options.timeout,
          cwd: options.cwd,
          env: options.env,
        },
        (error, stdout, stderr) => {
          // 清除 SIGKILL 定时器
          if (sigkillTimer !== undefined) {
            clearTimeout(sigkillTimer)
            sigkillTimer = undefined
          }

          if (settled) return
          settled = true

          if (error) {
            // 超时错误（exec 的 timeout 参数触发 SIGTERM）
            if (error.killed) {
              reject(new Error(`command timed out after ${options.timeout}ms`))
              return
            }
            // 非零退出码
            // 铁律11修复：error.code 是字符串系统错误码（如 'ENOENT'），而非数字退出码
            // 优先使用 error.status（数字退出码），回退到默认值 1
            const exitCode = typeof (error as any).status === 'number' ? (error as any).status : 1
            reject(new Error(`command exited with code ${exitCode}: ${stderr}`))
            return
          }

          resolve({
            stdout: stdout.trim(),
            stderr: stderr.trim(),
            exitCode: 0,
          })
        },
      )

      // P2-29 修复：跟踪子进程，超时后确保 SIGKILL 后备
      // exec 的 timeout 只发送 SIGTERM，如果子进程忽略信号则不会终止
      // 在 SIGTERM 后等待宽限期，若进程仍未退出则发送 SIGKILL
      if (childProcess.pid != null) {
        childProcess.on('exit', () => {
          // 进程正常退出，清除 SIGKILL 定时器
          if (sigkillTimer !== undefined) {
            clearTimeout(sigkillTimer)
            sigkillTimer = undefined
          }
        })

        // 监听 close 事件以检测超时后的 SIGTERM 情况
        childProcess.on('close', () => {
          if (sigkillTimer !== undefined) {
            clearTimeout(sigkillTimer)
            sigkillTimer = undefined
          }
        })

        // 设置 SIGKILL 后备定时器：在 exec 超时（SIGTERM）后额外等待宽限期
        sigkillTimer = setTimeout(() => {
          if (childProcess != null && childProcess.pid != null && !childProcess.killed) {
            try {
              logger.warn(
                `P2-29: 子进程 PID=${childProcess.pid} 在 SIGTERM 后 ${SIGKILL_GRACE_PERIOD_MS}ms 未退出，发送 SIGKILL`
              )
              childProcess.kill('SIGKILL')
            } catch (killError) {
              // 进程可能已退出，忽略 ESRCH 错误
              const err = killError as NodeJS.ErrnoException
              if (err.code !== 'ESRCH') {
                logger.warn(`P2-29: SIGKILL 发送失败: ${err.message}`)
              }
            }
          }
        }, options.timeout + SIGKILL_GRACE_PERIOD_MS)

        // 防止定时器阻止进程退出
        if (sigkillTimer && typeof sigkillTimer === 'object' && 'unref' in sigkillTimer) {
          sigkillTimer.unref()
        }
      }
    })
  }

  /**
   * 解析命令输出为 Hook 决策
   *
   * 约定：
   * - stdout 首行为决策关键词（allow/deny/modify/none）
   * - deny 时第二行为拒绝原因
   * - modify 时第二行为修改后的内容
   */
  private parseOutput(
    result: { stdout: string; stderr: string; exitCode: number },
    duration: number,
  ): HookResult {
    const lines = result.stdout.split('\n')
    const firstLine = lines[0]?.trim().toLowerCase() ?? ''

    // 解析决策
    let decision: HookResult['decision'] = 'none'
    if (firstLine === 'allow' || firstLine === 'yes' || firstLine === 'true') {
      decision = 'allow'
    } else if (firstLine === 'deny' || firstLine === 'no' || firstLine === 'false') {
      decision = 'deny'
    } else if (firstLine === 'modify') {
      decision = 'modify'
    }

    const hookResult: HookResult = {
      decision,
      duration,
      timedOut: false,
    }

    // deny 时提取拒绝原因
    if (decision === 'deny' && lines.length > 1) {
      hookResult.error = lines.slice(1).join('\n').trim()
    }

    // modify 时提取修改内容
    if (decision === 'modify' && lines.length > 1) {
      hookResult.modifiedContent = lines.slice(1).join('\n').trim()
    }

    return hookResult
  }

  /**
   * 检查命令是否被允许执行
   *
   * 命令必须同时满足：
   * 1. 命令的第一个词在白名单中
   * 2. 命令不匹配任何黑名单模式
   * 3. 命令不包含可疑的内联执行标志（P0 #2 修复）
   *
   * @param script - 要检查的 shell 命令脚本
   * @returns 是否允许执行
   */
  isCommandAllowed(script: string): boolean {
    // 提取命令的第一个词（去除前导空格和管道等）
    const trimmedScript = script.trim()
    if (!trimmedScript) return false

    // 提取命令的基础名称（第一个 token）
    const firstToken = trimmedScript.split(/\s+/)[0]
    if (!firstToken) return false

    // 处理路径形式的命令，提取命令名
    const baseCommand = firstToken.includes('/')
      ? firstToken.split('/').pop() ?? firstToken
      : firstToken

    // 检查白名单
    const isAllowed = ALLOWED_HOOK_COMMANDS.some(
      allowed => baseCommand === allowed || firstToken === allowed,
    )

    if (!isAllowed) {
      return false
    }

    // 检查黑名单模式
    const isDenied = DENIED_COMMAND_PATTERNS.some(pattern => pattern.test(script))
    if (isDenied) {
      return false
    }

    // P0 #2 修复：检查内联执行标志，即使白名单命令也不允许
    if (isCommandSuspicious(script)) {
      return false
    }

    return true
  }

  /**
   * 获取命令被拒绝的原因
   *
   * @param script - 被拒绝的 shell 命令脚本
   * @returns 拒绝原因描述
   */
  private getDeniedReason(script: string): string {
    const trimmedScript = script.trim()
    const firstToken = trimmedScript.split(/\s+/)[0]
    const baseCommand = firstToken?.includes('/')
      ? firstToken.split('/').pop() ?? firstToken
      : firstToken

    // 检查是否匹配黑名单
    for (const pattern of DENIED_COMMAND_PATTERNS) {
      if (pattern.test(script)) {
        return `命令匹配危险模式: ${pattern.source}`
      }
    }

    // P0 #2 修复：检查内联执行标志
    if (isCommandSuspicious(script)) {
      return `命令包含内联执行标志（-e/-c/--eval/--require 等），可能执行任意代码`
    }

    // 不在白名单中
    if (baseCommand) {
      return `命令 "${baseCommand}" 不在允许列表中。允许的命令: ${ALLOWED_HOOK_COMMANDS.join(', ')}`
    }

    return '无法解析命令'
  }

  /**
   * 通过 ExecutionRouter 路由执行命令
   *
   * 安全检查通过后，将命令交给 ExecutionRouter 决定执行路径：
   * - hookRunMode=local → 本地执行（行为与直接执行一致）
   * - hookRunMode=sandbox + 可沙箱化 → 沙箱执行
   * - hookRunMode=sandbox + 不可沙箱化 → 回退本地执行
   *
   * 环境变量（EVO_FORGE_EVENT、EVO_FORGE_TOOL_NAME 等）通过
   * ExecutionContext.env 注入到沙箱进程。
   *
   * @param script - 要执行的 shell 命令脚本
   * @param context - Hook 执行上下文
   * @param actualTimeout - 超时时间（毫秒）
   * @param startTime - 执行开始时间戳
   * @returns Hook 执行结果
   */
  private async executeViaRouter(
    script: string,
    context: HookExecutionContext,
    actualTimeout: number,
    startTime: number,
  ): Promise<HookResult> {
    try {
      // 构建执行上下文，将 buildEnv() 的环境变量注入到沙箱进程
      const envVars = this.buildEnv(context)
      // 将 NodeJS.ProcessEnv (string | undefined) 转换为 Record<string, string>
      // 过滤掉 undefined 值，确保沙箱进程收到有效的环境变量
      const sanitizedEnv: Record<string, string> = {}
      for (const [key, value] of Object.entries(envVars)) {
        if (value !== undefined) {
          sanitizedEnv[key] = value
        }
      }

      const execContext: ExecutionContext = {
        workingDirectory: context.workingDirectory,
        timeout: actualTimeout,
        env: sanitizedEnv,
      }

      const result: ExecutionResult = await this.executionRouter!.routeCommand(script, execContext)

      const duration = Date.now() - startTime

      // 判断是否为超时：路由器内部 exec 超时后 exitCode 为非零
      const isTimeout = result.exitCode !== 0 && result.duration >= actualTimeout

      if (result.exitCode !== 0) {
        // 执行失败（非零退出码）
        if (isTimeout) {
          return {
            decision: 'none',
            duration,
            timedOut: true,
            error: `command hook 执行超时（${actualTimeout}ms）`,
          }
        }

        return {
          decision: 'none',
          duration,
          timedOut: false,
          error: `command hook 执行失败（退出码 ${result.exitCode}）${result.stderr ? `: ${result.stderr}` : ''}`,
        }
      }

      // 执行成功，解析输出为 Hook 决策
      return this.parseOutput(
        { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode },
        duration,
      )
    } catch (error) {
      // 路由器异常（如沙箱管理器严重错误），返回降级结果
      logger.warn('路由执行失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      return {
        decision: 'none',
        duration: Date.now() - startTime,
        timedOut: false,
        error: `command hook 路由执行失败: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  }
}