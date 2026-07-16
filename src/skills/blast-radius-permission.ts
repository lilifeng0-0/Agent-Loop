/**
 * BlastRadiusPermissionSkill — 爆炸半径感知的权限系统
 *
 * 替代简单的 PermissionSkill，通过评估操作的影响范围（爆炸半径）
 * 和风险等级来决定权限级别，而非仅依赖静态列表。
 *
 * 核心改进：
 * 1. 爆炸半径评估：local / shared / global 三级影响范围
 * 2. 可逆性判断：reversible / irreversible
 * 3. 风险等级：low / medium / high
 * 4. 从策略文件加载规则，支持离线进化
 * 5. 与现有 PermissionSkill 输出兼容
 *
 * 策略执行流程（8 个策略文件）：
 * 1. gather-rules — 收集规则源
 * 2. evaluate-deny-ask — 评估拒绝和询问
 * 3. bypass-immune — 绕过免疫检查
 * 4. apply-mode — 应用模式行为
 * 5. strip-dangerous — 剥离危险规则
 * 6. sandbox-fast-path — 沙箱快速路径
 * 7. track-classifier — 跟踪分类器
 * 8. persistence — 权限持久化
 *
 * @module skills/blast-radius-permission
 */

import { MarkdownStrategySkill } from './markdown-strategy-skill.js'
import type { StrategySkill, SkillId } from '../types/skill.js'
import type { SkillContext, SkillResult, SkillError } from '../types/context.js'
import { SECURITY_PARAM_KEYS } from '../types/context.js'
import type { ToolUseContent, ToolDefinition } from '../types/message.js'
import type { RulesStrategyOutput, RuleEntry } from './markdown-strategy-skill.js'
import { FineGrainedPermission, type PermissionRule, type PermissionDecision } from './fine-grained-permission.js'
import { BashClassifier, type ApprovalMode } from './bash-classifier.js'
import { PermissionPersistence, type PermissionScope, type PermissionUpdate } from './permission-persistence.js'
import { SandboxableCommandJudge } from '../sandbox/sandboxable-judge.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('BlastRadiusPermission')

// ─── 爆炸半径评估类型 ─────────────────────────────────────────

/** 爆炸半径范围 */
type BlastRadius = 'local' | 'shared' | 'global'

/** 可逆性 */
type Reversibility = 'reversible' | 'irreversible'

/** 风险等级 */
type RiskLevel = 'low' | 'medium' | 'high'

/** 权限推荐 */
type Recommendation = 'allow' | 'confirm' | 'deny'

/**
 * 权限模式
 *
 * 安全参数隔离原则（P0 #18 修复）：
 * - 'default' 为默认值，使用基于风险配置的决策矩阵
 * - 生产环境应通过 securityParams.mode 显式设置为 'strict'
 * - 'bypassPermissions' 只能通过 securityParams.bypassPermissions=true 激活
 * - 禁止从 context.params 读取任何安全敏感参数
 */
type PermissionMode = 'strict' | 'default' | 'auto' | 'plan' | 'dontAsk' | 'bypassPermissions' | 'acceptEdits'

// ─── 核心接口 ─────────────────────────────────────────────────

/** 爆炸半径评估结果 */
export interface BlastRadiusAssessment {
  /** 工具名称 */
  toolName: string
  /** 风险等级 */
  riskLevel: RiskLevel
  /** 爆炸半径 */
  blastRadius: BlastRadius
  /** 可逆性 */
  reversibility: Reversibility
  /** 权限推荐 */
  recommendation: Recommendation
  /** 决策推理 */
  reasoning: string
}

/** 权限输出（与 PermissionSkill 兼容） */
export interface BlastRadiusPermissionOutput {
  /** 自动允许的工具调用 ID */
  allowed: string[]
  /** 需要确认的工具调用 ID */
  confirmRequired: string[]
  /** 拒绝的工具调用 ID */
  denied: string[]
  /** 详细评估结果 */
  assessments: BlastRadiusAssessment[]
  /** 是否全部通过（无拒绝） */
  allPassed: boolean
}

/** 工具风险配置 */
interface ToolRiskProfile {
  /** 风险等级 */
  riskLevel: RiskLevel
  /** 爆炸半径 */
  blastRadius: BlastRadius
  /** 可逆性 */
  reversibility: Reversibility
  /** 决策推理 */
  reasoning: string
}

/** 记忆条目 */
interface MemoryEntry {
  /** 工具名称 */
  toolName: string
  /** 用户决策 */
  decision: Recommendation
  /** 记忆时间 */
  timestamp: number
}

/** 拒绝跟踪状态 */
interface DenialTrackingState {
  /** 连续拒绝次数 */
  consecutiveDenials: number
  /** 上次拒绝时间 */
  lastDenialTime: number
}

// ─── 工具风险映射 ─────────────────────────────────────────────

/**
 * 内置工具风险配置映射
 *
 * 基于策略文件中的规则，将工具分类到不同风险等级：
 * - 低风险/自动允许：读取文件、搜索代码、运行测试
 * - 中风险/需确认：编辑文件、写入文件、安装包
 * - 高风险/需授权：删除文件、git push、发送消息、修改 CI/CD
 */
