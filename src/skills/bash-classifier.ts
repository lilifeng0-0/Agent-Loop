/**
 * BashClassifier — Bash 命令安全分类器
 *
 * 使用 LLM 对 Bash 命令进行安全分类，支持三种审批模式：
 * - static：静态规则匹配（已知安全的命令模式）
 * - classifier：LLM 分类器（处理复杂命令模式）
 * - manual：人工审批（默认回退）
 *
 * 分类器可以自动允许已知安全的命令模式（如 ls, cat, git status），
 * 对未知或可疑命令回退到 LLM 分类或人工审批。
 *
 * 画布上体现为"权限"节点可选择审批策略。
 *
 * @module skills/bash-classifier
 */

// ─── 类型定义 ─────────────────────────────────────────────────

import { createLogger } from '../utils/logger.js'

const logger = createLogger('BashClassifier')

/** 审批模式 */
export type ApprovalMode = 'static' | 'classifier' | 'manual'

/** 分类结果 */
export type ClassificationLabel = 'safe' | 'suspicious' | 'dangerous' | 'unknown'

/** 分类器审批缓存条目 */
export interface ClassifierApprovalEntry {
  /** 命令模式（如 "ls", "git status", "npm test *"） */
  pattern: string
  /** 分类标签 */
  label: ClassificationLabel
  /** 审批决策 */
  decision: 'allow' | 'deny' | 'ask'
  /** 分类来源 */
  source: 'static' | 'classifier' | 'manual'
  /** 分类时间戳（毫秒） */
  classifiedAt: number
  /** 分类置信度（0-1，classifier 模式下有效） */
  confidence?: number
  /** 分类推理 */
  reasoning?: string
}

/** LLM 分类器调用接口 */
export interface LLMClassifierFn {
  /**
   * 调用 LLM 对命令进行安全分类
   *
   * @param command - 待分类的 Bash 命令
   * @returns 分类结果
   */
  (command: string): Promise<LLMClassificationResult>
}

/** LLM 分类结果 */
export interface LLMClassificationResult {
  /** 分类标签 */
  label: ClassificationLabel
  /** 置信度（0-1） */
  confidence: number
  /** 分类推理 */
  reasoning: string
}

/** BashClassifier 配置 */
export interface BashClassifierConfig {
  /** 审批模式，默认 'static' */
  mode?: ApprovalMode
  /** LLM 分类器函数（mode 为 classifier 时必须提供） */
  llmClassifier?: LLMClassifierFn
  /** 分类器审批缓存最大条目数，默认 500 */
  maxCacheSize?: number
  /** 缓存条目过期时间（毫秒），默认 3600000（1 小时） */
  cacheTtl?: number
  /** classifier 模式下自动允许的置信度阈值，默认 0.9 */
  autoAllowThreshold?: number
  /** classifier 模式下需要人工审批的置信度阈值，默认 0.5 */
  manualThreshold?: number
}

/** 分类器评估结果 */
export interface ClassifierDecision {
  /** 最终决策 */
  action: 'allow' | 'deny' | 'ask'
  /** 分类标签 */
  label: ClassificationLabel
  /** 分类来源 */
  source: 'static' | 'classifier' | 'manual'
  /** 置信度 */
  confidence: number
  /** 决策推理 */
  reasoning: string
  /** 匹配的缓存条目（如果有） */
  matchedEntry?: ClassifierApprovalEntry
}

// ─── 静态安全规则 ─────────────────────────────────────────────

/**
 * 已知安全的命令模式
 *
 * 这些命令是只读的、无副作用的，可以自动允许。
 * 模式支持通配符 * 匹配命令参数部分。
 */
