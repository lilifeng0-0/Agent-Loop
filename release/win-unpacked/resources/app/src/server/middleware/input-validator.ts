/**
 * 输入校验中间件
 *
 * 提供统一的路径校验、命令校验和环境变量过滤功能，
 * 供各 REST API 路由复用，防止路径遍历、命令注入等安全风险。
 *
 * @module server/middleware/input-validator
 */

import * as fs from 'node:fs'
import * as path from 'node:path'

// ─── 阻止的文件扩展名（敏感文件类型） ─────────────────────

/** 禁止通过 API 读取/写入的文件扩展名 */
export const BLOCKED_EXTENSIONS: readonly string[] = [
  '.env',
  '.key',
  '.pem',
  '.p12',
  '.pfx',
  '.credentials',
  '.jks',
  '.keystore',
  '.truststore',
  '.p7b',
  '.p7c',
  '.cer',
  '.crt',
  '.der',
]

// ─── 允许的目录 ──────────────────────────────────────────

/** 默认允许访问的目录名称（相对于 workingDirectory） */
const DEFAULT_ALLOWED_DIR_NAMES: readonly string[] = [
  'skills',
  'web',
  'src',
  'config',
  'tests',
  'docs',
  '.evo-forge',
  '.claude',
  '.mcp',
]

// ─── 环境变量白名单 ──────────────────────────────────────

/** 允许传递给子进程的环境变量名前缀 */
const ALLOWED_ENV_PREFIXES: readonly string[] = [
  'HOME',
  'PATH',
  'LANG',
  'LC_',
  'TERM',
  'NODE_',
  'NPM_',
  'TEMP',
  'TMP',
  'TZ',
  'SHELL',
  'EDITOR',
  'PAGER',
  'EVO_FORGE_',
  'LLM_',
  'ANTHROPIC_',
  'OPENAI_',
  'MCP_',
  'DEBUG',
]

// ─── 路径校验结果 ────────────────────────────────────────

export interface PathValidationResult {
  /** 校验是否通过 */
  valid: boolean
  /** 规范化后的绝对路径 */
  resolvedPath?: string
  /** 错误信息 */
  error?: string
}

// ─── 核心函数 ────────────────────────────────────────────

/**
 * 统一路径校验函数
 *
 * 防御措施：
 * 1. URL 编码防护：先对路径做 decodeURIComponent 解码，再检查 ..
 * 2. 路径遍历防护：拒绝包含 .. 的路径
 * 3. 绝对路径防护：拒绝以 / 或盘符开头的绝对路径
 * 4. 目录范围限制：确保解析后的路径在 workingDir 内
 * 5. 符号链接防护：使用 fs.realpathSync 解析后再次校验
 *
 * @param inputPath - 用户输入的路径
 * @param workingDir - 工作根目录
 * @param allowedDirectories - 允许访问的目录列表（绝对路径），为空则仅允许 workingDir 本身
 * @returns 校验结果
 */
export function validatePathInput(
  inputPath: string,
  workingDir: string,
  allowedDirectories?: string[],
): PathValidationResult {
  if (!inputPath || typeof inputPath !== 'string') {
    return { valid: false, error: '路径参数不能为空' }
  }

  // 1. URL 编码防护：先解码再检查
  let decodedPath: string
  try {
    decodedPath = decodeURIComponent(inputPath)
  } catch {
    return { valid: false, error: '路径包含无效的 URL 编码' }
  }

  // 二次编码防护：解码后如果仍然包含 %，可能是双重编码
  if (decodedPath.includes('%')) {
    try {
      const doubleDecoded = decodeURIComponent(decodedPath)
      if (doubleDecoded !== decodedPath) {
        return { valid: false, error: '路径包含非法的双重编码' }
      }
    } catch {
      // 单次解码后包含 % 但无法再次解码，可能是正常字符，继续
    }
  }

  // 2. 路径遍历防护：拒绝包含 .. 的路径
  if (decodedPath.includes('..')) {
    return { valid: false, error: '路径不允许包含 ".."' }
  }

  // 3. 绝对路径防护：拒绝以 / 或盘符开头的绝对路径
  if (path.isAbsolute(decodedPath)) {
    return { valid: false, error: '不允许使用绝对路径' }
  }

  // Windows 盘符检查（如 C:、D:）
  if (/^[a-zA-Z]:/.test(decodedPath)) {
    return { valid: false, error: '不允许使用绝对路径' }
  }

  // 4. 拼接工作目录并规范化
  const resolvedPath = path.resolve(workingDir, decodedPath)
  const resolvedWorkingDir = path.resolve(workingDir)

  // 前缀检查：确保路径在工作目录内
  if (!resolvedPath.startsWith(resolvedWorkingDir + path.sep) && resolvedPath !== resolvedWorkingDir) {
    return { valid: false, error: '路径超出工作目录范围' }
  }

  // 5. 目录范围限制：检查是否在允许的目录内
  if (allowedDirectories && allowedDirectories.length > 0) {
    const isAllowed = allowedDirectories.some((dir) => {
      const resolvedDir = path.resolve(dir)
      return resolvedPath.startsWith(resolvedDir + path.sep) || resolvedPath === resolvedDir
    })
    if (!isAllowed) {
      return { valid: false, error: '路径超出允许的目录范围' }
    }
  }

  // 6. 符号链接防护：解析真实路径后再次校验
  try {
    if (fs.existsSync(resolvedPath)) {
      const realPath = fs.realpathSync(resolvedPath)
      const realWorkingDir = fs.realpathSync(resolvedWorkingDir)
      if (!realPath.startsWith(realWorkingDir + path.sep) && realPath !== realWorkingDir) {
        return { valid: false, error: '符号链接指向工作目录外的路径' }
      }
    }
  } catch {
    // 文件不存在或无法解析符号链接，允许继续（后续操作会自然失败）
  }

  return { valid: true, resolvedPath }
}

