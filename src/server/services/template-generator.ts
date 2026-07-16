/**
 * TemplateGenerator — 基于 LLM 的智能模板生成核心服务
 *
 * 采用「上下文全量注入 + 后置校验」方案：将所有 SkillManifest、拦截点定义、
 * 现有模板、用户 Skill、模型配置等序列化为 LLM prompt，让 LLM 做推理和编排，
 * 生成后通过 validateTemplate 做后置校验。
 *
 * 核心能力：
 * 1. 多轮澄清对话：LLM 可主动提问以明确用户需求
 * 2. 全量上下文注入：将注册表中的所有 Skill 信息注入 prompt
 * 3. 后置校验：Skill 存在性、phase 匹配、关键 Skill 保留检查
 * 4. 会话管理：内存 Map + 30 分钟超时自动清理
 *
 * @module server/services/template-generator
 */

import { readFile } from 'node:fs/promises'
import * as path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { LLMClient, LLMCallConfig } from '../../engine/llm/types.js'
import type { SkillRegistryImpl, SkillEntry } from '../../skills/skill-registry.js'
import type { AgentLoopPhase } from '../../skills/skill-manifest.js'
import type { Message } from '../../types/message.js'
import { createLogger } from '../../utils/logger.js'
import { DEFAULT_MODEL, LLM_DEFAULTS } from '../../config/index.js'


const logger = createLogger('TemplateGenerator')

// ─── 拦截点定义（与前端 INTERCEPTION_POINTS 保持一致） ────────────

/** 拦截点 ID 类型 */
export type InterceptionPointId =
  | 'preprocess'
  | 'llm'
  | 'security'
  | 'execute'
  | 'postprocess'
  | 'decide'
  | 'output'
  | 'error-recovery'

/** 拦截点元数据 */
interface InterceptionPointDef {
  id: InterceptionPointId
  label: string
  description: string
}

/** 8 个拦截点固定定义 */
const INTERCEPTION_POINT_DEFS: InterceptionPointDef[] = [
  { id: 'preprocess', label: '预处理', description: '组装 prompt、注入上下文、压缩' },
  { id: 'llm', label: 'LLM 调用', description: '发送请求、接收响应' },
  { id: 'security', label: '权限与安全', description: '权限检查、安全防护' },
  { id: 'execute', label: '执行', description: '工具调用、钩子治理' },
  { id: 'postprocess', label: '后处理', description: '格式化、消息处理' },
  { id: 'decide', label: '判定', description: '决定是否继续循环' },
  { id: 'output', label: '输出', description: '多 Agent 协作、验证' },
  { id: 'error-recovery', label: '错误恢复', description: '错误检测、重试、降级' },
]

// ─── 现有模板数据（从 TemplateSection.tsx 提取） ────────────────

/** 现有模板紧凑表示（用于 prompt few-shot） */
interface ExistingTemplateCompact {
  id: string
  name: string
  description: string
  interceptionPoints: Array<{ id: InterceptionPointId; mountedSkills: string[] }>
}

