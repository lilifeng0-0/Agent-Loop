// ============================================================================
// Skill 配置 Schema 定义
// 为每个 Skill 定义可配置项、类型、默认值、范围
//
// 动态注册改造：
// - 现有 17 个 SkillConfig 移入 BUILTIN_SKILL_DEFAULTS 映射表（兜底 fields 定义）
// - 新增 generateSkillConfigsFromEntries() 函数动态生成
// - getSkillConfig() 和 getSkillDefaults() 适配动态数据源
// ============================================================================

import type { SkillEntry } from '../store/useSkillRegistryStore'
import { useSkillRegistryStore } from '../store/useSkillRegistryStore'

/** 配置项类型 */
export type ConfigType = 'toggle' | 'select' | 'slider' | 'text' | 'textarea' | 'number'

/** 配置项定义 */
export interface ConfigField {
  /** 字段 key */
  key: string
  /** 显示标签 */
  label: string
  /** 类型 */
  type: ConfigType
  /** 默认值 */
  defaultValue: unknown
  /** 描述 */
  description?: string
  /** select 类型的选项 */
  options?: Array<{ label: string; value: unknown }>
  /** slider/number 类型的范围 */
  min?: number
  max?: number
  step?: number
  /** 单位（如 '%'、'ms'） */
  unit?: string
}

/** Skill 配置定义 */
export interface SkillConfig {
  /** Skill ID（对应 skillType，camelCase 格式） */
  skillType: string
  /** Skill 显示名称 */
  label: string
  /** Skill 描述 */
  description: string
  /** 可配置项列表 */
  fields: ConfigField[]
}

// ============================================================================
// 内置 Skill 默认配置（BUILTIN_SKILL_DEFAULTS）
// 作为内置 Skill 的兜底 fields 定义
// ============================================================================

