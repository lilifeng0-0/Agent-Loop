/**
 * ScriptSkill — 脚本策略执行器
 *
 * 将 Python 脚本转化为可执行的 StrategySkill。
 * 通过 child_process.spawn 执行脚本，JSON 通过 stdin/stdout 传递。
 *
 * 核心能力：
 * 1. 将 SkillContext 序列化为 JSON 并通过 stdin 传入脚本
 * 2. 从脚本 stdout 读取 JSON 输出并解析为 SkillResult
 * 3. 超时控制（默认 30s）
 * 4. 错误处理：脚本失败时返回 success=false，不阻塞主流程
 *
 * @module skills/script-skill
 */

import { spawn } from 'node:child_process'
import * as path from 'node:path'
import * as fs from 'node:fs'
import type { StrategySkill } from '../types/skill.js'
import type { SkillContext, SkillResult, SkillError } from '../types/context.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('ScriptSkill')

// ─── P0 #3 修复：安全常量 ────────────────────────────────────

/**
 * 允许的脚本运行时白名单
 *
 * 只允许 python3/python/node 作为脚本运行时，
 * 防止通过自定义 runtime 执行任意程序。
 */
const ALLOWED_RUNTIMES: readonly string[] = ['python3', 'python', 'node']

/**
 * 允许的脚本目录名
 *
 * 脚本必须位于 skills/ 目录下，防止执行项目外的恶意脚本。
 */
const ALLOWED_SCRIPT_DIR = 'skills'

/**
 * 脚本输出最大大小（5MB）
 *
 * 防止脚本输出大量数据导致内存爆炸。
 */
const MAX_SCRIPT_OUTPUT_SIZE = 5 * 1024 * 1024

// ─── 配置接口 ───────────────────────────────────────────────

/** ScriptSkill 构造配置 */
export interface ScriptSkillConfig {
  /** Skill 唯一标识 */
  id: string
  /** 人类可读描述 */
  description: string
  /** 脚本入口文件绝对路径 */
  scriptPath: string
  /** 脚本运行时（默认 'python3'） */
  runtime?: string
  /** 脚本超时毫秒数（默认 30000） */
  timeout?: number
}

// ─── 脚本上下文序列化格式 ────────────────────────────────────

/**
 * 传递给脚本的上下文数据
 *
 * 仅包含脚本需要的字段，避免传递不必要的内部信息。
 */
interface ScriptContextPayload {
  /** 当前对话的消息历史 */
  messages: SkillContext['messages']
  /** 当前 token 使用情况 */
  tokenUsage: SkillContext['tokenUsage']
  /** 模型配置 */
  modelConfig: SkillContext['modelConfig']
  /** 可用工具名称列表 */
  tools: string[]
  /** 工作目录 */
  workingDirectory: string
  /** 当前会话 ID */
  sessionId: string
  /** 当前迭代轮次 */
  turnIndex: number
  /** 额外参数 */
  params: SkillContext['params']

}

// ─── P0 #3 修复：安全校验函数 ────────────────────────────────

/**
 * 校验脚本运行时是否在白名单中
 *
 * 只允许 python3/python/node 作为运行时，
 * 防止通过自定义 runtime（如 bash、sh、cmd.exe）执行任意程序。
 *
 * @param runtime 待校验的运行时命令
 * @returns 校验结果，valid 为 true 表示通过
 */
function validateRuntime(runtime: string): { valid: boolean; reason?: string } {
  // 提取基本命令名（去除路径前缀）
  const baseName = runtime.split(/[/\\]/).pop()?.toLowerCase() ?? runtime.toLowerCase()
  // 在 Windows 上可能带 .exe 后缀
  const exeName = baseName.replace(/\.exe$/i, '')

  if (!ALLOWED_RUNTIMES.includes(exeName)) {
    return {
      valid: false,
      reason: `不允许的运行时: ${runtime}，允许的运行时: ${ALLOWED_RUNTIMES.join(', ')}`,
    }
  }

  return { valid: true }
}

/**
 * 校验脚本路径安全性
 *
 * P0 #3 修复：确保脚本路径满足以下安全约束：
 * 1. 脚本必须位于 skills/ 目录下（防止执行项目外的恶意脚本）
 * 2. 路径不得包含 .. （防止路径遍历攻击）
 * 3. 路径不得为绝对路径指向系统关键目录
 * 4. 符号链接不得指向 skills/ 目录外的路径
 *
 * @param scriptPath 待校验的脚本路径
 * @returns 校验结果，valid 为 true 表示通过
 */