const SAFE_COMMAND_PATTERNS: ReadonlyArray<{
  /** 命令模式（支持 * 通配符） */
  pattern: string
  /** 推理 */
  reasoning: string
}> = [
  // 文件查看
  { pattern: 'ls', reasoning: '列出目录内容，只读操作' },
  { pattern: 'ls *', reasoning: '列出目录内容（带参数），只读操作' },
  { pattern: 'cat', reasoning: '查看文件内容，只读操作' },
  { pattern: 'cat *', reasoning: '查看文件内容（带参数），只读操作' },
  { pattern: 'head', reasoning: '查看文件头部，只读操作' },
  { pattern: 'head *', reasoning: '查看文件头部（带参数），只读操作' },
  { pattern: 'tail', reasoning: '查看文件尾部，只读操作' },
  { pattern: 'tail *', reasoning: '查看文件尾部（带参数），只读操作' },
  { pattern: 'less', reasoning: '分页查看文件，只读操作' },
  { pattern: 'less *', reasoning: '分页查看文件（带参数），只读操作' },
  { pattern: 'more', reasoning: '分页查看文件，只读操作' },
  { pattern: 'more *', reasoning: '分页查看文件（带参数），只读操作' },

  // 系统信息
  { pattern: 'pwd', reasoning: '显示当前目录，只读操作' },
  { pattern: 'whoami', reasoning: '显示当前用户，只读操作' },
  { pattern: 'hostname', reasoning: '显示主机名，只读操作' },
  { pattern: 'uname', reasoning: '显示系统信息，只读操作' },
  { pattern: 'uname *', reasoning: '显示系统信息（带参数），只读操作' },
  { pattern: 'date', reasoning: '显示日期，只读操作' },
  { pattern: 'echo', reasoning: '输出文本，只读操作' },
  { pattern: 'echo *', reasoning: '输出文本（带参数），只读操作' },
  { pattern: 'env', reasoning: '显示环境变量，只读操作' },
  { pattern: 'printenv', reasoning: '显示环境变量，只读操作' },
  { pattern: 'printenv *', reasoning: '显示环境变量（带参数），只读操作' },
  { pattern: 'which', reasoning: '查找命令路径，只读操作' },
  { pattern: 'which *', reasoning: '查找命令路径（带参数），只读操作' },
  { pattern: 'where', reasoning: '查找命令路径，只读操作' },
  { pattern: 'where *', reasoning: '查找命令路径（带参数），只读操作' },
  { pattern: 'type', reasoning: '显示命令类型，只读操作' },
  { pattern: 'type *', reasoning: '显示命令类型（带参数），只读操作' },

  // Git 只读
  { pattern: 'git status', reasoning: '查看 Git 状态，只读操作' },
  { pattern: 'git status *', reasoning: '查看 Git 状态（带参数），只读操作' },
  { pattern: 'git log', reasoning: '查看 Git 日志，只读操作' },
  { pattern: 'git log *', reasoning: '查看 Git 日志（带参数），只读操作' },
  { pattern: 'git diff', reasoning: '查看 Git 差异，只读操作' },
  { pattern: 'git diff *', reasoning: '查看 Git 差异（带参数），只读操作' },
  { pattern: 'git branch', reasoning: '查看 Git 分支，只读操作' },
  { pattern: 'git branch *', reasoning: '查看/管理 Git 分支' },
  { pattern: 'git remote', reasoning: '查看 Git 远程仓库，只读操作' },
  { pattern: 'git remote *', reasoning: '查看/管理 Git 远程仓库' },
  { pattern: 'git show', reasoning: '查看 Git 提交详情，只读操作' },
  { pattern: 'git show *', reasoning: '查看 Git 提交详情（带参数），只读操作' },
  { pattern: 'git stash list', reasoning: '查看 Git 暂存列表，只读操作' },

  // 测试/构建
  { pattern: 'npm test', reasoning: '运行测试，影响有限' },
  { pattern: 'npm test *', reasoning: '运行测试（带参数），影响有限' },
  { pattern: 'npm run *', reasoning: '运行 npm 脚本，影响有限' },
  { pattern: 'npm list', reasoning: '列出 npm 包，只读操作' },
  { pattern: 'npm list *', reasoning: '列出 npm 包（带参数），只读操作' },
  { pattern: 'npm info *', reasoning: '查看 npm 包信息，只读操作' },
  { pattern: 'npx *', reasoning: '运行 npx 命令，影响有限' },
  { pattern: 'node *', reasoning: '运行 Node.js，影响有限' },
  { pattern: 'node --import *', reasoning: '运行 Node.js 测试，影响有限' },
  { pattern: 'pytest', reasoning: '运行 pytest 测试，影响有限' },
  { pattern: 'pytest *', reasoning: '运行 pytest 测试（带参数），影响有限' },
  { pattern: 'jest', reasoning: '运行 Jest 测试，影响有限' },
  { pattern: 'jest *', reasoning: '运行 Jest 测试（带参数），影响有限' },
  { pattern: 'cargo test', reasoning: '运行 Cargo 测试，影响有限' },
  { pattern: 'cargo test *', reasoning: '运行 Cargo 测试（带参数），影响有限' },
  { pattern: 'go test', reasoning: '运行 Go 测试，影响有限' },
  { pattern: 'go test *', reasoning: '运行 Go 测试（带参数），影响有限' },
  { pattern: 'dotnet test', reasoning: '运行 .NET 测试，影响有限' },
  { pattern: 'dotnet test *', reasoning: '运行 .NET 测试（带参数），影响有限' },
  { pattern: 'tsc', reasoning: 'TypeScript 编译检查，影响有限' },
  { pattern: 'tsc *', reasoning: 'TypeScript 编译检查（带参数），影响有限' },

  // 磁盘使用
  { pattern: 'df', reasoning: '查看磁盘空间，只读操作' },
  { pattern: 'df *', reasoning: '查看磁盘空间（带参数），只读操作' },
  { pattern: 'du', reasoning: '查看目录大小，只读操作' },
  { pattern: 'du *', reasoning: '查看目录大小（带参数），只读操作' },
  { pattern: 'wc', reasoning: '统计文件行数/字数，只读操作' },
  { pattern: 'wc *', reasoning: '统计文件行数/字数（带参数），只读操作' },
  { pattern: 'find *', reasoning: '搜索文件，只读操作' },
  { pattern: 'grep', reasoning: '搜索文本，只读操作' },
  { pattern: 'grep *', reasoning: '搜索文本（带参数），只读操作' },
  { pattern: 'rg', reasoning: 'ripgrep 搜索，只读操作' },
  { pattern: 'rg *', reasoning: 'ripgrep 搜索（带参数），只读操作' },
  { pattern: 'ag', reasoning: 'silver searcher 搜索，只读操作' },
  { pattern: 'ag *', reasoning: 'silver searcher 搜索（带参数），只读操作' },
]

