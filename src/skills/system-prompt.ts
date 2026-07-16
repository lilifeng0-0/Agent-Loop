/**
 * System Prompt Skill — 系统提示词策略（策略文件驱动版）
 *
 * 从 markdown 策略文件读取提示词，替代硬编码的 build*Section() 方法。
 * 使用 MarkdownStrategySkill 加载和解析策略文件，按 Claude Code 的组装顺序拼接。
 *
 * 组装顺序：
 *   静态区（可缓存）：
 *     Intro → System → Doing Tasks → Actions → Using Tools → Tone & Style → Output Efficiency
 *   [BOUNDARY 标记]
 *   动态区（不可缓存）：
 *     Session Guidance → Env Info → MCP Instructions → Scratchpad → Proactive
 *   动态生成：
 *     Tools → Skills → Memories
 *
 * @module skills/system-prompt
 */


import type { StrategySkill, SkillId } from '../types/skill.js'
import type { SkillContext, SkillResult, SkillError } from '../types/context.js'
import type { ToolDefinition } from '../types/message.js'
import type { AgentRoleRegistry } from '../agent/role-types.js'
import {
  MarkdownStrategySkill,
  type PromptSection,
} from './markdown-strategy-skill.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('SystemPrompt')

// ─── 常量 ───────────────────────────────────────────────────

/** 静态区策略文件（BOUNDARY 之前，可缓存） */
const STATIC_SECTION_FILES = [
  'section-intro.md',
  'section-system.md',
  'section-doing-tasks.md',
  'section-actions.md',
  'section-using-tools.md',
  'section-tone-style.md',
  'section-output-efficiency.md',
] as const

/** 动态区策略文件（BOUNDARY 之后，不可缓存） */
const DYNAMIC_SECTION_FILES = [
  'section-session-guidance.md',
  'section-env-info.md',
  'section-mcp-instructions.md',
  'section-scratchpad.md',
  'section-proactive.md',
] as const

/** 完整的组装顺序（静态 + 动态） */
const SECTION_ORDER = [...STATIC_SECTION_FILES, ...DYNAMIC_SECTION_FILES]

/** 静态/动态边界标记 */
const BOUNDARY_MARKER = '__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__'

/** 默认策略文件目录（相对于项目根目录） */
const DEFAULT_STRATEGIES_DIR = 'skills/prompt-assembly-architecture/strategies'

/** Provider → 策略目录映射（相对于项目根目录） */
const PROVIDER_STRATEGY_DIRS: Record<string, string> = {
  anthropic: 'skills/system-prompt/strategies/anthropic',
  openai:    'skills/system-prompt/strategies/gpt',
  deepseek:  'skills/system-prompt/strategies/deepseek',
  gemini:    'skills/system-prompt/strategies/gemini',
  default:   DEFAULT_STRATEGIES_DIR,
}

// ─── Section 名称映射 ───────────────────────────────────────

/** 策略文件名 → sections 对象中的 key */
const SECTION_KEY_MAP: Record<string, string> = {
  'section-intro.md': 'intro',
  'section-system.md': 'system',
  'section-doing-tasks.md': 'doingTasks',
  'section-actions.md': 'actions',
  'section-using-tools.md': 'usingTools',
  'section-tone-style.md': 'toneStyle',
  'section-output-efficiency.md': 'outputEfficiency',
  'section-session-guidance.md': 'sessionGuidance',
  'section-env-info.md': 'envInfo',
  'section-mcp-instructions.md': 'mcpInstructions',
  'section-scratchpad.md': 'scratchpad',
  'section-proactive.md': 'proactive',
}

// ─── 输出类型 ───────────────────────────────────────────────

/** 系统提示词输出 */
interface SystemPromptOutput {
  /** 最终拼接的系统提示词 */
  prompt: string
  /** 各部分内容 */
  sections: PromptSections
  /** 总字符数 */
  totalLength: number
  /** 是否被截断 */
  truncated: boolean
  /** 边界标记在 prompt 中的位置（-1 表示未找到） */
  boundaryPosition: number
}

/** 提示词各部分内容 */
interface PromptSections {
  // ── 静态区（可缓存） ──
  /** 角色身份 */
  intro: string
  /** 系统规则 */
  system: string
  /** 任务执行指导 */
  doingTasks: string
  /** 行动谨慎性 */
  actions: string
  /** 工具使用指导 */
  usingTools: string
  /** 语气与风格 */
  toneStyle: string
  /** 输出效率 */
  outputEfficiency: string

  // ── 动态区（不可缓存） ──
  /** 会话级指导 */
  sessionGuidance: string
  /** 环境信息 */
  envInfo: string
  /** MCP 服务器指令 */
  mcpInstructions: string
  /** Scratchpad 目录 */
  scratchpad: string
  /** 自主运行模式 */
  proactive: string

  // ── 动态生成 ──
  /** 工具描述列表 */
  tools: string
  /** Skill 描述 */
  skills: string
  /** 可用技能列表（可通过 skill 工具按需加载） */
  availableSkills: string
  /** 记忆信息 */
  memories: string
}


// ─── SystemPromptSkill 实现 ─────────────────────────────────

/**
 * System Prompt Skill — 策略文件驱动版
 *
 * 使用 MarkdownStrategySkill 从策略文件加载提示词，
 * 按 Claude Code 的组装顺序拼接，支持静态区/动态区边界标记。
 *
 * 支持 Provider 自动切换：
 *   根据 LLM Provider（anthropic/openai/deepseek/gemini 等）自动选择策略目录，
 *   Provider 特定策略覆盖默认策略的同名 section，未覆盖的 section 使用默认策略。
 *
 * @module skills/system-prompt
 */
export class SystemPromptSkill implements StrategySkill {
  id: SkillId = 'system-prompt'
  version = 3
  description = '管理系统提示词的构建和注入，从策略文件读取提示词，支持静态区/动态区边界标记，支持按 Provider 自动切换策略。'