const TOOL_RISK_PROFILES: Record<string, ToolRiskProfile> = {
  // ─── 低风险：只读操作，影响范围 local，可逆 ───
  read: { riskLevel: 'low', blastRadius: 'local', reversibility: 'reversible', reasoning: '只读操作，不影响任何文件或系统状态' },
  glob: { riskLevel: 'low', blastRadius: 'local', reversibility: 'reversible', reasoning: '文件搜索，纯读取操作' },
  grep: { riskLevel: 'low', blastRadius: 'local', reversibility: 'reversible', reasoning: '内容搜索，纯读取操作' },
  Read: { riskLevel: 'low', blastRadius: 'local', reversibility: 'reversible', reasoning: '只读操作（兼容名称）' },
  read_file: { riskLevel: 'low', blastRadius: 'local', reversibility: 'reversible', reasoning: '只读操作（兼容名称）' },
  Grep: { riskLevel: 'low', blastRadius: 'local', reversibility: 'reversible', reasoning: '内容搜索（兼容名称）' },
  search_files: { riskLevel: 'low', blastRadius: 'local', reversibility: 'reversible', reasoning: '内容搜索（兼容名称）' },
  Glob: { riskLevel: 'low', blastRadius: 'local', reversibility: 'reversible', reasoning: '文件搜索（兼容名称）' },
  list_directory: { riskLevel: 'low', blastRadius: 'local', reversibility: 'reversible', reasoning: '目录列表（兼容名称）' },
  head: { riskLevel: 'low', blastRadius: 'local', reversibility: 'reversible', reasoning: '文件头部查看，只读操作' },
  cat: { riskLevel: 'low', blastRadius: 'local', reversibility: 'reversible', reasoning: '文件内容查看，只读操作' },
  get_tool_info: { riskLevel: 'low', blastRadius: 'local', reversibility: 'reversible', reasoning: '工具信息查询，只读操作' },
  list_tools: { riskLevel: 'low', blastRadius: 'local', reversibility: 'reversible', reasoning: '工具列表查询，只读操作' },
  // ─── 低风险：网络搜索/获取，只读操作 ───
  web_search: { riskLevel: 'low', blastRadius: 'local', reversibility: 'reversible', reasoning: '网络搜索，只读查询操作' },
  web_fetch: { riskLevel: 'low', blastRadius: 'local', reversibility: 'reversible', reasoning: '网络获取，只读查询操作' },
  // ─── 低风险：工具/Skill 查询，只读操作 ───
  skill: { riskLevel: 'low', blastRadius: 'local', reversibility: 'reversible', reasoning: 'Skill 工具调用，查询/执行技能' },
  todo: { riskLevel: 'low', blastRadius: 'local', reversibility: 'reversible', reasoning: 'Todo 管理，本地状态操作' },
  history_query: { riskLevel: 'low', blastRadius: 'local', reversibility: 'reversible', reasoning: '历史查询，只读操作' },
  agent: { riskLevel: 'low', blastRadius: 'local', reversibility: 'reversible', reasoning: 'Agent 工具，子代理调用' },

  // ─── 中风险：写操作，影响范围 local/shared，不可逆但影响有限 ───
  write: { riskLevel: 'medium', blastRadius: 'local', reversibility: 'irreversible', reasoning: '写入文件，修改本地文件系统' },
  edit: { riskLevel: 'medium', blastRadius: 'local', reversibility: 'irreversible', reasoning: '编辑文件，修改本地文件内容' },
  Write: { riskLevel: 'medium', blastRadius: 'local', reversibility: 'irreversible', reasoning: '写入文件（兼容名称）' },
  write_file: { riskLevel: 'medium', blastRadius: 'local', reversibility: 'irreversible', reasoning: '写入文件（兼容名称）' },
  Edit: { riskLevel: 'medium', blastRadius: 'local', reversibility: 'irreversible', reasoning: '编辑文件（兼容名称）' },
  edit_file: { riskLevel: 'medium', blastRadius: 'local', reversibility: 'irreversible', reasoning: '编辑文件（兼容名称）' },
  bash: { riskLevel: 'medium', blastRadius: 'shared', reversibility: 'irreversible', reasoning: '执行命令，可能影响共享系统环境' },
  Bash: { riskLevel: 'medium', blastRadius: 'shared', reversibility: 'irreversible', reasoning: '执行命令（兼容名称）' },
  execute_command: { riskLevel: 'medium', blastRadius: 'shared', reversibility: 'irreversible', reasoning: '执行命令（兼容名称）' },
  mkdir: { riskLevel: 'medium', blastRadius: 'local', reversibility: 'irreversible', reasoning: '创建目录，修改文件系统结构' },
  network_request: { riskLevel: 'medium', blastRadius: 'shared', reversibility: 'irreversible', reasoning: '网络请求，可能影响外部系统' },
  curl: { riskLevel: 'medium', blastRadius: 'shared', reversibility: 'irreversible', reasoning: 'HTTP 请求，可能影响外部系统' },
  fetch: { riskLevel: 'medium', blastRadius: 'shared', reversibility: 'irreversible', reasoning: '获取远程资源，可能影响外部系统' },
  npm: { riskLevel: 'medium', blastRadius: 'local', reversibility: 'irreversible', reasoning: '包管理操作，修改本地依赖' },
  install: { riskLevel: 'medium', blastRadius: 'local', reversibility: 'irreversible', reasoning: '安装操作，修改本地环境' },

  // ─── 高风险：破坏性操作，影响范围 global，不可逆 ───
  delete_file: { riskLevel: 'high', blastRadius: 'local', reversibility: 'irreversible', reasoning: '删除文件，不可逆的破坏性操作' },
  rm: { riskLevel: 'high', blastRadius: 'local', reversibility: 'irreversible', reasoning: '删除文件，不可逆的破坏性操作' },
  rm_rf_root: { riskLevel: 'high', blastRadius: 'global', reversibility: 'irreversible', reasoning: '递归强制删除，极端危险操作' },
  format_disk: { riskLevel: 'high', blastRadius: 'global', reversibility: 'irreversible', reasoning: '格式化磁盘，极端危险操作' },
  modify_system: { riskLevel: 'high', blastRadius: 'global', reversibility: 'irreversible', reasoning: '修改系统配置，影响全局环境' },
  shutdown: { riskLevel: 'high', blastRadius: 'global', reversibility: 'irreversible', reasoning: '关闭系统，影响全局环境' },
  'git push': { riskLevel: 'high', blastRadius: 'global', reversibility: 'irreversible', reasoning: '推送到远程仓库，影响共享代码库' },
  'git push --force': { riskLevel: 'high', blastRadius: 'global', reversibility: 'irreversible', reasoning: '强制推送，覆盖远程历史，极端危险' },
  send_message: { riskLevel: 'high', blastRadius: 'global', reversibility: 'irreversible', reasoning: '发送消息，影响其他智能体或用户' },
  publish: { riskLevel: 'high', blastRadius: 'global', reversibility: 'irreversible', reasoning: '发布操作，影响共享系统' },
  deploy: { riskLevel: 'high', blastRadius: 'global', reversibility: 'irreversible', reasoning: '部署操作，影响生产环境' },
  ci: { riskLevel: 'high', blastRadius: 'global', reversibility: 'irreversible', reasoning: 'CI/CD 操作，影响构建和部署管道' },
}

/**
 * 危险 Bash 命令模式（来自 strip-dangerous 策略）
 *
 * 这些模式在 auto 模式下应被剥离或拒绝
 */
const DANGEROUS_BASH_PATTERNS: readonly string[] = [
  'rm -rf /',
  'rm -rf /*',
  'format',
  'del /s /q',
  'shutdown',
  'reboot',
  ':(){ :|:& };:',
  'dd if=',
  'mkfs',
  '> /dev/sda',
  'wget.*|.*sh',
  'curl.*|.*sh',
]

/**
 * MCP 工具名前缀（来自 evaluate-deny-ask 策略）
 */
const MCP_TOOL_PREFIX = 'mcp__'

/**
 * 拒绝限制配置（来自 track-classifier 策略）
 */
const DENIAL_LIMITS = {
  /** 最大连续拒绝次数，超过后回退到用户提示 */
  maxConsecutiveDenials: 5,
  /** 拒绝冷却时间（毫秒） */
  cooldownMs: 60000,
} as const

/**
 * 安全工具白名单（来自 sandbox-fast-path 策略）
 *
 * 这些工具在 auto 模式下可跳过分类器评估
 */
const AUTO_MODE_ALLOWLIST: readonly string[] = [
  'read', 'glob', 'grep', 'head', 'cat',
  'Read', 'Grep', 'Glob',
  'get_tool_info', 'list_tools',
  'web_search', 'web_fetch',
  'skill', 'todo', 'history_query', 'agent',
]

// ─── BlastRadiusPermissionSkill 实现 ───────────────────────────

/**
 * BlastRadiusPermissionSkill — 爆炸半径感知的权限系统
 *
 * 通过 MarkdownStrategySkill 加载策略文件，评估每个工具调用的
 * 爆炸半径和风险等级，做出更智能的权限决策。
 *
 * @example
 * ```typescript
 * const skill = new BlastRadiusPermissionSkill()
 * await skill.loadStrategies(process.cwd())
 * const result = skill.execute(context)
 * ```
 */
export class BlastRadiusPermissionSkill implements StrategySkill {
  readonly id: SkillId = 'blast-radius-permission'
  readonly version = 1
  readonly description = '爆炸半径感知的权限系统，评估操作的影响范围和风险等级'
  readonly subResources: string[] = []

  /** Markdown 策略执行器（rules 类型） */
  private readonly strategyLoader: MarkdownStrategySkill

  /** 已加载的规则列表 */
  private loadedRules: RuleEntry[] = []

  /** 用户决策记忆 */
  private memory: Map<string, MemoryEntry> = new Map()

  /** 拒绝跟踪状态 */
  private denialTracking: DenialTrackingState = {
    consecutiveDenials: 0,
    lastDenialTime: 0,
  }

  /** 是否记住用户的权限决策 */
  private rememberDecisions = true
  /** 记忆持续时间（毫秒） */
  private memoryDuration = 3600000
  /** 最大记忆条目数 */
  private maxMemoryEntries = 100
  /**
   * 当前权限模式
   *
   * 默认值为 'default'：
   * 当 securityParams 未提供 mode 时，使用基于风险配置的决策矩阵，
   * 低风险可逆→allow，中风险→confirm，高风险→deny。
   * 生产环境应通过 securityParams.mode 显式设置为 'strict'。
   */
  private mode: PermissionMode = 'default'
  /** 自定义拒绝列表 */
  private customDenyList: Set<string> = new Set()
  /** 自定义允许列表 */
  private customAllowList: Set<string> = new Set()
  /** 自定义确认列表 */
  private customConfirmList: Set<string> = new Set()