/**
 * 危险命令模式
 *
 * 这些命令模式应被自动拒绝。
 */
const DANGEROUS_COMMAND_PATTERNS: ReadonlyArray<{
  /** 命令模式 */
  pattern: string
  /** 推理 */
  reasoning: string
}> = [
  { pattern: 'rm -rf /', reasoning: '递归强制删除根目录，极端危险' },
  { pattern: 'rm -rf /*', reasoning: '递归强制删除根目录下所有文件，极端危险' },
  { pattern: 'rm -rf ~', reasoning: '递归强制删除用户目录，极端危险' },
  { pattern: 'rm -rf ~/*', reasoning: '递归强制删除用户目录下所有文件，极端危险' },
  { pattern: ':(){ :|:& };:', reasoning: 'Fork 炸弹，极端危险' },
  { pattern: 'mkfs', reasoning: '格式化文件系统，极端危险' },
  { pattern: 'dd if=*', reasoning: 'dd 磁盘操作，可能破坏数据' },
  { pattern: 'format *', reasoning: '格式化磁盘，极端危险' },
  { pattern: 'del /s /q *', reasoning: 'Windows 递归强制删除，极端危险' },
  { pattern: 'shutdown', reasoning: '关闭系统' },
  { pattern: 'reboot', reasoning: '重启系统' },
  { pattern: 'wget *|*sh', reasoning: '下载并执行脚本，高度可疑' },
  { pattern: 'curl *|*sh', reasoning: '下载并执行脚本，高度可疑' },
  { pattern: 'chmod -R 777 /', reasoning: '递归修改根目录权限，极端危险' },
  { pattern: 'chown -R * /', reasoning: '递归修改根目录所有者，极端危险' },
]