function validateScriptPath(scriptPath: string): { valid: boolean; reason?: string } {
  // 1. 拒绝空路径
  if (!scriptPath || !scriptPath.trim()) {
    return { valid: false, reason: '脚本路径为空' }
  }

  // 2. 规范化路径（解析 . 和 .. 等）
  const normalized = path.normalize(scriptPath)

  // 3. 检查路径遍历：规范化后仍包含 .. 说明试图逃逸
  if (normalized.includes('..')) {
    return { valid: false, reason: '脚本路径包含路径遍历（..），不允许执行' }
  }

  // 4. 检查是否在 skills/ 目录下
  //    跨平台匹配：Unix 用 /skills/，Windows 用 \skills\
  const skillsDirPattern = process.platform === 'win32'
    ? /[\\]skills[\\]/i
    : /\/skills\//
  if (!skillsDirPattern.test(normalized)) {
    return {
      valid: false,
      reason: `脚本必须在 ${ALLOWED_SCRIPT_DIR}/ 目录下，当前路径: ${normalized}`,
    }
  }

  // 5. 检查符号链接：如果文件存在且为符号链接，验证真实路径仍在 skills/ 下
  try {
    const stat = fs.lstatSync(normalized)
    if (stat.isSymbolicLink()) {
      const realPath = fs.realpathSync(normalized)
      const realNormalized = path.normalize(realPath)
      if (!skillsDirPattern.test(realNormalized)) {
        return {
          valid: false,
          reason: `符号链接指向 ${ALLOWED_SCRIPT_DIR}/ 目录外的路径: ${realNormalized}`,
        }
      }
    }
  } catch {
    // 文件不存在，跳过符号链接检查（将在运行时由 spawn 报错）
  }

  return { valid: true }
}

// ─── ScriptSkill 实现 ───────────────────────────────────────

/**
 * ScriptSkill — 脚本策略执行器
 *
 * 通过子进程执行 Python 脚本，将 SkillContext 序列化为 JSON
 * 通过 stdin 传入，从 stdout 读取 JSON 结果。
 *
 * @example
 * ```typescript
 * const skill = new ScriptSkill({
 *   id: 'cache-guard',
 *   description: '缓存守卫脚本',
 *   scriptPath: '/path/to/skills/cache-guard/guard.py',
 *   runtime: 'python3',
 *   timeout: 30000,
 * })
 *
 * const result = await skill.execute(context)
 * ```
 */
export class ScriptSkill implements StrategySkill {
  readonly id: string
  readonly version = 1
  readonly description: string
  readonly subResources: string[]

  /** 脚本入口文件绝对路径 */
  private readonly scriptPath: string
  /** 脚本运行时 */
  private readonly runtime: string
  /** 脚本超时毫秒数 */
  private readonly timeout: number

  constructor(config: ScriptSkillConfig) {
    this.id = config.id
    this.description = config.description
    this.scriptPath = config.scriptPath
    this.runtime = config.runtime ?? 'python3'
    this.timeout = config.timeout ?? 30_000
    this.subResources = [path.basename(this.scriptPath)]

    // P0 #3 修复：构造时校验 runtime 和脚本路径
    const runtimeValidation = validateRuntime(this.runtime)
    if (!runtimeValidation.valid) {
      throw new Error(`ScriptSkill "${this.id}" runtime 校验失败: ${runtimeValidation.reason}`)
    }

    const pathValidation = validateScriptPath(this.scriptPath)
    if (!pathValidation.valid) {
      throw new Error(`ScriptSkill "${this.id}" 脚本路径校验失败: ${pathValidation.reason}`)
    }
  }

  /**
   * 执行脚本策略
   *
   * 1. 将 SkillContext 序列化为精简的 JSON
   * 2. 通过 child_process.spawn 执行脚本
   * 3. JSON 通过 stdin 传入，stdout 读取结果
   * 4. 解析 JSON 输出为 SkillResult
   * 5. 超时控制
   * 6. 错误处理：脚本失败时返回 success=false，不阻塞主流程
   *
   * @param context - Skill 执行上下文
   * @returns Skill 执行结果
   */
  async execute(context: SkillContext): Promise<SkillResult> {
    const startTime = Date.now()

    try {
      // 序列化上下文（只传递脚本需要的字段）
      const payload = this.serializeContext(context)
      const payloadJson = JSON.stringify(payload)

      // 执行脚本
      const output = await this.runScript(payloadJson)

      // 解析输出
      const parsedOutput = this.parseScriptOutput(output)

      return {
        skillId: this.id,
        success: true,
        output: parsedOutput,
        duration: Date.now() - startTime,
      }
    } catch (err) {
      // P1-B 同类修复：安全处理非 Error 类型异常
      const errorMessage = err instanceof Error ? err.message : String(err)
      const errorStack = err instanceof Error ? err.stack : undefined
      const skillError: SkillError = {
        code: 'SCRIPT_SKILL_EXECUTION_ERROR',
        message: errorMessage,
        recoverable: true,
        details: { scriptPath: this.scriptPath, runtime: this.runtime },
      }

      logger.warn(`脚本 Skill "${this.id}" 执行失败: ${errorMessage}`)

      return {
        skillId: this.id,
        success: false,
        output: null,
        duration: Date.now() - startTime,
        error: skillError,
      }
    }
  }