  /** 子资源路径列表（loadStrategies 后填充） */
  subResources: string[] = []

  /** 当前 LLM Provider（默认 'default'） */
  private provider: string = 'default'

  /** 默认策略加载器 */
  private defaultMarkdownSkill: MarkdownStrategySkill

  /** Provider 特定策略加载器（可能为 null，表示无 provider 特定覆盖） */
  private providerMarkdownSkill: MarkdownStrategySkill | null = null

  /** 策略是否已加载 */
  private loaded = false

  /** 项目根目录（用于 setProvider 后重新加载） */
  private baseDir: string = ''

  /** 最近一次构建的 sections（供 truncatePrompt 使用） */
  private _lastSections: PromptSections | null = null

  /** 系统提示词最大长度（增大到 16000，避免动态区被截断导致 LLM 缺少上下文） */
  private maxPromptLength = 16000
  /** 是否包含工具描述 */
  private includeToolDescriptions = true
  /** 是否包含 Skill 描述 */
  private includeSkillDescriptions = true
  /** 是否包含环境信息 */
  private includeEnvironmentInfo = true

  constructor() {
    this.defaultMarkdownSkill = new MarkdownStrategySkill({
      id: 'system-prompt-default',
      description: '系统提示词默认策略加载器',
      strategiesDir: DEFAULT_STRATEGIES_DIR,
      type: 'prompt',
      sectionOrder: [...SECTION_ORDER],
      boundaryMarker: BOUNDARY_MARKER,
    })
  }

  /**
   * 获取当前 Provider
   */
  getProvider(): string {
    return this.provider
  }

  /**
   * 检查策略文件是否已加载
   */
  isLoaded(): boolean {
    return this.loaded
  }

  /**
   * 切换 Provider 并重新加载策略
   *
   * 切换后，Provider 特定目录的策略文件会覆盖默认策略的同名 section。
   * 如果 Provider 对应的目录不存在，则回退到默认策略。
   *
   * @param provider - Provider 标识（anthropic/openai/deepseek/gemini/default）
   */
  async setProvider(provider: string): Promise<void> {
    const normalizedProvider = provider.toLowerCase()
    if (this.provider === normalizedProvider) return

    this.provider = normalizedProvider
    this.loaded = false
    this.providerMarkdownSkill = null

    // 如果已有 baseDir，立即重新加载
    if (this.baseDir) {
      await this.loadStrategies(this.baseDir)
    }
  }

  /**
   * 加载策略文件
   *
   * 加载逻辑：
   * 1. 先加载默认目录的所有策略文件
   * 2. 再加载 Provider 特定目录的策略文件（覆盖同名 section）
   * 3. 如果 Provider 目录不存在，静默回退到默认策略
   *
   * 必须在首次 execute 前调用，或由注册表在初始化时调用。
   *
   * @param baseDir - 项目根目录，用于解析策略文件的相对路径
   */
  async loadStrategies(baseDir: string): Promise<void> {
    if (this.loaded) return

    this.baseDir = baseDir

    // 1. 加载默认策略
    // P0 修复：默认策略加载失败时不再抛异常，而是 warn 并继续
    // 这样 this.loaded 仍会被设为 true，execute 时会走 bundled prompt 回退
    try {
      await this.defaultMarkdownSkill.loadStrategies(baseDir)
    } catch (error) {
      logger.warn(
        `SystemPromptSkill: 默认策略加载失败，将使用 bundled prompt 回退:`,
        error instanceof Error ? error.message : String(error)
      )
    }

    // 2. 加载 Provider 特定策略（如果存在）
    const providerDir = PROVIDER_STRATEGY_DIRS[this.provider]
    if (providerDir && providerDir !== DEFAULT_STRATEGIES_DIR) {
      this.providerMarkdownSkill = new MarkdownStrategySkill({
        id: `system-prompt-${this.provider}`,
        description: `系统提示词 ${this.provider} 策略加载器`,
        strategiesDir: providerDir,
        type: 'prompt',
        sectionOrder: [...SECTION_ORDER],
        boundaryMarker: BOUNDARY_MARKER,
      })

      try {
        await this.providerMarkdownSkill.loadStrategies(baseDir)
      } catch (error) {
        // Provider 目录不存在时静默回退到默认策略
        logger.warn(
          `Provider "${this.provider}" 策略目录不存在，使用默认策略:`,
          error
        )
        this.providerMarkdownSkill = null
      }
    } else {
      this.providerMarkdownSkill = null
    }

    // 同步 subResources（默认 + provider 特定）
    this.subResources = [...this.defaultMarkdownSkill.subResources]
    if (this.providerMarkdownSkill) {
      this.subResources.push(...this.providerMarkdownSkill.subResources)
    }

    this.loaded = true
  }