/** 5 个现有模板数据（含策略 Skill 和脚本 Skill） */
const EXISTING_TEMPLATES: ExistingTemplateCompact[] = [
  {
    id: 'claude-code',
    name: 'Claude Code',
    description: '复现 Claude Code 的核心 Agent Loop 流程',
    interceptionPoints: [
      { id: 'preprocess', mountedSkills: ['cache-guard', 'context-pipeline', 'claude-code-behavior', 'prompt-assembly-architecture', 'prompt-cache-economics', 'context-hygiene-system', 'compression', 'system-prompt', 'prompt-optimize'] },
      { id: 'llm', mountedSkills: [] },
      { id: 'security', mountedSkills: ['permission-guard', 'loop-guard', 'blast-radius-permission', 'permission'] },
      { id: 'execute', mountedSkills: ['hook-governance-layer', 'tool-runtime-pipeline', 'tool-execution', 'skill-workflow-packaging'] },
      { id: 'postprocess', mountedSkills: ['message-postprocess'] },
      { id: 'decide', mountedSkills: ['behavior-institutionalization'] },
      { id: 'output', mountedSkills: ['multi-agent-orchestration', 'agent-lifecycle-management', 'mcp-integration-plane', 'verification-agent'] },
      { id: 'error-recovery', mountedSkills: ['error-recovery'] },
    ],
  },
  {
    id: 'mimo-code',
    name: 'Mimo Code',
    description: '复现 Mimo Code 的核心流程，含 checkpoint-writer 和记忆机制',
    interceptionPoints: [
      { id: 'preprocess', mountedSkills: ['cache-guard', 'context-pipeline', 'mimo-code-behavior', 'prompt-assembly-architecture', 'context-hygiene-system', 'compression', 'system-prompt'] },
      { id: 'llm', mountedSkills: [] },
      { id: 'security', mountedSkills: ['permission-guard', 'loop-guard', 'permission'] },
      { id: 'execute', mountedSkills: ['tool-runtime-pipeline', 'tool-execution'] },
      { id: 'postprocess', mountedSkills: ['message-postprocess'] },
      { id: 'decide', mountedSkills: ['behavior-institutionalization'] },
      { id: 'output', mountedSkills: ['multi-agent-orchestration', 'verification-agent'] },
      { id: 'error-recovery', mountedSkills: ['error-recovery'] },
    ],
  },
  {
    id: 'mimo-code-compose',
    name: 'Mimo Code Compose',
    description: 'MiMo Code 完整编排模式：Skill 优先调用、子代理驱动开发、TDD 强制执行、两阶段审查、验证门控',
    interceptionPoints: [
      { id: 'preprocess', mountedSkills: ['cache-guard', 'context-pipeline', 'mimo-code-behavior', 'prompt-assembly-architecture', 'context-hygiene-system', 'compression', 'system-prompt', 'compose-brainstorm', 'compose-plan', 'compose-ask'] },
      { id: 'llm', mountedSkills: [] },
      { id: 'security', mountedSkills: ['permission-guard', 'loop-guard', 'permission'] },
      { id: 'execute', mountedSkills: ['tool-runtime-pipeline', 'tool-execution', 'compose-execute', 'compose-debug', 'compose-tdd', 'compose-worktree'] },
      { id: 'postprocess', mountedSkills: ['message-postprocess', 'compose-report'] },
      { id: 'decide', mountedSkills: ['behavior-institutionalization'] },
      { id: 'output', mountedSkills: ['multi-agent-orchestration', 'verification-agent', 'compose-subagent', 'compose-review', 'compose-verify', 'compose-merge', 'compose-feedback', 'compose-parallel', 'compose-new-skill'] },
      { id: 'error-recovery', mountedSkills: ['error-recovery'] },
    ],
  },
  {
    id: 'open-code',
    name: 'Open Code',
    description: '复现 Open Code 的核心流程：按模型自动切换系统提示词、Agent 角色定义、Skill 按需加载、MCP 指令注入、权限分层',
    interceptionPoints: [
      { id: 'preprocess', mountedSkills: ['cache-guard', 'context-pipeline', 'open-code-behavior', 'prompt-assembly-architecture', 'system-prompt', 'compression', 'context-hygiene-system'] },
      { id: 'llm', mountedSkills: [] },
      { id: 'security', mountedSkills: ['permission-guard', 'loop-guard', 'permission'] },
      { id: 'execute', mountedSkills: ['tool-execution', 'tool-runtime-pipeline', 'hook-governance-layer'] },
      { id: 'postprocess', mountedSkills: ['message-postprocess'] },
      { id: 'decide', mountedSkills: ['behavior-institutionalization'] },
      { id: 'output', mountedSkills: ['mcp-integration-plane', 'verification-agent', 'multi-agent-orchestration'] },
      { id: 'error-recovery', mountedSkills: ['error-recovery'] },
    ],
  },
  {
    id: 'hermes-agent',
    name: 'Hermes Agent',
    description: '复现 Hermes Agent 的核心流程：缓存经济学驱动、窄腰核心+插件扩展、自改进闭环、跨会话记忆、多 Agent 角色化协作',
    interceptionPoints: [
      { id: 'preprocess', mountedSkills: ['cache-guard', 'context-pipeline', 'hermes-agent', 'prompt-cache-economics', 'prompt-assembly-architecture', 'context-hygiene-system', 'compression', 'system-prompt', 'prompt-optimize'] },
      { id: 'llm', mountedSkills: [] },
      { id: 'security', mountedSkills: ['permission-guard', 'loop-guard', 'permission', 'blast-radius-permission'] },
      { id: 'execute', mountedSkills: ['tool-execution', 'tool-runtime-pipeline', 'mcp-integration-plane'] },
      { id: 'postprocess', mountedSkills: ['message-postprocess'] },
      { id: 'decide', mountedSkills: ['behavior-institutionalization'] },
      { id: 'output', mountedSkills: ['verification-agent', 'multi-agent-orchestration', 'agent-lifecycle-management', 'skill-workflow-packaging'] },
      { id: 'error-recovery', mountedSkills: ['error-recovery'] },
    ],
  },
]

// ─── 会话与请求/响应类型 ──────────────────────────────────────

/** 会话状态阶段 */
export type TemplateGenStage =
  | 'clarifying'
  | 'designing'
  | 'confirming'
  | 'generating'
  | 'done'
  | 'error'

/** 会话状态 */
export interface TemplateGenSession {
  /** 会话唯一标识 */
  sessionId: string
  /** 当前阶段 */
  stage: TemplateGenStage
  /** 对话历史 */
  history: Array<{ role: 'user' | 'assistant'; content: string }>
  /** 创建时间戳 */
  createdAt: number
  /** 最后活跃时间戳 */
  lastActiveAt: number
}

/** 生成请求 */
export interface TemplateGenerateRequest {
  /** 用户消息 */
  message: string
  /** 会话 ID（续接已有会话时传入） */
  sessionId?: string
}

/** 生成响应 */
export interface TemplateGenerateResponse {
  /** 会话 ID */
  sessionId: string
  /** 响应类型：question=需要澄清、template=已生成模板、error=错误 */
  type: 'question' | 'template' | 'error'
  /** 澄清问题（type=question 时） */
  question?: string
  /** 生成的模板（type=template 时） */
  template?: WorkflowTemplateOutput
  /** 校验结果（type=template 时） */
  validation?: TemplateValidationResult
}

/** 生成的模板输出格式 */
export interface WorkflowTemplateOutput {
  /** 模板唯一标识（由后端生成，用于前端 WorkflowTemplate.id） */
  id: string
  /** 模板名称 */
  name: string
  /** 模板描述 */
  description: string
  /** 拦截点配置 */
  interceptionPoints: Array<{
    id: InterceptionPointId
    mountedSkills: string[]
  }>
}

