/**
 * 策略 Skill — 画布工作流中可替换、可进化的策略节点
 *
 * 设计原则：
 * 1. Skill 在每轮 Agent Loop 迭代顶部加载，不在流式中途替换
 * 2. Skill 只影响结果，不影响流式传输速度
 * 3. Skill 进化是离线的（任务后），不是在线的（运行时）
 */

/** Skill 唯一标识符 — kebab-case 字符串 */
export type SkillId = string

/** SkillId 格式校验正则：小写字母/数字开头，允许连字符，最长 64 字符 */
export const SKILL_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/

/** 系统保留前缀 — 用户 Skill 不允许使用此前缀 */
export const SYSTEM_RESERVED_PREFIX = 'system-'

/**
 * 校验 SkillId 格式合法性
 *
 * 实际实现在 skill-id-utils.ts 中，此处保留导出以保持向后兼容。
 *
 * @deprecated 请从 skill-id-utils 导入 isValidSkillId
 */
export { isValidSkillId } from '../skills/skill-id-utils.js'

/**
 * 技能执行上下文模式
 *
 * - inline: 在主线程内联执行（默认，向后兼容）
 * - fork: 在独立子 Agent 上下文中执行（适合复杂/长时间运行的技能）
 */
export type SkillExecutionContext = 'inline' | 'fork'

/**
 * 策略 Skill 接口
 *
 * 每个策略节点由一个 Skill 实现，可在任务间离线进化。
 * Skill 只在 Agent Loop 迭代顶部加载，不参与流式传输路径。
 */
export interface StrategySkill {
  /** Skill 唯一标识 */
  id: SkillId

  /** 当前版本号 */
  version: number

  /** 人类可读的描述（也供 LLM 理解 Skill 功能） */
  description: string

  /** 子资源路径（Progressive Disclosure：根文件精简，子资源按需加载） */
  subResources: string[]

  /** 执行上下文模式：inline（内联）或 fork（分叉到子 Agent），默认 inline */
  context?: SkillExecutionContext

  /**
   * 是否应该在当前上下文中执行此 Skill
   *
   * 可选方法，默认返回 true（即总是执行）。
   * 返回 false 时，Agent Loop 将跳过此 Skill 的执行，
   * 不产生事件记录，不写入 ExecutionLogStore。
   *
   * 适用场景：Skill 在大多数迭代中不需要执行（如上下文未超阈值时
   * 不需要压缩），通过此方法避免无意义的执行开销。
   *
   * @param context - Skill 执行上下文（与 execute() 接收的相同）
   * @returns true 表示需要执行，false 表示跳过
   */
  shouldExecute?(context: import('./context.js').SkillContext): boolean | Promise<boolean>

  /** 核心执行接口（支持异步，因为工具执行等操作需要异步调用） */
  execute(context: import('./context.js').SkillContext): import('./context.js').SkillResult | Promise<import('./context.js').SkillResult>

  /** 进化接口：诊断失败 */
  diagnose?(failure: import('./diagnosis.js').FailureLog): import('./diagnosis.js').Diagnosis | null

  /** 进化接口：生成修复 patch */
  patch?(diagnosis: import('./diagnosis.js').Diagnosis): import('./patch.js').SkillPatch

  /** 进化接口：验证 patch */
  validate?(patch: import('./patch.js').SkillPatch, heldOutLogs: import('./diagnosis.js').FailureLog[]): import('./patch.js').PatchValidation
}

/**
 * Skill 注册表 — 管理所有已加载的 Skill
 *
 * 负责加载、替换、查询 Skill 实例。
 * 替换操作只在任务前/后执行，不在流式中途替换。
 */
export interface SkillRegistry {
  /** 获取指定 Skill 的当前版本（P2-8: 不存在或已禁用时返回 null） */
  get(id: SkillId): StrategySkill | null

  /** 加载 Skill（从 markdown 文件或内存）（P2-8: 不存在或已禁用时返回 null） */
  load(id: SkillId): Promise<StrategySkill | null>

  /** 替换 Skill（任务前/后，不在流式中途）
   * P0-C 修复：改为异步方法，使用 Mutex 保护，防止与 loadAll()/reloadAll() 并发修改 skills Map
   */
  replace(id: SkillId, skill: StrategySkill): Promise<void>

  /** 获取所有 Skill 的当前状态 */
  list(): Map<SkillId, StrategySkill>
}

// ─── 参数调优类型 ──────────────────────────────────────────

/**
 * Skill 可调参数声明
 *
 * 描述一个 Skill 暴露的可调参数，包含当前值、默认值、
 * 值范围约束、调优策略和调优历史。
 *
 * 调优策略：
 * - incremental: 在当前值基础上按步长增减，适用于数值型参数
 * - binary-search: 在 [min, max] 范围内二分查找最优值
 * - grid-search: 遍历预定义的候选值列表，适用于枚举型参数
 */
export interface TunableParameter {
  /** 参数名称 */
  name: string
  /** 参数描述 */
  description: string
  /** 参数类型 */
  type: 'number' | 'string' | 'boolean' | 'enum'
  /** 当前值 */
  currentValue: unknown
  /** 默认值 */
  defaultValue: unknown
  /** 值范围约束 */
  constraints: {
    min?: number
    max?: number
    allowedValues?: unknown[]
    step?: number
  }
  /** 调优策略 */
  tuningStrategy: 'incremental' | 'binary-search' | 'grid-search'
  /** 调优历史 */
  history: Array<{
    value: unknown
    timestamp: number
    feedbackScore: number
  }>
}

/**
 * 可调参数 Skill 接口
 *
 * 扩展 StrategySkill，增加参数调优能力。
 * Skill 通过 getTunableParameters() 暴露可调参数，
 * 通过 setParameterValue() 接受参数值变更。
 *
 * 这两个方法均为可选，未实现时 ParameterTuner 将跳过该 Skill。
 */
export interface TunableSkill extends StrategySkill {
  /** 获取可调参数列表 */
  getTunableParameters?(): TunableParameter[]
  /** 设置参数值 */
  setParameterValue?(name: string, value: unknown): void
}