  /**
   * 执行系统提示词构建
   *
   * 如果策略文件尚未加载，尝试使用 context.params.baseDir 自动加载。
   * 从 context.params.provider 读取 provider 并自动切换（如果尚未设置）。
   */
  execute(context: SkillContext): SkillResult {
    const startTime = Date.now()

    // 诊断日志：记录 execute 入口状态
    logger.info(`SystemPromptSkill.execute() 入口: loaded=${this.loaded}, hasTools=${(context.tools ?? []).length}, paramsKeys=${Object.keys(context.params).join(',')}`)

    try {
      // 自动检测并切换 Provider（如果尚未设置）
      const contextProvider = context.params.provider as string | undefined
      if (contextProvider && this.provider !== contextProvider.toLowerCase()) {
        // 注意：setProvider 是 async，但 execute 是同步的
        // 这里只记录警告，实际切换应在初始化阶段完成
        logger.warn(
          `检测到 provider="${contextProvider}"，但当前 provider="${this.provider}"。` +
          `请在初始化时调用 setProvider() 或 loadStrategies() 时指定 provider。`
        )
      }

      // 自动加载策略文件（如果尚未加载）
      if (!this.loaded) {
        const baseDir = context.params.baseDir as string | undefined
        if (baseDir) {
          // 同步等待——execute 本身不支持 async，但 MarkdownStrategySkill.loadStrategies 是 async
          // 在实际使用中，应在初始化阶段调用 loadStrategies
          throw new Error(
            'SystemPromptSkill: 策略文件尚未加载。请在初始化时调用 loadStrategies(baseDir)。'
          )
        }
        // 策略文件未加载且无 baseDir：使用默认提示词回退，而非抛出错误
        // 这样即使策略文件加载失败，LLM 也能获得基本的角色指引
        logger.warn('SystemPromptSkill: 策略文件未加载且无 baseDir，使用默认提示词回退')

        // 构建回退提示词：基础角色指引 + 工具描述 + 技能列表
        // 根因修复：增强工具使用指导，明确告诉 LLM 必须调用工具而非仅描述意图
        // P0 修复：增加工具调用后的行为指导，防止 LLM 无限循环调用工具
        let fallbackPrompt = '你是一个智能助手，帮助用户完成各种任务。你应该简洁、准确地回答用户的问题。\n\n'
        // ── 工具调用强制指导（根因修复：确保 LLM 通过 function calling API 调用工具） ──
        fallbackPrompt += '## 工具调用规则（必须严格遵守）\n\n'
        fallbackPrompt += '当你需要使用工具时，**必须通过 function calling 机制**（即在响应中包含 tool_calls 字段）来调用工具，**绝不能仅在文本中描述你打算调用什么工具**。\n\n'
        fallbackPrompt += '- 正确做法：在响应的 tool_calls 字段中发起工具调用，系统会自动执行并返回结果。\n'
        fallbackPrompt += '- 错误做法：在文本回复中写"我来搜索一下"或"让我调用 xxx 工具"——这不会触发任何工具执行。\n\n'
        fallbackPrompt += '每个响应必须满足以下之一：\n'
        fallbackPrompt += '(a) 包含 tool_calls 字段，实际调用工具以推进任务；\n'
        fallbackPrompt += '(b) 向用户交付最终结果。\n\n'
        fallbackPrompt += '不要以"我来查看"、"让我搜索一下"、"我将执行"等描述结束你的回复——你必须立即在 tool_calls 中发起对应的调用。绝不以承诺未来行动结束，而是现在就执行。\n\n'
        fallbackPrompt += '常见场景：\n'
        fallbackPrompt += '- 当用户询问天气、新闻等实时信息时 → 在 tool_calls 中调用 web_search 工具\n'
        fallbackPrompt += '- 当用户询问技能相关问题时 → 在 tool_calls 中调用 skill 工具（不要用 bash 搜索技能目录）\n'
        fallbackPrompt += '- 当用户需要执行命令时 → 在 tool_calls 中调用 bash 工具\n'
        fallbackPrompt += '- 当用户要求读取文件时 → 在 tool_calls 中调用 read 工具\n'
        fallbackPrompt += '- 当用户要求查看目录时 → 在 tool_calls 中调用 glob 工具\n\n'
        // ── 任务完成指导（防止 LLM 编造结果） ──
        fallbackPrompt += '## 任务完成规则\n\n'
        fallbackPrompt += '你必须产生真实的工具执行结果，而不是描述你计划做什么。不要在写了一个存根、一个计划或一条命令后就停下来。持续工作直到你实际执行了代码或产出了请求的结果，然后报告真实执行返回了什么。\n\n'
        fallbackPrompt += '**绝不编造结果**：如果工具调用、安装或网络请求失败并阻碍了实际路径，直接告知用户并尝试替代方案（不同的包管理器、不同的方法、询问用户）。绝不用看似合理的编造输出（虚构数据、发明的文件内容、合成的 API 响应）替代你无法实际产出的结果。诚实报告阻碍永远优于编造结果。\n\n'
        // ── 工具调用后的行为规则（P0 修复：防止循环调用） ──
        fallbackPrompt += '## 工具调用后的行为\n\n'
        fallbackPrompt += '1. 获得工具结果后，你必须基于结果生成文字回复给用户，不要继续调用工具。\n'
        fallbackPrompt += '2. 如果工具返回空结果或错误，直接告知用户无法获取信息，不要重试相同的工具调用。\n'
        fallbackPrompt += '3. 如果搜索无结果，告诉用户"抱歉，未找到相关信息"，然后尝试用你的知识回答，或建议用户换一种方式提问。\n'
        fallbackPrompt += '4. 不要在连续多轮中反复调用同一个工具，如果一次调用没有获得有用结果，应该换一种策略或直接回复用户。\n\n'
        // ── XSS 防护规则（禁止原样回显用户输入中的 HTML 标签） ──
        fallbackPrompt += '## 安全规则\n\n'
        fallbackPrompt += '禁止原样回显 HTML 标签：如果用户消息中包含 HTML 标签（如 <script>、<img>、<iframe>、<style> 等），绝不要在你的回复中包含这些原始标签。如果需要引用用户输入，请使用代码块（反引号包裹）或转义尖括号（例如写 &lt;script&gt; 而非 <script>）。这可以防止你的回复被渲染时发生跨站脚本攻击（XSS）。\n'

        // 根因修复：优先从 context.tools 读取工具列表（executeSkill 始终设置此字段），
        // 回退到 context.params.tools（旧路径兼容）
        const tools = context.tools ?? (context.params.tools as ToolDefinition[] | undefined)
        if (tools && tools.length > 0) {
          const toolLines: string[] = ['\n\n## 可用工具', '']
          for (const tool of tools) {
            toolLines.push(`- ${tool.name}: ${tool.description}`)
          }
          fallbackPrompt += toolLines.join('\n')
        }

        // 从 context.params 中获取技能列表并追加
        const availableSkills = context.params.availableSkills as Array<{
          id: string
          description: string
        }> | undefined
        if (availableSkills && availableSkills.length > 0) {
          const skillLines: string[] = ['\n\n## 可用技能', '']
          skillLines.push('以下技能可以通过 skill 工具按需加载（使用 name 参数传入技能名称）：')
          for (const skill of availableSkills) {
            skillLines.push(`- ${skill.id}: ${skill.description}`)
          }
          skillLines.push('注意：查看技能请直接使用 skill 工具，不要用 bash/glob 搜索技能目录。')
          fallbackPrompt += skillLines.join('\n')
        }

        // 添加技能目录信息
        fallbackPrompt += '\n\n## 技能目录\n\n'
        fallbackPrompt += '- 内置技能目录：skills/（项目内置，不可修改）\n'
        fallbackPrompt += '- 用户技能目录：user-skills/（用户自定义技能，可通过 skill_install 工具安装）\n'
        fallbackPrompt += `- 当前工作目录：${context.workingDirectory}\n`

        // 诊断日志：记录回退提示词状态
        logger.info(`SystemPromptSkill 回退提示词: 长度=${fallbackPrompt.length}字符, 包含工具=${tools?.length ?? 0}个`)

        // 角色提示词注入：当有 roleId 时，从 roleRegistry 获取角色 prompt 并作为前缀注入
        const rolePromptPrefix = this.buildRolePromptPrefix(context)
        if (rolePromptPrefix) {
          fallbackPrompt = rolePromptPrefix + fallbackPrompt
        }

        const fallbackOutput: SystemPromptOutput = {
          prompt: fallbackPrompt,
          sections: {} as PromptSections,
          totalLength: fallbackPrompt.length,
          truncated: false,
          boundaryPosition: -1,
        }
        return {
          skillId: this.id,
          success: true,
          output: fallbackOutput,
          duration: Date.now() - startTime,
        }
      }

      // 从上下文参数中读取可覆盖的配置
      this.loadParams(context.params)

      // 执行默认策略
      const defaultResult = this.defaultMarkdownSkill.execute(context)
      if (!defaultResult.success) {
        return {
          skillId: this.id,
          success: false,
          output: null,
          duration: Date.now() - startTime,
          error: defaultResult.error,
        }
      }

      const defaultOutput = defaultResult.output as {
        promptSections: PromptSection[]
        assembledPrompt: string
      }

      // 执行 Provider 特定策略（如果存在）
      let providerSections: PromptSection[] = []
      if (this.providerMarkdownSkill) {
        const providerResult = this.providerMarkdownSkill.execute(context)
        if (providerResult.success && providerResult.output) {
          const providerOutput = providerResult.output as {
            promptSections: PromptSection[]
            assembledPrompt: string
          }
          providerSections = providerOutput.promptSections
        }
      }

      // 合并策略段落：Provider 特定覆盖默认的同名 section
      const mergedSections = this.mergePromptSections(
        defaultOutput.promptSections,
        providerSections
      )

      // P0 修复：策略段落为空时使用兜底提示词
      // 当策略文件不存在且 bundled prompt 也不可用时，
      // mergedSections 为空，assemblePrompt 会生成几乎为空的提示词。
      // 此时必须使用兜底提示词，确保 LLM 获得基本的角色指引。
      if (mergedSections.length === 0 || !mergedSections.some(s => s.content.trim())) {
        logger.warn('SystemPromptSkill: 策略段落为空（策略文件未加载且无 bundled prompt），使用兜底提示词')

        // 复用 loaded=false 时的兜底提示词构建逻辑
        const tools = context.tools ?? (context.params.tools as ToolDefinition[] | undefined)
        let fallbackPrompt = '你是一个智能助手，帮助用户完成各种任务。你应该简洁、准确地回答用户的问题。\n\n'
        fallbackPrompt += '## 工具调用规则（必须严格遵守）\n\n'
        fallbackPrompt += '当你需要使用工具时，**必须通过 function calling 机制**（即在响应中包含 tool_calls 字段）来调用工具，**绝不能仅在文本中描述你打算调用什么工具**。\n\n'
        fallbackPrompt += '- 正确做法：在响应的 tool_calls 字段中发起工具调用，系统会自动执行并返回结果。\n'
        fallbackPrompt += '- 错误做法：在文本回复中写"我来搜索一下"或"让我调用 xxx 工具"——这不会触发任何工具执行。\n\n'
        fallbackPrompt += '每个响应必须满足以下之一：\n'
        fallbackPrompt += '(a) 包含 tool_calls 字段，实际调用工具以推进任务；\n'
        fallbackPrompt += '(b) 向用户交付最终结果。\n\n'
        fallbackPrompt += '不要以"我来查看"、"让我搜索一下"、"我将执行"等描述结束你的回复——你必须立即在 tool_calls 中发起对应的调用。绝不以承诺未来行动结束，而是现在就执行。\n\n'
        fallbackPrompt += '常见场景：\n'
        fallbackPrompt += '- 当用户询问天气、新闻等实时信息时 → 在 tool_calls 中调用 web_search 工具\n'
        fallbackPrompt += '- 当用户询问技能相关问题时 → 在 tool_calls 中调用 skill 工具（不要用 bash 搜索技能目录）\n'
        fallbackPrompt += '- 当用户需要安装技能时 → 在 tool_calls 中调用 skill_install 工具\n'
        fallbackPrompt += '- 当用户需要执行命令时 → 在 tool_calls 中调用 bash 工具\n'
        fallbackPrompt += '- 当用户要求读取文件时 → 在 tool_calls 中调用 read 工具\n'
        fallbackPrompt += '- 当用户要求查看目录时 → 在 tool_calls 中调用 glob 工具\n\n'
        fallbackPrompt += '## 任务完成规则\n\n'
        fallbackPrompt += '你必须产生真实的工具执行结果，而不是描述你计划做什么。不要在写了一个存根、一个计划或一条命令后就停下来。持续工作直到你实际执行了代码或产出了请求的结果，然后报告真实执行返回了什么。\n\n'
        fallbackPrompt += '**绝不编造结果**：如果工具调用、安装或网络请求失败并阻碍了实际路径，直接告知用户并尝试替代方案。绝不用看似合理的编造输出替代你无法实际产出的结果。诚实报告阻碍永远优于编造结果。\n\n'
        fallbackPrompt += '## 工具调用后的行为\n\n'
        fallbackPrompt += '1. 获得工具结果后，你必须基于结果生成文字回复给用户，不要继续调用工具。\n'
        fallbackPrompt += '2. 如果工具返回空结果或错误，直接告知用户无法获取信息，不要重试相同的工具调用。\n'
        fallbackPrompt += '3. 如果搜索无结果，告诉用户"抱歉，未找到相关信息"，然后尝试用你的知识回答，或建议用户换一种方式提问。\n'
        fallbackPrompt += '4. 不要在连续多轮中反复调用同一个工具，如果一次调用没有获得有用结果，应该换一种策略或直接回复用户。\n\n'
        fallbackPrompt += '## 安全规则\n\n'
        fallbackPrompt += '禁止原样回显 HTML 标签：如果用户消息中包含 HTML 标签（如 <script>、<img>、<iframe>、<style> 等），绝不要在你的回复中包含这些原始标签。如果需要引用用户输入，请使用代码块（反引号包裹）或转义尖括号。\n'

        if (tools && tools.length > 0) {
          const toolLines: string[] = ['\n\n## 可用工具', '']
          for (const tool of tools) {
            toolLines.push(`- ${tool.name}: ${tool.description}`)
          }
          fallbackPrompt += toolLines.join('\n')
        }

        const availableSkills = context.params.availableSkills as Array<{
          id: string
          description: string
        }> | undefined
        if (availableSkills && availableSkills.length > 0) {
          const skillLines: string[] = ['\n\n## 可用技能', '']
          skillLines.push('以下技能可以通过 skill 工具按需加载（使用 name 参数传入技能名称）：')
          for (const skill of availableSkills) {
            skillLines.push(`- ${skill.id}: ${skill.description}`)
          }
          skillLines.push('注意：查看技能请直接使用 skill 工具，不要用 bash/glob 搜索技能目录。')
          fallbackPrompt += skillLines.join('\n')
        }

        fallbackPrompt += '\n\n## 技能目录\n\n'
        fallbackPrompt += '- 内置技能目录：skills/（项目内置，不可修改）\n'
        fallbackPrompt += '- 用户技能目录：user-skills/（用户自定义技能，可通过 skill_install 工具安装）\n'
        fallbackPrompt += `- 当前工作目录：${context.workingDirectory}\n`

        logger.info(`SystemPromptSkill 兜底提示词: 长度=${fallbackPrompt.length}字符, 包含工具=${tools?.length ?? 0}个`)

        // 角色提示词注入：当有 roleId 时，从 roleRegistry 获取角色 prompt 并作为前缀注入
        const rolePromptPrefix = this.buildRolePromptPrefix(context)
        if (rolePromptPrefix) {
          fallbackPrompt = rolePromptPrefix + fallbackPrompt
        }

        const fallbackOutput: SystemPromptOutput = {
          prompt: fallbackPrompt,
          sections: {} as PromptSections,
          totalLength: fallbackPrompt.length,
          truncated: false,
          boundaryPosition: -1,
        }
        return {
          skillId: this.id,
          success: true,
          output: fallbackOutput,
          duration: Date.now() - startTime,
        }
      }

      // 构建 sections 映射
      const sections = this.buildSections(context, mergedSections)

      // P2 修复：保存 sections 供 truncatePrompt 使用
      this._lastSections = sections

      // 拼接完整提示词（含边界标记）
      let prompt = this.assemblePrompt(sections)

      // 角色提示词注入：当有 roleId 时，从 roleRegistry 获取角色 prompt 并作为前缀注入
      const rolePromptPrefix = this.buildRolePromptPrefix(context)
      if (rolePromptPrefix) {
        prompt = rolePromptPrefix + prompt
      }

      let truncated = false

      // 检查长度限制
      if (prompt.length > this.maxPromptLength) {
        truncated = true
        prompt = this.truncatePrompt(prompt, this.maxPromptLength)
      }

      // 计算边界位置
      const boundaryPosition = prompt.indexOf(BOUNDARY_MARKER)

      // 从最终 prompt 中移除边界标记（它是内部标记，不应出现在实际提示词中）
      prompt = prompt.replace(BOUNDARY_MARKER, '')

      const output: SystemPromptOutput = {
        prompt,
        sections,
        totalLength: prompt.length,
        truncated,
        boundaryPosition,
      }

      return {
        skillId: this.id,
        success: true,
        output,
        duration: Date.now() - startTime,
      }
    } catch (err) {
      logger.warn('操作失败，返回降级结果', { error: err instanceof Error ? err.message : String(err) })
      // P1-B 同类修复：安全处理非 Error 类型异常
      const errorMessage = err instanceof Error ? err.message : String(err)
      const errorStack = err instanceof Error ? err.stack : undefined
      const skillError: SkillError = {
        code: 'SYSTEM_PROMPT_EXECUTION_ERROR',
        message: errorMessage,
        recoverable: true,
        details: { stack: errorStack },
      }

      return {
        skillId: this.id,
        success: false,
        output: null,
        duration: Date.now() - startTime,
        error: skillError,
      }
    }
  }

