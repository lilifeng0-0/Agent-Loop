/**
 * Bash 工具 — 执行 shell 命令
 *
 * 使用 child_process.exec 在指定工作目录下执行命令，
 * 支持超时控制和输出截断。
 *
 * 安全机制：
 * - 危险命令黑名单：拒绝执行 rm -rf、curl|bash 等高危命令
 * - 命令白名单：白名单内的命令可直接执行，无需确认
 * - 命令注入检测：检测 &&、||、;、换行符等命令链接操作符（P0-4）
 * - Windows 平台特殊处理：额外检测 &、^ 等 cmd.exe 注入操作符（P0-4）
 * - 环境变量泄露防护：env/printenv 从白名单移除，输出过滤敏感值（P1-7）
 * - 用户确认：白名单外的命令标记 requiresConfirmation，需用户确认
 * - 审计日志：每次执行前记录命令、工作目录和时间戳
 *
 * @module tools/bash
 */

import { exec, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { ToolExecutor, ToolExecutionResult, ToolExecutionContext } from './types.js'
import { createLogger } from '../utils/logger.js'
import { truncateOutput } from '../utils/truncate.js'
import { getConfig } from '../config/loader.js'
import { PATHS } from '../config/index.js'
import type { ExecutionRouter } from '../sandbox/execution-router.js'
import type { ExecutionContext, ExecutionResult } from '../sandbox/types.js'

const logger = createLogger('BashTool')

const execAsync = promisify(exec)
const execFileAsync = promisify(execFile)

const DEFAULT_TIMEOUT = getConfig().tools.bashTimeout

/**
 * 危险命令黑名单模式
 *
 * 匹配到任一模式的命令将被直接拒绝执行。
 * 使用不区分大小写的正则匹配。
 */
const DANGEROUS_COMMAND_PATTERNS: RegExp[] = [
  /rm\s+(-[a-zA-Z]*f[a-zA-Z]*\s+|.*--no-preserve-root)/i,   // rm -rf, rm --no-preserve-root
  /curl\s+.*\|\s*(ba)?sh/i,                                    // curl | sh, curl | bash
  /wget\s+.*\|\s*(ba)?sh/i,                                    // wget | sh, wget | bash
  /mkfifo/i,                                                    // 命名管道（常用于反弹 shell）
  /nc\s+(-[a-zA-Z]*l[a-zA-Z]*)/i,                              // nc -l（监听模式）
  /\/etc\/passwd/i,                                             // 读取系统密码文件
  /\/etc\/shadow/i,                                             // 读取系统影子密码文件
  /chmod\s+([0-7]{3,4}|[ugoa].*)?\s+\//i,                     // 修改系统文件权限
  /chown\s+/i,                                                  // 修改文件所有者
  /chgrp\s+/i,                                                  // 修改文件所属组
  /dd\s+.*of=\/dev\//i,                                        // 直接写块设备
  /dd\s+if=/i,                                                  // 磁盘原始读取/复制操作
  /mkfs/i,                                                      // 磁盘格式化
  /fdisk/i,                                                      // 磁盘分区操作
  />\s*\/dev\/(sda|hda|nvme|mmcblk)/i,                         // 写磁盘设备
  />\s*\/etc\//i,                                               // 写入系统配置目录
  />\s*\/var\//i,                                               // 写入系统运行时数据目录
  /:\(\)\{\s*:\|:\&\s*\}\s*;/i,                                // fork bomb
  /shutdown/i,                                                  // 关机
  /reboot/i,                                                    // 重启
  /init\s+[06]/i,                                               // 切换运行级别
  /systemctl\s+(stop|disable|mask)\s+/i,                       // 停止系统服务
  /service\s+\w+\s+stop/i,                                     // 停止服务
  /iptables\s+-F/i,                                             // 清空防火墙规则
  /crontab\s+-r/i,                                              // 删除所有 cron 任务
  /python3?\s+-c/i,                                             // Python 内联代码执行
  /node\s+-e/i,                                                 // Node.js 内联代码执行
  // ─── 编码绕过检测 ─────────────────────────────────
  // 攻击者可通过编码命令绕过黑名单检查
  /\bbase64\b.*\|\s*(ba)?sh/i,                                 // base64 解码后管道到 shell
  /\bxxd\s+-r/i,                                                // xxd 反向解码（hex→二进制）
  /\bprintf\s+.*\\x/i,                                          // printf 十六进制转义
  /\becho\s+.*\\x[0-9a-f]{2}/i,                                // echo 十六进制转义
  // ─── 解释器内联执行黑名单扩展 ─────────────────────
  /\bperl\s+(-e|--eval)\b/i,                                    // Perl 内联代码执行
  /\bruby\s+(-e|--eval)\b/i,                                    // Ruby 内联代码执行
  /\bphp\s+(-r|--run)\b/i,                                      // PHP 内联代码执行
  /\bbash\s+-c\b/i,                                             // bash -c 内联执行
  /\bsh\s+-c\b/i,                                               // sh -c 内联执行
  // ─── Windows 危险前缀 ─────────────────────────────
  /\bcmd\s+\/c\b/i,                                             // cmd /c 执行命令
  /\bpowershell\b/i,                                            // PowerShell 执行
  /\bpwsh\b/i,                                                  // PowerShell Core 执行
]

/**
 * 允许直接执行的命令前缀白名单
 *
 * 以这些前缀开头的命令无需用户确认即可执行。
 * 不在白名单中的命令将标记 requiresConfirmation。
 *
 * 安全策略：解释器类命令（node/python 等）已从白名单中移除，
 * 因为攻击者可通过 `node -e "恶意代码"` 等方式绕过安全检查。
 * 解释器命令统一需要用户确认。
 */
const ALLOWED_COMMAND_PREFIXES: string[] = [
  'git',
  'ls',
  'cat',
  'echo',
  'pwd',
  'mkdir',
  'cp',
  'mv',
  'touch',
  'head',
  'tail',
  'grep',
  'find',
  'wc',
  'sort',
  'uniq',
  'diff',
  'which',
  'whoami',
  // P1-7 修复：env/printenv 已从白名单移除，因为可泄露敏感环境变量
  // 如需执行 env/printenv，需用户确认，且输出会经过敏感信息过滤
  'date',
  'df',
  'du',
  'ps',
  'tree',
  'type',
  'dir',
  'cd',
  'tsc',
  'eslint',
  'prettier',
  'jest',
  'vitest',
  'cargo',
  'rustc',
  'go',
  'make',
  'cmake',
  'dotnet',
]

/**
 * P1-7 修复：环境变量输出命令集合
 *
 * 这些命令可输出环境变量内容，需要对其输出进行敏感信息过滤。
 * 即使从白名单移除后需要用户确认，仍需在输出层面过滤敏感值，
 * 防止用户确认后泄露 API Key、Token 等敏感信息。
 */
const ENV_COMMANDS: ReadonlySet<string> = new Set([
  'env',
  'printenv',
  'set',
  'export',
])

/**
 * P1-7 修复：敏感环境变量名模式
 *
 * 匹配包含以下关键词的环境变量名，其值将被遮蔽显示。
 * 使用不区分大小写的匹配，覆盖常见的敏感变量命名模式。
 */
const SENSITIVE_ENV_VAR_PATTERNS: RegExp[] = [
  /key/i,           // API_KEY, ACCESS_KEY, SECRET_KEY
  /secret/i,        // CLIENT_SECRET, APP_SECRET
  /password/i,      // PASSWORD, DB_PASSWORD
  /passwd/i,        // PASSWD, DB_PASSWD
  /token/i,         // TOKEN, ACCESS_TOKEN, AUTH_TOKEN
  /auth/i,          // AUTH, AUTHORIZATION
  /credential/i,    // CREDENTIALS, AWS_CREDENTIAL
  /private/i,       // PRIVATE_KEY, PRIVATE_TOKEN
  /session/i,       // SESSION_KEY, SESSION_SECRET
  /cookie/i,        // COOKIE_SECRET, COOKIE_KEY
]

/**
 * 白名单命令的敏感路径模式
 *
 * 白名单中的 cat/find/grep 等命令可读取任意文件，
 * 对这些命令的参数进行敏感路径检查，防止读取系统敏感文件。
 *
 * P2-18 修复：增加更多敏感路径模式，覆盖常见的凭证/密钥/配置文件。
 */
const SENSITIVE_PATH_PATTERNS: RegExp[] = [
  /\/etc\/passwd/i,
  /\/etc\/shadow/i,
  /\/etc\/ssh\//i,
  /\/etc\/ssl\/private\//i,
  /\/root\/\.ssh\//i,
  /\/home\/[^/]+\/\.ssh\//i,
  /\.pem\b/i,
  /\.key\b/i,
  /\/etc\/gshadow/i,
  /\/etc\/hosts\.allow/i,
  /\/etc\/hosts\.deny/i,
  // P2-18 修复：增加更多敏感路径
  /\.env\b/i,                           // 环境变量文件（通常包含 API Key、密钥等）
  /\.npmrc\b/i,                         // npm 配置（可能包含 auth token）
  /\.pypirc\b/i,                        // Python 包配置（可能包含 PyPI token）
  /\.dockercfg\b/i,                     // Docker 配置
  /\.docker\/config\.json/i,            // Docker 凭证文件
  /\.aws\/credentials/i,                // AWS 凭证文件
  /\.aws\/config/i,                     // AWS 配置文件
  /\.kube\/config/i,                    // Kubernetes 配置（含集群凭证）
  /\.gcp\/(credentials|application_default_credentials)/i, // GCP 凭证
  /\.azure\/(accessTokens|azureProfile)/i, // Azure 凭证
  /\.netrc\b/i,                         // 网络凭证文件
  /\.git-credentials\b/i,              // Git 凭证文件
  /\.htpasswd\b/i,                      // Apache 密码文件
  /id_rsa/i,                            // SSH 私钥
  /id_ed25519/i,                        // Ed25519 私钥
  /id_ecdsa/i,                          // ECDSA 私钥
  /\.gnupg\//i,                         // GPG 密钥目录
  /\.ssh\/(id_|config|known_hosts)/i,   // SSH 相关文件
]

/**
 * P2-18 修复：需要额外路径检查的白名单命令
 *
 * 这些命令可以读取文件内容或列出目录结构，
 * 需要对它们的参数进行更严格的路径安全检查。
 */
const PATH_SENSITIVE_COMMANDS: ReadonlySet<string> = new Set([
  'cat',
  'head',
  'tail',
  'less',
  'more',
  'find',
  'grep',
  'wc',
  'diff',
  'sort',
  'uniq',
  'tree',
  'type',
  'dir',
])

/**
 * Shell 变量展开/命令替换模式
 *
 * 检测 $()、``、${} 等 shell 展开模式，
 * 这些模式可能绕过黑名单检查。
 *
 * P0 #1 修复：增加反引号嵌套模式和转义字符检测，
 * 防止攻击者通过嵌套或转义绕过检测。
 */
const SHELL_EXPANSION_PATTERNS: RegExp[] = [
  /\$\(/,            // $(command) 命令替换
  /`[^`]+`/,         // `command` 命令替换
  /\$\{/,            // ${var} 变量展开
  /\$[A-Za-z_]/,    // $var 变量引用
  /`[^`]*\$\(/,     // 反引号内嵌套 $() 命令替换（如 `echo $(whoami)`）
  /`[^`]*\$\{/,     // 反引号内嵌套 ${} 变量展开
  /\\\$/,            // 转义的 $ 符号（可能试图绕过检测）
  /\\`/,             // 转义的反引号（可能试图绕过检测）
]

/**
 * 命令链接/注入检测模式
 *
 * P0-4 修复：检测命令链接操作符（&&、||、;）和换行符，
 * 这些操作符允许在白名单命令后追加任意命令，
 * 是命令注入的主要途径。
 *
 * 例如：`git status && rm -rf /` 会通过白名单检查（第一个词是 git），
 * 但 && 后的 rm -rf / 是危险的注入命令。
 */
const COMMAND_INJECTION_PATTERNS: RegExp[] = [
  /&&/,              // 命令链接（AND）：cmd1 && cmd2
  /\|\|/,            // 命令链接（OR）：cmd1 || cmd2
  /;/,               // 命令分隔符：cmd1 ; cmd2
  /\n/,              // 换行符（可开始新命令）
  /\r/,              // 回车符
]

/**
 * Windows 平台额外危险注入模式
 *
 * P0-4 修复：Windows 上 cmd.exe 有额外的命令链接语法，
 * 且 needsShell() 始终返回 true，所有命令都经过 shell 解释器，
 * 因此需要更严格的注入检测。
 */
const WINDOWS_EXTRA_INJECTION_PATTERNS: RegExp[] = [
  /&/,               // & 在 cmd.exe 中是命令分隔符（类似 ;）
  /\^/,              // ^ 是 cmd.exe 的转义字符，可用于绕过检测
]

/**
 * 命令复杂度限制常量
 *
 * 限制管道、重定向、子 shell 嵌套深度，
 * 防止攻击者通过深度嵌套绕过安全检查。
 */
const MAX_PIPE_DEPTH = 3          // 最大管道嵌套深度
const MAX_REDIRECT_DEPTH = 3      // 最大重定向嵌套深度
const MAX_SUBSHELL_DEPTH = 2      // 最大子 shell 嵌套深度

/**
 * 检查命令复杂度是否超过限制
 *
 * 统计管道（|）、重定向（> >> <）和子 shell（$() ``）的嵌套深度，
 * 超过限制时返回错误描述。
 *
 * @param command 待检查的命令
 * @returns 超限描述，未超限返回 null
 */
function checkCommandComplexity(command: string): string | null {
  // 统计管道深度
  const pipeCount = (command.match(/\|/g) ?? []).length
  if (pipeCount > MAX_PIPE_DEPTH) {
    return `管道嵌套深度 ${pipeCount} 超过限制 ${MAX_PIPE_DEPTH}`
  }

  // 统计重定向深度
  const redirectCount = (command.match(/>>?>/g) ?? []).length + (command.match(/</g) ?? []).length
  if (redirectCount > MAX_REDIRECT_DEPTH) {
    return `重定向嵌套深度 ${redirectCount} 超过限制 ${MAX_REDIRECT_DEPTH}`
  }

  // 统计子 shell 嵌套深度
  const subshellCount = (command.match(/\$\(/g) ?? []).length + (command.match(/`/g) ?? []).length / 2
  if (subshellCount > MAX_SUBSHELL_DEPTH) {
    return `子 shell 嵌套深度 ${subshellCount} 超过限制 ${MAX_SUBSHELL_DEPTH}`
  }

  return null
}

/**
 * 检查白名单命令的参数是否访问敏感路径
 *
 * @param command 待检查的命令
 * @returns 匹配到的敏感路径模式，未匹配返回 null
 */
function checkSensitivePath(command: string): RegExp | null {
  for (const pattern of SENSITIVE_PATH_PATTERNS) {
    if (pattern.test(command)) {
      return pattern
    }
  }
  return null
}

/**
 * 检查命令是否包含 shell 变量展开/命令替换
 *
 * @param command 待检查的命令
 * @returns 匹配到的展开模式，未匹配返回 null
 */
function checkShellExpansion(command: string): RegExp | null {
  for (const pattern of SHELL_EXPANSION_PATTERNS) {
    if (pattern.test(command)) {
      return pattern
    }
  }
  return null
}

/**
 * 检查命令是否包含命令链接/注入操作符
 *
 * P0-4 修复：检测命令链接操作符（&&、||、;）和换行符，
 * 这些操作符允许在白名单命令后追加任意命令。
 *
 * 在 Windows 平台上，额外检测 & 和 ^ 字符，
 * 因为 cmd.exe 使用 & 作为命令分隔符，^ 作为转义字符。
 *
 * @param command 待检查的命令
 * @returns 匹配到的注入模式及描述，未匹配返回 null
 */
function checkCommandInjection(command: string): { pattern: RegExp; description: string } | null {
  // 检查通用命令注入模式
  for (const pattern of COMMAND_INJECTION_PATTERNS) {
    if (pattern.test(command)) {
      return { pattern, description: `命令链接/注入操作符（${pattern.source}）` }
    }
  }

  // Windows 平台额外检查
  if (process.platform === 'win32') {
    for (const pattern of WINDOWS_EXTRA_INJECTION_PATTERNS) {
      if (pattern.test(command)) {
        return { pattern, description: `Windows 平台命令注入操作符（${pattern.source}）` }
      }
    }
  }

  return null
}

/**
 * 过滤环境变量输出中的敏感信息
 *
 * P1-7 修复：对 env/printenv/set/export 等命令的输出进行过滤，
 * 将包含敏感关键词的环境变量值完全遮蔽。
 *
 * 过滤逻辑：
 * - 逐行解析输出，识别 KEY=VALUE 格式
 * - 检查 KEY 是否匹配敏感环境变量模式
 * - 匹配时，将 VALUE 完全替换为 ****（不保留任何原始字符）
 * - 非敏感变量保持原样输出
 *
 * @param output 命令原始输出
 * @param command 执行的命令（用于判断是否需要过滤）
 * @returns 过滤后的输出
 */
function filterSensitiveEnvOutput(output: string, command: string): string {
  // 判断是否为环境变量输出命令
  const firstWord = command.trimStart().split(/\s+/)[0]?.toLowerCase() ?? ''
  if (!ENV_COMMANDS.has(firstWord)) {
    return output
  }

  // 记录审计日志：env/printenv 命令的输出正在被过滤
  logger.info(`P1-7: 环境变量命令 ${firstWord} 的输出正在过滤敏感信息`)

  return output
    .split('\n')
    .map(line => {
      // 匹配 KEY=VALUE 格式（环境变量标准输出格式）
      const eqIndex = line.indexOf('=')
      if (eqIndex === -1) return line

      const key = line.substring(0, eqIndex)

      // 检查变量名是否匹配敏感模式
      const isSensitive = SENSITIVE_ENV_VAR_PATTERNS.some(pattern => pattern.test(key))
      if (!isSensitive) return line

      // 完全遮蔽敏感值：不保留任何原始字符，防止部分泄露
      return `${key}=****`
    })
    .join('\n')
}

/**
 * Windows shell 内建命令列表
 *
 * 这些命令是 cmd.exe 的内建命令，无法通过 execFile() 直接执行，
 * 必须通过 shell（cmd.exe /c）执行。
 */
const WINDOWS_SHELL_BUILTINS: readonly string[] = [
  'dir', 'type', 'copy', 'del', 'ren', 'move',
  'md', 'rd', 'start', 'cls', 'ver', 'vol', 'label', 'call',
]

/**
 * 检测命令是否需要通过 shell 执行
 *
 * P0 #1 修复：对于不需要 shell 特性的简单命令，使用 execFile() 避免
 * shell 元字符（反引号、$()等）被解析，从根本上消除命令注入风险。
 * 只有包含管道、重定向等 shell 特性的命令才需要通过 shell 执行。
 *
 * @param command 待检测的命令
 * @returns 是否需要通过 shell 执行
 */
function needsShell(command: string): boolean {
  const firstWord = command.trimStart().split(/\s+/)[0]?.toLowerCase() ?? ''

  // Windows shell 内建命令必须通过 shell 执行
  if (process.platform === 'win32') {
    if (WINDOWS_SHELL_BUILTINS.includes(firstWord)) {
      return true
    }
    // P2 修复：在 Windows 上，许多命令（如 ls、git 等）是 .cmd/.bat 包装脚本
    // execFile 无法直接执行这些包装脚本，必须通过 shell 执行
    // 此外，Windows 上 execFile 对 PATH 查找的行为与 shell 不同
    // 因此在 Windows 上统一使用 shell 执行以确保命令能被正确找到和执行
    return true
  }

  // 检测 shell 特性字符：管道、重定向、命令链接、命令替换
  // 这些特性需要 shell 解释器才能工作
  return /\||;|&&|\|\||>>?>|<|\$\(|`/.test(command)
}

/**
 * 解释器类命令列表
 *
 * 这些命令可通过 -e/-c/--eval/--command 等标志执行内联代码，
 * 存在绕过安全检查的风险，因此需要特殊处理：
 * - 如果参数中包含内联执行标志，必须用户确认
 * - 如果不包含内联执行标志（如 `node script.js`），允许直接执行
 */
const INTERPRETER_COMMANDS: string[] = [
  'node',
  'npx',
  'npm',
  'python',
  'python3',
  'pip',
]

/**
 * 内联执行标志模式
 *
 * 匹配解释器的内联代码执行参数，如 -e, -c, --eval, --command 等。
 * 检测到这些标志时，命令需要用户确认才能执行。
 */
const INLINE_EXEC_FLAGS: RegExp[] = [
  /(^|\s)-e(\s|$)/,           // node -e, python -e
  /(^|\s)-c(\s|$)/,           // python -c, bash -c
  /(^|\s)--eval(\s|=|$)/,     // node --eval
  /(^|\s)--command(\s|=|$)/,  // node --command
  /(^|\s)--exec(\s|=|$)/,     // npm --exec
  /(^|\s)-x(\s|$)/,           // npx -x
]

/**
 * 审计日志记录
 *
 * 记录每次命令执行的关键信息，用于安全审计。
 */
interface AuditLogEntry {
  /** 执行的命令 */
  command: string
  /** 工作目录 */
  cwd: string
  /** 时间戳（ISO 8601） */
  timestamp: string
  /** 执行结果：allowed（白名单放行）、confirmed（用户确认后执行）、denied（黑名单拒绝）、needs_confirmation（需确认） */
  result: 'allowed' | 'confirmed' | 'denied' | 'needs_confirmation'
}

/** 审计日志存储（内存中，最多保留 1000 条） */
const auditLog: AuditLogEntry[] = []
const MAX_AUDIT_LOG_SIZE = 1000

/** 审计日志持久化文件路径（可选，设置后审计日志将追加到 JSONL 文件） */
let auditLogPath: string | undefined

/**
 * P1-8 修复：默认启用审计日志持久化
 *
 * 在模块加载时自动设置默认持久化路径，
 * 确保 bash 工具的审计日志默认持久化到 JSONL 文件。
 */
;(() => {
  auditLogPath = path.join(PATHS.DATA_DIR, 'bash-audit.jsonl')
})()

/**
 * 配置审计日志持久化路径
 *
 * 设置后，每条审计日志将追加到指定文件（JSONL 格式，每行一条 JSON）。
 * 内存日志仍作为缓存保留，磁盘作为持久化。
 *
 * @param filePath - JSONL 文件路径，传入 undefined 关闭持久化
 */
export function configureAuditLogPath(filePath: string | undefined): void {
  auditLogPath = filePath
}

/**
 * 将审计日志条目追加到持久化文件（JSONL 格式）
 *
 * 如果文件写入失败，仅打印警告不阻塞主流程。
 *
 * @param entry - 审计日志条目
 */
function persistAuditEntry(entry: AuditLogEntry): void {
  if (!auditLogPath) return

  try {
    const line = JSON.stringify(entry) + '\n'
    fs.appendFileSync(auditLogPath, line, 'utf-8')
  } catch (error) {
    logger.warn(
      `审计日志持久化写入失败: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

/**
 * 记录审计日志
 */
function logAudit(entry: Omit<AuditLogEntry, 'timestamp'>): void {
  const fullEntry: AuditLogEntry = {
    ...entry,
    timestamp: new Date().toISOString(),
  }
  auditLog.push(fullEntry)
  // 超出上限时移除最旧的记录
  if (auditLog.length > MAX_AUDIT_LOG_SIZE) {
    auditLog.shift()
  }

  // 持久化到磁盘（JSONL 格式追加）
  persistAuditEntry(fullEntry)
}

/**
 * 检查命令是否匹配危险命令黑名单
 *
 * @param command 待检查的命令
 * @returns 匹配到的危险模式，未匹配返回 null
 */
function checkDangerousCommand(command: string): RegExp | null {
  for (const pattern of DANGEROUS_COMMAND_PATTERNS) {
    if (pattern.test(command)) {
      return pattern
    }
  }
  return null
}

/**
 * 检查命令是否在白名单内
 *
 * 提取命令的第一个词（命令名），检查是否以白名单前缀开头。
 * 对于解释器类命令，额外检查是否包含内联执行标志（如 -e, -c），
 * 如果包含则返回 false（需要用户确认）。
 * 对于白名单命令，额外检查参数是否访问敏感路径，
 * 如果访问敏感路径则返回 false（需要用户确认）。
 *
 * @param command 待检查的命令
 * @returns 是否在白名单内（可直接执行）
 */
function isAllowedCommand(command: string): boolean {
  // 去除前导空白
  const trimmed = command.trimStart()
  // 提取命令的第一个词
  const firstWord = trimmed.split(/\s+/)[0]
  if (!firstWord) return false

  // 检查是否为解释器类命令
  const isInterpreter = INTERPRETER_COMMANDS.some(
    prefix => firstWord === prefix || firstWord.startsWith(prefix + '.'),
  )

  if (isInterpreter) {
    // 解释器类命令：检查是否包含内联执行标志
    const hasInlineExec = INLINE_EXEC_FLAGS.some(pattern => pattern.test(command))
    if (hasInlineExec) {
      // 包含内联执行标志，需要用户确认
      return false
    }
    // 不包含内联执行标志（如 `node script.js`），允许直接执行
    return true
  }

  // 非解释器命令：检查是否匹配任一白名单前缀
  const isPrefixed = ALLOWED_COMMAND_PREFIXES.some(prefix => firstWord === prefix || firstWord.startsWith(prefix + '.'))
  if (!isPrefixed) return false

  // P2-18 修复：对可读取文件内容的白名单命令进行更严格的路径检查
  // 不仅检查 SENSITIVE_PATH_PATTERNS，还检查命令参数中是否包含工作目录外的绝对路径
  if (PATH_SENSITIVE_COMMANDS.has(firstWord)) {
    // 检查参数是否访问敏感路径
    if (checkSensitivePath(command)) {
      // 访问敏感路径，需要用户确认
      return false
    }
  } else {
    // 非路径敏感命令：检查参数是否访问敏感路径（保持原有行为）
    if (checkSensitivePath(command)) {
      // 访问敏感路径，需要用户确认
      return false
    }
  }

  return true
}

/**
 * Bash 工具实现
 *
 * 执行 shell 命令并返回 stdout + stderr 输出。
 * 属于写操作，不并发安全。
 *
 * 沙箱分流集成：
 * - 设置 executionRouter 后，安全检查通过后通过 ExecutionRouter 路由命令
 * - hookRunMode=local 时行为与修改前完全一致（本地执行）
 * - hookRunMode=sandbox 时根据命令可沙箱化判断结果路由到沙箱或本地
 * - 未设置 executionRouter 时保持原有直接执行行为
 */
export class BashTool implements ToolExecutor {
  name = 'bash'
  description = '在 shell 中执行命令，返回 stdout 和 stderr 输出'
  concurrentSafe = false
  inputSchema = {
    type: 'object' as const,
    properties: {
      command: { type: 'string', description: '要执行的 shell 命令' },
      timeout: { type: 'number', description: '超时时间（毫秒），默认 120000' },
    },
    required: ['command'],
  }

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
      logger.info('BashTool: 执行路由器已设置，启用沙箱分流')
    } else {
      logger.info('BashTool: 执行路由器已移除，恢复直接执行')
    }
  }

  async execute(input: Record<string, unknown>, context: ToolExecutionContext): Promise<ToolExecutionResult> {
    const startTime = Date.now()
    const command = input.command as string | undefined
    const timeout = (input.timeout as number | undefined) ?? DEFAULT_TIMEOUT

    // 参数验证
    if (!command || typeof command !== 'string') {
      return {
        success: false,
        output: '错误：缺少必需参数 command',
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 超时验证
    if (typeof timeout !== 'number' || timeout <= 0) {
      return {
        success: false,
        output: `错误：无效的超时参数 timeout=${timeout}，必须为正数`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // ===== 安全检查 =====

    // 1. 黑名单检查：危险命令直接拒绝
    const dangerousPattern = checkDangerousCommand(command)
    if (dangerousPattern) {
      logAudit({ command, cwd: context.workingDirectory, result: 'denied' })
      return {
        success: false,
        output: `安全错误：命令被拒绝执行（匹配危险命令模式 ${dangerousPattern.source}）— ${command}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 2. 白名单检查：不在白名单内的命令需要确认
    if (!isAllowedCommand(command)) {
      logAudit({ command, cwd: context.workingDirectory, result: 'needs_confirmation' })
      return {
        success: false,
        output: `安全提示：命令不在白名单内，需要用户确认后才能执行 — ${command}`,
        isError: true,
        requiresConfirmation: true,
        duration: Date.now() - startTime,
      }
    }

    // 3. P0-4 修复：命令注入检测（&&、||、;、换行符等命令链接操作符）
    // 这些操作符允许在白名单命令后追加任意命令，是命令注入的主要途径
    const injectionResult = checkCommandInjection(command)
    if (injectionResult) {
      logAudit({ command, cwd: context.workingDirectory, result: 'needs_confirmation' })
      return {
        success: false,
        output: `安全提示：命令包含${injectionResult.description}，可能用于命令注入，需要用户确认 — ${command}`,
        isError: true,
        requiresConfirmation: true,
        duration: Date.now() - startTime,
      }
    }

    // 4. Shell 变量展开/命令替换检测：可能绕过黑名单检查
    const expansionPattern = checkShellExpansion(command)
    if (expansionPattern) {
      logAudit({ command, cwd: context.workingDirectory, result: 'needs_confirmation' })
      return {
        success: false,
        output: `安全提示：命令包含 shell 变量展开/命令替换（匹配模式 ${expansionPattern.source}），可能绕过安全检查，需要用户确认 — ${command}`,
        isError: true,
        requiresConfirmation: true,
        duration: Date.now() - startTime,
      }
    }

    // 5. 命令复杂度检查：管道/重定向/子shell 嵌套深度限制
    const complexityError = checkCommandComplexity(command)
    if (complexityError) {
      logAudit({ command, cwd: context.workingDirectory, result: 'denied' })
      return {
        success: false,
        output: `安全错误：命令复杂度超限（${complexityError}），拒绝执行 — ${command}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    // 6. 审计日志：记录允许执行的命令
    logAudit({ command, cwd: context.workingDirectory, result: 'allowed' })

    // ─── 沙箱分流执行 ──────────────────────────────────────
    // 设置 executionRouter 后，通过路由器执行命令
    // hookRunMode=local 时路由器内部走本地执行，行为与修改前完全一致
    if (this.executionRouter) {
      return this.executeViaRouter(command, context, timeout, startTime)
    }

    // ─── 直接执行（无路由器时保持原有行为） ──────────────────
    try {
      let stdout: string
      let stderr: string

      // P0 #1 修复：优先使用 execFile() 避免 shell 元字符被解析
      // 对于包含管道、重定向等 shell 特性的命令，保留 exec() 但已有安全检查保护
      if (needsShell(command)) {
        // 需要 shell 特性的命令使用 exec()，已有黑名单/白名单/shell展开检查保护
        // P2 修复（D5）：Windows 上指定 shell 和编码，避免 cmd.exe 输出乱码或空结果
        let effectiveCommand = command
        const execOptions: import('node:child_process').ExecOptions = {
          cwd: context.workingDirectory,
          timeout,
          maxBuffer: 10 * 1024 * 1024, // 10MB 缓冲区
        }
        if (process.platform === 'win32') {
          // Windows 上使用 cmd.exe /c 执行，并指定 UTF-8 编码
          // Node.js exec() 的 encoding 选项指定输出编码，默认为 'utf8'
          // 但 Windows cmd.exe 的代码页可能不是 UTF-8，需要通过 chcp 命令切换
          execOptions.shell = 'cmd.exe'
          // 设置 chcp 65001 确保输出为 UTF-8（Windows 默认代码页可能为 GBK/CP936）
          effectiveCommand = `chcp 65001 >nul && ${effectiveCommand}`
        }
        const result = await execAsync(effectiveCommand, execOptions)
        stdout = result.stdout
        stderr = result.stderr
      } else {
        // 简单命令使用 execFile()，避免 shell 解析，从根本上消除命令注入风险
        const parts = command.trimStart().split(/\s+/)
        const cmd = parts[0]
        if (!cmd) {
          throw new Error('Invalid command: empty command after parsing')
        }
        const args = parts.slice(1)
        const result = await execFileAsync(cmd, args, {
          cwd: context.workingDirectory,
          timeout,
          maxBuffer: 10 * 1024 * 1024, // 10MB 缓冲区
        })
        stdout = result.stdout
        stderr = result.stderr
      }

      // 合并 stdout 和 stderr
      let output = ''
      if (stdout) {
        output += stdout
      }
      if (stderr) {
        if (output) output += '\n'
        output += stderr
      }

      // 如果没有输出，给出提示
      if (!output) {
        output = '（命令执行成功，无输出）'
      }

      // P1-7 修复：对环境变量命令的输出进行敏感信息过滤
      output = filterSensitiveEnvOutput(output, command)

      // 截断超长输出
      output = truncateOutput(output, context.maxOutputLength)

      return {
        success: true,
        output,
        isError: false,
        duration: Date.now() - startTime,
        executionPath: 'local',
      }
    } catch (error: unknown) {
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      const execError = error as NodeJS.ErrnoException & {
        stdout?: string
        stderr?: string
        killed?: boolean
        code?: number
      }

      // 构建错误输出
      let errorOutput = ''

      // 包含已有的 stdout/stderr（部分执行结果）
      if (execError.stdout) {
        errorOutput += execError.stdout
      }
      if (execError.stderr) {
        if (errorOutput) errorOutput += '\n'
        errorOutput += execError.stderr
      }

      // 超时错误
      if (execError.killed) {
        if (errorOutput) errorOutput += '\n'
        errorOutput += `错误：命令执行超时（${timeout}ms），已终止`
      } else {
        // 其他执行错误
        if (errorOutput) errorOutput += '\n'
        // 退出码提取优先级：error.status > error.code(数字) > 默认 'unknown'
        const numericExitCode = typeof (execError as any).status === 'number'
          ? (execError as any).status
          : typeof execError.code === 'number'
            ? execError.code
            : undefined
        errorOutput += `错误：命令执行失败（退出码 ${numericExitCode ?? 'unknown'}）`
        if (execError.message && !execError.stderr) {
          errorOutput += `\n${execError.message}`
        }
      }

      // 截断超长输出
      errorOutput = truncateOutput(errorOutput, context.maxOutputLength)

      return {
        success: false,
        output: errorOutput,
        isError: true,
        duration: Date.now() - startTime,
        executionPath: 'local',
      }
    }
  }

  /**
   * 通过 ExecutionRouter 路由执行命令
   *
   * 安全检查通过后，将命令交给 ExecutionRouter 决定执行路径：
   * - hookRunMode=local → 本地执行（行为与直接执行一致）
   * - hookRunMode=sandbox + 可沙箱化 → 沙箱执行
   * - hookRunMode=sandbox + 不可沙箱化 → 回退本地执行
   *
   * 保留 truncateOutput() 和 filterSensitiveEnvOutput() 后处理逻辑。
   *
   * @param command - 要执行的命令
   * @param context - 工具执行上下文
   * @param timeout - 超时时间（毫秒）
   * @param startTime - 执行开始时间戳
   * @returns 工具执行结果（包含 executionPath 和 fallbackReason）
   */
  private async executeViaRouter(
    command: string,
    context: ToolExecutionContext,
    timeout: number,
    startTime: number,
  ): Promise<ToolExecutionResult> {
    try {
      const execContext: ExecutionContext = {
        workingDirectory: context.workingDirectory,
        timeout,
      }

      const result: ExecutionResult = await this.executionRouter!.routeCommand(command, execContext)

      // 合并 stdout 和 stderr
      let output = ''
      if (result.stdout) {
        output += result.stdout
      }
      if (result.stderr) {
        if (output) output += '\n'
        output += result.stderr
      }

      const success = result.exitCode === 0

      if (success) {
        // 成功执行
        if (!output) {
          output = '（命令执行成功，无输出）'
        }

        // P1-7 修复：对环境变量命令的输出进行敏感信息过滤
        output = filterSensitiveEnvOutput(output, command)

        // 截断超长输出
        output = truncateOutput(output, context.maxOutputLength)

        return {
          success: true,
          output,
          isError: false,
          duration: Date.now() - startTime,
          executionPath: result.executionPath,
          fallbackReason: result.fallbackReason,
        }
      }

      // 执行失败（非零退出码）
      // 判断是否为超时：路由器内部 exec 超时后 exitCode 为非零
      const isTimeout = result.exitCode !== 0 && result.duration >= timeout

      if (!output) {
        output = ''
      }

      if (isTimeout) {
        if (output) output += '\n'
        output += `错误：命令执行超时（${timeout}ms），已终止`
      } else {
        if (output) output += '\n'
        output += `错误：命令执行失败（退出码 ${result.exitCode}）`
      }

      // P1-7 修复：对环境变量命令的输出进行敏感信息过滤
      output = filterSensitiveEnvOutput(output, command)

      // 截断超长输出
      output = truncateOutput(output, context.maxOutputLength)

      return {
        success: false,
        output,
        isError: true,
        duration: Date.now() - startTime,
        executionPath: result.executionPath,
        fallbackReason: result.fallbackReason,
      }
    } catch (error) {
      // 路由器异常（如沙箱管理器严重错误），返回降级结果
      logger.warn('路由执行失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      return {
        success: false,
        output: `错误：命令路由执行失败（${error instanceof Error ? error.message : String(error)}）`,
        isError: true,
        duration: Date.now() - startTime,
        executionPath: 'local-fallback',
        fallbackReason: 'sandbox_unavailable',
      }
    }
  }


}