/** 模板校验结果 */
export interface TemplateValidationResult {
  /** 是否通过校验 */
  valid: boolean
  /** 错误列表（阻断性） */
  errors: string[]
  /** 警告列表（非阻断） */
  warnings: string[]
}

/** LLM 返回的解析结果 */
interface ParsedLLMResponse {
  type: 'question' | 'template'
  question?: string
  template?: WorkflowTemplateOutput
}

// ─── 常量 ────────────────────────────────────────────────────

/** 会话超时时间（30 分钟） */
const SESSION_TIMEOUT_MS = 30 * 60 * 1000

/** 最大会话数量（LRU 淘汰上限） */
const MAX_SESSIONS = 100

/** 最大澄清轮数 */
const MAX_CLARIFYING_ROUNDS = 5

/** 用户 Skill SKILL.md 摘要截断长度 */
const SKILL_MD_TRUNCATE_LENGTH = 800

/** 会话清理间隔（5 分钟） */
const SESSION_CLEANUP_INTERVAL_MS = 5 * 60 * 1000

// ─── Phase → 拦截点映射 ──────────────────────────────────────

/**
 * AgentLoopPhase 到拦截点 ID 的语义映射
 *
 * 用于校验 Skill 的 phase 是否与挂载的拦截点语义匹配。
 */
const PHASE_TO_INTERCEPTION_POINT: Record<AgentLoopPhase, InterceptionPointId> = {
  preprocess: 'preprocess',
  security: 'security',
  'tool-execution': 'execute',
  postprocess: 'postprocess',
  collaboration: 'output',
}

// ─── TemplateGenerator 实现 ────────────────────────────────────

/**
 * TemplateGenerator — 基于 LLM 的智能模板生成核心服务
 *
 * 通过全量注入上下文到 LLM prompt，让 LLM 推理和编排工作流模板，
 * 生成后通过后置校验确保模板的合理性。
 *
 * @example
 * ```typescript
 * const generator = new TemplateGenerator(llmClient, registry, workingDir)
 *
 * // 第一轮：用户描述需求
 * const res1 = await generator.generate({
 *   message: '我需要一个代码审查的工作流'
 * })
 * // res1.type === 'question' → LLM 提出澄清问题
 *
 * // 第二轮：用户回答
 * const res2 = await generator.generate({
 *   message: '主要用 TypeScript，需要自动格式化和 lint',
 *   sessionId: res1.sessionId
 * })
 * // res2.type === 'template' → LLM 生成模板
 * ```
 */
export class TemplateGenerator {
  /** LLM 客户端 */
  private llmClient: LLMClient
  /** Skill 注册表 */
  private registry: SkillRegistryImpl
  /** 工作目录 */
  private workingDirectory: string
  /** LLM 模型名称（用于 API 调用） */
  private modelName: string
  /** 会话存储 */
  private sessions: Map<string, TemplateGenSession> = new Map()
  /** 清理定时器 */
  private cleanupTimer: ReturnType<typeof setInterval> | null = null

  /**
   * 创建 TemplateGenerator 实例
   *
   * @param llmClient - LLM 客户端实例
   * @param registry - Skill 注册表实例
   * @param workingDirectory - 工作目录路径（用于读取用户 Skill 内容）
   * @param modelName - LLM 模型名称（默认 'gpt-4o'）
   */
  constructor(llmClient: LLMClient, registry: SkillRegistryImpl, workingDirectory: string, modelName?: string) {
    this.llmClient = llmClient
    this.registry = registry
    this.workingDirectory = workingDirectory
    this.modelName = modelName ?? DEFAULT_MODEL

    // 启动会话清理定时器
    this.startCleanupTimer()
  }

