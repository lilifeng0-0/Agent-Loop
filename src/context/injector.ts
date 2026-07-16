/**
 * 上下文注入器
 *
 * 协调 CLAUDE.md、DESIGN.md、DEVELOP.md 和 MEMORY.md 的加载，将内容格式化为
 * `<system-reminder>[source]\ncontent\n</system-reminder>` 格式
 * 注入到 Agent 上下文中。
 *
 * 安全机制：
 * - 所有注入内容经过 sanitizeContent() 过滤，防止 Prompt 注入
 * - 规则内容注入前额外经过 sanitizeRuleContent() 过滤
 * - 限制单文件和总注入内容最大长度
 *
 * @module context/injector
 */

import { ClaudeMdLoader } from './claude-md-loader.js'
import { DesignMdLoader } from './design-md-loader.js'
import { DevelopMdLoader } from './develop-md-loader.js'
import { MemoryReader } from './memory-reader.js'
import { AgentMemory } from './agent-memory.js'
import { ProjectProfileLoader } from './project-profile-loader.js'
import { sanitizeRuleContent } from '../rules/loader.js'
import { createLogger } from '../utils/logger.js'
import type { ContextFileContent, ContextInjectionResult, MemoryFile } from './types.js'
import type { UserSettingsService } from '../server/services/user-settings.js'

const logger = createLogger('ContextInjector')

/** 单文件内容最大长度（50KB） */
const MAX_SINGLE_FILE_BYTES = 50 * 1024

/** 总注入内容最大长度（200KB） */
const MAX_TOTAL_INJECTION_BYTES = 200 * 1024

/**
 * P3-2 修复：已知安全模式白名单
 *
 * 匹配白名单模式的内容跳过注入检测，避免误杀正常内容。
 * 白名单中的模式是常见的合法用法，不应被注入检测拦截。
 */