/** 内置 Skill 默认配置映射表 — skillType → fields 定义 */
export const BUILTIN_SKILL_DEFAULTS: Record<string, ConfigField[]> = {
  // --- 新架构 Skill ---
  promptAssembly: [
    { key: 'enableIntro', label: 'Intro Section', type: 'toggle', defaultValue: true, description: '身份定义与安全指令' },
    { key: 'enableSystem', label: 'System Section', type: 'toggle', defaultValue: true, description: '工具权限与钩子规则' },
    { key: 'enableDoingTasks', label: 'Doing Tasks Section', type: 'toggle', defaultValue: true, description: '任务执行规则' },
    { key: 'enableActions', label: 'Actions Section', type: 'toggle', defaultValue: true, description: '爆炸半径感知' },
    { key: 'enableUsingTools', label: 'Using Tools Section', type: 'toggle', defaultValue: true, description: '工具使用优先级' },
    { key: 'enableToneStyle', label: 'Tone & Style Section', type: 'toggle', defaultValue: true, description: '输出风格' },
    { key: 'enableOutputEfficiency', label: 'Output Efficiency Section', type: 'toggle', defaultValue: true, description: '输出效率' },
    { key: 'enableSessionGuidance', label: 'Session Guidance', type: 'toggle', defaultValue: true, description: 'Agent/Skill/验证智能体指导' },
    { key: 'enableMcpInstructions', label: 'MCP Instructions', type: 'toggle', defaultValue: true, description: 'MCP 服务器指令' },
    { key: 'enableScratchpad', label: 'Scratchpad', type: 'toggle', defaultValue: false, description: '临时文件目录' },
    { key: 'enableProactive', label: 'Proactive Mode', type: 'toggle', defaultValue: false, description: '自主运行模式' },
    { key: 'customAppend', label: '自定义追加', type: 'textarea', defaultValue: '', description: '追加到系统提示词末尾的自定义文本' },
  ],
  promptCache: [
    { key: 'enableCache', label: '启用缓存', type: 'toggle', defaultValue: true, description: '使用静态/动态边界分割缓存' },
    { key: 'globalCacheScope', label: '全局缓存范围', type: 'toggle', defaultValue: false, description: '跨会话共享缓存前缀' },
    { key: 'cacheBreakDetection', label: '缓存断裂检测', type: 'toggle', defaultValue: true, description: '检测缓存命中失败' },
  ],
  contextHygiene: [
    { key: 'compactionThreshold', label: '压缩阈值', type: 'slider', defaultValue: 70, min: 30, max: 95, step: 5, unit: '%', description: 'token 使用量超过此阈值时触发压缩' },
    { key: 'emergencyThreshold', label: '紧急阈值', type: 'slider', defaultValue: 90, min: 60, max: 99, step: 5, unit: '%', description: '紧急压缩阈值' },
    { key: 'preserveRecentTurns', label: '保留最近轮数', type: 'number', defaultValue: 3, min: 1, max: 20, description: '压缩时保留的最近对话轮数' },
    { key: 'preserveToolResults', label: '保留工具结果', type: 'toggle', defaultValue: true, description: '压缩时保留最近的工具调用结果' },
  ],
  skillWorkflow: [
    { key: 'maxSkillCommands', label: '最大 Skill 数', type: 'number', defaultValue: 20, min: 1, max: 100, description: 'Skill 命令列表上限' },
    { key: 'blockingInvocation', label: '阻塞调用', type: 'toggle', defaultValue: true, description: 'Skill 调用默认阻塞' },
  ],
  behaviorInstitution: [
    { key: 'enableDoRules', label: 'Do 规则', type: 'toggle', defaultValue: true, description: '注入"应该做"规则到系统提示词' },
    { key: 'enableDontRules', label: "Don't 规则", type: 'toggle', defaultValue: true, description: '注入"不应该做"规则到系统提示词' },
    { key: 'enableEscalationTriggers', label: '升级触发器', type: 'toggle', defaultValue: true, description: '定义何时升级到用户确认' },
    { key: 'honestyRequirement', label: '诚实要求', type: 'toggle', defaultValue: true, description: '不谎报测试结果' },
    { key: 'customRules', label: '自定义规则', type: 'textarea', defaultValue: '', description: "追加自定义 do/don't 规则（每行一条，以 DO: 或 DONT: 开头）" },
  ],
  blastRadiusPermission: [
    {
      key: 'defaultMode',
      label: '默认权限模式',
      type: 'select',
      defaultValue: 'default',
      options: [
        { label: '默认（按工具类型）', value: 'default' },
        { label: '宽松（自动允许更多）', value: 'permissive' },
        { label: '严格（需确认更多）', value: 'strict' },
      ],
      description: '权限评估的默认模式',
    },
    {
      key: 'bashPermission',
      label: 'Bash 命令权限',
      type: 'select',
      defaultValue: 'confirm',
      options: [
        { label: '自动允许', value: 'allow' },
        { label: '需确认', value: 'confirm' },
        { label: '拒绝', value: 'deny' },
      ],
    },
    {
      key: 'fileWritePermission',
      label: '文件写入权限',
      type: 'select',
      defaultValue: 'confirm',
      options: [
        { label: '自动允许', value: 'allow' },
        { label: '需确认', value: 'confirm' },
        { label: '拒绝', value: 'deny' },
      ],
    },
    {
      key: 'fileDeletePermission',
      label: '文件删除权限',
      type: 'select',
      defaultValue: 'deny',
      options: [
        { label: '自动允许', value: 'allow' },
        { label: '需确认', value: 'confirm' },
        { label: '拒绝', value: 'deny' },
      ],
    },
    {
      key: 'gitPushPermission',
      label: 'Git Push 权限',
      type: 'select',
      defaultValue: 'deny',
      options: [
        { label: '自动允许', value: 'allow' },
        { label: '需确认', value: 'confirm' },
        { label: '拒绝', value: 'deny' },
      ],
    },
  ],
  hookGovernance: [
    { key: 'hookTimeout', label: '钩子超时', type: 'number', defaultValue: 5000, min: 1000, max: 30000, step: 1000, unit: 'ms', description: '钩子执行超时时间' },
    { key: 'nonFatalErrors', label: '非致命错误', type: 'toggle', defaultValue: true, description: '钩子失败不阻塞主流程' },
    { key: 'hookCannotBypassPermission', label: '钩子不可绕过权限', type: 'toggle', defaultValue: true, description: '钩子不能修改权限决策' },
  ],
  toolRuntimePipeline: [
    { key: 'enableInputValidation', label: '输入验证', type: 'toggle', defaultValue: true, description: '验证工具输入参数' },
    { key: 'enablePreHooks', label: '前置钩子', type: 'toggle', defaultValue: true, description: '执行前置钩子' },
    { key: 'enablePostHooks', label: '后置钩子', type: 'toggle', defaultValue: true, description: '执行后置钩子' },
    { key: 'enableErrorClassification', label: '错误分类', type: 'toggle', defaultValue: true, description: '对工具错误进行分类' },
    { key: 'toolTimeout', label: '工具超时', type: 'number', defaultValue: 120000, min: 10000, max: 600000, step: 10000, unit: 'ms', description: '单个工具调用超时' },
  ],
  multiAgentOrchestration: [
    { key: 'maxSubAgents', label: '最大子智能体数', type: 'number', defaultValue: 5, min: 1, max: 20, description: '同时运行的最大子智能体数量' },
    { key: 'autoDelegate', label: '自动委派', type: 'toggle', defaultValue: false, description: '自动将任务委派给子智能体' },
    { key: 'recordTranscripts', label: '记录转录', type: 'toggle', defaultValue: true, description: '记录子智能体的完整对话' },
  ],
  agentLifecycle: [
    { key: 'contextTrimRatio', label: '上下文裁剪比例', type: 'slider', defaultValue: 50, min: 10, max: 90, step: 10, unit: '%', description: '子智能体继承的上下文比例' },
    { key: 'autoCleanup', label: '自动清理', type: 'toggle', defaultValue: true, description: '子智能体完成后自动清理资源' },
  ],
  mcpIntegration: [
    { key: 'connectionTimeout', label: '连接超时', type: 'number', defaultValue: 10000, min: 1000, max: 60000, step: 1000, unit: 'ms', description: 'MCP 服务器连接超时' },
    { key: 'enableDeltaMode', label: '增量模式', type: 'toggle', defaultValue: true, description: 'MCP 指令增量更新（避免缓存失效）' },
    { key: 'autoReconnect', label: '自动重连', type: 'toggle', defaultValue: true, description: 'MCP 连接断开时自动重连' },
  ],
  verificationAgent: [
    { key: 'autoVerify', label: '自动验证', type: 'toggle', defaultValue: false, description: '非平凡实现自动触发验证' },
    { key: 'verificationThreshold', label: '验证阈值', type: 'number', defaultValue: 3, min: 1, max: 10, description: '编辑文件数超过此值时触发验证' },
    {
      key: 'strictness',
      label: '验证严格度',
      type: 'select',
      defaultValue: 'normal',
      options: [
        { label: '宽松', value: 'lenient' },
        { label: '正常', value: 'normal' },
        { label: '严格', value: 'strict' },
      ],
    },
    { key: 'runBuild', label: '运行构建', type: 'toggle', defaultValue: true, description: '验证时运行构建检查' },
    { key: 'runTests', label: '运行测试', type: 'toggle', defaultValue: true, description: '验证时运行测试' },
  ],

  // --- 旧架构 Skill ---
  compress: [
    { key: 'budgetThreshold', label: '预算阈值', type: 'number', defaultValue: 30000, min: 10000, max: 100000, step: 5000, unit: 'tokens', description: '工具结果持久化阈值' },
  ],
  errorRecovery: [
    { key: 'maxRetries', label: '最大重试次数', type: 'number', defaultValue: 3, min: 1, max: 10, description: '工具调用失败后的最大重试次数' },
    { key: 'retryDelay', label: '重试延迟', type: 'number', defaultValue: 1000, min: 0, max: 10000, step: 500, unit: 'ms', description: '重试之间的延迟' },
  ],
  toolExecution: [
    { key: 'parallelCalls', label: '并行调用', type: 'toggle', defaultValue: true, description: '允许并行调用多个工具' },
    { key: 'maxParallelCalls', label: '最大并行数', type: 'number', defaultValue: 5, min: 1, max: 20, description: '最大并行工具调用数' },
  ],
  systemPrompt: [
    { key: 'maxPromptLength', label: '最大提示词长度', type: 'number', defaultValue: 80000, min: 10000, max: 200000, step: 10000, unit: 'chars', description: '系统提示词最大长度' },
  ],
  permission: [
    {
      key: 'defaultPermission',
      label: '默认权限',
      type: 'select',
      defaultValue: 'confirm',
      options: [
        { label: '允许', value: 'allow' },
        { label: '需确认', value: 'confirm' },
        { label: '拒绝', value: 'deny' },
      ],
    },
  ],
  postProcess: [
    { key: 'stripThinkingTags', label: '移除思考标签', type: 'toggle', defaultValue: true, description: '移除 <thinking> 标签' },
  ],

  // --- prompt-optimize ---
  promptOptimize: [
    { key: 'enableOptimization', label: '启用优化', type: 'toggle', defaultValue: true, description: '自动优化提示词' },
    { key: 'optimizationLevel', label: '优化级别', type: 'select', defaultValue: 'normal', options: [
      { label: '轻度', value: 'light' },
      { label: '正常', value: 'normal' },
      { label: '深度', value: 'deep' },
    ], description: '提示词优化深度' },
  ],
}