  // ─── 内部方法 ──────────────────────────────────────────────

  /**
   * 构建角色提示词前缀
   *
   * 当 SkillContext 中包含 roleId 和 roleRegistry 时，
   * 从 roleRegistry 获取角色定义，将角色的 prompt 作为系统提示词前缀注入。
   *
   * @param context - Skill 执行上下文
   * @returns 角色提示词前缀字符串，无角色时返回空字符串
   */
  private buildRolePromptPrefix(context: SkillContext): string {
    const roleId = context.params.roleId as string | undefined
    const roleRegistry = context.params.roleRegistry as AgentRoleRegistry | undefined

    if (!roleId || !roleRegistry) {
      return ''
    }

    const role = roleRegistry.get(roleId)
    if (!role) {
      logger.warn(`SystemPromptSkill: roleId="${roleId}" 在 roleRegistry 中未找到，跳过角色 prompt 注入`)
      return ''
    }

    if (!role.prompt || role.prompt.trim().length === 0) {
      logger.warn(`SystemPromptSkill: roleId="${roleId}" 的 prompt 为空，跳过角色 prompt 注入`)
      return ''
    }

    logger.info(`SystemPromptSkill: 注入角色 prompt (roleId="${roleId}", name="${role.name}", prompt 长度=${role.prompt.length}字符)`)

    // 角色提示词作为系统提示词的前缀，用分隔符标记角色区域
    return `# 角色定义：${role.name}\n\n${role.prompt}\n\n---\n\n`
  }