  /**
   * 生成模板响应
   *
   * 核心流程：
   * 1. 获取或创建会话
   * 2. 构造 LLM prompt（全量注入上下文）
   * 3. 调用 LLM
   * 4. 解析响应（区分"需要澄清"和"已生成模板"）
   * 5. 如果是模板，做后置校验
   *
   * @param request - 生成请求
   * @returns 生成响应
   */
  async generate(request: TemplateGenerateRequest): Promise<TemplateGenerateResponse> {
    try {
      // 1. 获取或创建会话
      const session = this.getOrCreateSession(request.sessionId)
      session.lastActiveAt = Date.now()

      // 追加用户消息到历史
      session.history.push({ role: 'user', content: request.message })

      // 检查澄清轮数是否超限
      const userMessageCount = session.history.filter(m => m.role === 'user').length
      if (userMessageCount > MAX_CLARIFYING_ROUNDS + 1) {
        session.stage = 'error'
        return {
          sessionId: session.sessionId,
          type: 'error',
          question: '澄清对话已超过最大轮数，请重新描述您的需求。',
        }
      }

      // 2. 预加载用户 Skill 内容（首次调用时）
      if (!this.userSkillPreloaded) {
        await this.preloadUserSkillContents()
        this.userSkillPreloaded = true
      }

      // 3. 构造系统 prompt
      const systemPrompt = this.buildSystemPrompt()

      // 3. 构造用户消息（包含对话历史）
      const messages = this.buildLLMMessages(session)

      // 4. 调用 LLM
      session.stage = 'generating'
      const llmConfig: LLMCallConfig = {
        provider: 'openai',
        model: this.modelName,
        maxTokens: LLM_DEFAULTS.GENERATOR.maxTokens,
        temperature: LLM_DEFAULTS.GENERATOR.temperature || 0.4,
        requestTimeout: LLM_DEFAULTS.GENERATOR.timeout,
        systemPrompt,
        messages,
      }

      const result = await this.llmClient.call(llmConfig)

      // 5. 提取 LLM 回复文本
      let content = ''
      for (const block of result.message.content) {
        if (block.type === 'text') {
          content += block.text
        }
      }

      if (!content.trim()) {
        session.stage = 'error'
        return {
          sessionId: session.sessionId,
          type: 'error',
          question: 'LLM 返回了空内容，请重试。',
        }
      }

      // 6. 解析 LLM 响应
      const parsed = this.parseTemplateResponse(content)

      // 7. 追加助手消息到历史
      session.history.push({ role: 'assistant', content })

      if (parsed.type === 'question') {
        // LLM 需要进一步澄清
        session.stage = 'clarifying'
        return {
          sessionId: session.sessionId,
          type: 'question',
          question: parsed.question || '我需要更多信息来帮你生成模板，请更详细地描述你的需求。',
        }
      }

      if (parsed.type === 'template' && parsed.template) {
        // LLM 生成了模板，做后置校验
        session.stage = 'done'
        const validation = this.validateTemplate(parsed.template)

        return {
          sessionId: session.sessionId,
          type: 'template',
          template: parsed.template,
          validation,
        }
      }

      // 解析失败，返回原始内容作为问题
      session.stage = 'error'
      return {
        sessionId: session.sessionId,
        type: 'error',
        question: `无法解析 LLM 的响应，请重试。原始响应：${content.slice(0, 200)}`,
      }
    } catch (error) {
      logger.error('模板生成失败:', error instanceof Error ? error.message : String(error))
      return {
        sessionId: request.sessionId ?? `error-${Date.now()}`,
        type: 'error',
        question: `模板生成过程中发生错误：${error instanceof Error ? error.message : String(error)}`,
      }
    }
  }