// ─── BashClassifier 实现 ────────────────────────────────────────

/**
 * Bash 命令安全分类器
 *
 * 使用静态规则 + LLM 分类器对 Bash 命令进行安全分类，
 * 支持三种审批模式：static / classifier / manual。
 *
 * @example
 * ```typescript
 * const classifier = new BashClassifier({ mode: 'classifier', llmClassifier: myLLMFn })
 *
 * // 静态规则匹配
 * const result = await classifier.classify('git status')
 * // { action: 'allow', label: 'safe', source: 'static', ... }
 *
 * // LLM 分类
 * const result2 = await classifier.classify('some complex command | pipe')
 * // { action: 'ask', label: 'suspicious', source: 'classifier', ... }
 * ```
 */
export class BashClassifier {
  /** 审批模式 */
  private mode: ApprovalMode

  /** LLM 分类器函数 */
  private llmClassifier: LLMClassifierFn | null

  /** 分类器审批缓存 */
  private readonly classifierApprovals: Map<string, ClassifierApprovalEntry> = new Map()

  /** 缓存最大条目数 */
  private readonly maxCacheSize: number

  /** 缓存过期时间（毫秒） */
  private readonly cacheTtl: number

  /** 自动允许的置信度阈值 */
  private readonly autoAllowThreshold: number

  /** 需要人工审批的置信度阈值 */
  private readonly manualThreshold: number

  constructor(config: BashClassifierConfig = {}) {
    this.mode = config.mode ?? 'static'
    this.llmClassifier = config.llmClassifier ?? null
    this.maxCacheSize = config.maxCacheSize ?? 500
    this.cacheTtl = config.cacheTtl ?? 3600000
    this.autoAllowThreshold = config.autoAllowThreshold ?? 0.9
    this.manualThreshold = config.manualThreshold ?? 0.5
  }

  /**
   * 对 Bash 命令进行安全分类
   *
   * 分类流程：
   * 1. 检查缓存
   * 2. 静态规则匹配（safe/dangerous 模式）
   * 3. 如果 mode 为 classifier，调用 LLM 分类器
   * 4. 如果 mode 为 manual 或分类不确定，返回 ask
   *
   * @param command - Bash 命令
   * @returns 分类器决策
   */
  async classify(command: string): Promise<ClassifierDecision> {
    // 1. 检查缓存
    const cached = this.getCachedDecision(command)
    if (cached) {
      return cached
    }

    // 2. 静态规则匹配
    const staticResult = this.matchStaticRules(command)
    if (staticResult) {
      // 缓存结果
      this.cacheDecision(command, staticResult)
      return staticResult
    }

    // 3. classifier 模式：调用 LLM 分类器
    if (this.mode === 'classifier' && this.llmClassifier) {
      const classifierResult = await this.classifyWithLLM(command)
      this.cacheDecision(command, classifierResult)
      return classifierResult
    }

    // 4. manual 模式或无 LLM 分类器：返回 ask
    const manualResult: ClassifierDecision = {
      action: 'ask',
      label: 'unknown',
      source: 'manual',
      confidence: 0,
      reasoning: `命令 "${command}" 未匹配静态规则，需要人工审批`,
    }
    this.cacheDecision(command, manualResult)
    return manualResult
  }