  /**
   * 合并默认策略段落和 Provider 特定策略段落
   *
   * Provider 特定段落覆盖默认段落中同名的 section，
   * 未被覆盖的 section 保留默认内容。
   *
   * @param defaultSections - 默认策略段落列表
   * @param providerSections - Provider 特定策略段落列表
   * @returns 合并后的策略段落列表
   */
  private mergePromptSections(
    defaultSections: PromptSection[],
    providerSections: PromptSection[]
  ): PromptSection[] {
    if (providerSections.length === 0) {
      return defaultSections
    }

    // 构建 Provider 段落的名称 → 段落映射
    const providerMap = new Map<string, PromptSection>()
    for (const section of providerSections) {
      providerMap.set(section.name, section)
    }

    // 合并：默认段落被 Provider 同名段落覆盖
    return defaultSections.map(section => {
      const providerOverride = providerMap.get(section.name)
      if (providerOverride) {
        return providerOverride
      }
      return section
    })
  }

  /**
   * 从上下文参数中加载可覆盖的配置
   */
  private loadParams(params: Record<string, unknown>): void {
    if (typeof params.maxPromptLength === 'number') {
      this.maxPromptLength = params.maxPromptLength
    }
    if (typeof params.includeToolDescriptions === 'boolean') {
      this.includeToolDescriptions = params.includeToolDescriptions
    }
    if (typeof params.includeSkillDescriptions === 'boolean') {
      this.includeSkillDescriptions = params.includeSkillDescriptions
    }
    if (typeof params.includeEnvironmentInfo === 'boolean') {
      this.includeEnvironmentInfo = params.includeEnvironmentInfo
    }
  }

