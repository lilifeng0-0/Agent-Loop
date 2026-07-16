/**
 * PromptComposer — Cache-First 提示词组装器
 *
 * 核心职责：
 * 1. 在会话初始化时一次性组装系统提示词（aggressive 模式下不可变）
 * 2. 将动态内容（记忆更新、Hook 上下文、Plan Mode 等）注入到用户消息前缀
 * 3. 保证系统提示词的字节级稳定性，最大化 DeepSeek 前缀缓存命中率
 *
 * 设计参考：Reasonix 的 Controller.Compose() 函数
 * - 不可变前缀：系统提示词 + 工具定义 + Skill 索引，整个会话永远不动
 * - 仅追加日志：对话历史只在末尾追加新内容
 * - 动态内容通过用户消息前缀传递，不修改系统提示词
 *
 * @module engine/prompt-composer
 */

import { createLogger } from '../utils/logger.js'
import { shortHash } from '../utils/hash.js'

const logger = createLogger('PromptComposer')

// ─── 类型定义 ─────────────────────────────────────────

/** 缓存模式 */
export type CacheMode = 'balanced' | 'aggressive'

/** PromptComposer 构造选项 */
export interface PromptComposerOptions {
  /** 缓存模式，默认 'balanced' */
  cacheMode?: CacheMode
  /** 初始系统提示词 */
  initialSystemPrompt: string
}

/** compose() 方法的选项 */
export interface ComposeOptions {
  /** 用户原始输入文本 */
  text: string
  /** 记忆更新列表 */
  memoryNotes?: string[]
  /** 后台作业完成通知 */
  backgroundJobNote?: string
  /** Hook 上下文 */
  hookContext?: string
  /** 是否处于 Plan Mode */
  planMode?: boolean
  /** 响应语言偏好 */
  responseLanguage?: string
  /** 推理语言偏好 */
  reasoningLanguage?: string
  /** 活跃目标 */
  activeGoal?: string
}


// ─── PromptComposer 类 ─────────────────────────────────────────

/**
 * PromptComposer — Cache-First 提示词组装器
 *
 * 核心思路：
 * - 系统提示词在会话初始化时一次性组装，之后不可变（aggressive 模式）
 * - 会话中的动态内容（记忆更新、Hook 上下文、后台作业、Plan Mode）
 *   通过用户消息前缀注入，而非修改系统提示词
 * - balanced 模式下允许低频重建系统提示词
 *
 * 这保证了系统提示词的字节级稳定性，最大化 DeepSeek 前缀缓存命中率。
 */
export class PromptComposer {
  /** 缓存模式 */
  private cacheMode: CacheMode
  /** 稳定的系统提示词（aggressive 模式下不可变） */
  private stableSystemPrompt: string
  /** 排队中的记忆更新（下一轮 compose 时注入到用户消息前缀） */
  private pendingMemoryNotes: string[] = []
  /** 当前 Plan Mode 状态 */
  private planMode: boolean = false
  /** 响应语言偏好 */
  private responseLanguage: string = ''
  /** 推理语言偏好 */
  private reasoningLanguage: string = ''
  /** 活跃目标 */
  private activeGoal: string = ''
  /** 前缀重建次数（balanced 模式下递增） */
  private prefixRebuildCount: number = 0
  /** 当前前缀哈希（用于检测系统提示词变化） */
  private lastPrefixHash: string

  constructor(options: PromptComposerOptions) {
    this.cacheMode = options.cacheMode ?? 'balanced'
    this.stableSystemPrompt = options.initialSystemPrompt
    this.lastPrefixHash = shortHash(options.initialSystemPrompt)

    logger.info('PromptComposer 初始化', {
      cacheMode: this.cacheMode,
      prefixHash: this.lastPrefixHash,
      promptLength: this.stableSystemPrompt.length,
    })
  }

  /**
   * 获取当前稳定的系统提示词
   *
   * 该方法返回的系统提示词在 aggressive 模式下不会变化，
   * 保证 DeepSeek 前缀缓存可以命中。
   *
   * @returns 当前系统提示词
   */
  getSystemPrompt(): string {
    return this.stableSystemPrompt
  }

