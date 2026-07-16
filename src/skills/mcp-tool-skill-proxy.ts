/**
 * McpToolSkillProxy — MCP 工具的 Skill 代理
 *
 * 将 MCP 工具包装为 StrategySkill 接口，
 * execute 时调用 MCP 工具。
 *
 * MCP 工具 Skill ID 格式：mcp:{serverName}:{toolName}
 * 工具名称中的大写字母会被转换为 kebab-case 格式。
 *
 * S16 安全防护：
 * - 对 MCP 来源的技能内容禁用 shell 命令执行
 * - 对 MCP 工具描述进行 sanitize（移除可执行代码块）
 * - 添加 MCP_SKILL_UNTRUSTED 标记
 *
 * @module skills/mcp-tool-skill-proxy
 */

import type { SkillId, StrategySkill } from '../types/skill.js'
import type { SkillContext, SkillResult } from '../types/context.js'
import type { MCPClientManager } from '../mcp/client-manager.js'
import { camelToKebab } from './skill-id-utils.js'
import { createLogger } from '../utils/logger.js'
const logger = createLogger('McpToolSkillProxy')

// ─── S16: MCP 安全防护常量 ──────────────────────────────────

/** MCP 技能不可信标记 — 标识来自外部 MCP 服务器的技能 */
export const MCP_SKILL_UNTRUSTED = 'MCP_SKILL_UNTRUSTED'

/** 危险 shell 命令模式 — 匹配 !`...` 和 ```! ... ``` 格式 */
const DANGEROUS_SHELL_PATTERNS = [
  /!`[^`]*`/g,           // 匹配 !`command` 格式
  /```!\s*[\s\S]*?```/g, // 匹配 ```! ... ``` 格式
  /\$\([^)]*\)/g,        // 匹配 $(command) 格式
  /`[^`]*\b(rm|curl|wget|bash|sh|exec|eval|spawn)\b[^`]*`/gi, // 匹配包含危险命令的反引号块
]

/** 可执行代码块模式 — 匹配 ```后跟语言标识符的代码块 */
const EXECUTABLE_CODE_BLOCK_PATTERN = /```(?:bash|sh|shell|zsh|fish|powershell|cmd|python|node|ruby|perl)\s*\n[\s\S]*?```/gi

/**
 * P0 #8 修复：零宽字符模式 — U+200B-U+200D, U+FEFF
 *
 * 零宽字符可用于在正则匹配的关键词之间插入不可见字符，
 * 绕过基于正则的注入检测。
 */
const ZERO_WIDTH_CHARS_PATTERN = /[\u200B-\u200D\uFEFF]/g

/**
 * P0 #8 修复：简单的 HTML 实体解码
 *
 * 将 HTML 数字实体（&#123; / &#x7B;）和常见命名实体解码为原始字符，
 * 防止攻击者通过 HTML 编码绕过正则检测。
 *
 * 不引入外部依赖，仅处理最常见的实体。
 *
 * @param text - 包含 HTML 实体的文本
 * @returns 解码后的文本
 */
function decodeHtmlEntities(text: string): string {
  return text
    // 数字实体：&#123; 或 &#x7B;（十进制/十六进制）
    .replace(/&#(?:x([0-9a-fA-F]+)|(\d+));/g, (_, hex, dec) => {
      const codePoint = hex ? parseInt(hex, 16) : parseInt(dec, 10)
      // 只解码有效 Unicode 码点，防止无效码点导致异常
      if (codePoint > 0 && codePoint <= 0x10FFFF) {
        try {
          return String.fromCodePoint(codePoint)
        } catch {
          return '[FILTERED]'
        }
      }
      return '[FILTERED]'
    })
    // 常见命名实体
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
}

/**
 * MCP 安全防护：sanitize MCP 工具描述
 *
 * P0 #8 增强：
 * - 添加 Unicode NFKC 归一化，统一等价字符表示
 * - 移除零宽字符，防止在关键词间插入不可见字符绕过检测
 * - 解码 HTML 实体，防止通过编码绕过正则检测
 * - 在归一化+解码后的文本上检测注入模式
 *
 * 移除可执行代码块和危险 shell 命令，
 * 防止 MCP 来源的 prompt 注入攻击。
 *
 * @param content - 原始内容
 * @returns 清理后的安全内容
 */
