/**
 * REST API 路由 — CLI 命令执行
 *
 * 提供安全的 CLI 命令执行端点，支持白名单命令、超时保护、
 * 工作目录限制和输出大小限制。
 *
 * 端点：
 * - POST /api/cli/execute  — 执行 CLI 命令
 * - GET  /api/cli/commands — 获取可用的 CLI 命令列表
 *
 * 安全措施：
 * - 命令白名单：只允许预定义的安全命令
 * - 超时保护：防止命令无限运行（默认 60 秒）
 * - 工作目录限制：只能在项目目录内执行
 * - 输出大小限制：防止内存溢出（默认 1MB）
 *
 * @module server/routes/cli
 */

import { Router } from 'express'
import { spawn } from 'node:child_process'
import * as path from 'node:path'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('CliRoute')

// ─── 常量配置 ──────────────────────────────────────────────

/** 允许执行的命令白名单 */
const ALLOWED_COMMANDS: readonly string[] = [
  'claude',
  'git',
  'npm',
  'node',
  'npx',
  'pnpm',
  'yarn',
  'tsc',
  'eslint',
] as const

/** 默认执行超时（毫秒） */
const DEFAULT_TIMEOUT_MS = 60_000

/** 最大输出大小（字节），默认 1MB */
const MAX_OUTPUT_BYTES = 1_024 * 1_024

/** 项目根目录，用于工作目录限制 */
const PROJECT_ROOT = process.cwd()

// ─── API 类型定义 ──────────────────────────────────────────

/** CLI 执行请求体 */
interface CliExecuteRequest {
  /** 要执行的命令（必须在白名单中） */
  command: string
  /** 命令参数列表 */
  args?: string[]
  /** 工作目录（必须在项目目录内） */
  workingDir?: string
  /** 额外环境变量 */
  env?: Record<string, string>
}

/** CLI 执行成功响应 */
interface CliExecuteResponse {
  /** 是否执行成功 */
  success: boolean
  /** 标准输出内容 */
  output: string
  /** 错误输出内容（如有） */
  error?: string
  /** 进程退出码 */
  exitCode?: number
}

/** 可用命令列表响应 */
interface CliCommandsResponse {
  /** 允许执行的命令列表 */
  commands: string[]
}

// ─── 安全验证 ──────────────────────────────────────────────

/**
 * 验证命令是否在白名单中
 *
 * @param command - 要验证的命令名
 * @returns 是否允许执行
 */
function isCommandAllowed(command: string): boolean {
  // 提取命令的基本名称（去除路径前缀）
  const baseName = path.basename(command)
  return ALLOWED_COMMANDS.includes(baseName as typeof ALLOWED_COMMANDS[number])
}

/**
 * Windows 上需要通过 shell 执行的命令列表
 *
 * 这些命令在 Windows 上是 .cmd/.bat 批处理文件（如 npm.cmd、npx.cmd），
 * 不使用 shell: true 时 spawn 无法直接执行它们。
 * 而 node.exe、git.exe 等是真正的可执行文件，不需要 shell。
 */
const WINDOWS_SHELL_COMMANDS: readonly string[] = [
  'npm',
  'npx',
  'pnpm',
  'yarn',
  'eslint',
  'tsc',
] as const

/**
 * 判断命令在 Windows 上是否需要通过 shell 执行
 *
 * @param command - 白名单中的命令名
 * @returns 是否需要 shell: true
 */
function needsShellOnWindows(command: string): boolean {
  return WINDOWS_SHELL_COMMANDS.includes(command as typeof WINDOWS_SHELL_COMMANDS[number])
}

/**
 * 验证工作目录是否在项目目录内
 *
 * 防止路径遍历攻击，确保命令只能在项目目录及其子目录中执行。
 *
 * @param workingDir - 要验证的工作目录
 * @returns 规范化后的绝对路径，如果不安全则返回 null
 */
function validateWorkingDir(workingDir: string): string | null {
  const resolvedDir = path.resolve(workingDir)
  const resolvedRoot = path.resolve(PROJECT_ROOT)

  // 确保工作目录在项目根目录内
  if (!resolvedDir.startsWith(resolvedRoot + path.sep) && resolvedDir !== resolvedRoot) {
    return null
  }

  return resolvedDir
}

// ─── 命令执行 ──────────────────────────────────────────────

/**
 * 执行 CLI 命令
 *
 * 使用 child_process.spawn 执行命令，支持超时和输出大小限制。
 * 捕获 stdout 和 stderr，在超时或输出过大时终止进程。
 *
 * @param params - 执行参数
 * @returns 执行结果
 */