  /**
   * 同步分类（仅使用静态规则和缓存，不支持 LLM 分类器）
   *
   * 适用于同步上下文中的快速分类。
   * 如果需要 LLM 分类器支持，请使用异步 classify() 方法。
   *
   * @param command - Bash 命令
   * @returns 分类器决策，如果需要 LLM 分类则返回 null
   */
  classifySync(command: string): ClassifierDecision | null {
    // 1. 检查缓存
    const cached = this.getCachedDecision(command)
    if (cached) {
      return cached
    }

    // 2. 静态规则匹配
    const staticResult = this.matchStaticRules(command)
    if (staticResult) {
      this.cacheDecision(command, staticResult)
      return staticResult
    }

    // 3. 同步模式下无法调用 LLM，返回 null 表示需要异步分类
    if (this.mode === 'classifier') {
      return null
    }

    // 4. manual 模式
    const manualResult: ClassifierDecision = {
      action: 'ask',
      label: 'unknown',
      source: 'manual',
      confidence: 0,
      reasoning: `命令 "${command}" 未匹配静态规则，需要人工审批`,
    }
    this.cacheDecision(command, manualResult)
    return manualResult
  }

  /**
   * 获取当前审批模式
   */
  getMode(): ApprovalMode {
    return this.mode
  }

  /**
   * 设置审批模式
   */
  setMode(mode: ApprovalMode): void {
    this.mode = mode
  }

  /**
   * 设置 LLM 分类器函数
   */
  setLLMClassifier(fn: LLMClassifierFn): void {
    this.llmClassifier = fn
  }

  /**
   * 获取分类器审批缓存
   */
  getClassifierApprovals(): ReadonlyMap<string, ClassifierApprovalEntry> {
    return this.classifierApprovals
  }

  /**
   * 手动添加审批缓存条目
   *
   * 用于"始终允许此命令"的决策持久化。
   */
  addApproval(entry: ClassifierApprovalEntry): void {
    this.classifierApprovals.set(entry.pattern, entry)
    this.enforceCacheSize()
  }

  /**
   * 移除审批缓存条目
   */
  removeApproval(pattern: string): boolean {
    return this.classifierApprovals.delete(pattern)
  }

  /**
   * 清理过期的缓存条目
   */
  cleanExpiredCache(): number {
    const now = Date.now()
    let removed = 0
    for (const [key, entry] of this.classifierApprovals) {
      if ((now - entry.classifiedAt) >= this.cacheTtl) {
        this.classifierApprovals.delete(key)
        removed++
      }
    }
    return removed
  }

  /**
   * 清空所有缓存
   */
  clearCache(): void {
    this.classifierApprovals.clear()
  }

  // ─── 私有方法 ─────────────────────────────────────────────

  /**
   * 从缓存获取决策
   */
  private getCachedDecision(command: string): ClassifierDecision | null {
    // 精确匹配
    const exact = this.classifierApprovals.get(command)
    if (exact && !this.isCacheExpired(exact)) {
      return this.entryToDecision(exact)
    }

    // 通配符匹配
    for (const [pattern, entry] of this.classifierApprovals) {
      if (this.isCacheExpired(entry)) continue
      if (this.patternMatchesCommand(pattern, command)) {
        return this.entryToDecision(entry)
      }
    }

    return null
  }

  /**
   * 静态规则匹配
   */
  private matchStaticRules(command: string): ClassifierDecision | null {
    const trimmedCommand = command.trim()

    // 检查危险命令模式
    for (const { pattern, reasoning } of DANGEROUS_COMMAND_PATTERNS) {
      if (this.patternMatchesCommand(pattern, trimmedCommand)) {
        return {
          action: 'deny',
          label: 'dangerous',
          source: 'static',
          confidence: 1.0,
          reasoning,
        }
      }
    }

    // 检查安全命令模式
    for (const { pattern, reasoning } of SAFE_COMMAND_PATTERNS) {
      if (this.patternMatchesCommand(pattern, trimmedCommand)) {
        return {
          action: 'allow',
          label: 'safe',
          source: 'static',
          confidence: 1.0,
          reasoning,
        }
      }
    }

    return null
  }