  /**
   * 构造系统 prompt
   *
   * 全量注入所有上下文信息：
   * - 拦截点定义
   * - 内置 Skill 列表（紧凑表格）
   * - 用户自定义 Skill（详细卡片，含 SKILL.md 摘要）
   * - MCP Skill 列表
   * - 现有模板示例
   * - 编排规则
   * - 响应格式说明
   *
   * @returns 完整的系统 prompt 字符串
   */
  buildSystemPrompt(): string {
    const parts: string[] = []

    // ─── 角色定义 ──────────────────────────────────────
    parts.push(
      '你是一个 Agent Loop 工作流编排专家。根据用户的业务需求，为其生成最优的工作流模板配置。',
    )

    // ─── 拦截点定义 ────────────────────────────────────
    parts.push('')
    parts.push('## 可用的拦截点（固定 7 个）')
    parts.push('| ID | 名称 | 描述 |')
    parts.push('|----|------|------|')
    for (const ip of INTERCEPTION_POINT_DEFS) {
      parts.push(`| ${ip.id} | ${ip.label} | ${ip.description} |`)
    }

    // ─── 分类获取 Skill 列表 ────────────────────────────
    const availableEntries = this.registry.listAvailable()
    const builtinPromptEntries = availableEntries.filter(e => e.source === 'builtin' && e.manifest.type !== 'script')
    const builtinScriptEntries = availableEntries.filter(e => e.source === 'builtin' && e.manifest.type === 'script')
    const userEntries = availableEntries.filter(e => e.source === 'user')
    const mcpEntries = availableEntries.filter(e => e.source === 'mcp')

    // ─── 内置策略 Skill 列表（紧凑表格） ──────────────────
    if (builtinPromptEntries.length > 0) {
      parts.push('')
      parts.push('## 内置策略 Skill 列表')
      parts.push('| ID | 名称 | 描述 | 阶段 | 类型 |')
      parts.push('|----|------|------|------|------|')
      for (const entry of builtinPromptEntries) {
        const m = entry.manifest
        parts.push(
          `| ${m.id} | ${m.label} | ${m.description} | ${m.phase ?? '-'} | ${m.type} |`,
        )
      }
    }

    // ─── 内置脚本 Skill 列表（详细表格） ──────────────────
    if (builtinScriptEntries.length > 0) {
      parts.push('')
      parts.push('## 内置脚本 Skill 列表')
      parts.push('⚠️ 脚本 Skill 是可执行的 Python 程序，在管道中作为策略执行器运行，与提示词策略 Skill 互补。')
      parts.push('| ID | 名称 | 描述 | 阶段 | 运行时 | 超时 | 入口脚本 |')
      parts.push('|----|------|------|------|--------|------|----------|')
      for (const entry of builtinScriptEntries) {
        const m = entry.manifest
        parts.push(
          `| ${m.id} | ${m.label} | ${m.description} | ${m.phase ?? '-'} | ${m.runtime ?? 'python3'} | ${m.timeout ?? 30000}ms | ${m.script ?? '-'} |`,
        )
      }
    }

    // ─── 用户自定义 Skill（详细卡片，含 SKILL.md 摘要） ──
    if (userEntries.length > 0) {
      parts.push('')
      parts.push('## 用户自定义 Skill')
      parts.push('⚠️ 这些是用户自己创建的 Skill，优先考虑将它们纳入模板。')

      for (const entry of userEntries) {
        const m = entry.manifest
        parts.push('')
        parts.push(`### ${m.label}（ID: ${m.id}）`)
        parts.push(`- 描述：${m.description}`)
        parts.push(`- 阶段：${m.phase ?? '未指定'}`)
        parts.push(`- 类型：${m.type}`)
        parts.push(`- 分类：${m.category}`)

        // 尝试读取 SKILL.md 摘要
        const skillMdSummary = this.readUserSkillMdSync(m.id)
        if (skillMdSummary) {
          parts.push(`- 详细定义：${skillMdSummary}`)
        }
      }
    }

    // ─── MCP Skill 列表 ────────────────────────────────
    if (mcpEntries.length > 0) {
      parts.push('')
      parts.push('## MCP Skill 列表')
      parts.push('| ID | 名称 | 描述 | MCP 服务器 |')
      parts.push('|----|------|------|-----------|')
      for (const entry of mcpEntries) {
        const m = entry.manifest
        parts.push(
          `| ${m.id} | ${m.label} | ${m.description} | ${entry.mcpServerName ?? '-'} |`,
        )
      }
    }

    // ─── 现有模板示例 ──────────────────────────────────
    parts.push('')
    parts.push('## 现有模板示例（供参考编排模式）')
    for (const tmpl of EXISTING_TEMPLATES) {
      parts.push('')
      parts.push(`### ${tmpl.name}`)
      parts.push(`描述：${tmpl.description}`)
      for (const ip of tmpl.interceptionPoints) {
        const skillList = ip.mountedSkills.length > 0
          ? ip.mountedSkills.join(', ')
          : '（无）'
        parts.push(`- ${ip.id}: [${skillList}]`)
      }
    }

    // ─── 编排规则 ──────────────────────────────────────
    parts.push('')
    parts.push('## 编排规则')
    parts.push('1. 每个拦截点可挂载 0-N 个 Skill（包括策略 Skill 和脚本 Skill）')
    parts.push('2. Skill 的 phase 应与拦截点语义匹配（preprocess→preprocess, security/tool-execution→execute, postprocess→postprocess, collaboration→output）')
    parts.push('3. permission 和 tool-execution 通常应同时出现')
    parts.push('4. error-recovery Skill 应挂载在 error-recovery 拦截点')
    parts.push('5. 参考 but 不必照搬现有模板的编排模式')
    parts.push('6. 如需澄清用户需求，提出具体问题')
    parts.push(`7. 最多进行 ${MAX_CLARIFYING_ROUNDS} 轮澄清对话`)
    parts.push('8. 脚本 Skill（type=script）与策略 Skill（type=prompt）可同时挂载在同一拦截点，它们互补协作')
    parts.push('9. 脚本 Skill 适合做确定性判断和守卫（如权限评估、循环检测、缓存守卫），策略 Skill 适合做提示词组装和 LLM 交互')
    parts.push('10. preprocess 拦截点可同时挂载 cache-guard（脚本）和 compression/context-pipeline（策略）')

    // ─── 响应格式 ──────────────────────────────────────
    parts.push('')
    parts.push('## 响应格式')
    parts.push('请以 JSON 格式响应：')
    parts.push('- 需要澄清时：{"type": "question", "question": "你的问题"}')
    parts.push('- 生成模板时：{"type": "template", "name": "模板名", "description": "描述", "interceptionPoints": [{"id": "preprocess", "mountedSkills": ["skill-id"]}, ...]}')
    parts.push('')
    parts.push('注意：')
    parts.push('- 仅返回 JSON，不要包含 markdown 代码块标记或其他文本')
    parts.push('- interceptionPoints 必须包含全部 7 个拦截点')
    parts.push('- mountedSkills 中的 Skill ID 必须来自上述可用 Skill 列表')

    return parts.join('\n')
  }

  /**
   * 校验生成的模板
   *
   * 后置校验规则：
   * 1. Skill 存在性检查 — 模板中引用的 Skill ID 必须在注册表中存在
   * 2. phase 匹配检查 — Skill 的 phase 应与挂载的拦截点语义匹配
   * 3. 关键 Skill 保留检查 — 有 tool-execution 时建议保留 permission
   *
   * @param template - 生成的模板
   * @returns 校验结果
   */
  validateTemplate(template: WorkflowTemplateOutput): TemplateValidationResult {
    const errors: string[] = []
    const warnings: string[] = []

    // 获取所有可用 Skill
    const availableEntries = this.registry.listAvailable()
    const availableIds = new Set(availableEntries.map(e => e.manifest.id))

    // 构建 ID → SkillEntry 映射
    const entryMap = new Map<string, SkillEntry>()
    for (const entry of availableEntries) {
      entryMap.set(entry.manifest.id, entry)
    }

    // 收集所有模板中引用的 Skill ID
    const allReferencedSkillIds = new Set<string>()
    const skillToInterceptionPoint = new Map<string, InterceptionPointId>()

    for (const ip of template.interceptionPoints) {
      for (const skillId of ip.mountedSkills) {
        allReferencedSkillIds.add(skillId)
        skillToInterceptionPoint.set(skillId, ip.id)
      }
    }

    // 1. Skill 存在性检查
    for (const skillId of allReferencedSkillIds) {
      if (!availableIds.has(skillId)) {
        errors.push(`Skill "${skillId}" 不存在于注册表中`)
      }
    }

    // 2. phase 匹配检查
    for (const [skillId, interceptionPointId] of skillToInterceptionPoint) {
      const entry = entryMap.get(skillId)
      if (!entry) continue // 不存在的 Skill 已在上方报错

      const manifest = entry.manifest
      if (manifest.phase) {
        const expectedInterceptionPoint = PHASE_TO_INTERCEPTION_POINT[manifest.phase]
        if (expectedInterceptionPoint !== interceptionPointId) {
          warnings.push(
            `Skill "${skillId}" 的阶段为 ${manifest.phase}，建议挂载在 ${expectedInterceptionPoint} 拦截点，当前挂载在 ${interceptionPointId}`,
          )
        }
      }
    }

    // 3. 关键 Skill 保留检查
    const hasToolExecution = allReferencedSkillIds.has('tool-execution')
    const hasPermission = allReferencedSkillIds.has('permission')
    if (hasToolExecution && !hasPermission) {
      warnings.push('模板包含 tool-execution 但未包含 permission，建议同时挂载 permission 以确保安全')
    }

    // 4. 拦截点完整性检查
    const templatePointIds = new Set(template.interceptionPoints.map(ip => ip.id))
    for (const def of INTERCEPTION_POINT_DEFS) {
      if (!templatePointIds.has(def.id)) {
        errors.push(`模板缺少拦截点 "${def.id}"（${def.label}）`)
      }
    }

    return {
      valid: errors.length === 0,
      errors,
      warnings,
    }
  }