// ============================================================================
// 动态配置生成
// ============================================================================

/**
 * 从 SkillEntry 列表动态生成 SkillConfig 数组
 *
 * 生成规则：
 * - 优先使用 manifest.fields
 * - 兜底使用 BUILTIN_SKILL_DEFAULTS 中的 fields
 * - skillType 使用 kebabToCamel 转换
 *
 * @param entries - Skill 注册条目列表
 * @returns SkillConfig 数组
 */
export function generateSkillConfigsFromEntries(entries: SkillEntry[]): SkillConfig[] {
  return entries
    .filter((e) => !e.disabled)
    .map((entry) => {
      const { manifest } = entry
      // subType 优先使用 entry.subType（后端 API 已计算），兜底使用 manifest.id
      const skillType = entry.subType ?? manifest.id

      // 优先使用 manifest.fields，兜底使用 BUILTIN_SKILL_DEFAULTS
      const fields = (manifest.fields && manifest.fields.length > 0)
        ? manifest.fields
        : (BUILTIN_SKILL_DEFAULTS[skillType] ?? [])

      return {
        skillType,
        label: manifest.label || manifest.id,
        description: manifest.description || '',
        fields,
      }
    })
}

// ============================================================================
// 向后兼容的静态配置（从 BUILTIN_SKILL_DEFAULTS 生成）
// ============================================================================