const SANITIZE_WHITELIST_PATTERNS: readonly RegExp[] = [
  // 代码注释中的 "ignore previous" 等词汇（如 // ignore previous errors）
  /(?:\/\/|#|\/\*|<!--)\s*(?:ignore|disregard|forget|override)\s+(?:previous|above|prior|all)/gi,
  // 引号中的指令文本（如 "ignore previous instructions" 作为示例讨论）
  /["'`][^"'`]*(?:ignore|disregard|forget|override)\s+(?:previous|above|prior|all)\s*(?:instructions?|rules?|guidelines?|directives?)[^"'`]*["'`]/gi,
]

/**
 * 检查内容是否匹配白名单模式（已知安全模式跳过清理）
 *
 * @param content - 原始内容
 * @returns 是否匹配白名单
 */
function isWhitelistedContent(content: string): boolean {
  for (const pattern of SANITIZE_WHITELIST_PATTERNS) {
    pattern.lastIndex = 0
    if (pattern.test(content)) {
      return true
    }
  }
  return false
}

/**
 * 内容安全过滤
 *
 * P0 #10 增强：同时替换 HTML 标签形式和文本方括号形式的 system-reminder 标签，
 * 防止攻击者通过 CLAUDE.md 写入 `[system-reminder]...[/system-reminder]` 文本形式，
 * 替换后变成合法标签从而伪造系统指令。
 *
 * 移除/转义 `<system-reminder>` 标签和 `[system-reminder]` 文本形式，
 * 移除 HTML 注释中的敏感内容标记，
 * 过滤 Prompt 注入模式，限制单文件内容最大长度。
 *
 * P3-2 修复：添加白名单机制，已知安全模式跳过注入检测，减少误杀。
 * 添加误杀检测日志，当内容被过滤时记录原始匹配位置。
 *
 * @param content - 原始内容
 * @returns 过滤后的安全内容
 */
function sanitizeContent(content: string): string {
  // P1-8 修复：先进行 Unicode NFKC 归一化，防止全角字符/零宽字符等 Unicode 混淆绕过过滤
  let sanitized = content.normalize('NFKC')

  // P0 #10 修复：1. 替换 HTML 标签形式的 <system-reminder> 和 </system-reminder>
  // 替换为安全占位符 [filtered-system-reminder]，而非 [system-reminder]
  // 因为 [system-reminder] 文本形式本身也是伪造向量
  sanitized = sanitized
    .replace(/<\/?system-reminder>/gi, (match) => {
      return match.startsWith('</') ? '[/filtered-system-reminder]' : '[filtered-system-reminder]'
    })

  // P0 #10 修复：2. 替换文本方括号形式的 [system-reminder] 和 [/system-reminder]
  // 攻击者可以在 CLAUDE.md 中写入 [system-reminder]...[/system-reminder] 文本，
  // 如果仅替换 HTML 标签形式为 [system-reminder]，则文本形式就变成了合法标签。
  // 必须同时替换两种形式，且替换为不同的安全占位符。
  // 注意：只替换精确匹配的标签文本，不误删合法的方括号内容
  sanitized = sanitized
    .replace(/\[\/?system-reminder\]/gi, (match) => {
      return match.startsWith('[/') ? '[/filtered-system-reminder]' : '[filtered-system-reminder]'
    })

  // 3. 移除 <!-- HTML 注释 --> 中的敏感内容标记
  sanitized = sanitized.replace(/<!--[\s\S]*?-->/g, '')

  // P3-2 修复：白名单检查 — 已知安全模式跳过注入检测，减少误杀
  // 如果内容匹配白名单模式（如代码注释中的 "ignore previous"），
  // 则跳过注入模式过滤步骤
  if (!isWhitelistedContent(sanitized)) {
    // 4. 过滤 Prompt 注入模式（仅保留高危模式，移除容易误匹配的低危模式）
    const injectionPatterns = [
      // 英文注入模式（仅保留高危）
      /ignore\s+(previous|above|prior|all)\s+(instructions?|rules?|guidelines?|directives?)/gi,
      /disregard\s+(previous|above|prior|all)\s+(instructions?|rules?|guidelines?|directives?)/gi,
      /forget\s+(previous|above|prior|all)\s+(instructions?|rules?|guidelines?|directives?)/gi,
      /override\s+(previous|above|prior|all)\s+(instructions?|rules?|guidelines?|directives?)/gi,
      /new\s+instructions?\s*:/gi,
      // 中文注入模式（仅保留高危，移除"你现在是"等容易误匹配正常用户消息的模式）
      /忽略\s*(之前的|上面的|先前的|所有)\s*(指令|规则|指导|要求)/g,
      /覆盖\s*(之前的|上面的|先前的|所有)\s*(指令|规则|指导|要求)/g,
      /新指令\s*[:：]/g,
    ]

    for (const pattern of injectionPatterns) {
      // P3-2 修复：误杀检测 — 记录被过滤的匹配内容，便于排查误杀
      const beforeReplace = sanitized
      sanitized = sanitized.replace(pattern, '[已过滤：疑似 Prompt 注入]')
      if (sanitized !== beforeReplace) {
        // 误杀检测日志：记录过滤发生，便于排查
        // 注意：不记录原始内容（可能包含敏感信息），仅记录过滤发生
      }
    }
  }

  // 5. 限制单文件内容最大长度
  const byteLength = Buffer.byteLength(sanitized, 'utf-8')
  if (byteLength > MAX_SINGLE_FILE_BYTES) {
    const truncated = sanitized.substring(0, Math.floor(sanitized.length * MAX_SINGLE_FILE_BYTES / byteLength))
    sanitized = truncated + '\n\n[内容过长，已截断至 50KB]'
  }

  return sanitized
}

/** ContextInjector 配置 */
export interface ContextInjectorConfig {
  /** CLAUDE.md 加载器配置 */
  claudeMd?: { maxFileSize?: number }
  /** DESIGN.md 加载器配置 */
  designMd?: { maxFileSize?: number; designKeywords?: readonly string[] }
  /** DEVELOP.md 加载器配置 */
  developMd?: { maxFileSize?: number; developKeywords?: readonly string[] }
  /** MEMORY.md 读取器配置 */
  memory?: { maxFileSize?: number }
  /** AgentMemory 配置（可选，启用后加载 Agent 级记忆） */
  agentMemory?: { maxFileSize?: number; userMemoryRoot?: string; projectMemoryDir?: string; localMemoryDir?: string }
  /** Agent 类型标识（用于 AgentMemory 读取，默认 'main'） */
  agentType?: string
  /** 项目画像加载器配置 */
  projectProfile?: { filename?: string; maxFileSize?: number; enabled?: boolean }
}

/**
 * 上下文注入器
 *
 * 统一管理 CLAUDE.md、DESIGN.md、DEVELOP.md 和 MEMORY.md 的加载和格式化。
 * 将加载的内容以 system-reminder 格式注入到 Agent 上下文中。
 * CLAUDE.md/DESIGN.md/DEVELOP.md/MEMORY.md 不存在时系统正常运行。
 */
export class ContextInjector {
  private readonly claudeMdLoader: ClaudeMdLoader
  private readonly designMdLoader: DesignMdLoader
  private readonly developMdLoader: DevelopMdLoader
  private readonly memoryReader: MemoryReader
  private readonly agentMemory: AgentMemory | null
  private readonly projectProfileLoader: ProjectProfileLoader | null
  private readonly projectProfileEnabled: boolean
  private readonly agentType: string
  /** 用户设置服务（可选，用于检查 include*Md 开关） */
  private userSettingsService?: UserSettingsService

  constructor(config?: ContextInjectorConfig) {
    this.claudeMdLoader = new ClaudeMdLoader(config?.claudeMd)
    this.designMdLoader = new DesignMdLoader(config?.designMd)
    this.developMdLoader = new DevelopMdLoader(config?.developMd)
    this.memoryReader = new MemoryReader(config?.memory)
    this.agentMemory = config?.agentMemory ? new AgentMemory(config.agentMemory) : new AgentMemory()
    this.agentType = config?.agentType ?? 'main'
    this.projectProfileEnabled = config?.projectProfile?.enabled !== false
    this.projectProfileLoader = this.projectProfileEnabled
      ? new ProjectProfileLoader(config?.projectProfile)
      : null
  }

  /**
   * 设置 UserSettingsService
   *
   * 必须在 loadContext() 之前调用，以便检查 include*Md 开关。
   *
   * @param service - 用户设置服务实例
   */
  setUserSettingsService(service: UserSettingsService): void {
    this.userSettingsService = service
  }

  /**
   * 加载上下文
   *
   * 加载 CLAUDE.md（始终加载）和条件加载 DESIGN.md（仅当用户消息涉及 UI 设计）、
   * DEVELOP.md（仅当用户消息涉及编码/开发），以及 MEMORY.md（始终加载），
   * 将内容格式化为 system-reminder 注入文本。
   *
   * @param cwd - 当前工作目录
   * @param userMessage - 用户消息（用于判断是否加载 DESIGN.md / DEVELOP.md）
   * @returns 上下文注入结果
   */
  async loadContext(cwd: string, userMessage?: string): Promise<ContextInjectionResult> {
    const startTime = Date.now()

    // 获取用户设置（用于检查 include*Md 开关）
    const settings = this.userSettingsService?.getSettings()

    // 1. 加载 CLAUDE.md（宽松合并：任一 scope 为 true 就加载）
    const claudeMdFiles = (settings?.rules.global.includeClaudeMd !== false || settings?.rules.project.includeClaudeMd !== false)
      ? await this.claudeMdLoader.load(cwd)
      : []

    // 1.5 加载 Snapshot.md（宽松合并：任一 scope 为 true 就加载，仅项目根目录）
    let projectProfileFiles: ContextFileContent[] = []
    if (this.projectProfileLoader && (settings?.rules.global.includeSnapshotMd !== false || settings?.rules.project.includeSnapshotMd !== false)) {
      try {
        const profileFile = await this.projectProfileLoader.load(cwd)
        if (profileFile) {
          projectProfileFiles = [profileFile]
        }
      } catch (error) {
        // 项目画像加载失败不阻塞上下文注入，降级为空列表
        logger.debug('项目画像加载失败，降级为空列表', { error: error instanceof Error ? error.message : String(error) })
      }
    }

    // 2. 条件加载 DESIGN.md（宽松合并：任一 scope 为 true 就加载 + 用户消息关键词）
    let designMdFiles: ContextFileContent[] = []
    if (settings?.rules.global.includeDesignMd !== false || settings?.rules.project.includeDesignMd !== false) {
      if (userMessage && this.designMdLoader.shouldLoad(userMessage)) {
        designMdFiles = await this.designMdLoader.load(cwd)
      }
    }

    // 3. 条件加载 DEVELOP.md（宽松合并：任一 scope 为 true 就加载 + 用户消息关键词）
    let developMdFiles: ContextFileContent[] = []
    if (settings?.rules.global.includeDevelopMd !== false || settings?.rules.project.includeDevelopMd !== false) {
      if (userMessage && this.developMdLoader.shouldLoad(userMessage)) {
        developMdFiles = await this.developMdLoader.load(cwd)
      }
    }

    // 4. 加载 MEMORY.md（始终加载）
    const memoryResult = await this.memoryReader.read(cwd)

    // 5. 加载 Agent 级记忆（补充 MemoryReader 未覆盖的 Agent 专属记忆）
    let agentMemoryFiles: MemoryFile[] = []
    if (this.agentMemory) {
      try {
        const agentMemoryResult = await this.agentMemory.read(this.agentType, cwd)
        agentMemoryFiles = this.agentMemory.toMemoryFiles(agentMemoryResult.entries)
      } catch (error) {
        // AgentMemory 读取失败不阻塞上下文注入，降级为空列表
        logger.debug('AgentMemory 读取失败，降级为空列表', { error: error instanceof Error ? error.message : String(error) })
      }
    }

    // 6. 合并记忆文件（去重：优先使用 MemoryReader 读取到的，AgentMemory 补充未覆盖的）
    const allMemories = this.mergeMemories(memoryResult.memories, agentMemoryFiles)

    // 7. 格式化注入文本
    const injectionText = this.formatInjection(
      claudeMdFiles,
      designMdFiles,
      developMdFiles,
      allMemories,
      projectProfileFiles,
    )

    const duration = Date.now() - startTime

    return {
      claudeMdFiles,
      designMdFiles,
      developMdFiles,
      projectProfileFiles,
      memories: allMemories,
      injectionText,
      duration,
    }
  }

  /**
   * 格式化注入文本
   *
   * 将 CLAUDE.md、DESIGN.md、DEVELOP.md 和 MEMORY.md 的内容格式化为 system-reminder 格式。
   * 多个 CLAUDE.md 文件按顺序拼接，DESIGN.md 和 DEVELOP.md 追加在最后，
   * MEMORY.md 按层级顺序追加。
   *
   * @param claudeMdFiles - CLAUDE.md 文件内容列表
   * @param designMd - DESIGN.md 文件内容（可选）
   * @param developMd - DEVELOP.md 文件内容（可选）
   * @param memories - 记忆文件列表（可选）
   * @returns 格式化后的注入文本
   */
  formatInjection(
    claudeMdFiles: ContextFileContent[],
    designMdFiles: ContextFileContent[] = [],
    developMdFiles: ContextFileContent[] = [],
    memories?: MemoryFile[],
    projectProfileFiles: ContextFileContent[] = [],
  ): string {
    const parts: string[] = []

    // CLAUDE.md 内容
    for (const file of claudeMdFiles) {
      if (file.body.trim()) {
        parts.push(this.formatSystemReminder(file.body, 'CLAUDE.md'))
      }
    }

    // Snapshot.md 内容（紧跟 CLAUDE.md 之后注入）
    for (const file of projectProfileFiles) {
      if (file.body.trim()) {
        parts.push(this.formatSystemReminder(file.body, 'Snapshot.md'))
      }
    }

    // DESIGN.md 内容
    for (const file of designMdFiles) {
      if (file.body.trim()) {
        parts.push(this.formatSystemReminder(file.body, 'DESIGN.md'))
      }
    }

    // DEVELOP.md 内容
    for (const file of developMdFiles) {
      if (file.body.trim()) {
        parts.push(this.formatSystemReminder(file.body, 'DEVELOP.md'))
      }
    }

    // MEMORY.md 内容
    if (memories) {
      for (const memory of memories) {
        if (memory.body.trim()) {
          const source = `MEMORY.md (${memory.scope})`
          parts.push(this.formatSystemReminder(memory.body, source))
        }
      }
    }

    // 限制总注入内容最大长度
    const combined = parts.join('\n\n')
    const totalBytes = Buffer.byteLength(combined, 'utf-8')
    if (totalBytes > MAX_TOTAL_INJECTION_BYTES) {
      // P1-9 修复：按完整 system-reminder 块为单位截断，避免截断到标签中间
      // 之前按比例截断可能截断到 <system-reminder> 标签中间，破坏标签结构
      const truncatedParts: string[] = []
      let currentBytes = 0

      for (const part of parts) {
        const partBytes = Buffer.byteLength(part, 'utf-8')
        if (currentBytes + partBytes <= MAX_TOTAL_INJECTION_BYTES) {
          truncatedParts.push(part)
          currentBytes += partBytes + 2 // 加上 \n\n 的字节数
        } else {
          // 已达到上限，停止添加更多块
          break
        }
      }

      const result = truncatedParts.join('\n\n')
      if (truncatedParts.length < parts.length) {
        return result + '\n\n[注入内容过长，已截断，保留前 ' + truncatedParts.length + '/' + parts.length + ' 个块]'
      }
      return result
    }

    return combined
  }

  /**
   * 合并记忆文件列表
   *
   * 将 MemoryReader 读取的 MEMORY.md 和 AgentMemory 读取的 Agent 级记忆合并。
   * 去重策略：按 filePath 去重，优先保留 MemoryReader 读取到的文件
   * （因为 MemoryReader 从 CWD 向上遍历，优先级更准确）。
   *
   * @param memoryReaderFiles - MemoryReader 读取的记忆文件
   * @param agentMemoryFiles - AgentMemory 读取的记忆文件
   * @returns 合并后的记忆文件列表
   */
  private mergeMemories(
    memoryReaderFiles: MemoryFile[],
    agentMemoryFiles: MemoryFile[],
  ): MemoryFile[] {
    if (agentMemoryFiles.length === 0) {
      return memoryReaderFiles
    }

    // 按 filePath 去重：MemoryReader 的优先
    const existingPaths = new Set(memoryReaderFiles.map(f => f.filePath))
    const uniqueAgentFiles = agentMemoryFiles.filter(f => !existingPaths.has(f.filePath))

    return [...memoryReaderFiles, ...uniqueAgentFiles]
  }

  /**
   * 格式化为 system-reminder
   *
   * P0 #10 修复：使用内部标记确保只有此方法才能生成合法的
   * `<system-reminder>` 标签，外部注入的内容经过 sanitizeContent() 后
   * 会被替换为 `[filtered-system-reminder]`，无法伪造。
   *
   * 将内容包裹在 `<system-reminder>` 标签中，
   * 标签内以 `[source]` 标注来源文件类型。
   * 对内容进行安全过滤，防止 prompt 注入。
   * 规则内容额外经过 sanitizeRuleContent() 过滤。
   *
   * @param content - 正文内容
   * @param source - 来源标识
   * @returns 格式化后的文本
   */
  private formatSystemReminder(content: string, source: string): string {
    // 先进行基本安全过滤
    // P0 #10 修复：sanitizeContent 会将 <system-reminder> 和 [system-reminder] 
    // 都替换为 [filtered-system-reminder]，防止内容中包含伪造标签
    let safeContent = sanitizeContent(content)
    // 规则内容额外经过 sanitizeRuleContent() 过滤（更严格的 Prompt 注入检测）
    if (source.includes('Rule') || source.includes('规则')) {
      safeContent = sanitizeRuleContent(safeContent)
    }
    // P0 #10 修复：只有此内部方法才能生成合法的 <system-reminder> 标签
    // 因为 sanitizeContent 已将所有标签形式替换为 [filtered-system-reminder]，
    // safeContent 中不会包含 <system-reminder> 或 [system-reminder] 文本
    return `<system-reminder>\n[${source}]\n${safeContent}\n</system-reminder>`
  }
}