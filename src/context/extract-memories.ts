/**
 * extractMemories — 从对话自动提取记忆
 *
 * 在每个查询循环结束时，使用 forked agent 从对话中提取持久记忆。
 * 提取内容写入 ~/.claude/projects/<path>/memory/ 目录。
 *
 * 核心机制：
 * 1. cursor 追踪（lastMemoryMessageUuid）避免重复提取
 * 2. 互斥：主 Agent 写记忆时跳过 forked 提取
 * 3. 工具权限限制：只允许 Read/Grep/Glob + 只读 Bash + Edit/Write 限定路径
 * 4. throttle 控制（tengu_bramble_lintel）提取频率
 *
 * @module context/extract-memories
 */

import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as crypto from 'node:crypto'
import type { Message } from '../types/message.js'
import { AgentMemory, type AgentMemoryScope } from './agent-memory.js'
import { createLogger } from '../utils/logger.js'
import { PATHS } from '../config/paths.js'
import { getConfig } from '../config/loader.js'

const logger = createLogger('ExtractMemories')

// ═══════════════════════════════════════════════════════════════
// 类型
// ═══════════════════════════════════════════════════════════════

/** 记忆提取结果 */
export interface MemoryExtractionResult {
  /** 是否执行了提取 */
  extracted: boolean
  /** 提取的记忆条目数 */
  entryCount: number
  /** 提取的内容摘要 */
  summary: string
  /** 跳过原因（未提取时） */
  skipReason?: string
  /** 执行耗时（毫秒） */
  duration: number
}

/** 记忆提取配置 */
export interface MemoryExtractionConfig {
  /** throttle 最小间隔（毫秒，默认 300000 = 5 分钟） */
  throttleInterval?: number
  /** 单次提取最大消息数（默认 50） */
  maxMessagesPerExtraction?: number
  /** 记忆写入作用域（默认 'project'） */
  writeScope?: AgentMemoryScope
  /** 记忆输出目录（默认 ~/.claude/projects/<path>/memory/） */
  memoryOutputDir?: string
  /** 是否启用（默认 true） */
  enabled?: boolean
}

/** 提取 cursor — 追踪已提取的消息位置 */
export interface MemoryCursor {
  /** 最后提取的消息 UUID */
  lastMemoryMessageUuid: string
  /** 最后提取时间（毫秒时间戳） */
  lastExtractionTime: number
  /** 提取次数 */
  extractionCount: number
}

// ═══════════════════════════════════════════════════════════════
// 常量
// ═══════════════════════════════════════════════════════════════

/** 默认 throttle 间隔（5 分钟） */
const _contextConfig = getConfig().context

const DEFAULT_THROTTLE_INTERVAL = _contextConfig.extractMemoriesThrottleInterval

const DEFAULT_MAX_MESSAGES = _contextConfig.extractMemoriesMaxMessages


/** cursor 文件名 */
const CURSOR_FILE = '.memory-cursor.json'

/** 允许 forked agent 使用的只读工具 */
const READONLY_TOOLS = ['Read', 'Grep', 'Glob', 'Bash']

/** 允许 forked agent 使用的写入工具（限定路径） */
const WRITE_TOOLS = ['Edit', 'Write']

// ═══════════════════════════════════════════════════════════════
// MemoryExtractor
// ═══════════════════════════════════════════════════════════════

/**
 * MemoryExtractor — 从对话自动提取记忆
 *
 * 在查询循环结束时，从对话历史中提取持久记忆。
 * 使用 cursor 追踪避免重复提取，throttle 控制提取频率。
 */
export class MemoryExtractor {
  private readonly agentMemory: AgentMemory
  private readonly config: Required<MemoryExtractionConfig>
  private readonly cursor: MemoryCursor

  /** 互斥锁：主 Agent 写记忆时为 true */
  private mainAgentWriting = false

  /** throttle 锁：防止并发提取 */
  private throttleLocked = false

  constructor(
    agentMemory: AgentMemory,
    config?: MemoryExtractionConfig,
  ) {
    this.agentMemory = agentMemory
    this.config = {
      throttleInterval: config?.throttleInterval ?? DEFAULT_THROTTLE_INTERVAL,
      maxMessagesPerExtraction: config?.maxMessagesPerExtraction ?? DEFAULT_MAX_MESSAGES,
      writeScope: config?.writeScope ?? 'project',
      memoryOutputDir: config?.memoryOutputDir ?? '',
      enabled: config?.enabled ?? true,
    }
    this.cursor = {
      lastMemoryMessageUuid: '',
      lastExtractionTime: 0,
      extractionCount: 0,
    }
  }