  /**
   * 构建完整的 sections 对象
   *
   * 将 MarkdownStrategySkill 解析出的策略段落映射到 PromptSections 的各个字段，
   * 同时加入动态生成的内容（工具列表、Skill 描述、记忆）。
   */
  private buildSections(
    context: SkillContext,
    promptSections: PromptSection[]
  ): PromptSections {
    // 从默认 MarkdownStrategySkill 的 parsedStrategies 构建 title → fileName 反向映射
    const parsedStrategies = this.defaultMarkdownSkill.getParsedStrategies()

    // 构建 fileName → 渲染后内容的映射
    const renderedMap = new Map<string, string>()

    // MarkdownStrategySkill 的 executePromptStrategy 中：
    //   sectionName = strategy.title || fileName.replace(/\.md$/, '')
    // 所以 name 可能是 "Intro Section" 或 "section-intro"
    // 用 title → fileName 的反向映射来关联
    const titleToFileMap = new Map<string, string>()
    for (const [fileName, strategy] of parsedStrategies) {
      const title = strategy.title || fileName.replace(/\.md$/, '')
      titleToFileMap.set(title, fileName)
    }

    for (const section of promptSections) {
      const fileName = titleToFileMap.get(section.name)
      if (fileName) {
        renderedMap.set(fileName, section.content)
      }
    }

    // 初始化 sections，所有字段默认空字符串
    const sections: PromptSections = {
      intro: '',
      system: '',
      doingTasks: '',
      actions: '',
      usingTools: '',
      toneStyle: '',
      outputEfficiency: '',
      sessionGuidance: '',
      envInfo: '',
      mcpInstructions: '',
      scratchpad: '',
      proactive: '',
      tools: '',
      skills: '',
      availableSkills: '',
      memories: '',
    }

    // 填充策略文件驱动的 section
    for (const [fileName, key] of Object.entries(SECTION_KEY_MAP)) {
      const content = renderedMap.get(fileName) ?? ''
      ;(sections as unknown as Record<string, string>)[key] = content
    }

    // 填充动态生成的内容
    sections.tools = this.buildToolsSection(context.tools)
    sections.skills = this.buildSkillsSection(context)
    sections.availableSkills = this.buildAvailableSkillsSection(context)
    sections.memories = this.buildMemoriesSection(context)

    // 根因修复：动态生成环境信息（替代策略文件中不可插值的模板变量）
    // 策略文件 section-env-info.md 包含 ${getCwd()}, ${env.platform} 等无法插值的变量，
    // 导致 LLM 看到的是未解析的占位符。改为运行时动态生成完整的环境信息。
    {
      const envInfoParts: string[] = ['# Environment']
      envInfoParts.push(`- Working directory: ${context.workingDirectory || process.cwd()}`)
      envInfoParts.push(`- Platform: ${process.platform}`)
      envInfoParts.push(`- Shell: ${process.env.SHELL || process.env.COMSPEC || 'unknown'}`)
      envInfoParts.push(`- Node.js version: ${process.version}`)

      // 模型信息（从 context.params 获取）
      const modelId = context.params.modelId as string | undefined
      if (modelId) {
        envInfoParts.push(`- Model: ${modelId}`)
      }
      const provider = context.params.provider as string | undefined
      if (provider) {
        envInfoParts.push(`- Provider: ${provider}`)
      }

      // 日期信息（无条件注入，防止 LLM 编造错误日期）
      const now = new Date()
      const year = now.getFullYear()
      const month = now.getMonth() + 1
      const day = now.getDate()
      const weekDays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六']
      const weekDay = weekDays[now.getDay()]
      const hours = String(now.getHours()).padStart(2, '0')
      const minutes = String(now.getMinutes()).padStart(2, '0')
      envInfoParts.push(`- Current date: ${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')} ${weekDay} ${hours}:${minutes}`)

      // 如果策略文件有额外内容，追加在动态生成内容之后
      // （策略文件可能包含 Provider 特定的覆盖内容）
      const strategyEnvInfo = sections.envInfo.trim()
      if (strategyEnvInfo) {
        envInfoParts.push('')
        envInfoParts.push(strategyEnvInfo)
      }

      sections.envInfo = envInfoParts.join('\n')
    }

    // 如果 includeEnvironmentInfo 为 false，清空 envInfo
    if (!this.includeEnvironmentInfo) {
      sections.envInfo = ''
    }

    return sections
  }