  /**
   * 解析 LLM 返回的模板响应
   *
   * 支持两种格式：
   * 1. 纯 JSON 格式
   * 2. Markdown 代码块包裹的 JSON（```json ... ```）
   *
   * @param content - LLM 返回的原始文本
   * @returns 解析结果
   */
  parseTemplateResponse(content: string): ParsedLLMResponse {
    // 尝试提取 JSON 内容
    let jsonStr = content.trim()

    // 处理 markdown 代码块包裹
    const codeBlockMatch = jsonStr.match(/```(?:json)?\s*\n?([\s\S]*?)\n?\s*```/)
    if (codeBlockMatch) {
      jsonStr = codeBlockMatch[1]!.trim()
    }

    // 尝试解析 JSON
    try {
      const parsed = JSON.parse(jsonStr)

      if (parsed.type === 'question' && typeof parsed.question === 'string') {
        return {
          type: 'question',
          question: parsed.question,
        }
      }

      if (parsed.type === 'template' && parsed.interceptionPoints) {
        const template: WorkflowTemplateOutput = {
          id: typeof parsed.id === 'string' ? parsed.id : `template-${randomUUID().slice(0, 8)}`,
          name: typeof parsed.name === 'string' ? parsed.name : '未命名模板',
          description: typeof parsed.description === 'string' ? parsed.description : '',
          interceptionPoints: this.normalizeInterceptionPoints(parsed.interceptionPoints),
        }
        return {
          type: 'template',
          template,
        }
      }

      // JSON 格式不匹配预期
      logger.warn('LLM 返回的 JSON 格式不匹配预期:', jsonStr.slice(0, 200))
      return { type: 'question', question: '我需要更多信息来帮你生成模板，请更详细地描述你的需求。' }
    } catch {
      // JSON 解析失败，尝试从文本中提取有用信息
      logger.warn('LLM 返回的内容无法解析为 JSON:', content.slice(0, 200))

      // 尝试寻找 JSON 片段
      const jsonFragmentMatch = content.match(/\{[\s\S]*"type"[\s\S]*\}/)
      if (jsonFragmentMatch) {
        try {
          const fragment = JSON.parse(jsonFragmentMatch[0])
          if (fragment.type === 'question' && typeof fragment.question === 'string') {
            return { type: 'question', question: fragment.question }
          }
          if (fragment.type === 'template' && fragment.interceptionPoints) {
            const template: WorkflowTemplateOutput = {
              id: typeof fragment.id === 'string' ? fragment.id : `template-${randomUUID().slice(0, 8)}`,
              name: typeof fragment.name === 'string' ? fragment.name : '未命名模板',
              description: typeof fragment.description === 'string' ? fragment.description : '',
              interceptionPoints: this.normalizeInterceptionPoints(fragment.interceptionPoints),
            }
            return { type: 'template', template }
          }
        } catch {
          // 片段解析也失败，放弃
        }
      }

      return { type: 'question', question: '我需要更多信息来帮你生成模板，请更详细地描述你的需求。' }
    }
  }

  /**
   * 获取或创建会话
   *
   * @param sessionId - 已有会话 ID（可选）
   * @returns 会话实例
   */
  private getOrCreateSession(sessionId?: string): TemplateGenSession {
    if (sessionId) {
      const existing = this.sessions.get(sessionId)
      if (existing) {
        return existing
      }
    }

    // LRU 淘汰：超过最大会话数时移除最久未活跃的会话
    if (this.sessions.size >= MAX_SESSIONS) {
      let oldestKey: string | null = null
      let oldestTime = Infinity

      for (const [key, session] of this.sessions) {
        if (session.lastActiveAt < oldestTime) {
          oldestTime = session.lastActiveAt
          oldestKey = key
        }
      }

      if (oldestKey !== null) {
        this.sessions.delete(oldestKey)
        logger.info(`LRU 淘汰会话: ${oldestKey}`)
      }
    }

    // 创建新会话
    const newSession: TemplateGenSession = {
      sessionId: sessionId ?? randomUUID(),
      stage: 'clarifying',
      history: [],
      createdAt: Date.now(),
      lastActiveAt: Date.now(),
    }
    this.sessions.set(newSession.sessionId, newSession)
    return newSession
  }