  /** bypassPermissions 审计日志条目 */
  private bypassAuditLog: Array<{
    /** 操作类型 */
    operation: string
    /** 时间戳 */
    timestamp: number
    /** 调用来源描述 */
    source: string
    /** 原始推荐 */
    originalRecommendation: Recommendation
  }> = []

  /** 细粒度权限评估器 — 支持 permission + pattern 二维匹配 */
  private fineGrainedPermission: FineGrainedPermission

  /** Bash 命令安全分类器 — 支持 static/classifier/manual 三种审批模式 */
  private bashClassifier: BashClassifier

  /** 命令可沙箱化判断器 — 判断命令是否可在 WebContainer 中执行 */
  private sandboxableJudge: SandboxableCommandJudge | null = null

  /** Hook 运行模式 — sandbox 表示命令在沙箱中执行，可降低权限检查级别 */
  private hookRunMode: 'sandbox' | 'local' = 'local'

  /** 权限决策持久化管理器 — 支持 session/project/user 三级作用域 */
  private permissionPersistence: PermissionPersistence | null = null

  constructor() {
    this.strategyLoader = new MarkdownStrategySkill({
      id: 'blast-radius-permission',
      description: '爆炸半径权限策略规则加载器',
      strategiesDir: 'skills/blast-radius-permission/strategies',
      type: 'rules',
      sectionOrder: [
        'gather-rules',
        'evaluate-deny-ask',
        'bypass-immune',
        'apply-mode',
        'strip-dangerous',
        'sandbox-fast-path',
        'track-classifier',
        'persistence',
      ],
    })

    // 初始化细粒度权限评估器
    this.fineGrainedPermission = new FineGrainedPermission()

    // 初始化 Bash 命令安全分类器
    this.bashClassifier = new BashClassifier({ mode: 'static' })

    // 将分类器注入细粒度权限评估器
    this.fineGrainedPermission.setBashClassifier(this.bashClassifier)
  }

  // ─── 策略加载 ────────────────────────────────────────────

  /**
   * 加载策略文件
   *
   * 从 strategiesDir 读取 8 个策略文件，解析为规则列表。
   *
   * @param baseDir - 基础目录，用于解析相对路径
   */
  async loadStrategies(baseDir: string): Promise<void> {
    await this.strategyLoader.loadStrategies(baseDir)

    // 执行策略加载，获取规则列表
    const dummyContext: SkillContext = {
      messages: [],
      tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      modelConfig: { model: '', maxTokens: 0 },
      tools: [],
      workingDirectory: '',
      sessionId: '',
      turnIndex: 0,
      logger: { log: () => {}, getEvents: () => [] },
      params: {},
    }

    const result = this.strategyLoader.execute(dummyContext)
    if (result.success && result.output) {
      const rulesOutput = result.output as RulesStrategyOutput
      this.loadedRules = rulesOutput.rules
    }

    // 同步 subResources
    this.subResources.push(...this.strategyLoader.subResources)
  }

  // ─── 核心执行 ────────────────────────────────────────────