  /**

   * 构建工具描述部分（动态生成，保留自原版）
   *
   * 列出所有可用工具及其用法。
   */
  private buildToolsSection(tools: ToolDefinition[]): string {
    if (!this.includeToolDescriptions || tools.length === 0) {
      return ''
    }

    const lines: string[] = ['## Available Tools', '']

    for (const tool of tools) {
      lines.push(`### ${tool.name}`)
      lines.push(tool.description)
      if (tool.inputSchema && typeof tool.inputSchema === 'object') {
        const properties = (tool.inputSchema as Record<string, unknown>).properties
        if (properties && typeof properties === 'object') {
          const props = properties as Record<string, Record<string, unknown>>
          lines.push('Parameters:')
          for (const [key, schema] of Object.entries(props)) {
            const type = schema.type ?? 'any'
            const desc = schema.description ?? ''
            lines.push(`  - ${key} (${type}): ${desc}`)
          }
        }
      }
      lines.push('')
    }

    return lines.join('\n')
  }

  /**
   * 构建 Skill 描述部分（动态生成，保留自原版）
   *
   * 将已加载 Skill 的描述注入系统提示词，
   * 让 LLM 了解当前可用的策略配置。
   */
  private buildSkillsSection(context: SkillContext): string {
    if (!this.includeSkillDescriptions) {
      return ''
    }

    // 从上下文参数中获取已加载的 Skill 列表
    const loadedSkills = context.params.loadedSkills as Array<{
      id: string
      description: string
    }> | undefined

    if (!loadedSkills || loadedSkills.length === 0) {
      return ''
    }

    const lines: string[] = ['## Active Skills', '']

    for (const skill of loadedSkills) {
      lines.push(`### ${skill.id} Strategy`)
      lines.push(skill.description)
      lines.push('')
    }

    return lines.join('\n')
  }

  /**
   * 构建可用技能列表部分（动态生成）
   *
   * S1 增强：预算感知的技能列表注入
   * - 使用 context window 的 1% 字符预算
   * - 包含 name + description + whenToUse
   * - bundled 技能描述永不截断
   * - 当技能匹配用户请求时，先调用 Skill 工具再生成其他响应
   *
   * 参考 MiMo Code opencode 的 composeSkillsBlock() 实现，
   * 以表格形式展示技能名和说明，并附上调用方式。
   */
  private buildAvailableSkillsSection(context: SkillContext): string {
    // S1: 支持两种数据来源
    // 1. 从 SkillTool.getSkillListForPrompt() 获取预算感知列表（优先）
    const skillListEntries = context.params.skillListEntries as Array<{
      name: string
      description: string
      whenToUse: string
      source: string
    }> | undefined

    // 2. 向后兼容：从旧格式 availableSkills 获取
    const availableSkills = context.params.availableSkills as Array<{
      id: string
      description: string
    }> | undefined

    // 优先使用新格式
    if (skillListEntries && skillListEntries.length > 0) {
      const lines: string[] = ['## 可用技能', '']
      lines.push('以下技能可以通过 `skill` 工具按需加载：')
      lines.push('当技能匹配用户请求时，先调用 Skill 工具再生成其他响应。')
      lines.push('')
      lines.push('| 技能名 | 说明 | 触发条件 |')
      lines.push('|--------|------|----------|')

      for (const entry of skillListEntries) {
        lines.push(`| ${entry.name} | ${entry.description} | ${entry.whenToUse} |`)
      }

      lines.push('')
      lines.push('调用方式：skill(name="技能名")')

      return lines.join('\n')
    }

    // 向后兼容旧格式
    if (!availableSkills || availableSkills.length === 0) {
      return ''
    }

    const lines: string[] = ['## 可用技能', '']
    lines.push('以下技能可以通过 `skill` 工具按需加载：')
    lines.push('当技能匹配用户请求时，先调用 Skill 工具再生成其他响应。')
    lines.push('')
    lines.push('| 技能名 | 说明 |')
    lines.push('|--------|------|')

    for (const skill of availableSkills) {
      lines.push(`| ${skill.id} | ${skill.description} |`)
    }

    lines.push('')
    lines.push('调用方式：skill(name="技能名")')

    return lines.join('\n')
  }