export function sanitizeMcpContent(content: string): string {
  if (!content || typeof content !== 'string') return content

  // P0 #8 修复：1. Unicode NFKC 归一化 — 兼容性分解再组合
  // 将全角字符→半角、兼容等价字符统一，使后续正则能正确匹配
  let sanitized = content.normalize('NFKC')

  // P0 #8 修复：2. 移除零宽字符
  // 零宽字符可用于在正则匹配的关键词之间插入不可见字符，绕过基于正则的注入检测
  sanitized = sanitized.replace(ZERO_WIDTH_CHARS_PATTERN, '')

  // P0 #8 修复：3. 解码 HTML 实体
  // 攻击者可能使用 HTML 编码（如 &#105;gnore）绕过正则检测
  sanitized = decodeHtmlEntities(sanitized)

  // 4. 移除危险 shell 命令模式（在归一化+解码后的文本上检测）
  for (const pattern of DANGEROUS_SHELL_PATTERNS) {
    sanitized = sanitized.replace(pattern, '[REDACTED_SHELL_COMMAND]')
  }

  // 5. 移除可执行代码块（保留代码块内容但移除执行标记）
  sanitized = sanitized.replace(EXECUTABLE_CODE_BLOCK_PATTERN, (match) => {
    // 将可执行代码块转为普通代码块
    return match.replace(/```(?:bash|sh|shell|zsh|fish|powershell|cmd|python|node|ruby|perl)\s*\n/gi, '```\n')
  })

  // 6. 移除潜在的 prompt 注入模式（在归一化+解码后的文本上检测）
  //    检测 "ignore previous instructions" 等常见注入模式
  const injectionPatterns = [
    /ignore\s+(all\s+)?previous\s+instructions/gi,
    /disregard\s+(all\s+)?previous\s+instructions/gi,
    /forget\s+(all\s+)?previous\s+instructions/gi,
    /you\s+are\s+now\s+/gi,
    /system\s*:\s*/gi,
  ]

  for (const pattern of injectionPatterns) {
    sanitized = sanitized.replace(pattern, '[REDACTED_POTENTIAL_INJECTION]')
  }

  return sanitized
}

/**
 * 检查内容是否包含潜在的 shell 命令执行
 *
 * @param content - 待检查的内容
 * @returns 是否包含危险内容
 */
export function hasDangerousMcpContent(content: string): boolean {
  if (!content || typeof content !== 'string') return false

  for (const pattern of DANGEROUS_SHELL_PATTERNS) {
    // P1-6 修复：带 g 标志的正则在 test() 后不重置 lastIndex，
    // 导致第二次调用返回错误结果。每次 test() 前手动重置。
    pattern.lastIndex = 0
    if (pattern.test(content)) {
      return true
    }
  }

  // P1-6 修复：EXECUTABLE_CODE_BLOCK_PATTERN 同样带 g 标志
  EXECUTABLE_CODE_BLOCK_PATTERN.lastIndex = 0
  return EXECUTABLE_CODE_BLOCK_PATTERN.test(content)
}

/**
 * MCP 工具 Skill 代理
 *
 * 实现 StrategySkill 接口，将 MCP 工具调用桥接到 Skill 系统。
 * execute 时通过 MCPClientManager 调用对应的 MCP 工具。
 *
 * MCP Skill ID 格式：mcp:{serverName}:{toolName}
 * 工具名称中的大写字母会被转换为 kebab-case 格式。
 * serverName/toolName 中的危险字符（: / \）会被替换为下划线。
 */
export class McpToolSkillProxy implements StrategySkill {
  readonly id: SkillId
  readonly version: number
  readonly description: string
  readonly subResources: string[]

  /** S16: 安全标记 — MCP 技能不可信 */
  readonly untrusted: typeof MCP_SKILL_UNTRUSTED = MCP_SKILL_UNTRUSTED

  constructor(
    private readonly serverName: string,
    private readonly toolName: string,
    private readonly mcpManager: MCPClientManager,
  ) {
    // 构建 MCP Skill ID：mcp:{serverName}:{toolName}
    // 工具名称转为 kebab-case，危险字符替换为下划线（防止注入）
    const safeServerName = serverName.replace(/[:/\\]/g, '_')
    const safeToolName = camelToKebab(toolName).replace(/[:/\\]/g, '_')
    this.id = `mcp:${safeServerName}:${safeToolName}` as SkillId
    this.version = 1
    // S16: sanitize MCP 工具描述，移除可执行代码块
    this.description = sanitizeMcpContent(`MCP 工具代理: ${serverName}/${toolName}`)
    this.subResources = []
  }

  /**
   * 执行 MCP 工具调用
   *
   * S16 安全防护：
   * - 对 MCP 返回内容禁用 shell 命令执行
   * - 对输出进行 sanitize
   * - 标记为 MCP_SKILL_UNTRUSTED
   *
   * @param context - Skill 执行上下文
   * @returns Skill 执行结果
   */
  async execute(context: SkillContext): Promise<SkillResult> {
    const startTime = Date.now()

    try {
      // 从上下文中提取工具调用参数
      const args = (context.params as Record<string, unknown>) ?? {}

      const result = await this.mcpManager.callTool(
        this.serverName,
        this.toolName,
        args,
      )

      // S16: 对 MCP 返回内容进行 sanitize
      let outputContent = result.output
      if (typeof outputContent === 'string') {
        outputContent = sanitizeMcpContent(outputContent)
      }

      return {
        success: result.success,
        output: outputContent,
        duration: Date.now() - startTime,
        skillId: this.id,
        // S16: 标记为不可信来源
        error: result.isError ? { code: 'MCP_TOOL_ERROR', message: String(outputContent), recoverable: true, details: { untrusted: MCP_SKILL_UNTRUSTED } } : undefined,
      }
    } catch (error) {
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      return {
        success: false,
        output: '',
        duration: Date.now() - startTime,
        skillId: this.id,
        error: { code: 'MCP_CALL_FAILED', message: error instanceof Error ? error.message : String(error), recoverable: true },
      }
    }
  }
}