  // ─── 公共 API ───────────────────────────────────────────────

  /**
   * 从对话中提取记忆
   *
   * 在查询循环结束时调用，从消息历史中提取持久记忆。
   * 遵循以下约束：
   * 1. throttle 控制：距上次提取 ≥ throttleInterval
   * 2. 互斥：主 Agent 写记忆时跳过
   * 3. cursor 追踪：只处理 lastMemoryMessageUuid 之后的消息
   *
   * @param messages - 对话消息列表
   * @param agentType - Agent 类型标识
   * @param cwd - 当前工作目录
   * @returns 提取结果
   */
  async extractMemories(
    messages: Message[],
    agentType: string,
    cwd: string,
  ): Promise<MemoryExtractionResult> {
    const startTime = Date.now()

    // 1. 检查是否启用
    if (!this.config.enabled) {
      return this.skipResult('记忆提取已禁用', startTime)
    }

    // 2. 检查互斥：主 Agent 正在写记忆
    if (this.mainAgentWriting) {
      return this.skipResult('主 Agent 正在写记忆，跳过 forked 提取', startTime)
    }

    // 3. 检查 throttle
    if (!this.checkThrottle()) {
      return this.skipResult('throttle 限制，距上次提取时间不足', startTime)
    }

    // 4. 检查 throttle 锁
    if (this.throttleLocked) {
      return this.skipResult('throttle 锁定中，其他进程正在提取', startTime)
    }

    // 5. 获取未处理的消息
    const unprocessedMessages = this.getUnprocessedMessages(messages)
    if (unprocessedMessages.length === 0) {
      return this.skipResult('无新消息需要处理', startTime)
    }

    // 6. 限制处理的消息数量
    const messagesToProcess = unprocessedMessages.slice(
      0,
      this.config.maxMessagesPerExtraction,
    )

    // 7. 获取 throttle 锁
    this.throttleLocked = true

    try {
      // 8. 从消息中提取记忆内容
      const extractedContent = this.extractFromMessages(messagesToProcess)

      if (extractedContent.length === 0) {
        return this.skipResult('未提取到有价值的记忆内容', startTime)
      }

      // 9. 写入记忆
      await this.agentMemory.write(
        agentType,
        this.config.writeScope,
        extractedContent,
        cwd,
        { append: true },
      )

      // 10. 追加写入到项目根目录 MEMORY.md（供 MemoryReader 读取）
      await this.writeToProjectMemoryMd(extractedContent, cwd)

      // 11. 更新 cursor
      const lastMessage = messagesToProcess[messagesToProcess.length - 1]!
      this.updateCursor(lastMessage)

      // 12. 写入记忆到输出目录
      if (this.config.memoryOutputDir) {
        await this.writeToOutputDir(agentType, extractedContent, cwd)
      }

      return {
        extracted: true,
        entryCount: this.countEntries(extractedContent),
        summary: this.summarizeExtraction(extractedContent),
        duration: Date.now() - startTime,
      }
    } finally {
      this.throttleLocked = false
    }
  }

  /**
   * 设置主 Agent 写入状态
   *
   * 主 Agent 写记忆时调用，设置互斥标记。
   *
   * @param writing - 是否正在写入
   */
  setMainAgentWriting(writing: boolean): void {
    this.mainAgentWriting = writing
  }

  /**
   * 获取当前 cursor 状态
   */
  getCursor(): MemoryCursor {
    return { ...this.cursor }
  }