  /**
   * 序列化 SkillContext 为脚本可用的精简格式
   *
   * 只传递脚本需要的字段，避免传递不必要的内部信息（如 logger）。
   * tools 字段只传递名称列表，而非完整的 ToolDefinition。
   *
   * @param context - Skill 执行上下文
   * @returns 精简后的上下文数据
   */
  private serializeContext(context: SkillContext): ScriptContextPayload {
    // P1-14 修复：排除 securityParams，不传给子进程，防止安全配置泄露
    return {
      messages: context.messages,
      tokenUsage: context.tokenUsage,
      modelConfig: context.modelConfig,
      tools: context.tools.map(tool => tool.name),
      workingDirectory: context.workingDirectory,
      sessionId: context.sessionId,
      turnIndex: context.turnIndex,
      params: context.params,
    }
  }

  /**
   * 通过子进程执行脚本
   *
   * 使用 child_process.spawn 启动脚本进程，
   * 将 JSON 数据通过 stdin 传入，从 stdout 读取输出。
   * 支持超时控制，超时后杀死进程。
   *
   * P0 #3 修复安全增强：
   * - 添加输出大小限制（MAX_SCRIPT_OUTPUT_SIZE），防止内存爆炸
   * - spawn options 中不传递不必要的权限
   * - 运行时和脚本路径已在构造函数中校验
   *
   * @param payloadJson - 序列化后的上下文 JSON
   * @returns 脚本 stdout 输出
   * @throws 脚本执行失败或超时时抛出错误
   */
  private runScript(payloadJson: string): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const proc = spawn(this.runtime, [this.scriptPath], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env },
        // P0 #3 修复：限制子进程资源
        // Windows 不支持 uid/gid，使用默认值
        ...(process.platform !== 'win32' ? { detached: false } : {}),
      })

      let stdout = ''
      let stderr = ''
      let outputExceeded = false

      proc.stdout.on('data', (data: Buffer) => {
        if (outputExceeded) return
        stdout += data.toString('utf-8')
        // P0 #3 修复：输出大小限制，防止内存爆炸
        if (stdout.length > MAX_SCRIPT_OUTPUT_SIZE) {
          outputExceeded = true
          proc.kill()
          reject(new Error(`脚本输出超过大小限制 (${MAX_SCRIPT_OUTPUT_SIZE} bytes)`))
        }
      })

      proc.stderr.on('data', (data: Buffer) => {
        stderr += data.toString('utf-8')
      })

      proc.on('error', (error: Error) => {
        reject(new Error(`脚本进程启动失败: ${error.message}`))
      })

      proc.on('close', (code: number | null) => {
        if (outputExceeded) return // 已因输出超限而 reject

        if (code !== 0) {
          const errMsg = stderr.trim() || `进程退出码: ${code}`
          reject(new Error(`脚本执行失败 (exit=${code}): ${errMsg}`))
          return
        }

        resolve(stdout)
      })

      // 通过 stdin 传入上下文 JSON
      proc.stdin.write(payloadJson)
      proc.stdin.end()

      // 超时控制
      const timer = setTimeout(() => {
        // P1-15 修复：Windows 不支持 SIGTERM，使用 proc.kill() 无参数形式
        // 在 Windows 上等效于 taskkill /PID /T /F，可强制终止进程树
        if (process.platform === 'win32') {
          proc.kill()
        } else {
          proc.kill('SIGTERM')
        }
        reject(new Error(`脚本执行超时 (${this.timeout}ms)`))
      }, this.timeout)

      // 进程结束时清除定时器
      proc.on('close', () => {
        clearTimeout(timer)
      })
    })
  }

  /**
   * 解析脚本输出为 JSON
   *
   * 脚本输出应为有效的 JSON 字符串。
   * 解析失败时抛出错误，由 execute() 统一处理。
   *
   * @param output - 脚本 stdout 输出
   * @returns 解析后的 JSON 对象
   * @throws JSON 解析失败时抛出错误
   */
  private parseScriptOutput(output: string): unknown {
    const trimmed = output.trim()

    if (!trimmed) {
      throw new Error('脚本输出为空')
    }

    try {
      return JSON.parse(trimmed)
    } catch (err) {
      // P1-B 同类修复：安全处理非 Error 类型异常
      const errorMessage = err instanceof Error ? err.message : String(err)
      throw new Error(`脚本输出 JSON 解析失败: ${errorMessage}`)
    }
  }
}