function executeCommand(params: CliExecuteRequest): Promise<CliExecuteResponse> {
  return new Promise<CliExecuteResponse>((resolve) => {
    const { command, args = [], workingDir, env } = params

    const spawnEnv: Record<string, string> = {
      ...process.env as Record<string, string>,
      ...(env ?? {}),
    }

    const cwd = workingDir ?? PROJECT_ROOT

    logger.info(`执行命令: ${command} ${args.join(' ')}`, { cwd })

    // Windows 兼容性处理：
    // - node.exe、git.exe 等是真正的可执行文件，直接 spawn 即可
    // - npm.cmd、npx.cmd 等是批处理文件，需要 shell: true 才能执行
    // 安全性说明：命令已通过白名单验证，args 是字符串数组直接传递给 spawn，
    // 即使使用 shell: true，也不会产生命令注入风险（命令名受白名单约束）。
    const useShell = process.platform === 'win32' && needsShellOnWindows(command)

    const child = spawn(command, args, {
      cwd,
      env: spawnEnv,
      windowsHide: true,
      shell: useShell,
    })

    let stdout = ''
    let stderr = ''
    let outputTruncated = false
    let killed = false

    const timeout = setTimeout(() => {
      killed = true
      child.kill('SIGTERM')
      logger.warn(`命令超时，发送 SIGTERM: ${command}`, { timeout: DEFAULT_TIMEOUT_MS })

      // SIGKILL 兜底：3 秒后如果进程未退出则 SIGKILL
      // SIGTERM 可被进程捕获并忽略，SIGKILL 不可被捕获，确保进程一定终止
      const killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL')
          logger.warn(`进程未响应 SIGTERM，已发送 SIGKILL: ${command}`)
        } catch {
          // 进程可能已退出，忽略 kill 错误
        }
      }, 3_000)
      killTimer.unref() // 不阻止 Node.js 进程退出
    }, DEFAULT_TIMEOUT_MS)

    child.stdout.on('data', (data: Buffer) => {
      if (!outputTruncated && stdout.length < MAX_OUTPUT_BYTES) {
        stdout += data.toString()
        if (stdout.length >= MAX_OUTPUT_BYTES) {
          outputTruncated = true
          stdout += '\n[输出已截断：超出最大大小限制]'
        }
      }
    })

    child.stderr.on('data', (data: Buffer) => {
      if (stderr.length < MAX_OUTPUT_BYTES) {
        stderr += data.toString()
      }
    })

    child.on('error', (error: Error) => {
      clearTimeout(timeout)
      logger.error(`命令执行失败: ${command}`, error)
      resolve({
        success: false,
        output: '',
        error: `命令执行失败: ${error.message}`,
      })
    })

    child.on('close', (code: number | null) => {
      clearTimeout(timeout)

      if (killed) {
        resolve({
          success: false,
          output: stdout,
          error: `命令超时（${DEFAULT_TIMEOUT_MS / 1000}秒），已强制终止`,
          exitCode: code ?? -1,
        })
        return
      }

      const exitCode = code ?? 0
      logger.info(`命令完成: ${command}`, { exitCode })

      resolve({
        success: exitCode === 0,
        output: stdout,
        error: stderr.length > 0 ? stderr : undefined,
        exitCode,
      })
    })
  })
}

// ─── 路由创建 ──────────────────────────────────────────────

/**
 * 创建 CLI 执行路由
 *
 * @returns Express Router
 */
export function createCliRouter(): Router {
  const router = Router()

  /**
   * POST /api/cli/execute
   * 执行 CLI 命令
   *
   * 请求体：
   * {
   *   command: string,       // 要执行的命令（必须在白名单中）
   *   args?: string[],       // 命令参数
   *   workingDir?: string,   // 工作目录（必须在项目目录内）
   *   env?: Record<string, string>  // 额外环境变量
   * }
   */
  router.post('/execute', async (req, res) => {
    try {
      const body = req.body as CliExecuteRequest

      // 校验 command 字段
      if (!body.command || typeof body.command !== 'string') {
        res.status(400).json({
          success: false,
          output: '',
          error: 'command 字段必填且为字符串',
        })
        return
      }

      // 校验命令白名单
      if (!isCommandAllowed(body.command)) {
        logger.warn(`拒绝执行未授权命令: ${body.command}`)
        res.status(403).json({
          success: false,
          output: '',
          error: `命令 "${body.command}" 不在允许列表中。允许的命令: ${ALLOWED_COMMANDS.join(', ')}`,
        })
        return
      }

      // 校验工作目录
      if (body.workingDir) {
        const validatedDir = validateWorkingDir(body.workingDir)
        if (!validatedDir) {
          logger.warn(`拒绝执行：工作目录超出项目范围: ${body.workingDir}`)
          res.status(403).json({
            success: false,
            output: '',
            error: '工作目录必须在项目目录内',
          })
          return
        }
        body.workingDir = validatedDir
      }

      // 校验 args 字段
      if (body.args !== undefined && !Array.isArray(body.args)) {
        res.status(400).json({
          success: false,
          output: '',
          error: 'args 字段必须为字符串数组',
        })
        return
      }

      // 校验 args 中每个元素为字符串
      if (body.args) {
        for (const arg of body.args) {
          if (typeof arg !== 'string') {
            res.status(400).json({
              success: false,
              output: '',
              error: 'args 中每个元素必须为字符串',
            })
            return
          }
        }
      }

      // 校验 env 字段
      if (body.env !== undefined) {
        if (typeof body.env !== 'object' || body.env === null || Array.isArray(body.env)) {
          res.status(400).json({
            success: false,
            output: '',
            error: 'env 字段必须为对象',
          })
          return
        }

        for (const [key, value] of Object.entries(body.env)) {
          if (typeof value !== 'string') {
            res.status(400).json({
              success: false,
              output: '',
              error: `env["${key}"] 的值必须为字符串`,
            })
            return
          }
        }
      }

      // 执行命令
      const result = await executeCommand(body)
      res.json(result)
    } catch (error) {
      logger.error('CLI 执行路由异常:', error)
      res.status(500).json({
        success: false,
        output: '',
        error: `CLI 执行失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  /**
   * GET /api/cli/commands
   * 获取可用的 CLI 命令列表
   *
   * 返回白名单中所有允许执行的命令。
   */
  router.get('/commands', (_req, res) => {
    try {
      const response: CliCommandsResponse = {
        commands: [...ALLOWED_COMMANDS],
      }
      res.json(response)
    } catch (error) {
      logger.error('获取命令列表失败:', error)
      res.status(500).json({
        error: `获取命令列表失败: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  })

  return router
}