  /**
   * 构建记忆信息部分（动态生成，保留自原版）
   *
   * 注入用户偏好和历史决策记忆。
   */
  private buildMemoriesSection(context: SkillContext): string {
    const memories = context.params.memories as Array<{
      key: string
      value: string
    }> | undefined

    if (!memories || memories.length === 0) {
      return ''
    }

    const lines: string[] = ['## Memories', '']

    for (const memory of memories) {
      lines.push(`- ${memory.key}: ${memory.value}`)
    }
    lines.push('')

    return lines.join('\n')
  }

  /**
   * 拼接完整提示词
   *
   * 按 Claude Code 的组装顺序拼接：
   * 静态区 → [BOUNDARY] → 动态区 → 动态生成
   *
   * P2-11 修复：对动态生成部分（tools/skills/availableSkills/memories）
   * 进行去重，避免多个 Skill 注入重复的 system prompt 片段。
   */
  private assemblePrompt(sections: PromptSections): string {
    const parts: string[] = []

    // ── 静态区 ──
    if (sections.intro) parts.push(sections.intro)
    if (sections.system) parts.push(sections.system)
    if (sections.doingTasks) parts.push(sections.doingTasks)
    if (sections.actions) parts.push(sections.actions)
    if (sections.usingTools) parts.push(sections.usingTools)
    if (sections.toneStyle) parts.push(sections.toneStyle)
    if (sections.outputEfficiency) parts.push(sections.outputEfficiency)

    // ── 边界标记 ──
    parts.push(BOUNDARY_MARKER)

    // ── 动态区 ──
    if (sections.sessionGuidance) parts.push(sections.sessionGuidance)
    if (sections.envInfo) parts.push(sections.envInfo)
    if (sections.mcpInstructions) parts.push(sections.mcpInstructions)
    if (sections.scratchpad) parts.push(sections.scratchpad)
    if (sections.proactive) parts.push(sections.proactive)

    // ── 动态生成（P2-11 修复：去重处理） ──
    if (sections.tools) parts.push(sections.tools)
    if (sections.skills) parts.push(this.deduplicateSection(sections.skills))
    if (sections.availableSkills) parts.push(this.deduplicateSection(sections.availableSkills))
    if (sections.memories) parts.push(this.deduplicateSection(sections.memories))

    return parts.join('\n\n')
  }

  /**
   * P2-11 修复：对 prompt section 进行去重
   *
   * 多个 Skill 可能注入重复的 system prompt 片段（如相同的技能描述、
   * 相同的记忆条目等）。此方法按行去重，保留首次出现的行。
   *
   * 去重规则：
   * 1. 按行拆分 section 内容
   * 2. 对每行去除首尾空白后作为去重 key
   * 3. 空行保留（不参与去重，但最多保留连续 2 个空行）
   * 4. 标题行（以 # 开头）不参与去重（标题可能重复但语义不同）
   *
   * @param section - 待去重的 section 文本
   * @returns 去重后的 section 文本
   */
  private deduplicateSection(section: string): string {
    const lines = section.split('\n')
    const seen = new Set<string>()
    const result: string[] = []
    let consecutiveEmptyLines = 0

    for (const line of lines) {
      const trimmed = line.trim()

      // 空行处理：保留但限制连续空行数
      if (trimmed === '') {
        consecutiveEmptyLines++
        if (consecutiveEmptyLines <= 2) {
          result.push(line)
        }
        continue
      }
      consecutiveEmptyLines = 0

      // 标题行（以 # 开头）不参与去重
      if (trimmed.startsWith('#')) {
        result.push(line)
        continue
      }

      // 表格分隔行不参与去重
      if (trimmed.match(/^\|[-\s|]+\|$/)) {
        result.push(line)
        continue
      }

      // 普通内容行：去重
      if (!seen.has(trimmed)) {
        seen.add(trimmed)
        result.push(line)
      }
    }

    return result.join('\n')
  }

  /**
   * 截断过长的提示词
   *
   * P2 修复：优先保留工具描述和技能列表（动态生成区），
   * 截断静态区中较不重要的部分（toneStyle、outputEfficiency 等）。
   * 工具描述和技能列表是 LLM 知道如何使用工具的关键信息，不应被截断。
   */
  private truncatePrompt(prompt: string, maxLength: number): string {
    if (prompt.length <= maxLength) return prompt

    // 策略：按优先级从低到高移除静态区 section
    // 低优先级：toneStyle, outputEfficiency, actions, doingTasks
    // 中优先级：system, usingTools, sessionGuidance, envInfo
    // 高优先级：intro, mcpInstructions, scratchpad, proactive
    // 不可截断：tools, skills, availableSkills, memories（动态生成区）
    const lowPrioritySections = ['toneStyle', 'outputEfficiency', 'actions', 'doingTasks']
    const mediumPrioritySections = ['system', 'usingTools', 'sessionGuidance', 'envInfo']

    // 尝试按优先级从低到高移除 section
    // 这里使用简单的字符串匹配来定位和移除 section
    let truncated = prompt
    for (const sectionKey of [...lowPrioritySections, ...mediumPrioritySections]) {
      if (truncated.length <= maxLength) break
      // 查找 section 内容在 prompt 中的位置
      const sectionContent = this._lastSections?.[sectionKey as keyof PromptSections] as string | undefined
      if (sectionContent && sectionContent.length > 0) {
        const sectionIndex = truncated.indexOf(sectionContent)
        if (sectionIndex !== -1) {
          truncated = truncated.slice(0, sectionIndex) + truncated.slice(sectionIndex + sectionContent.length)
        }
      }
    }

    // 如果仍然超长，保留前 maxLength 个字符，添加截断标记
    if (truncated.length > maxLength) {
      truncated = truncated.slice(0, maxLength - 50)
      truncated += '\n\n[...prompt truncated to fit within length limit...]'
    }

    return truncated
  }
}