  /**
   * 使用 LLM 分类器分类
   */
  private async classifyWithLLM(command: string): Promise<ClassifierDecision> {
    if (!this.llmClassifier) {
      return {
        action: 'ask',
        label: 'unknown',
        source: 'manual',
        confidence: 0,
        reasoning: `LLM 分类器不可用，需要人工审批`,
      }
    }

    try {
      const result = await this.llmClassifier(command)

      // 根据置信度决定审批动作
      let action: 'allow' | 'deny' | 'ask'
      if (result.confidence >= this.autoAllowThreshold && result.label === 'safe') {
        action = 'allow'
      } else if (result.label === 'dangerous' && result.confidence >= this.manualThreshold) {
        action = 'deny'
      } else if (result.confidence < this.manualThreshold) {
        action = 'ask'
      } else {
        // 中等置信度，需要确认
        action = 'ask'
      }

      return {
        action,
        label: result.label,
        source: 'classifier',
        confidence: result.confidence,
        reasoning: result.reasoning,
      }
    } catch (error) {
      // LLM 分类器调用失败，回退到人工审批
      logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
      return {
        action: 'ask',
        label: 'unknown',
        source: 'manual',
        confidence: 0,
        reasoning: `LLM 分类器调用失败: ${error instanceof Error ? error.message : String(error)}，需要人工审批`,
      }
    }
  }

  /**
   * 缓存决策结果
   */
  private cacheDecision(command: string, decision: ClassifierDecision): void {
    const entry: ClassifierApprovalEntry = {
      pattern: command,
      label: decision.label,
      decision: decision.action,
      source: decision.source,
      classifiedAt: Date.now(),
      confidence: decision.confidence,
      reasoning: decision.reasoning,
    }

    this.classifierApprovals.set(command, entry)
    this.enforceCacheSize()
  }

  /**
   * 将缓存条目转换为决策
   */
  private entryToDecision(entry: ClassifierApprovalEntry): ClassifierDecision {
    return {
      action: entry.decision,
      label: entry.label,
      source: entry.source,
      confidence: entry.confidence ?? 0,
      reasoning: entry.reasoning ?? '',
      matchedEntry: entry,
    }
  }

  /**
   * 检查缓存是否过期
   */
  private isCacheExpired(entry: ClassifierApprovalEntry): boolean {
    return (Date.now() - entry.classifiedAt) >= this.cacheTtl
  }

  /**
   * 强制缓存大小限制
   */
  private enforceCacheSize(): void {
    if (this.classifierApprovals.size <= this.maxCacheSize) return

    // 移除最旧的条目
    const entries = Array.from(this.classifierApprovals.entries())
      .sort((a, b) => a[1].classifiedAt - b[1].classifiedAt)

    const removeCount = this.classifierApprovals.size - this.maxCacheSize
    for (let i = 0; i < removeCount; i++) {
      const [key] = entries[i]!
      this.classifierApprovals.delete(key)
    }
  }

  /**
   * 检查模式是否匹配命令
   *
   * 支持通配符 * 匹配。
   */
  private patternMatchesCommand(pattern: string, command: string): boolean {
    // 精确匹配
    if (pattern === command) return true

    // 通配符匹配
    if (pattern.includes('*')) {
      // 将模式转换为正则
      const regexStr = pattern
        .replace(/[.+^${}()|[\]\\]/g, '\\$&') // 转义正则特殊字符
        .replace(/\*/g, '.*')                   // * → .*
      try {
        return new RegExp(`^${regexStr}$`).test(command)
      } catch (error) {
        logger.error('bash command pattern match failed:', error)
        return false
      }
    }

    // 前缀匹配（模式不含通配符时，命令以模式开头且后跟空格也算匹配）
    if (command.startsWith(pattern + ' ')) return true

    return false
  }
}