  /**
   * 构造 LLM 调用的消息列表
   *
   * 将会话历史转换为 LLMClient 所需的 Message 格式。
   *
   * @param session - 会话实例
   * @returns Message 数组
   */
  private buildLLMMessages(session: TemplateGenSession): Message[] {
    return session.history.map(item => ({
      role: item.role as 'user' | 'assistant',
      content: [{ type: 'text' as const, text: item.content }],
      timestamp: Date.now(),
    }))
  }

  /**
   * 规范化拦截点数据
   *
   * 确保拦截点 ID 合法，mountedSkills 为字符串数组。
   *
   * @param rawPoints - 原始拦截点数据
   * @returns 规范化后的拦截点数组
   */
  private normalizeInterceptionPoints(
    rawPoints: Array<Record<string, unknown>>,
  ): Array<{ id: InterceptionPointId; mountedSkills: string[] }> {
    const validIds = new Set<InterceptionPointId>(
      INTERCEPTION_POINT_DEFS.map(d => d.id),
    )

    const result: Array<{ id: InterceptionPointId; mountedSkills: string[] }> = []

    for (const point of rawPoints) {
      const id = String(point.id ?? '')
      if (!validIds.has(id as InterceptionPointId)) {
        logger.warn(`跳过无效的拦截点 ID: ${id}`)
        continue
      }

      let mountedSkills: string[] = []
      if (Array.isArray(point.mountedSkills)) {
        mountedSkills = point.mountedSkills.map(String)
      }

      result.push({
        id: id as InterceptionPointId,
        mountedSkills,
      })
    }

    return result
  }

  /**
   * 读取用户 Skill 的 SKILL.md 摘要
   *
   * 从 user-skills/{skillId}/SKILL.md 读取内容，
   * 截断到 SKILL_MD_TRUNCATE_LENGTH 字符。
   *
   * @param skillId - Skill ID
   * @returns SKILL.md 摘要文本，读取失败返回 null
   */
  private readUserSkillMdSync(skillId: string): string | null {
    try {
      // 使用同步方式读取（在 buildSystemPrompt 中调用）
      // 由于 buildSystemPrompt 是同步方法，这里用缓存机制避免重复 I/O
      const cached = this.userSkillMdCache.get(skillId)
      if (cached !== undefined) {
        return cached
      }

      // 异步读取无法在同步方法中使用，返回 null
      // 实际使用时，应在构造函数或 init 方法中预加载
      return null
    } catch {
      return null
    }
  }

  /** 用户 Skill SKILL.md 内容缓存 */
  private userSkillMdCache: Map<string, string | null> = new Map()

  /** 是否已预加载用户 Skill 内容 */
  private userSkillPreloaded = false

  /**
   * 预加载用户 Skill 的 SKILL.md 内容
   *
   * 应在调用 generate 之前调用此方法，将用户 Skill 的
   * SKILL.md 内容缓存到内存中，供 buildSystemPrompt 使用。
   */
  async preloadUserSkillContents(): Promise<void> {
    const userEntries = this.registry.listAvailable().filter(e => e.source === 'user')

    for (const entry of userEntries) {
      const skillId = entry.manifest.id
      const skillMdPath = path.join(this.workingDirectory, 'user-skills', skillId, 'SKILL.md')

      try {
        const content = await readFile(skillMdPath, 'utf-8')
        // 截断到指定长度
        const truncated = content.length > SKILL_MD_TRUNCATE_LENGTH
          ? content.slice(0, SKILL_MD_TRUNCATE_LENGTH) + '...'
          : content
        this.userSkillMdCache.set(skillId, truncated)
      } catch {
        // 读取失败时缓存 null，避免重复尝试
        this.userSkillMdCache.set(skillId, null)
        logger.debug(`用户 Skill "${skillId}" 的 SKILL.md 读取失败，跳过`)
      }
    }
  }

  /**
   * 获取会话信息
   *
   * @param sessionId - 会话 ID
   * @returns 会话实例，不存在返回 undefined
   */
  getSession(sessionId: string): TemplateGenSession | undefined {
    return this.sessions.get(sessionId)
  }

  /**
   * 销毁指定会话
   *
   * @param sessionId - 会话 ID
   * @returns 是否成功销毁
   */
  destroySession(sessionId: string): boolean {
    return this.sessions.delete(sessionId)
  }

  /**
   * 清理过期会话
   *
   * 移除超过 SESSION_TIMEOUT_MS 未活跃的会话。
   */
  cleanupExpiredSessions(): void {
    const now = Date.now()
    let cleanedCount = 0

    for (const [sessionId, session] of this.sessions) {
      if (now - session.lastActiveAt > SESSION_TIMEOUT_MS) {
        this.sessions.delete(sessionId)
        cleanedCount++
      }
    }

    if (cleanedCount > 0) {
      logger.info(`已清理 ${cleanedCount} 个过期会话`)
    }
  }

  /**
   * 启动会话清理定时器
   */
  private startCleanupTimer(): void {
    if (this.cleanupTimer) return

    this.cleanupTimer = setInterval(() => {
      this.cleanupExpiredSessions()
    }, SESSION_CLEANUP_INTERVAL_MS)

    // 允许进程正常退出
    if (this.cleanupTimer.unref) {
      this.cleanupTimer.unref()
    }
  }