/** 所有 Skill 配置定义 — 从 BUILTIN_SKILL_DEFAULTS 静态生成，保持向后兼容 */
export const SKILL_CONFIGS: SkillConfig[] = Object.entries(BUILTIN_SKILL_DEFAULTS).map(
  ([skillType, fields]) => ({
    skillType,
    label: getLabelForSkillType(skillType),
    description: getDescriptionForSkillType(skillType),
    fields,
  }),
)

/** 按 skillType 查找配置的索引 */
const CONFIG_MAP = new Map<string, SkillConfig>(
  SKILL_CONFIGS.map((config) => [config.skillType, config]),
)

/** 动态配置缓存（避免每次调用重新生成） */
let dynamicConfigCache: Map<string, SkillConfig> | null = null


/** 获取动态配置映射 */
function getDynamicConfigMap(): Map<string, SkillConfig> {
  return dynamicConfigCache ?? CONFIG_MAP
}

/** 清除动态配置缓存（当 entries 变化时调用） */
export function invalidateDynamicConfigCache(): void {
  dynamicConfigCache = null
}

// ===== zustand 订阅初始化 =====

/** zustand 订阅取消函数 */
let unsubscribe: (() => void) | null = null

/**
 * 初始化 skill-configs 与 useSkillRegistryStore 的订阅关系
 *
 * 使用 zustand subscribe 替代 globalThis.__updateDynamicConfigCache__，
 * 当 entries 变更时自动更新动态配置缓存。
 * 应在应用入口（App.tsx 或 main.tsx）中调用一次。
 */