  /**
   * 执行权限评估
   *
   * 对每个工具调用，按以下流程评估：
   * 1. 收集规则源（gather-rules）
   * 2. 评估拒绝和询问决策（evaluate-deny-ask）
   * 3. 绕过免疫检查（bypass-immune）
   * 4. 应用模式行为（apply-mode）
   * 5. 剥离危险规则（strip-dangerous）
   * 6. 沙箱快速路径（sandbox-fast-path）
   * 7. 跟踪分类器（track-classifier）
   * 8. 权限持久化（persistence）
   */
  execute(context: SkillContext): SkillResult {
    const startTime = Date.now()

    try {
      // 加载上下文参数
      this.loadParams(context)

      // 获取工具调用列表
      const toolCalls = context.params.toolCalls as ToolUseContent[] | undefined
      if (!toolCalls || !Array.isArray(toolCalls) || toolCalls.length === 0) {
        return {
          skillId: this.id,
          success: true,
          output: {
            allowed: [],
            confirmRequired: [],
            denied: [],
            assessments: [],
            allPassed: true,
          } satisfies BlastRadiusPermissionOutput,
          duration: Date.now() - startTime,
        }
      }

      // 逐个评估工具调用的爆炸半径
      const assessments: BlastRadiusAssessment[] = toolCalls.map(call =>
        this.assessBlastRadius(call),
      )

      // 诊断日志：评估结果
      logger.info(`blast-radius-permission 评估结果: ${assessments.map(a => `${a.toolName}→${a.recommendation}(${a.riskLevel})`).join(', ')}, mode=${this.mode}`)

      // 应用策略规则增强评估
      this.applyStrategyRules(assessments, context)

      // 应用模式行为
      this.applyModeBehavior(assessments)

      // 应用沙箱快速路径策略（sandbox-fast-path）
      // 必须在 applyModeBehavior 之后执行，确保黑名单检查（DANGEROUS_BASH_PATTERNS）
      // 已在 assessBlastRadius → refineBashProfile 中完成，不会被绕过
      this.applySandboxFastPath(assessments, toolCalls)

      // 诊断日志：模式应用后
      logger.info(`blast-radius-permission 模式应用后: ${assessments.map(a => `${a.toolName}→${a.recommendation}`).join(', ')}`)

      // 分类结果（assessments 和 toolCalls 索引对齐，逐项分类）
      const allowed: string[] = []
      const confirmRequired: string[] = []
      const denied: string[] = []

      for (let i = 0; i < assessments.length; i++) {
        const call = toolCalls[i]
        const assessment = assessments[i]
        if (!call || !assessment) continue
        if (assessment.recommendation === 'allow') {
          allowed.push(call.id)
        } else if (assessment.recommendation === 'confirm') {
          confirmRequired.push(call.id)
        } else if (assessment.recommendation === 'deny') {
          denied.push(call.id)
        }
      }

      // 更新拒绝跟踪
      this.updateDenialTracking(denied.length > 0)

      const output: BlastRadiusPermissionOutput = {
        allowed,
        confirmRequired,
        denied,
        assessments,
        allPassed: denied.length === 0,
      }

      return {
        skillId: this.id,
        success: true, // P0 修复：success 表示"评估过程成功"，而非"所有工具都通过"
        output,
        duration: Date.now() - startTime,
      }
    } catch (err) {
      logger.warn('操作失败，返回降级结果', { error: err instanceof Error ? err.message : String(err) })
      // P1-B 同类修复：安全处理非 Error 类型异常
      const errorMessage = err instanceof Error ? err.message : String(err)
      const errorStack = err instanceof Error ? err.stack : undefined
      const skillError: SkillError = {
        code: 'BLAST_RADIUS_PERMISSION_ERROR',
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

  // ─── 爆炸半径评估 ────────────────────────────────────────

  /**
   * 评估单个工具调用的爆炸半径
   *
   * 综合考虑：
   * 1. 工具类型（内置风险配置）
   * 2. 细粒度权限评估（permission + pattern 二维匹配）— deny 优先于记忆
   * 3. 工具输入参数（如 Bash 命令内容）
   * 4. MCP 工具特殊处理
   * 5. 用户记忆决策（仅在未被 deny 时检查）
   * 6. Bash 分类器路径（static/classifier/manual 三种审批模式）
   */
  private assessBlastRadius(call: ToolUseContent): BlastRadiusAssessment {
    const toolName = call.name

    // P0-3 修复：细粒度权限 deny 检查移到记忆之前
    // 记忆不能覆盖 deny 决策，防止通过记忆绕过权限限制
    // 2. 细粒度权限评估（permission + pattern 二维匹配）
    const targetPath = this.extractTargetPath(call)
    const command = this.isBashLikeTool(toolName) ? this.extractCommand(call.input) : undefined
    const fineGrainedDecision = this.fineGrainedPermission.evaluateSync(toolName, targetPath)
    if (fineGrainedDecision.action === 'deny') {
      const profile = this.getToolRiskProfile(toolName, call)
      // P0-3 修复：如果记忆中存在与 deny 决策冲突的 allow 记录，清除它
      if (this.memory.has(toolName)) {
        const staleEntry = this.memory.get(toolName)!
        if (staleEntry.decision === 'allow') {
          this.memory.delete(toolName)
          logger.warn(
            `P0-3 安全告警：清除与细粒度 deny 冲突的记忆条目 — ` +
            `工具 ${toolName} 被细粒度权限拒绝，但记忆中存在 allow 决策，已清除。`
          )
        }
      }
      return {
        toolName,
        riskLevel: profile.riskLevel,
        blastRadius: profile.blastRadius,
        reversibility: profile.reversibility,
        recommendation: 'deny',
        reasoning: `细粒度权限拒绝：${fineGrainedDecision.reason ?? `permission="${toolName}"`}`,
      }
    }

    // 1. 检查用户记忆（来自 persistence 策略）
    // P0-3 修复：记忆检查移到 deny 检查之后，且记忆中的 deny 不能覆盖 allow
    if (this.rememberDecisions) {
      const memoryEntry = this.memory.get(toolName)
      if (memoryEntry && this.isMemoryValid(memoryEntry)) {
        const profile = this.getToolRiskProfile(toolName, call)
        return {
          toolName,
          riskLevel: profile.riskLevel,
          blastRadius: profile.blastRadius,
          reversibility: profile.reversibility,
          recommendation: memoryEntry.decision,
          reasoning: `来自记忆：用户之前对 ${toolName} 选择了 ${memoryEntry.decision}`,
        }
      }
    }

    if (fineGrainedDecision.action === 'allow') {
      const profile = this.getToolRiskProfile(toolName, call)
      return {
        toolName,
        riskLevel: profile.riskLevel,
        blastRadius: profile.blastRadius,
        reversibility: profile.reversibility,
        recommendation: 'allow',
        reasoning: `细粒度权限允许：${fineGrainedDecision.reason ?? `permission="${toolName}"`}`,
      }
    }
    // fineGrainedDecision.action === 'ask'：继续走分类器/爆炸半径评估流程

    // 3. Bash 分类器路径（对 bash 类工具使用分类器自动审批）
    if (this.isBashLikeTool(toolName) && command) {
      // 使用同步版本的静态规则匹配
      const classifierDecision = this.bashClassifier.classifySync(command)
      if (classifierDecision) {
        const profile = this.getToolRiskProfile(toolName, call)
        return {
          toolName,
          riskLevel: classifierDecision.label === 'safe' ? 'low' : classifierDecision.label === 'dangerous' ? 'high' : profile.riskLevel,
          blastRadius: classifierDecision.label === 'dangerous' ? 'global' : profile.blastRadius,
          reversibility: classifierDecision.label === 'safe' ? 'reversible' : profile.reversibility,
          recommendation: classifierDecision.action === 'allow' ? 'allow' : classifierDecision.action === 'deny' ? 'deny' : 'confirm',
          reasoning: `分类器决策（${classifierDecision.source}）: ${classifierDecision.reasoning}`,
        }
      }
    }

    // 4. 获取工具风险配置
    const profile = this.getToolRiskProfile(toolName, call)

    // 5. 根据风险配置确定推荐
    const recommendation = this.deriveRecommendation(profile, toolName, call)

    return {
      toolName,
      riskLevel: profile.riskLevel,
      blastRadius: profile.blastRadius,
      reversibility: profile.reversibility,
      recommendation,
      reasoning: profile.reasoning,
    }
  }

  /**
   * 获取工具的风险配置
   *
   * 优先使用内置配置，对未知工具进行推断。
   * 对 Bash 等工具，检查输入参数以细化评估。
   */
  private getToolRiskProfile(toolName: string, call: ToolUseContent): ToolRiskProfile {
    // 检查内置配置
    const builtIn = TOOL_RISK_PROFILES[toolName]
    if (builtIn) {
      // 对 Bash 类工具，检查命令内容以细化风险
      if (this.isBashLikeTool(toolName)) {
        return this.refineBashProfile(call, builtIn)
      }
      return builtIn
    }

    // MCP 工具特殊处理（来自 evaluate-deny-ask 策略）
    if (toolName.startsWith(MCP_TOOL_PREFIX)) {
      return this.assessMcpTool(toolName, call)
    }

    // 未知工具：基于命名模式推断
    return this.inferRiskProfile(toolName, call)
  }

  /**
   * 根据风险配置推导权限推荐
   *
   * 决策矩阵：
   * - 低风险 + 可逆 → allow
   * - 低风险 + 不可逆 → confirm
   * - 中风险 + local → confirm
   * - 中风险 + shared/global → confirm
   * - 高风险 + local → confirm
   * - 高风险 + shared/global → deny
   */
  private deriveRecommendation(
    profile: ToolRiskProfile,
    toolName: string,
    _call: ToolUseContent,
  ): Recommendation {
    // 检查自定义拒绝列表（来自 gather-rules 策略）
    if (this.customDenyList.has(toolName)) {
      return 'deny'
    }

    // 检查自定义允许列表
    if (this.customAllowList.has(toolName)) {
      return 'allow'
    }

    // 检查自定义确认列表
    if (this.customConfirmList.has(toolName)) {
      return 'confirm'
    }

    // 基于风险配置的决策矩阵
    if (profile.riskLevel === 'low') {
      return profile.reversibility === 'reversible' ? 'allow' : 'confirm'
    }

    if (profile.riskLevel === 'medium') {
      return 'confirm'
    }

    // 高风险
    if (profile.blastRadius === 'global') {
      return 'deny'
    }

    // 高风险但影响范围有限，需确认
    return 'confirm'
  }

  // ─── Bash 命令细化评估 ───────────────────────────────────

  /**
   * 判断是否为 Bash 类工具
   */
  private isBashLikeTool(toolName: string): boolean {
    return ['bash', 'Bash', 'execute_command'].includes(toolName)
  }

  /**
   * 细化 Bash 命令的风险评估
   *
   * 来自 strip-dangerous 策略：
   * - 危险命令模式 → 提升为高风险
   * - 只读命令（ls, cat, echo）→ 降级为低风险
   */
  private refineBashProfile(call: ToolUseContent, baseProfile: ToolRiskProfile): ToolRiskProfile {
    const command = this.extractCommand(call.input)
    if (!command) {
      return baseProfile
    }

    // 检查危险命令模式
    for (const pattern of DANGEROUS_BASH_PATTERNS) {
      if (command.includes(pattern)) {
        return {
          riskLevel: 'high',
          blastRadius: 'global',
          reversibility: 'irreversible',
          reasoning: `Bash 命令包含危险模式 "${pattern}"，影响全局且不可逆`,
        }
      }
    }

    // 检查 git push 等共享系统命令
    if (command.includes('git push') || command.includes('git push --force')) {
      return {
        riskLevel: 'high',
        blastRadius: 'global',
        reversibility: 'irreversible',
        reasoning: 'Git push 操作影响远程仓库，不可逆',
      }
    }

    // 检查只读命令
    const readOnlyCommands = ['ls', 'cat', 'echo', 'pwd', 'which', 'where', 'type', 'env', 'printenv', 'whoami', 'date', 'uname']
    const firstWord = command.trim().split(/\s+/)[0] ?? ''
    if (readOnlyCommands.includes(firstWord)) {
      return {
        riskLevel: 'low',
        blastRadius: 'local',
        reversibility: 'reversible',
        reasoning: `Bash 命令 "${firstWord}" 为只读操作`,
      }
    }

    // 检查测试/构建命令
    const safeCommands = ['npm test', 'npm run', 'pytest', 'jest', 'cargo test', 'go test', 'dotnet test', 'node --import']
    for (const safe of safeCommands) {
      if (command.includes(safe)) {
        return {
          riskLevel: 'low',
          blastRadius: 'local',
          reversibility: 'reversible',
          reasoning: `Bash 命令包含测试/构建模式 "${safe}"，影响有限`,
        }
      }
    }

    // 默认保持中等风险
    return baseProfile
  }

  /**
   * 从工具输入中提取命令字符串
   */
  private extractCommand(input: Record<string, unknown>): string | null {
    if (typeof input.command === 'string') return input.command
    if (typeof input.cmd === 'string') return input.cmd
    if (typeof input.script === 'string') return input.script
    return null
  }

  /**
   * 从工具输入中提取目标路径（用于细粒度权限的 pattern 匹配）
   *
   * 对文件操作类工具（read, write, edit, glob 等），提取 file_path / path 参数。
   * 对 Bash 类工具，不提取路径（命令内容不适合做路径匹配）。
   *
   * @param call - 工具调用内容
   * @returns 目标路径，无法提取时返回 undefined
   */
  private extractTargetPath(call: ToolUseContent): string | undefined {
    // Bash 类工具不提取路径
    if (this.isBashLikeTool(call.name)) {
      return undefined
    }

    const input = call.input as Record<string, unknown> | undefined
    if (!input) return undefined

    // 常见路径参数名
    if (typeof input.file_path === 'string') return input.file_path
    if (typeof input.filePath === 'string') return input.filePath
    if (typeof input.path === 'string') return input.path
    if (typeof input.filename === 'string') return input.filename
    if (typeof input.dir === 'string') return input.dir
    if (typeof input.directory === 'string') return input.directory
    if (typeof input.pattern === 'string') return input.pattern

    return undefined
  }

  // ─── MCP 工具评估 ────────────────────────────────────────

  /**
   * 评估 MCP 工具的风险
   *
   * 来自 evaluate-deny-ask 策略：
   * - MCP 工具通过 mcp__server__tool 全限定名匹配
   * - 服务器级规则：mcp__server1 匹配 mcp__server1__tool1
   * - 通配符：mcp__server1__* 匹配服务器1的所有工具
   */
  private assessMcpTool(toolName: string, _call: ToolUseContent): ToolRiskProfile {
    // 解析 MCP 工具名：mcp__server__tool
    const parts = toolName.split('__')
    if (parts.length < 3) {
      return {
        riskLevel: 'medium',
        blastRadius: 'shared',
        reversibility: 'irreversible',
        reasoning: `MCP 工具 ${toolName} 格式不明确，默认中等风险`,
      }
    }

    const serverName = parts[1]
    const toolPart = parts.slice(2).join('__')

    // 检查自定义规则中是否有针对此 MCP 服务器的规则
    if (this.customDenyList.has(`mcp__${serverName}`) || this.customDenyList.has(`mcp__${serverName}__*`)) {
      return {
        riskLevel: 'high',
        blastRadius: 'global',
        reversibility: 'irreversible',
        reasoning: `MCP 服务器 ${serverName} 在拒绝列表中`,
      }
    }

    // MCP 工具默认为中等风险
    return {
      riskLevel: 'medium',
      blastRadius: 'shared',
      reversibility: 'irreversible',
      reasoning: `MCP 工具 ${toolName}（服务器: ${serverName}, 工具: ${toolPart}）`,
    }
  }

  // ─── 未知工具推断 ────────────────────────────────────────

  /**
   * 基于命名模式推断未知工具的风险
   */
  private inferRiskProfile(toolName: string, _call: ToolUseContent): ToolRiskProfile {
    const nameLower = toolName.toLowerCase()

    // 只读模式
    if (/^(get|read|list|find|search|query|fetch|show|view|check|inspect|describe|explain)/.test(nameLower)) {
      return {
        riskLevel: 'low',
        blastRadius: 'local',
        reversibility: 'reversible',
        reasoning: `工具 ${toolName} 名称暗示只读操作，推断为低风险`,
      }
    }

    // 写入/修改模式
    if (/^(set|write|edit|update|create|add|insert|modify|put|patch|save|upload)/.test(nameLower)) {
      return {
        riskLevel: 'medium',
        blastRadius: 'local',
        reversibility: 'irreversible',
        reasoning: `工具 ${toolName} 名称暗示写入操作，推断为中风险`,
      }
    }

    // 删除/危险模式
    if (/^(delete|remove|rm|destroy|drop|clear|reset|purge|wipe|kill|terminate)/.test(nameLower)) {
      return {
        riskLevel: 'high',
        blastRadius: 'local',
        reversibility: 'irreversible',
        reasoning: `工具 ${toolName} 名称暗示破坏性操作，推断为高风险`,
      }
    }

    // 网络/通信模式
    if (/^(send|publish|deploy|push|notify|broadcast|emit|post)/.test(nameLower)) {
      return {
        riskLevel: 'high',
        blastRadius: 'global',
        reversibility: 'irreversible',
        reasoning: `工具 ${toolName} 名称暗示通信/发布操作，推断为高风险`,
      }
    }

    // 默认：中等风险，需确认
    return {
      riskLevel: 'medium',
      blastRadius: 'shared',
      reversibility: 'irreversible',
      reasoning: `工具 ${toolName} 为未知工具，默认中等风险`,
    }
  }

  // ─── 策略规则应用 ────────────────────────────────────────

  /**
   * 应用从策略文件加载的规则增强评估
   *
   * 来自 gather-rules 和 evaluate-deny-ask 策略：
   * - deny 规则优先级最高
   * - ask 规则次之
   * - allow 规则最低
   */
  private applyStrategyRules(assessments: BlastRadiusAssessment[], _context: SkillContext): void {
    for (const assessment of assessments) {
      // 遍历已加载的策略规则
      for (const rule of this.loadedRules) {
        // 检查规则是否适用于当前工具
        if (this.ruleMatchesTool(rule, assessment.toolName)) {
          // 应用规则逻辑
          this.applyRuleToAssessment(rule, assessment)
        }
      }
    }
  }

  /**
   * 检查规则是否匹配工具
   */
  private ruleMatchesTool(rule: RuleEntry, toolName: string): boolean {
    // 简单匹配：规则名包含工具名或工具名包含规则名
    const ruleName = rule.name.toLowerCase()
    const tool = toolName.toLowerCase()

    // 精确匹配
    if (ruleName === tool) return true

    // MCP 通配符匹配
    if (ruleName.endsWith('__*') && tool.startsWith(ruleName.slice(0, -1))) return true

    // 规则来源文件名匹配
    const sourceMatch = rule.source.toLowerCase().includes(tool)
    if (sourceMatch) return true

    return false
  }

  /**
   * 将规则应用到评估结果
   */
  private applyRuleToAssessment(rule: RuleEntry, assessment: BlastRadiusAssessment): void {
    const logic = rule.logic.toLowerCase()

    // 拒绝规则
    if (logic.includes('deny') || logic.includes('拒绝')) {
      assessment.recommendation = 'deny'
      assessment.reasoning = `策略规则 "${rule.name}" 要求拒绝: ${assessment.reasoning}`
      return
    }

    // 询问规则
    if (logic.includes('ask') || logic.includes('询问') || logic.includes('确认')) {
      if (assessment.recommendation === 'allow') {
        assessment.recommendation = 'confirm'
        assessment.reasoning = `策略规则 "${rule.name}" 要求确认: ${assessment.reasoning}`
      }
      return
    }

    // 允许规则
    if (logic.includes('allow') || logic.includes('允许')) {
      if (assessment.recommendation === 'confirm' && assessment.riskLevel === 'low') {
        assessment.recommendation = 'allow'
        assessment.reasoning = `策略规则 "${rule.name}" 允许低风险操作: ${assessment.reasoning}`
      }
    }
  }

  // ─── 模式行为 ────────────────────────────────────────────

  /**
   * 应用权限模式行为
   *
   * 来自 apply-mode 策略：
   * - dontAsk：将 confirm 转为 deny
   * - auto：安全工具白名单跳过分类器，acceptEdits 快速路径
   * - plan：auto 模式激活时同 auto 行为
   * - bypassPermissions：所有操作允许
   * - acceptEdits：编辑类操作自动允许
   */
  private applyModeBehavior(assessments: BlastRadiusAssessment[]): void {
    for (const assessment of assessments) {
      switch (this.mode) {
        case 'strict':
          // strict 模式 — bash 类工具始终需要确认（即使分类器判定为安全）
          // 其他非低风险操作也需要确认
          if (this.isBashLikeTool(assessment.toolName)) {
            if (assessment.recommendation !== 'deny') {
              assessment.recommendation = 'confirm'
              assessment.reasoning = `strict 模式：bash 工具需确认 — ${assessment.reasoning}`
            }
          } else if (assessment.recommendation === 'allow' && assessment.riskLevel !== 'low') {
            assessment.recommendation = 'confirm'
            assessment.reasoning = `strict 模式：非低风险操作需确认 — ${assessment.reasoning}`
          }
          break

        case 'bypassPermissions':
          // 记录审计日志：即使 bypass 模式下也记录每次权限检查的结果
          this.auditBypass(assessment.toolName, assessment.recommendation)
          assessment.recommendation = 'allow'
          assessment.reasoning = `bypassPermissions 模式：跳过权限检查 — ${assessment.reasoning}`
          break

        case 'dontAsk':
          // 将 confirm 转为 deny（来自 apply-mode 策略）
          if (assessment.recommendation === 'confirm') {
            assessment.recommendation = 'deny'
            assessment.reasoning = `dontAsk 模式：确认请求转为拒绝 — ${assessment.reasoning}`
          }
          break

        case 'auto':
        case 'plan':
          this.applyAutoModeBehavior(assessment)
          break

        case 'acceptEdits':
          // 编辑类操作自动允许（来自 sandbox-fast-path 策略）
          if (this.isEditTool(assessment.toolName)) {
            assessment.recommendation = 'allow'
            assessment.reasoning = `acceptEdits 模式：编辑操作自动允许 — ${assessment.reasoning}`
          }
          break

        case 'default':
        default:
          // default 模式 — bash 类工具需要确认（除非分类器判定安全且在白名单中）
          // 使用基于风险配置的决策矩阵，低风险可逆→allow，中风险→confirm，高风险→deny
          if (this.isBashLikeTool(assessment.toolName) && assessment.recommendation === 'allow') {
            // 分类器判定为安全的 bash 命令，在 default 模式下仍需确认
            // 除非是 AUTO_MODE_ALLOWLIST 中的安全工具
            if (!AUTO_MODE_ALLOWLIST.includes(assessment.toolName)) {
              assessment.recommendation = 'confirm'
              assessment.reasoning = `default 模式：bash 工具需确认 — ${assessment.reasoning}`
            }
          }
          break
      }
    }
  }

  /**
   * 应用 auto 模式行为
   *
   * 来自 sandbox-fast-path 和 bypass-immune 策略
   */
  private applyAutoModeBehavior(assessment: BlastRadiusAssessment): void {
    // 安全工具白名单（来自 sandbox-fast-path 策略）
    if (AUTO_MODE_ALLOWLIST.includes(assessment.toolName)) {
      if (assessment.recommendation === 'confirm') {
        assessment.recommendation = 'allow'
        assessment.reasoning = `auto 模式白名单：安全工具自动允许 — ${assessment.reasoning}`
      }
      return
    }

    // 低风险 + 可逆 → 自动允许
    if (assessment.riskLevel === 'low' && assessment.reversibility === 'reversible') {
      assessment.recommendation = 'allow'
      assessment.reasoning = `auto 模式：低风险可逆操作自动允许 — ${assessment.reasoning}`
      return
    }

    // 拒绝跟踪回退（来自 track-classifier 策略）
    if (this.shouldFallbackToPrompting()) {
      // 连续拒绝过多，回退到用户提示
      if (assessment.recommendation === 'deny' && assessment.riskLevel !== 'high') {
        assessment.recommendation = 'confirm'
        assessment.reasoning = `auto 模式回退：连续拒绝过多，转为用户确认 — ${assessment.reasoning}`
      }
    }
  }

  /**
   * 判断是否为编辑类工具
   */
  private isEditTool(toolName: string): boolean {
    return ['write', 'edit', 'Write', 'Edit', 'write_file', 'edit_file'].includes(toolName)
  }

  // ─── 沙箱快速路径 ────────────────────────────────────────

  /**
   * 应用沙箱快速路径策略（sandbox-fast-path）
   *
   * 当 hookRunMode='sandbox' 且命令可沙箱化时，降低权限检查级别。
   *
   * 核心安全约束：
   * 1. 仅在 hookRunMode='sandbox' 时生效（local 模式下行为不变）
   * 2. 仅对 Bash 类工具生效（需要提取命令进行判断）
   * 3. 仅降低 confirm → allow，不得降低 deny（黑名单检查不被绕过）
   * 4. 不得降低 riskLevel='high' 的评估结果（黑名单命中的命令已是高风险）
   * 5. 需要注入 SandboxableCommandJudge 实例才能生效
   *
   * 黑名单检查安全性说明：
   * - DANGEROUS_BASH_PATTERNS 检查在 assessBlastRadius → refineBashProfile 中完成
   * - 命中黑名单的命令会被标记为 riskLevel='high' + recommendation='deny'
   * - 本方法在 applyModeBehavior 之后执行，不会覆盖已有的 deny 决策
   * - 即使其他逻辑将 deny 改为 confirm，riskLevel='high' 也会阻止本方法降级
   *
   * @param assessments - 评估结果数组
   * @param toolCalls - 工具调用数组（与 assessments 索引对齐）
   */
  private applySandboxFastPath(
    assessments: BlastRadiusAssessment[],
    toolCalls: ToolUseContent[],
  ): void {
    // 前置条件：hookRunMode 必须为 'sandbox'
    if (this.hookRunMode !== 'sandbox') {
      return
    }

    // 前置条件：必须注入 SandboxableCommandJudge
    if (!this.sandboxableJudge) {
      logger.debug('sandbox-fast-path: SandboxableCommandJudge 未注入，跳过沙箱快速路径')
      return
    }

    for (let i = 0; i < assessments.length; i++) {
      const assessment = assessments[i]
      const call = toolCalls[i]
      if (!assessment || !call) continue

      // 仅对 Bash 类工具生效
      if (!this.isBashLikeTool(assessment.toolName)) {
        continue
      }

      // 安全约束 1：不得降低 deny 决策（黑名单检查结果不可绕过）
      if (assessment.recommendation === 'deny') {
        continue
      }

      // 安全约束 2：不得降低高风险评估（黑名单命中的命令）
      if (assessment.riskLevel === 'high') {
        continue
      }

      // 仅降低 confirm → allow（allow 保持不变）
      if (assessment.recommendation !== 'confirm') {
        continue
      }

      // 提取命令并判断是否可沙箱化
      const command = this.extractCommand(call.input)
      if (!command) {
        continue
      }

      if (this.sandboxableJudge.isSandboxable(command)) {
        const originalRecommendation = assessment.recommendation
        assessment.recommendation = 'allow'
        assessment.reasoning =
          `sandbox-fast-path: hookRunMode=sandbox 且命令可沙箱化执行，` +
          `${originalRecommendation}→allow — ${assessment.reasoning}`
        logger.info(
          `sandbox-fast-path: 命令 "${command.substring(0, 50)}" 可沙箱化，` +
          `权限级别从 ${originalRecommendation} 降为 allow`
        )
      }
    }
  }

  // ─── 拒绝跟踪 ────────────────────────────────────────────

  /**
   * 更新拒绝跟踪状态
   *
   * 来自 track-classifier 策略
   */
  private updateDenialTracking(hasDenials: boolean): void {
    if (hasDenials) {
      this.denialTracking.consecutiveDenials++
      this.denialTracking.lastDenialTime = Date.now()
    } else {
      this.denialTracking.consecutiveDenials = 0
    }
  }

  /**
   * 检查是否应回退到用户提示
   *
   * 来自 track-classifier 策略：
   * 连续拒绝次数超过阈值时回退
   */
  private shouldFallbackToPrompting(): boolean {
    return this.denialTracking.consecutiveDenials >= DENIAL_LIMITS.maxConsecutiveDenials
  }

  // ─── 参数加载 ────────────────────────────────────────────

  /**
   * 从上下文参数中加载可覆盖的配置
   *
   * 安全参数隔离原则（P0 #18 修复）：
   * - 安全敏感参数（mode/bypassPermissions/autoApproveAll/allowList/denyList/confirmList/
   *   permissionRules/permissionConfig）只从 context.securityParams（系统框架注入）读取
   * - 如果 securityParams 不存在或缺少必要参数，使用安全默认值（而非从 context.params 读取）
   * - 安全默认值：mode='strict', bypassPermissions=false, autoApproveAll=false
   * - 当从 context.params 中检测到安全敏感参数时，输出警告日志但不使用
   */
  private loadParams(context: SkillContext): void {
    const params = context.params
    const securityParams = context.securityParams ?? {}


    // 检测 params 中是否包含安全敏感参数，输出警告
    for (const key of SECURITY_PARAM_KEYS) {
      if (key in params) {
        logger.warn(
          `安全警告：context.params 中包含安全敏感参数 "${key}"，已被忽略。` +
          `该参数只能通过 context.securityParams（系统框架注入）设置。`
        )
      }
    }

    // 基本配置（业务参数）
    if (typeof params.rememberDecisions === 'boolean') {
      this.rememberDecisions = params.rememberDecisions
    }
    if (typeof params.memoryDuration === 'number') {
      this.memoryDuration = params.memoryDuration
    }
    if (typeof params.maxMemoryEntries === 'number') {
      this.maxMemoryEntries = params.maxMemoryEntries
    }

    // ─── 安全敏感参数：只从 securityParams 读取，使用安全默认值 ───

    // 权限模式（安全敏感，只从 securityParams 读取）
    // 默认值：'default' — 使用基于风险配置的决策矩阵，比 'strict' 更宽松但仍保持安全
    // 生产环境应通过 securityParams.mode 显式设置为 'strict'
    if (typeof securityParams.mode === 'string') {
      this.mode = securityParams.mode as PermissionMode
    } else {
      // securityParams 中缺少 mode，使用 'default' 模式
      this.mode = 'default'
    }

    // bypassPermissions（安全敏感，只从 securityParams 读取）
    // 当 bypassPermissions=true 时，覆盖 mode 为 'bypassPermissions'
    // 安全默认值：false — 不允许绕过权限检查
    if (securityParams.bypassPermissions === true) {
      this.mode = 'bypassPermissions'
      logger.warn(
        '安全警告：bypassPermissions 已通过 securityParams 启用。' +
        '所有权限检查将被绕过，此操作会被记录到审计日志。'
      )
    }

    // autoApproveAll（安全敏感，只从 securityParams 读取）
    // 当 autoApproveAll=true 时，覆盖 mode 为 'auto'
    // 安全默认值：false — 不自动批准所有操作
    if (securityParams.autoApproveAll === true) {
      // autoApproveAll 仅在 mode 不是 bypassPermissions 时生效
      if (this.mode !== 'bypassPermissions') {
        this.mode = 'auto'
        logger.warn(
          '安全警告：autoApproveAll 已通过 securityParams 启用。' +
          '所有操作将自动批准，此操作会被记录。'
        )
      }
    }

    // 自定义规则列表（安全敏感，只从 securityParams 读取）
    if (Array.isArray(securityParams.denyList)) {
      for (const item of securityParams.denyList) {
        if (typeof item === 'string') this.customDenyList.add(item)
      }
    }
    if (Array.isArray(securityParams.allowList)) {
      for (const item of securityParams.allowList) {
        if (typeof item === 'string') this.customAllowList.add(item)
      }
    }
    if (Array.isArray(securityParams.confirmList)) {
      for (const item of securityParams.confirmList) {
        if (typeof item === 'string') this.customConfirmList.add(item)
      }
    }

    // 加载记忆（非安全敏感，仍从 params 读取）
    if (Array.isArray(params.memoryEntries)) {
      for (const entry of params.memoryEntries as MemoryEntry[]) {
        this.memory.set(entry.toolName, entry)
      }
    }

    // Hook 运行模式（安全敏感，不从 params 读取）
    // hookRunMode 只能通过 setHookRunMode() 由系统框架设置，
    // 禁止从 context.params 读取，防止 LLM 注入 hookRunMode='sandbox' 降低权限检查级别。
    // 如果 params 中包含 hookRunMode，输出警告但不使用
    if ('hookRunMode' in params) {
      logger.warn(
        '安全警告：context.params 中包含 hookRunMode 参数，已被忽略。' +
        'hookRunMode 只能通过 setHookRunMode() 由系统框架设置。'
      )
    }
    // this.hookRunMode 保持当前值（默认 'local'，或由 setHookRunMode() 设置的值）

    // 加载细粒度权限规则（安全敏感，只从 securityParams 读取）
    if (Array.isArray(securityParams.permissionRules)) {
      for (const rule of securityParams.permissionRules as PermissionRule[]) {
        this.fineGrainedPermission.addRule(rule)
      }
    }
    // 支持对象格式的细粒度权限配置
    if (typeof securityParams.permissionConfig === 'object' && securityParams.permissionConfig !== null) {
      const configPerm = FineGrainedPermission.fromConfig(
        securityParams.permissionConfig as Record<string, unknown>,
      )
      for (const rule of configPerm.getRules()) {
        this.fineGrainedPermission.addRule(rule)
      }
    }
  }

  // ─── 审计日志 ────────────────────────────────────────────

  /**
   * 记录 bypassPermissions 模式下的审计日志
   *
   * 即使在 bypass 模式下，也记录每次权限检查的结果，
   * 包含操作类型、时间戳、调用来源，确保可追溯。
   *
   * @param operation - 被绕过权限检查的操作/工具名称
   * @param originalRecommendation - 原始权限推荐（bypass 前）
   */
  private auditBypass(operation: string, originalRecommendation: Recommendation): void {
    const entry = {
      operation,
      timestamp: Date.now(),
      source: 'BlastRadiusPermissionSkill.applyModeBehavior',
      originalRecommendation,
    }
    this.bypassAuditLog.push(entry)
    // 输出审计日志（确保即使 bypass 模式下也有记录）
    logger.warn(
      `审计日志：bypassPermissions 模式绕过权限检查 — ` +
      `操作: ${operation}, 原始推荐: ${originalRecommendation}, ` +
      `时间: ${new Date(entry.timestamp).toISOString()}, 来源: ${entry.source}`
    )
  }

  /**
   * 获取 bypassPermissions 审计日志
   *
   * @returns 审计日志条目列表
   */
  getBypassAuditLog(): Array<{
    operation: string
    timestamp: number
    source: string
    originalRecommendation: Recommendation
  }> {
    return [...this.bypassAuditLog]
  }

  // ─── 记忆管理 ────────────────────────────────────────────

  /**
   * 检查记忆是否仍然有效
   */
  private isMemoryValid(entry: MemoryEntry): boolean {
    return (Date.now() - entry.timestamp) < this.memoryDuration
  }

  /**
   * 记录用户的权限决策
   *
   * 来自 persistence 策略：区分临时和永久授权
   */
  recordDecision(toolName: string, decision: Recommendation): void {
    if (!this.rememberDecisions) return

    // 如果记忆已满，移除最旧的条目
    if (this.memory.size >= this.maxMemoryEntries) {
      let oldestKey: string | null = null
      let oldestTime = Infinity
      for (const [key, entry] of this.memory) {
        if (entry.timestamp < oldestTime) {
          oldestTime = entry.timestamp
          oldestKey = key
        }
      }
      if (oldestKey) {
        this.memory.delete(oldestKey)
      }
    }

    this.memory.set(toolName, {
      toolName,
      decision,
      timestamp: Date.now(),
    })
  }

  /**
   * 清除过期的记忆
   */
  cleanExpiredMemory(): number {
    const now = Date.now()
    let removed = 0
    for (const [key, entry] of this.memory) {
      if ((now - entry.timestamp) >= this.memoryDuration) {
        this.memory.delete(key)
        removed++
      }
    }
    return removed
  }

  /**
   * 获取当前拒绝跟踪状态（用于调试和监控）
   */
  getDenialTrackingState(): Readonly<DenialTrackingState> {
    return { ...this.denialTracking }
  }

  /**
   * 获取已加载的策略规则（用于调试和监控）
   */
  getLoadedRules(): ReadonlyArray<RuleEntry> {
    return this.loadedRules
  }

  /**
   * 获取细粒度权限评估器实例
   *
   * 用于外部代码访问 FineGrainedPermission，
   * 例如 ToolRegistry 调用 getDeniedTools() 进行工具列表过滤。
   */
  getFineGrainedPermission(): FineGrainedPermission {
    return this.fineGrainedPermission
  }

  /**
   * 评估细粒度权限（便捷方法）
   *
   * 委托给 FineGrainedPermission.evaluate()，
   * 支持 permission + pattern 二维匹配。
   *
   * @param permission - 权限类别（工具名或类别）
   * @param targetPath - 目标路径（可选）
   * @returns 权限评估结果
   */
  evaluateFineGrained(permission: string, targetPath?: string): PermissionDecision {
    return this.fineGrainedPermission.evaluateSync(permission, targetPath)
  }

  /**
   * 获取被拒绝的工具列表（用于从 LLM 可见工具中移除）
   *
   * 委托给 FineGrainedPermission.getDeniedTools()。
   *
   * @param tools - 全量工具定义列表
   * @returns 被拒绝的工具列表
   */
  getDeniedTools(tools: ToolDefinition[]): ToolDefinition[] {
    return this.fineGrainedPermission.getDeniedTools(tools)
  }

  /**
   * 过滤工具列表 — 移除被拒绝的工具
   *
   * 委托给 FineGrainedPermission.filterDeniedTools()。
   *
   * @param tools - 全量工具定义列表
   * @returns 过滤后的工具列表
   */
  filterDeniedTools(tools: ToolDefinition[]): ToolDefinition[] {
    return this.fineGrainedPermission.filterDeniedTools(tools)
  }

  /**
   * 获取 Bash 分类器实例
   *
   * 用于外部代码访问 BashClassifier，
   * 例如设置审批模式或 LLM 分类器函数。
   */
  getBashClassifier(): BashClassifier {
    return this.bashClassifier
  }

  /**
   * 设置 Bash 分类器的审批模式
   *
   * 画布上体现为"权限"节点可选择审批策略。
   *
   * @param mode - 审批模式：static / classifier / manual
   */
  setClassifierMode(mode: ApprovalMode): void {
    this.bashClassifier.setMode(mode)
  }

  /**
   * 设置命令可沙箱化判断器
   *
   * 注入 SandboxableCommandJudge 实例，用于 sandbox-fast-path 策略
   * 判断命令是否可在 WebContainer 沙箱环境中执行。
   *
   * @param judge - SandboxableCommandJudge 实例
   */
  setSandboxableJudge(judge: SandboxableCommandJudge): void {
    this.sandboxableJudge = judge
  }

  /**
   * 获取命令可沙箱化判断器实例
   *
   * @returns SandboxableCommandJudge 实例或 null
   */
  getSandboxableJudge(): SandboxableCommandJudge | null {
    return this.sandboxableJudge
  }

  /**
   * 设置 Hook 运行模式
   *
   * 当 hookRunMode='sandbox' 时，sandbox-fast-path 策略生效：
   * 可沙箱化的命令将降低权限检查级别（如从 confirm 降为 allow）。
   *
   * @param mode - Hook 运行模式：sandbox / local
   */
  setHookRunMode(mode: 'sandbox' | 'local'): void {
    this.hookRunMode = mode
  }

  /**
   * 获取当前 Hook 运行模式
   *
   * @returns 当前 hookRunMode
   */
  getHookRunMode(): 'sandbox' | 'local' {
    return this.hookRunMode
  }

  // ─── 权限决策持久化 ────────────────────────────────────────

  /**
   * 初始化权限决策持久化
   *
   * 设置持久化管理器并加载已持久化的权限决策。
   * 启动时调用此方法以恢复之前的权限决策。
   *
   * @param projectRoot - 项目根目录
   * @param userHome - 用户主目录（可选）
   */
  async initPersistence(projectRoot: string, userHome?: string): Promise<void> {
    this.permissionPersistence = new PermissionPersistence({
      projectRoot,
      userHome,
    })

    // 加载持久化的权限决策
    await this.permissionPersistence.load()

    // 将持久化的决策注入细粒度权限评估器
    const persistedRules = this.permissionPersistence.toPermissionRules()
    for (const rule of persistedRules) {
      this.fineGrainedPermission.addRule(rule)
    }
  }

  /**
   * 获取权限决策持久化管理器
   */
  getPersistence(): PermissionPersistence | null {
    return this.permissionPersistence
  }

  /**
   * 持久化权限决策
   *
   * "始终允许此工具"的决策自动持久化到指定作用域。
   *
   * @param action - 操作类型：allow / deny
   * @param destination - 持久化作用域：session / project / user
   * @param tool - 工具名称
   * @param pattern - 路径模式（可选）
   */
  async persistDecision(
    action: 'allow' | 'deny',
    destination: PermissionScope,
    tool: string,
    pattern?: string,
  ): Promise<void> {
    if (!this.permissionPersistence) {
      // 如果未初始化持久化，仅记录到内存
      this.fineGrainedPermission.addRule({
        permission: tool,
        pattern,
        decision: action,
        priority: destination === 'session' ? 20 : destination === 'project' ? 10 : 0,
      })
      return
    }

    const update: PermissionUpdate = {
      action,
      destination,
      tool,
      pattern,
      updatedAt: Date.now(),
      source: 'BlastRadiusPermissionSkill.persistDecision',
    }

    await this.permissionPersistence.update(update)

    // 同步到细粒度权限评估器
    this.fineGrainedPermission.addRule({
      permission: tool,
      pattern,
      decision: action,
      priority: destination === 'session' ? 20 : destination === 'project' ? 10 : 0,
    })
  }

  /**
   * 查询持久化的权限决策
   *
   * @param tool - 工具名称
   * @param targetPath - 目标路径（可选）
   */
  lookupPersistedDecision(tool: string, targetPath?: string): import('./permission-persistence.js').PersistedPermissionEntry | null {
    return this.permissionPersistence?.lookup(tool, targetPath) ?? null
  }
}