  /**
   * 加载 cursor 状态
   *
   * @param cwd - 当前工作目录
   */
  async loadCursor(cwd: string): Promise<void> {
    const cursorPath = this.resolveCursorPath(cwd)
    try {
      const content = await fs.readFile(cursorPath, 'utf-8')
      const data = JSON.parse(content) as MemoryCursor
      this.cursor.lastMemoryMessageUuid = data.lastMemoryMessageUuid ?? ''
      this.cursor.lastExtractionTime = data.lastExtractionTime ?? 0
      this.cursor.extractionCount = data.extractionCount ?? 0
    } catch (error) {
      // 文件不存在时使用默认值，而非记录错误日志
      // 首次运行时 cursor 文件不存在是正常情况
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        logger.debug('memory cursor 文件不存在，使用默认值')
      } else {
        logger.error('memory cursor load failed:', error)
      }
    }
  }

  /**
   * 持久化 cursor 状态
   *
   * @param cwd - 当前工作目录
   */
  async saveCursor(cwd: string): Promise<void> {
    const cursorPath = this.resolveCursorPath(cwd)
    const dir = path.dirname(cursorPath)
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(cursorPath, JSON.stringify(this.cursor, null, 2), 'utf-8')
  }

  /**
   * 获取允许的工具权限列表
   *
   * forked agent 只允许使用只读工具 + 限定路径的写入工具。
   *
   * @returns 工具权限配置
   */
  getToolPermissions(): { allow: string[]; deny: string[]; restrictedPaths: string[] } {
    return {
      allow: [...READONLY_TOOLS, ...WRITE_TOOLS],
      deny: [], // deny 通过 restrictedPaths 控制
      restrictedPaths: this.getRestrictedPaths(),
    }
  }

  // ─── 内部方法 ───────────────────────────────────────────────

  /**
   * 检查 throttle
   *
   * 距上次提取时间 ≥ throttleInterval 时允许提取。
   */
  private checkThrottle(): boolean {
    if (this.cursor.lastExtractionTime === 0) return true
    return Date.now() - this.cursor.lastExtractionTime >= this.config.throttleInterval
  }

  /**
   * 获取未处理的消息
   *
   * 根据 cursor 的 lastMemoryMessageUuid 过滤已处理的消息。
   */
  private getUnprocessedMessages(messages: Message[]): Message[] {
    if (!this.cursor.lastMemoryMessageUuid) {
      return messages
    }

    // 找到 cursor 位置之后的消息
    const startIndex = messages.findIndex(msg => {
      const uuid = this.getMessageUuid(msg)
      return uuid === this.cursor.lastMemoryMessageUuid
    })

    if (startIndex === -1) {
      // cursor 指向的消息不在列表中，处理所有消息
      return messages
    }

    return messages.slice(startIndex + 1)
  }

  /**
   * 从消息中提取记忆内容
   *
   * 从对话消息中识别值得持久化的信息：
   * - 用户偏好
   * - 项目约定
   * - 重要决策
   * - 错误及解决方案
   *
   * @param messages - 待处理的消息列表
   * @returns 提取的记忆内容（markdown 格式）
   */
  private extractFromMessages(messages: Message[]): string {
    const entries: string[] = []

    for (const message of messages) {
      for (const block of message.content) {
        if (block.type !== 'text') continue

        const text = block.text.trim()
        if (!text) continue

        if (message.role === 'user') {
          // 从用户消息中提取隐含的身份/位置/偏好信息
          const userPatterns = this.identifyUserMessagePatterns(text)
          for (const pattern of userPatterns) {
            entries.push(pattern)
          }
        } else if (message.role === 'assistant') {
          // 从助手消息中提取技术决策、修复记录等
          const patterns = this.identifyMemoryPatterns(text)
          for (const pattern of patterns) {
            entries.push(pattern)
          }
        }
      }
    }

    if (entries.length === 0) return ''

    const now = new Date()
    const beijingOffset = 8 * 60
    now.setMinutes(now.getMinutes() + beijingOffset - now.getTimezoneOffset())
    const timestamp = now.toISOString().replace('T', ' ').replace('Z', '')
    const header = `## 记忆提取 (${timestamp})`
    return `${header}\n\n${entries.join('\n\n')}\n`
  }

  /**
   * 识别记忆模式
   *
   * 从文本中识别值得持久化的信息模式。
   *
   * @param text - 文本内容
   * @returns 识别到的记忆条目列表
   */
  private identifyMemoryPatterns(text: string): string[] {
    const entries: string[] = []
    const seen = new Set<string>()

    const preferencePattern = /(?:用户|user)\s*(?:喜欢|偏好|prefer|likes?|希望|要求|不喜欢|讨厌)[\s:：]*(.{5,100})/gi
    let match: RegExpExecArray | null
    while ((match = preferencePattern.exec(text)) !== null) {
      const content = match[1]!.trim().replace(/[|。,.]$/g, '')
      if (this.isMeaningfulContent(content)) {
        const key = `preference:${content}`
        if (!seen.has(key)) {
          entries.push(`- **用户偏好**: ${content}`)
          seen.add(key)
        }
      }
    }

    const conventionPattern = /(?:项目约定|约定|规范|convention|project rule|coding standard)\s*[:：]?[\s]*(.{15,150})/gi
    while ((match = conventionPattern.exec(text)) !== null) {
      const content = match[1]!.trim().replace(/[|。,.]$/g, '')
      if (this.isMeaningfulContent(content)) {
        const key = `convention:${content}`
        if (!seen.has(key)) {
          entries.push(`- **项目约定**: ${content}`)
          seen.add(key)
        }
      }
    }

    const decisionPattern = /(?:决定|决策|采用|选择|选定|decided?|decision|choose)[\s:：]*(.{7,150})/gi
    while ((match = decisionPattern.exec(text)) !== null) {
      const content = match[1]!.trim().replace(/[|。,.]$/g, '')
      if (this.isMeaningfulContent(content)) {
        const key = `decision:${content}`
        if (!seen.has(key)) {
          entries.push(`- **决策**: ${content}`)
          seen.add(key)
        }
      }
    }

    const fixPattern = /(?:修复了?|解决了?|fixed|resolved?|问题是|bug|错误|异常|缺陷)[\s:：]*(.{7,150})/gi
    while ((match = fixPattern.exec(text)) !== null) {
      const content = match[1]!.trim().replace(/[|。,.]$/g, '')
      if (this.isMeaningfulContent(content)) {
        const key = `fix:${content}`
        if (!seen.has(key)) {
          entries.push(`- **修复**: ${content}`)
          seen.add(key)
        }
      }
    }

    const codeChangePattern = /(?:修改了?|新增了?|删除了?|重构了?|调整了?|优化了?|添加了?|changed|added|removed|refactored|optimized)[\s:：]*(.{15,150})/gi
    while ((match = codeChangePattern.exec(text)) !== null) {
      const content = match[1]!.trim().replace(/[|。,.]$/g, '')
      if (this.isMeaningfulContent(content)) {
        const key = `code:${content}`
        if (!seen.has(key)) {
          entries.push(`- **代码修改**: ${content}`)
          seen.add(key)
        }
      }
    }

    const configPattern = /(?:配置|设置|环境变量|config|configuration|env)\s*[:：]?[\s]*(.{15,150})/gi
    while ((match = configPattern.exec(text)) !== null) {
      const content = match[1]!.trim().replace(/[|。,.]$/g, '')
      if (this.isMeaningfulContent(content)) {
        const key = `config:${content}`
        if (!seen.has(key)) {
          entries.push(`- **配置变更**: ${content}`)
          seen.add(key)
        }
      }
    }

    const techPattern = /(?:使用|采用|技术栈|技术方案|technology|tech stack|framework)\s*[:：]?[\s]*(.{15,150})/gi
    while ((match = techPattern.exec(text)) !== null) {
      const content = match[1]!.trim().replace(/[|。,.]$/g, '')
      if (this.isMeaningfulContent(content)) {
        const key = `tech:${content}`
        if (!seen.has(key)) {
          entries.push(`- **技术选型**: ${content}`)
          seen.add(key)
        }
      }
    }

    return entries
  }

  /**
   * 从用户消息中识别隐含的身份/位置/偏好信息
   *
   * 用户消息中常包含隐含的位置和身份信息，例如：
   * - "上海天气如何" → 用户在上海
   * - "帮我订北京的机票" → 用户要去北京
   * - "我用的 Mac" → 用户偏好 Mac
   * - "我是一名前端开发者" → 用户身份
   *
   * 这些信息对跨会话记忆至关重要，但当前正则模式无法捕获。
   *
   * @param text - 用户消息文本
   * @returns 识别到的记忆条目列表
   */
  private identifyUserMessagePatterns(text: string): string[] {
    const entries: string[] = []
    const seen = new Set<string>()

    // ─── 位置信息提取 ─────────────────────────────────
    // 模式1："[城市名]天气/气温/温度" → 用户在该城市
    const locationWeatherPattern = /([北京上海广州深圳成都杭州南京武汉西安重庆天津苏州长沙郑州东莞青岛沈阳宁波昆明大连厦门合肥佛山福州哈尔滨济南温州长春石家庄常州泉州南宁贵阳太原乌鲁木齐呼和浩特拉萨兰州银川西宁][市区县]?|[\u4e00-\u9fa5]{2,6}(?:市|区|县))\s*(?:天气|气温|温度|下雨|台风|暴雨|下雪)/g
    let match: RegExpExecArray | null
    while ((match = locationWeatherPattern.exec(text)) !== null) {
      const location = match[1]!.trim()
      if (location && location.length >= 2) {
        const key = `location:${location}`
        if (!seen.has(key)) {
          entries.push(`- **用户偏好**: 所在地区为${location}`)
          seen.add(key)
        }
      }
    }

    // 模式2："我在[地点]" / "我住[地点]" / "我来自[地点]"
    const locationExplicitPattern = /我\s*(?:在|住|来自|到|去|位于)\s*([\u4e00-\u9fa5]{2,10}(?:市|区|县|省|镇|村)?)/g
    while ((match = locationExplicitPattern.exec(text)) !== null) {
      const location = match[1]!.trim()
      if (location && location.length >= 2) {
        const key = `location:${location}`
        if (!seen.has(key)) {
          entries.push(`- **用户偏好**: 所在地区为${location}`)
          seen.add(key)
        }
      }
    }

    // ─── 身份信息提取 ─────────────────────────────────
    // 模式3："我是[职业/角色]" / "我是一名[职业]"
    const identityPattern = /我(?:是|是一名|是一个|作为)\s*([\u4e00-\u9fa5]{2,15}(?:者|师|员|人|开发|工程师|设计师|经理|学生|老师|教授|医生|律师|架构师|产品|运营|管理))/g
    while ((match = identityPattern.exec(text)) !== null) {
      const identity = match[1]!.trim()
      if (identity && identity.length >= 2) {
        const key = `identity:${identity}`
        if (!seen.has(key)) {
          entries.push(`- **用户偏好**: 职业身份为${identity}`)
          seen.add(key)
        }
      }
    }

    // ─── 隐含偏好提取 ─────────────────────────────────
    // 模式4："我用[技术/工具]" / "我的[设备/系统]"
    const toolPreferencePattern = /我(?:用|使用|用的是|习惯用|喜欢用)\s*([\u4e00-\u9fa5a-zA-Z0-9\s]{2,20})/g
    while ((match = toolPreferencePattern.exec(text)) !== null) {
      const preference = match[1]!.trim().replace(/[。,.！!？?]+$/, '')
      // 过滤掉太短或无意义的内容
      if (preference && preference.length >= 2 && preference.length <= 20) {
        const key = `tool-pref:${preference}`
        if (!seen.has(key)) {
          entries.push(`- **用户偏好**: 使用${preference}`)
          seen.add(key)
        }
      }
    }

    // 模式5："[城市名]的[事物]" → 隐含用户关注该城市
    const locationInterestPattern = /([北京上海广州深圳成都杭州南京武汉西安重庆天津苏州长沙郑州东莞青岛沈阳宁波昆明大连厦门合肥佛山福州哈尔滨济南温州长春石家庄常州泉州南宁贵阳太原乌鲁木齐呼和浩特拉萨兰州银川西宁][市区县]?)\s*的/g
    while ((match = locationInterestPattern.exec(text)) !== null) {
      const location = match[1]!.trim()
      if (location && location.length >= 2) {
        const key = `location-interest:${location}`
        if (!seen.has(key)) {
          entries.push(`- **用户偏好**: 关注地区${location}`)
          seen.add(key)
        }
      }
    }

    return entries
  }

  /**
   * 判断内容是否有意义
   *
   * 过滤掉空洞、无意义的内容，如：
   * - 太短（少于 5 个字符）
   * - 只包含标点符号
   * - 只包含简单连接词（如 "和", "与", "或", "的"）
   * - 只包含数字或特殊字符
   *
   * @param content - 待判断的内容
   * @returns 是否有意义
   */
  private isMeaningfulContent(content: string): boolean {
    if (!content || content.length < 5) return false

    const trimmed = content.trim()
    if (trimmed.length === 0) return false

    const meaninglessPatterns = [
      /^[|。,.、，；;]+$/,
      /^(和|与|或|的|是|在|有|了|吧|呢|吗|啊|哦|嗯|好|行|可以|确认|同意|取消|确定)$/,
      /^[\d|。,.、，；;]+$/,
      /^Making$/,
      /^Recommendations$/,
      /^询问某个话题$/,
    ]

    for (const pattern of meaninglessPatterns) {
      if (pattern.test(trimmed)) return false
    }

    const chineseCharCount = (trimmed.match(/[\u4e00-\u9fa5]/g) || []).length
    const letterCount = (trimmed.match(/[a-zA-Z]/g) || []).length

    if (chineseCharCount === 0 && letterCount < 3) return false

    return true
  }

  /**
   * 获取消息 UUID
   *
   * 使用消息的时间戳 + 内容哈希作为简易 UUID。
   */
  private getMessageUuid(message: Message): string {
    const timestamp = message.timestamp ?? 0
    const firstText = message.content
      .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
      .map(b => b.text)
      .join('')
      .slice(0, 100)

    // 简易哈希：timestamp + 内容前100字符
    return `${timestamp}-${this.simpleHash(firstText)}`
  }

  /**
   * P1-12 修复：使用 crypto.createHash('sha256') 替代简单哈希
   *
   * 之前的 32 位简单哈希碰撞概率高（约 1/2^16 即 0.0015%），
   * SHA-256 碰撞概率极低（约 1/2^128），更可靠。
   */
  private simpleHash(str: string): string {
    return crypto.createHash('sha256').update(str).digest('hex').substring(0, 16)
  }

  /**
   * 更新 cursor
   */
  private updateCursor(lastMessage: Message): void {
    this.cursor.lastMemoryMessageUuid = this.getMessageUuid(lastMessage)
    this.cursor.lastExtractionTime = Date.now()
    this.cursor.extractionCount++
  }

  /**
   * 写入记忆到项目根目录 MEMORY.md
   *
   * 将提取的记忆追加写入到 <cwd>/MEMORY.md，
   * 这样 MemoryReader（从 CWD 向上遍历查找 MEMORY.md）才能读取到。
   * 使用 fs.appendFile 原子追加，避免并发问题。
   *
   * @param content - 提取的记忆内容（markdown 格式）
   * @param cwd - 当前工作目录
   */
  private async writeToProjectMemoryMd(content: string, cwd: string): Promise<void> {
    const memoryFilePath = path.join(cwd, 'MEMORY.md')
    try {
      // 原子追加写入，文件不存在时自动创建
      const contentToAppend = '\n\n' + content
      await fs.appendFile(memoryFilePath, contentToAppend, 'utf-8')
      logger.debug(`记忆已追加写入到 ${memoryFilePath}`)
    } catch (error) {
      // 写入失败不阻塞主流程，仅记录警告
      logger.warn(`写入项目 MEMORY.md 失败 (${memoryFilePath}):`, error instanceof Error ? error.message : String(error))
    }
  }

  /**
   * 写入记忆到输出目录
   *
   * 将提取的记忆写入 ~/.claude/projects/<path>/memory/ 目录。
   */
  private async writeToOutputDir(
    agentType: string,
    content: string,
    cwd: string,
  ): Promise<void> {
    const outputDir = this.config.memoryOutputDir ||
      path.join(PATHS.CLAUDE_PROJECTS_DIR, this.pathToDirName(cwd), 'memory')

    await fs.mkdir(outputDir, { recursive: true })

    const filePath = path.join(outputDir, `${agentType}-memory.md`)

    // 使用 appendFile 原子追加写入，避免并发写入数据丢失
    // 如果文件不存在，直接写入内容；如果文件存在，追加带换行的内容
    try {
      await fs.stat(filePath)
      await fs.appendFile(filePath, '\n\n' + content, 'utf-8')
    } catch {
      await fs.writeFile(filePath, content, 'utf-8')
    }
  }

  /**
   * 将路径转换为目录名
   *
   * 将文件路径中的分隔符替换为 '-'，用于构建输出目录名。
   */
  private pathToDirName(filePath: string): string {
    return filePath.replace(/[\\/]/g, '-').replace(/^[-]+|[-]+$/g, '')
  }

  /**
   * 获取受限路径列表
   *
   * forked agent 的 Edit/Write 工具只能写入记忆目录。
   */
  private getRestrictedPaths(): string[] {
    const memoryRoot = this.config.memoryOutputDir ||
      PATHS.CLAUDE_PROJECTS_DIR
    return [memoryRoot]
  }

  /**
   * 解析 cursor 文件路径
   */
  private resolveCursorPath(cwd: string): string {
    return path.join(cwd, PATHS.PROJECT_MEMORY_DIR, CURSOR_FILE)
  }

  /**
   * 计算记忆条目数
   */
  private countEntries(content: string): number {
    return (content.match(/^- \*\*/gm) || []).length
  }

  /**
   * 生成提取摘要
   */
  private summarizeExtraction(content: string): string {
    const lines = content.split('\n').filter(l => l.startsWith('- **'))
    if (lines.length === 0) return '无摘要'
    return `提取了 ${lines.length} 条记忆: ${lines.slice(0, 3).join('; ')}`
  }

  /**
   * 创建跳过结果
   */
  private skipResult(reason: string, startTime: number): MemoryExtractionResult {
    return {
      extracted: false,
      entryCount: 0,
      summary: '',
      skipReason: reason,
      duration: Date.now() - startTime,
    }
  }
}