/**
 * 检查文件扩展名是否在阻止列表中
 *
 * @param filePath - 文件路径
 * @returns 如果扩展名被阻止则返回 true
 */
export function isBlockedExtension(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase()
  return BLOCKED_EXTENSIONS.includes(ext)
}

/**
 * 构建允许访问的目录列表
 *
 * 将 DEFAULT_ALLOWED_DIR_NAMES 转换为基于 workingDir 的绝对路径列表，
 * 仅包含实际存在的目录。
 *
 * @param workingDir - 工作根目录
 * @returns 允许访问的绝对路径列表
 */
export function buildAllowedDirectories(workingDir: string): string[] {
  const dirs: string[] = [workingDir] // 工作目录本身始终允许

  for (const dirName of DEFAULT_ALLOWED_DIR_NAMES) {
    const fullPath = path.resolve(workingDir, dirName)
    try {
      if (fs.existsSync(fullPath)) {
        dirs.push(fullPath)
      }
    } catch {
      // 忽略不存在的目录
    }
  }

  return dirs
}

/**
 * 统一命令校验函数
 *
 * 检查命令是否在允许的命令列表中，防止命令注入。
 *
 * @param command - 用户输入的命令
 * @param allowedCommands - 允许的命令列表
 * @returns 校验结果
 */
export function validateCommandInput(
  command: string,
  allowedCommands: string[],
): { valid: boolean; error?: string } {
  if (!command || typeof command !== 'string') {
    return { valid: false, error: '命令参数不能为空' }
  }

  // 提取命令基础名称（第一个 token）
  const baseCommand = command.trim().split(/\s+/)[0]
  if (!baseCommand) {
    return { valid: false, error: '命令格式无效' }
  }

  // 检查是否在允许列表中
  if (!allowedCommands.includes(baseCommand)) {
    return { valid: false, error: `不允许的命令: ${baseCommand}` }
  }

  // 检查命令注入特征
  const injectionPatterns = [
    /[;&|`$]/,          // shell 元字符
    /\$\(/,             // 命令替换 $(...)
    /`/,                // 反引号命令替换
    /\n/,               // 换行符
    /\r/,               // 回车符
    />/,                // 重定向
    /</,                // 重定向/输入
  ]

  for (const pattern of injectionPatterns) {
    if (pattern.test(command)) {
      return { valid: false, error: '命令包含非法字符' }
    }
  }

  return { valid: true }
}

/**
 * 环境变量白名单过滤
 *
 * 仅保留允许传递给子进程的环境变量，防止敏感信息泄露。
 *
 * @param env - 原始环境变量对象
 * @returns 过滤后的安全环境变量对象
 */
export function sanitizeEnvVars(env: Record<string, string>): Record<string, string> {
  const sanitized: Record<string, string> = {}

  for (const [key, value] of Object.entries(env)) {
    const isAllowed = ALLOWED_ENV_PREFIXES.some((prefix) => key.startsWith(prefix))
    if (isAllowed) {
      sanitized[key] = value
    }
  }

  return sanitized
}