  /**
   * 停止会话清理定时器
   */
  stopCleanupTimer(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer)
      this.cleanupTimer = null
    }
  }

  /**
   * 优化用户输入
   *
   * 基于 prompt-optimize 技能对用户输入进行优化，
   * 使其更清晰、更具体、更容易被 LLM 理解。
   *
   * 优先使用 prompt-optimize 技能的 assembledPrompt 作为系统提示词，
   * 回退到内置的简化优化提示词。
   *
   * @param userInput - 用户原始输入
   * @returns 优化结果对象，包含 optimized（优化后文本）和 unchanged（是否未变化）
   */
  async optimizeInput(userInput: string): Promise<{ optimized: string; unchanged: boolean }> {
    // 尝试从 SkillRegistry 获取 prompt-optimize 技能的 assembledPrompt
    let optimizePrompt = ''

    try {
      // P2-8 修复：get() 现在对禁用/不存在的 Skill 返回 null 而非抛异常
      const skill = this.registry.get('prompt-optimize')
      if (!skill) {
        throw new Error('prompt-optimize skill not found')
      }
      const skillContext = {
        params: {},
        tools: [],
        messages: [],
        sessionId: 'optimize-input',
        workingDirectory: this.workingDirectory,
        tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        modelConfig: { model: 'default', maxTokens: 4096 },
        turnIndex: 0,
        logger: { log: () => {}, getEvents: () => [] },
      }
      const result = await skill.execute(skillContext)
      if (result.success && result.output) {
        const output = result.output as Record<string, unknown>
        if (typeof output.assembledPrompt === 'string' && output.assembledPrompt.trim()) {
          // 使用技能的 assembledPrompt，并追加场景上下文指令
          optimizePrompt = output.assembledPrompt + `

---

**当前场景**：用户在输入框中输入了一段文本，点击优化按钮。请根据输入类型直接返回优化后的完整结果：

**对于AI绘画/图像生成类输入**，直接输出完整的结构化提示词：
1. 详细的画面描述（人物外貌、服饰、姿态、场景、光线、色调、画风），要远比原文更具体、更丰富
2. 正向提示词：画质、构图、风格等要求（逗号分隔的英文关键词）
3. 负向提示词：需排除的违和元素（逗号分隔的英文关键词）
4. 推荐生成参数（如 --ar 3:4 --style raw --q 2）

**对于其他类型输入**，直接给出优化后的完整提示词，补充角色、任务、格式等结构性要素。

⚠️ 关键：直接给出最终结果，不要生成指令性文本（如"请生成..."），不要包含解释或前言。`
          logger.info('使用 prompt-optimize 技能的 assembledPrompt 作为优化指令')
        }
      }
    } catch (err) {
      logger.warn(`prompt-optimize 技能加载失败，回退到内置优化提示词: ${err instanceof Error ? err.message : String(err)}`)
    }

    // 回退：使用内置的上下文感知优化提示词
    if (!optimizePrompt) {
      optimizePrompt = `你是一个提示词优化专家。请根据用户输入的类型，直接生成最优化的结果。

**输入类型识别与输出格式**：

🎨 AI绘画/图像生成类（含画、图、少女、风景、人物、写实、油画等关键词）：
直接输出结构化提示词，格式如下：
1. 详细的画面描述：将原文扩展为包含人物外貌、服饰细节、姿态、场景环境、光线方向、色调、画风的完整描述，远比原文更具体丰富
2. 正向提示词：画质要求（如8K超高清、细节精致）、构图要求（如电影级竖构图）、风格要求，用逗号分隔的英文关键词
3. 负向提示词：需排除的违和元素（如低分辨率、模糊、畸形、多余肢体、现代元素），用逗号分隔的英文关键词
4. 推荐生成参数：如 --ar 3:4 --style raw --q 2

📝 其他类型输入：
直接给出优化后的完整提示词，补充角色定义、任务描述、输出格式等结构性要素。

⚠️ 严禁以下行为：
- 不要生成指令性文本（如"请生成..."），必须直接给出最终结果
- 不要只是简单地在原文前加"请"字——必须对内容进行实质性的结构化优化
- 不要仅做礼貌化改写，必须补充角色、任务、格式等结构性要素
- 不要删除用户原始输入中的关键信息`
    }

    let content = ''
    try {
      const result = await this.llmClient.call({
        provider: 'openai',
        model: this.modelName,
        maxTokens: 2048,
        temperature: 0.3,
        systemPrompt: optimizePrompt,
        messages: [{
          role: 'user',
          content: [{ type: 'text', text: userInput }],
          timestamp: Date.now(),
        }],
      })

      for (const block of result.message.content) {
        if (block.type === 'text') {
          content += block.text
        }
      }
    } catch (error) {
      logger.warn('LLM 调用失败:', error instanceof Error ? error.message : String(error))
      return { optimized: '', unchanged: true }
    }

    const trimmed = content.trim()
    if (!trimmed || trimmed === userInput) {
      logger.warn('LLM 返回空内容或与原始输入相同，优化未生效')
      return { optimized: '', unchanged: true }
    }
    return { optimized: trimmed, unchanged: false }
  }

  /**
   * 销毁 TemplateGenerator，释放资源
   */
  dispose(): void {
    this.stopCleanupTimer()
    this.sessions.clear()
    this.userSkillMdCache.clear()
  }
}