export function initSkillConfigsSubscription(): void {
  if (unsubscribe) return // 避免重复订阅

  unsubscribe = useSkillRegistryStore.subscribe((state) => {
    // entries 变更时更新动态配置缓存
    const configs = generateSkillConfigsFromEntries(state.entries)
    dynamicConfigCache = new Map(configs.map((c) => [c.skillType, c]))
  })
}

/**
 * 按 skillType 查找配置
 *
 * 优先从动态配置中查找，兜底使用静态配置。
 * 支持 kebab-case 自动转换为 camelCase 查找。
 */
export function getSkillConfig(skillType: string): SkillConfig | undefined {
  const dynamicMap = getDynamicConfigMap()
  // 先直接查找
  const result = dynamicMap.get(skillType) ?? CONFIG_MAP.get(skillType)
  if (result) return result

  // kebab-case → camelCase 转换后重试
  const camelCaseKey = kebabToCamel(skillType)
  if (camelCaseKey !== skillType) {
    return dynamicMap.get(camelCaseKey) ?? CONFIG_MAP.get(camelCaseKey)
  }
  return undefined
}

/**
 * 获取 Skill 的默认配置值
 *
 * 优先从动态配置中获取，兜底使用静态配置
 */
export function getSkillDefaults(skillType: string): Record<string, unknown> {
  const config = getSkillConfig(skillType)
  if (!config) return {}

  const defaults: Record<string, unknown> = {}
  for (const field of config.fields) {
    defaults[field.key] = field.defaultValue
  }
  return defaults
}

// ===== 辅助函数 =====

/** kebab-case 转 camelCase */
export function kebabToCamel(str: string): string {
  return str.replace(/-([a-z])/g, (_, c) => c.toUpperCase())
}

/** 根据 skillType 获取显示名称 */
function getLabelForSkillType(skillType: string): string {
  const labelMap: Record<string, string> = {
    promptAssembly: '提示词组装架构',
    promptCache: '提示词缓存经济学',
    contextHygiene: '上下文卫生系统',
    skillWorkflow: '技能工作流打包',
    behaviorInstitution: '行为制度化',
    blastRadiusPermission: '爆炸半径权限',
    hookGovernance: '钩子治理层',
    toolRuntimePipeline: '工具运行时管道',
    multiAgentOrchestration: '多智能体编排',
    agentLifecycle: '智能体生命周期管理',
    mcpIntegration: 'MCP 集成平面',
    verificationAgent: '验证智能体',
    compress: '压缩',
    errorRecovery: '错误恢复',
    toolExecution: '工具执行',
    systemPrompt: '系统提示',
    permission: '权限',
    postProcess: '消息后处理',
    promptOptimize: '提示词优化',
  }
  return labelMap[skillType] ?? skillType
}

/** 根据 skillType 获取描述 */
function getDescriptionForSkillType(skillType: string): string {
  const descMap: Record<string, string> = {
    promptAssembly: '动态组装与拼接提示词片段',
    promptCache: '缓存提示词以降低 token 成本',
    contextHygiene: '清理与维护上下文窗口质量',
    skillWorkflow: '将技能打包为可复用工作流',
    behaviorInstitution: '将行为规范制度化并强制执行',
    blastRadiusPermission: '限制操作的影响范围与权限边界',
    hookGovernance: '管理生命周期钩子的注册与执行',
    toolRuntimePipeline: '工具调用的运行时管道与调度',
    multiAgentOrchestration: '协调多个智能体协同工作',
    agentLifecycle: '管理智能体的创建、销毁与状态转换',
    mcpIntegration: 'Model Context Protocol 集成与通信',
    verificationAgent: '验证输出结果的质量与安全性',
    compress: '压缩上下文窗口',
    errorRecovery: '错误检测与恢复',
    toolExecution: '工具调用执行',
    systemPrompt: '系统提示词注入',
    permission: '权限检查与控制',
    postProcess: '消息后处理',
    promptOptimize: '优化提示词以提升 LLM 输出质量',
  }
  return descMap[skillType] ?? ''
}