  /**
   * 组装用户消息
   *
   * 将动态内容（记忆更新、Plan Mode、语言偏好等）注入到用户消息前缀，
   * 而不是修改系统提示词。这样系统提示词保持不变，前缀缓存可以命中。
   *
   * 注入优先级（从上到下，最先生效的最外层）：
   * 1. 活跃目标（active-goal）— 最高优先级，确保 LLM 始终关注当前目标
   * 2. Plan Mode 标记 — 只读模式提示
   * 3. 语言偏好 — 响应语言和推理语言
   * 4. 记忆更新 — 会话中期的记忆变更，不触碰系统提示词
   * 5. 后台作业完成通知
   * 6. Hook 上下文
   *
   * @param options - 组装选项
   * @returns 注入动态内容后的用户消息
   */
  compose(options: ComposeOptions): string {
    let text = options.text

    // 1. 活跃目标注入（最高优先级）
    if (this.activeGoal || options.activeGoal) {
      const goal = options.activeGoal ?? this.activeGoal
      text = `<active-goal>\n${goal}\n</active-goal>\n\n${text}`
    }

    // 2. Plan Mode 标记注入
    if (this.planMode || options.planMode) {
      text = `[Plan mode — read-only. Explore the codebase first. Before planning, present a LAYERED plan as your reply and stop — do not write files, edit, or run side-effecting bash.]\n\n${text}`
    }

    // 3. 语言偏好注入
    if (options.responseLanguage && options.responseLanguage !== 'auto') {
      text = `<response-language>${options.responseLanguage}</response-language>\n${text}`
    }
    if (options.reasoningLanguage && options.reasoningLanguage !== 'auto') {
      text = `<reasoning-language>${options.reasoningLanguage}</reasoning-language>\n${text}`
    }

    // 4. 记忆更新注入（会话中期的记忆变更，不触碰系统提示词）
    const notes = [...this.pendingMemoryNotes, ...(options.memoryNotes ?? [])]
    this.pendingMemoryNotes = []
    if (notes.length > 0) {
      const noteBlock = notes.map(n => `- ${n}`).join('\n')
      text = `<memory-update>\nThe following project-memory changes were just made and apply from now on:\n${noteBlock}\n</memory-update>\n\n${text}`
    }

    // 5. 后台作业完成通知注入
    if (options.backgroundJobNote) {
      text = `<background-jobs>\n${options.backgroundJobNote}\n</background-jobs>\n\n${text}`
    }

    // 6. Hook 上下文注入
    if (options.hookContext) {
      text = `<hook-context>${options.hookContext}</hook-context>\n\n${text}`
    }

    logger.debug('用户消息组装完成', {
      hasActiveGoal: !!(this.activeGoal || options.activeGoal),
      planMode: this.planMode || !!options.planMode,
      memoryNotes: notes.length,
      hasBackgroundJob: !!options.backgroundJobNote,
      hasHookContext: !!options.hookContext,
      resultLength: text.length,
    })

    return text
  }

  /**
   * 请求重建系统提示词
   *
   * aggressive 模式下拒绝重建（除非 force=true），保持缓存稳定。
   * balanced 模式下允许重建，但会增加 prefixRebuildCount。
   *
   * @param newSystemPrompt - 新的系统提示词
   * @param force - 是否强制重建（即使 aggressive 模式也允许）
   * @returns 是否成功重建
   */
  requestRebuild(newSystemPrompt: string, force?: boolean): boolean {
    if (this.cacheMode === 'aggressive' && !force) {
      // aggressive 模式下拒绝重建，保持缓存稳定
      logger.warn('aggressive 模式下拒绝重建系统提示词', {
        force: !!force,
        currentHash: this.lastPrefixHash,
      })
      return false
    }

    const oldHash = this.lastPrefixHash
    this.stableSystemPrompt = newSystemPrompt
    this.prefixRebuildCount++
    this.lastPrefixHash = shortHash(newSystemPrompt)

    logger.info('系统提示词已重建', {
      cacheMode: this.cacheMode,
      force: !!force,
      oldHash,
      newHash: this.lastPrefixHash,
      rebuildCount: this.prefixRebuildCount,
    })

    return true
  }

  /**
   * 设置 Plan Mode
   *
   * 不修改系统提示词，通过 compose() 注入到用户消息前缀。
   *
   * @param enabled - 是否启用 Plan Mode
   */
  setPlanMode(enabled: boolean): void {
    const changed = this.planMode !== enabled
    this.planMode = enabled
    if (changed) {
      logger.info('Plan Mode 已变更', { enabled })
    }
  }

  /**
   * 排队记忆更新
   *
   * 记忆更新不会立即生效，而是在下一轮 compose() 时注入到用户消息前缀。
   * 这样避免了修改系统提示词，保持前缀缓存稳定。
   *
   * @param note - 记忆更新内容
   */
  enqueueMemoryNote(note: string): void {
    this.pendingMemoryNotes.push(note)
    logger.debug('记忆更新已排队', {
      note: note.slice(0, 80),
      pendingCount: this.pendingMemoryNotes.length,
    })
  }

  /**
   * 设置响应语言偏好
   *
   * @param language - 语言代码（如 'zh-CN', 'en', 'auto'）
   */
  setResponseLanguage(language: string): void {
    this.responseLanguage = language
    logger.debug('响应语言已设置', { language })
  }

  /**
   * 设置推理语言偏好
   *
   * @param language - 语言代码（如 'zh-CN', 'en', 'auto'）
   */
  setReasoningLanguage(language: string): void {
    this.reasoningLanguage = language
    logger.debug('推理语言已设置', { language })
  }

  /**
   * 设置活跃目标
   *
   * @param goal - 活跃目标描述，空字符串表示清除
   */
  setActiveGoal(goal: string): void {
    this.activeGoal = goal
    logger.debug('活跃目标已设置', { goal: goal.slice(0, 80) })
  }

  /**
   * 获取前缀重建次数
   *
   * 每次 requestRebuild() 成功时递增。
   * 可用于监控缓存失效频率。
   *
   * @returns 前缀重建次数
   */
  getPrefixRebuildCount(): number {
    return this.prefixRebuildCount
  }

  /**
   * 获取当前前缀哈希
   *
   * 用于检测系统提示词是否发生变化。
   *
   * @returns 16 字符的十六进制哈希值
   */
  getPrefixHash(): string {
    return this.lastPrefixHash
  }
}