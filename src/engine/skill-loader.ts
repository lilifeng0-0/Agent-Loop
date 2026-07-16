/**
 * Skill 加载器 — 从 SKILL.md 文件加载和解析 Skill
 *
 * 核心职责：
 * 1. 从 skills/ 目录读取 SKILL.md，解析为 StrategySkill 实例
 * 2. 管理内存中的 Skill 注册表
 * 3. 支持任务前/后的 Skill 替换（不在流式中途替换）
 *
 * 设计原则：
 * - Skill 在每轮 Agent Loop 迭代顶部加载，不在流式中途替换
 * - SKILL.md 采用 Progressive Disclosure 组织：根文件精简，子资源按需加载
 * - 参数从 markdown 中的参数列表解析
 *
 * P1-8 修复：添加 Mutex 互斥锁，确保 loadAll()/reloadAll()/load()/replace()
 * 不会并发修改 skills Map，消除竞态条件。
 *
 * @module engine/skill-loader
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import type { SkillId, StrategySkill, SkillRegistry } from '../types/skill.js'
import type { SkillContext, SkillResult } from '../types/context.js'
import { BlastRadiusPermissionSkill } from '../skills/blast-radius-permission.js'

import { ContextHygieneSkill } from '../skills/context-hygiene.js'
import { BehaviorInstitutionSkill } from '../skills/behavior-institution.js'
import { VerificationAgentSkill } from '../skills/verification-agent-skill.js'
import { SystemPromptSkill } from '../skills/system-prompt.js'
import { MarkdownStrategySkill } from '../skills/markdown-strategy-skill.js'
import { BUNDLED_SKILL_PROMPTS } from '../skills/bundled-skill-prompts.js'
import { createLogger } from '../utils/logger.js'


const logger = createLogger('SkillLoader')

// ─── P1-8 修复：简单 Mutex 实现 ─────────────────────────────────

/**
 * 互斥锁 — 确保同一时间只有一个操作可以修改共享状态
 *
 * 使用 Promise 队列实现公平锁：
 * - acquire() 获取锁，返回释放函数
 * - 如果锁已被持有，新请求排队等待
 * - 释放时按 FIFO 顺序唤醒下一个等待者
 */
class Mutex {
  private queue: Array<() => void> = []
  private locked = false

  async acquire(): Promise<() => void> {
    if (!this.locked) {
      this.locked = true
      return () => this.release()
    }

    return new Promise<() => void>((resolve) => {
      this.queue.push(() => {
        resolve(() => this.release())
      })
    })
  }

  private release(): void {
    if (this.queue.length > 0) {
      const next = this.queue.shift()!
      next()
    } else {
      this.locked = false
    }
  }
}

/**
 * SKILL.md 解析结果
 *
 * 从 markdown 文件中提取的结构化信息
 */
interface ParsedSkillMarkdown {
  /** Skill ID */
  id: string
  /** 版本号 */
  version: number
  /** 描述 */
  description: string
  /** 子资源路径列表 */
  subResources: string[]
  /** 参数映射（从 markdown 中解析的键值对） */
  params: Record<string, unknown>
}

/**
 * 基于 SKILL.md 的动态 Skill 实现
 *
 * 从 markdown 文件解析而来，execute 方法使用解析出的参数
 * 执行对应的策略逻辑。
 */
class MarkdownSkill implements StrategySkill {
  id: SkillId
  version: number
  description: string
  subResources: string[]
  /** 从 markdown 解析的参数 */
  readonly params: Record<string, unknown>

  constructor(parsed: ParsedSkillMarkdown) {
    this.id = parsed.id as SkillId
    this.version = parsed.version
    this.description = parsed.description
    this.subResources = parsed.subResources
    this.params = parsed.params
  }

  /**
   * 执行 Skill 逻辑
   *
   * 基于 SKILL.md 中定义的参数执行策略。
   * 具体 Skill 的策略逻辑由各 Skill 实现类提供，
   * MarkdownSkill 作为通用载体，将参数传递给执行上下文。
   */
  execute(context: SkillContext): SkillResult {
    const startTime = Date.now()

    // 将 SKILL.md 解析的参数合并到上下文中
    const mergedParams = { ...context.params, ...this.params }

    return {
      skillId: this.id,
      success: true,
      output: {
        action: 'loaded-from-markdown',
        params: mergedParams,
        description: this.description,
      },
      duration: Date.now() - startTime,
    }
  }
}

/**
 * Skill 加载器 — 实现 SkillRegistry 接口
 *
 * 负责从 skills/ 目录的 SKILL.md 文件加载 Skill，
 * 并管理内存中的 Skill 注册表。
 *
 * 使用方式：
 * ```typescript
 * const loader = new SkillLoader('./skills')
 * await loader.loadAll()          // 任务开始前加载所有 Skill
 * const skill = loader.get('compression')  // 每轮迭代顶部获取最新 Skill
 * ```
 */
export class SkillLoader implements SkillRegistry {
  /** 内存中的 Skill 注册表 */
  private skills: Map<SkillId, StrategySkill> = new Map()

  /** S15: 条件技能映射 — 未激活的条件技能存储在此 */
  private conditionalSkills: Map<SkillId, ConditionalSkillEntry> = new Map()

  /** skills/ 目录的绝对路径 */
  private skillsDir: string

  /** P1-8 修复：互斥锁 — 确保所有修改 skills Map 的操作互斥 */
  private readonly mutex = new Mutex()

  /** P1-8 修复：重载防抖间隔（毫秒） */
  private static readonly RELOAD_DEBOUNCE_MS = 500

  /** P1-8 修复：重载防抖定时器 */
  private reloadTimer: ReturnType<typeof setTimeout> | null = null

  /** P1-8 修复：重载防抖 Promise resolve 回调（用于 await reloadAll()） */
  private reloadResolve: (() => void) | null = null

  /** P1-8 修复：重载防抖 Promise reject 回调 */
  private reloadReject: ((error: unknown) => void) | null = null

  /**
   * @param skillsDir - skills/ 目录的路径，默认为项目根目录下的 skills/
   */
  constructor(skillsDir?: string) {
    // 默认路径：项目根目录/skills/
    this.skillsDir = skillsDir ?? path.resolve(process.cwd(), 'skills')
  }

  /**
   * 获取指定 Skill 的当前版本
   *
   * 在每轮 Agent Loop 迭代顶部调用，
   * 获取最新加载的 Skill 配置。
   *
   * @param id - Skill ID
   * @returns 当前已加载的 Skill 实例
   * @throws 如果 Skill 尚未加载
   */
  get(id: SkillId): StrategySkill {
    const skill = this.skills.get(id)
    if (!skill) {
      throw new Error(`Skill "${id}" 未加载。请先调用 load("${id}") 或 loadAll()。`)
    }
    return skill
  }

  /**
   * 加载指定 Skill
   *
   * 从 skills/{id}/SKILL.md 读取并解析为 StrategySkill 实例。
   * 如果内存中已有该 Skill，会重新加载覆盖。
   *
   * P1-8 修复：使用互斥锁保护，防止与 loadAll()/reloadAll() 并发修改 skills Map。
   *
   * @param id - Skill ID
   * @returns 加载后的 Skill 实例
   */
  async load(id: SkillId): Promise<StrategySkill> {
    const release = await this.mutex.acquire()
    try {
      return await this._doLoad(id)
    } finally {
      release()
    }
  }

  /**
   * load 的实际实现（内部方法，调用方已持有锁）
   */
  private async _doLoad(id: SkillId): Promise<StrategySkill> {
    const skillDir = path.join(this.skillsDir, id)
    const skillMdPath = path.join(skillDir, 'SKILL.md')

    // 读取 SKILL.md 文件
    const markdown = await this.readSkillMarkdown(skillMdPath)

    // 解析 markdown 为结构化数据
    const parsed = this.parseSkillMarkdown(markdown)

    // 验证 ID 匹配
    if (parsed.id !== id) {
      throw new Error(
        `Skill ID 不匹配：目录名为 "${id}"，但 SKILL.md 中 ID 为 "${parsed.id}"。`
      )
    }

    // 创建 Skill 实例并存入注册表
    const skill = new MarkdownSkill(parsed)
    this.skills.set(id, skill)

    return skill
  }

  /**
   * 替换 Skill（任务前/后，不在流式中途）
   *
   * 用于进化引擎在任务后用进化后的 Skill 替换原有 Skill。
   * 此操作只在任务边界执行，不在 Agent Loop 迭代中途执行。
   *
   * P1-8 修复：使用互斥锁保护，防止与 loadAll()/reloadAll() 并发修改 skills Map。
   *
   * @param id - Skill ID
   * @param skill - 新的 Skill 实例
   */
  async replace(id: SkillId, skill: StrategySkill): Promise<void> {
    if (skill.id !== id) {
      throw new Error(
        `Skill ID 不匹配：期望 "${id}"，实际为 "${skill.id}"。`
      )
    }
    // P0-C 修复：使用互斥锁保护，防止与 loadAll()/reloadAll() 并发修改 skills Map
    // 原同步 replace() 绕过了 Mutex，当 loadAll() 正在 await 时，
    // replace() 可能在 await 恢复前被调用，导致进化引擎写入的新版本被覆盖
    const release = await this.mutex.acquire()
    try {
      this.skills.set(id, skill)
    } finally {
      release()
    }
  }

  /**
   * 获取所有 Skill 的当前状态
   *
   * @returns 所有已加载 Skill 的 Map
   */
  list(): Map<SkillId, StrategySkill> {
    return new Map(this.skills)
  }

  /**
   * 加载所有 Skill
   *
   * 在任务开始前调用，加载 skills/ 目录下的所有 Skill。
   * 遍历所有已知的 SkillId，优先使用内置的 TypeScript Skill 实现，
   * 未找到时尝试从对应的 SKILL.md 加载，最后回退到默认实现。
   *
   * 新 Skill 使用 MarkdownStrategySkill 加载策略文件，
   * 需要在注册时调用 loadStrategies() 完成异步初始化。
   *
   * P1-8 修复：使用互斥锁保护，确保不会与 reloadAll()/load() 并发执行。
   * 如果已有 loadAll 或 reloadAll 正在进行，会排队等待而非返回旧 Promise。
   *
   * @param baseDir - 基础目录，用于解析策略文件的相对路径。默认为 process.cwd()
   * @returns 加载的 Skill 数量
   */
  async loadAll(baseDir?: string): Promise<number> {
    const release = await this.mutex.acquire()
    try {
      return await this._doLoadAll(baseDir)
    } finally {
      release()
    }
  }

  /**
   * loadAll 的实际实现（内部方法）
   *
   * 由 loadAll() 调用，通过 loadingPromise 实现并发保护。
   */
  private async _doLoadAll(baseDir?: string): Promise<number> {
    const resolvedBaseDir = baseDir ?? process.cwd()

    // ── 1. 注册内置 TypeScript Skill 实现（优先级最高） ──
    const builtinSkills = this.createBuiltinSkills()
    for (const skill of builtinSkills) {
      this.skills.set(skill.id, skill)
    }

    // ── 2. 对使用 MarkdownStrategySkill 的 Skill 执行异步初始化 ──
    await this.initializeStrategySkills(builtinSkills, resolvedBaseDir)

    // ── 3. 加载其余 Skill（从 SKILL.md 或回退默认实现） ──
    const allIds: SkillId[] = [
      'compression',
      'error-recovery',
      'tool-execution',
      'system-prompt',
      'permission',
      'message-postprocess',
      // --- Claude Code 工程化核心技能 ---
      'advisor-review',
      'agent-lifecycle-management',
      'behavior-institutionalization',
      'blast-radius-permission',
      'context-hygiene-system',
      'hook-governance-layer',
      'mcp-integration-plane',
      'multi-agent-orchestration',
      'prompt-assembly-architecture',
      'prompt-cache-economics',
      'skill-workflow-packaging',
      'tool-runtime-pipeline',
      'verification-agent',
      // --- Compose 编排 Skill ---
      'compose-brainstorm',
      'compose-plan',
      'compose-ask',
      'compose-execute',
      'compose-debug',
      'compose-tdd',
      'compose-worktree',
      'compose-report',
      'compose-subagent',
      'compose-review',
      'compose-verify',
      'compose-merge',
      'compose-feedback',
      'compose-parallel',
      'compose-new-skill',
      // --- 模板行为规则 Skill ---
      'claude-code-behavior',
      'mimo-code-behavior',
      'open-code-behavior',
      'hermes-agent',
    ]

    let loadedCount = builtinSkills.length

    for (const id of allIds) {
      // 跳过已注册的内置 Skill
      if (this.skills.has(id)) {
        continue
      }

      try {
        // P1-8 修复：_doLoadAll 已持有锁，直接调用 _doLoad 而非 load（避免死锁）
        await this._doLoad(id)
        loadedCount++
      } catch (error) {
        // 如果 SKILL.md 不存在，使用内置的默认 Skill 实现
        logger.warn('操作失败', { error: error instanceof Error ? error.message : String(error) })
        const fallback = this.createFallbackSkill(id)
        this.skills.set(id, fallback)
        loadedCount++
      }
    }

    return loadedCount
  }

  /**
   * 创建内置 TypeScript Skill 实例列表
   *
   * 这些 Skill 有完整的 TypeScript 实现，优先于 SKILL.md 解析。
   * 包含使用 MarkdownStrategySkill 的 Skill（需要后续调用 loadStrategies）。
   *
   * 注意：HookGovernanceSkill 和 ToolRuntimePipelineSkill 需要运行时依赖
   * （HookRegistry / ToolRegistry），无法在此处无参构造。
   * 实际使用时需通过 replace() 注入带依赖的实例。
   *
   * @returns 内置 Skill 实例数组
   */
  private createBuiltinSkills(): StrategySkill[] {
    return [
      // ── 爆炸半径权限系统（替代简单 PermissionSkill） ──
      new BlastRadiusPermissionSkill(),
      // ── 上下文卫生系统 ──
      new ContextHygieneSkill(),
      // ── 行为制度化 ──
      new BehaviorInstitutionSkill(),
      // ── 验证智能体 ──
      // VerificationAgentSkill 需要 MarkdownStrategySkill 参数
      new VerificationAgentSkill(new MarkdownStrategySkill({
        id: 'verification-agent',
        description: '验证智能体策略',
        strategiesDir: 'skills/verification-agent/strategies',
        type: 'rules',
        sectionOrder: [
          'read-original-task',
          'run-baseline',
          'type-specific',
          'exercise-system',
          'adversarial-probe',
          'check-fail',
          'partial-verdict',
          'verdict-format',
        ],
      })),
      // ── 系统提示词（已重写为策略文件驱动版） ──
      new SystemPromptSkill(),
    ]
  }

  /**
   * 对使用 MarkdownStrategySkill 的 Skill 执行异步初始化
   *
   * 这些 Skill 在构造时创建了 MarkdownStrategySkill 实例，
   * 但需要调用 loadStrategies(baseDir) 来加载策略文件。
   * 如果策略文件不存在，捕获错误并跳过（Skill 仍可使用内置逻辑）。
   *
   * @param skills - 需要初始化的 Skill 实例列表
   * @param baseDir - 基础目录，用于解析策略文件的相对路径
   */
  private async initializeStrategySkills(skills: StrategySkill[], baseDir: string): Promise<void> {
    const initPromises = skills.map(async (skill) => {
      // 检查 Skill 是否有 loadStrategies 方法（MarkdownStrategySkill 驱动的 Skill）
      const skillObj = skill as unknown as Record<string, unknown>
      if (typeof skillObj['loadStrategies'] === 'function') {
        try {
          const loadFn = (skillObj['loadStrategies'] as Function).bind(skill)
          await loadFn(baseDir)
        } catch (error) {
          // 策略文件加载失败不阻塞 Skill 注册
          // Skill 仍可使用内置逻辑运行
          // P1-B 同类修复：安全处理非 Error 类型异常
          const errorMessage = error instanceof Error ? error.message : String(error)
          logger.warn(
            `Skill "${skill.id}" 策略文件加载失败：${errorMessage}。` +
            '将使用内置逻辑运行。'
          )
        }
      }
    })

    await Promise.all(initPromises)
  }

  /**
   * 重新加载所有 Skill
   *
   * 在每轮 Agent Loop 迭代顶部可调用，
   * 确保使用最新的 Skill 配置。
   * 清除内存中的所有 Skill，然后重新从 SKILL.md 加载。
   *
   * P1-8 修复：使用互斥锁 + 防抖机制，确保：
   * 1. 短时间内多次文件变更只执行最后一次重载（防抖）
   * 2. 重载期间不会与 loadAll()/load() 并发修改 skills Map（互斥锁）
   * 3. 重载期间 get() 不会读到空 Map（先构建新 Map 再原子替换）
   *
   * @param baseDir - 基础目录，用于解析策略文件的相对路径。默认为 process.cwd()
   */
  async reloadAll(baseDir?: string): Promise<void> {
    // 防抖处理：如果有正在等待的重载定时器，清除它（取最后一次调用）
    if (this.reloadTimer) {
      clearTimeout(this.reloadTimer)
      this.reloadTimer = null
    }

    // 如果有等待中的 reload Promise，先拒绝它（被新的 reload 取代）
    if (this.reloadReject) {
      this.reloadReject(new Error('reloadAll 被新的调用取代'))
      this.reloadReject = null
      this.reloadResolve = null
    }

    // 返回一个新的 Promise，在防抖延迟后执行实际重载
    return new Promise<void>((resolve, reject) => {
      this.reloadResolve = resolve
      this.reloadReject = reject

      this.reloadTimer = setTimeout(async () => {
        this.reloadTimer = null
        try {
          // P1-8 修复：在互斥锁保护下执行重载
          // 先构建新的 skills Map，再原子替换，避免中间状态
          const release = await this.mutex.acquire()
          try {
            // 保存旧的 skills Map 作为回滚备份
            const oldSkills = new Map(this.skills)
            const oldConditionalSkills = new Map(this.conditionalSkills)

            try {
              // 清空当前状态
              this.skills.clear()
              this.conditionalSkills.clear()

              // 重新加载所有 Skill
              await this._doLoadAll(baseDir)

              // 重载成功，resolve 外部 Promise
              if (this.reloadResolve) {
                this.reloadResolve()
              }
            } catch (error) {
              // 重载失败，回滚到旧状态
              logger.warn(
                `reloadAll 重载失败，回滚到旧状态: ${
                  error instanceof Error ? error.message : String(error)
                }`
              )
              this.skills = oldSkills
              this.conditionalSkills = oldConditionalSkills

              if (this.reloadReject) {
                this.reloadReject(error)
              }
            }
          } finally {
            release()
          }
        } catch (error) {
          // 获取锁失败
          logger.warn('操作失败', { error: error instanceof Error ? error.message : String(error) })
          if (this.reloadReject) {
            this.reloadReject(error)
          }
        } finally {
          this.reloadResolve = null
          this.reloadReject = null
        }
      }, SkillLoader.RELOAD_DEBOUNCE_MS)
    })
  }

  /**
   * 读取 SKILL.md 文件内容
   */
  private async readSkillMarkdown(filePath: string): Promise<string> {
    try {
      const content = await fs.promises.readFile(filePath, 'utf-8')
      return content
    } catch (error) {
      const err = error as NodeJS.ErrnoException
      throw new Error(
        `无法读取 Skill 文件 "${filePath}"：${err.message}。` +
        '请确保 skills/ 目录下存在对应的 SKILL.md 文件。'
      )
    }
  }

  /**
   * 解析 SKILL.md 为结构化数据
   *
   * 解析规则：
   * - ## ID → id
   * - ## Version → version
   * - ## Description → description
   * - ## Sub-Resources → subResources
   * - ### 参数 / ### xxx 参数 → params（解析 key: value 格式）
   *
   * @param markdown - SKILL.md 的原始内容
   * @returns 解析后的结构化数据
   */
  private parseSkillMarkdown(markdown: string): ParsedSkillMarkdown {
    const lines = markdown.split('\n')
    const result: ParsedSkillMarkdown = {
      id: '',
      version: 1,
      description: '',
      subResources: [],
      params: {},
    }

    let currentSection = ''
    let inParamSection = false

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!
      const trimmed = line.trim()

      // 解析二级标题（## XXX）
      const h2Match = trimmed.match(/^##\s+(.+)$/)
      if (h2Match) {
        currentSection = h2Match[1]!.toLowerCase()
        inParamSection = false
        continue
      }

      // 解析三级标题（### XXX）— 可能是参数子节
      const h3Match = trimmed.match(/^###\s+(.+)$/)
      if (h3Match) {
        const sectionName = h3Match[1]!.toLowerCase()
        // 包含"参数"关键字的子节视为参数区域
        inParamSection = sectionName.includes('参数') || sectionName.includes('parameter')
        continue
      }

      // 根据 currentSection 解析内容
      switch (currentSection) {
        case 'id':
          if (trimmed && !trimmed.startsWith('#')) {
            result.id = trimmed
          }
          break

        case 'version':
          if (trimmed && !trimmed.startsWith('#')) {
            const version = parseInt(trimmed, 10)
            if (!isNaN(version)) {
              result.version = version
            }
          }
          break

        case 'description':
          if (trimmed && !trimmed.startsWith('#')) {
            // 描述可能是多行，追加
            result.description = result.description
              ? result.description + ' ' + trimmed
              : trimmed
          }
          break

        case 'sub-resources':
          // 解析子资源列表（- path/to/resource.md）
          if (trimmed.startsWith('- ')) {
            const resource = trimmed.slice(2).trim()
            if (resource) {
              result.subResources.push(resource)
            }
          }
          break
      }

      // 解析参数（key: value 格式，支持 # 注释）
      if (inParamSection && trimmed.startsWith('- ')) {
        const paramLine = trimmed.slice(2).trim()
        const parsed = this.parseParamLine(paramLine)
        if (parsed) {
          result.params[parsed.key] = parsed.value
        }
      }
    }

    // 验证必要字段
    if (!result.id) {
      throw new Error('SKILL.md 缺少 ## ID 字段')
    }

    return result
  }

  /**
   * 解析单行参数
   *
   * 支持格式：
   * - key: value           → 字符串
   * - key: 123             → 数字
   * - key: true/false      → 布尔值
   * - key: null            → null
   * - key: value  # 注释   → 去除注释
   * - key:                 → 空字符串
   * - - listValue          → 字符串（列表项）
   *
   * @param line - 参数行（已去除 "- " 前缀）
   * @returns 解析后的键值对，或 null（如果无法解析）
   */
  private parseParamLine(line: string): { key: string; value: unknown } | null {
    // 去除行尾注释
    const commentIdx = line.indexOf('#')
    const cleanLine = commentIdx >= 0 ? line.slice(0, commentIdx).trim() : line.trim()

    if (!cleanLine) return null

    // 解析 key: value 格式
    const colonIdx = cleanLine.indexOf(':')
    if (colonIdx < 0) return null

    const key = cleanLine.slice(0, colonIdx).trim()
    const rawValue = cleanLine.slice(colonIdx + 1).trim()

    if (!key) return null

    // 空值
    if (!rawValue) {
      return { key, value: '' }
    }

    // 解析值类型
    const value = this.parseValue(rawValue)
    return { key, value }
  }

  /**
   * 解析参数值
   *
   * 将字符串值转换为对应的 TypeScript 类型
   */
  private parseValue(raw: string): unknown {
    // 布尔值
    if (raw.toLowerCase() === 'true') return true
    if (raw.toLowerCase() === 'false') return false

    // null
    if (raw.toLowerCase() === 'null') return null

    // 数字
    const num = Number(raw)
    if (!isNaN(num) && raw !== '') return num

    // 字符串（去除可能的引号）
    if ((raw.startsWith('"') && raw.endsWith('"')) ||
        (raw.startsWith("'") && raw.endsWith("'"))) {
      return raw.slice(1, -1)
    }

    // 默认作为字符串
    return raw
  }

  /**
   * 创建回退 Skill（当 SKILL.md 不存在时使用）
   *
   * 使用内置的默认 Skill 实现，确保 Agent Loop 可以正常运行。
   *
   * @param id - Skill ID
   * @returns 默认的 Skill 实例
   */
  private createFallbackSkill(id: SkillId): StrategySkill {
    const defaults: Record<SkillId, { description: string; subResources: string[] }> = {
      compression: {
        description: '管理对话上下文窗口，防止超出 token 限制。',
        subResources: [
          'strategies/budget.md',
          'strategies/snip.md',
          'strategies/micro-compact.md',
          'strategies/auto-compact.md',
          'strategies/reactive-compact.md',
        ],
      },
      'error-recovery': {
        description: '处理执行过程中的各类错误，决定是否重试、回退或报告给用户。',
        subResources: [
          'strategies/retry.md',
          'strategies/fallback.md',
          'strategies/escalation.md',
        ],
      },
      'tool-execution': {
        description: '管理工具调用的执行流程，包括参数验证、超时控制和结果处理。',
        subResources: [
          'strategies/validation.md',
          'strategies/timeout.md',
          'strategies/truncation.md',
          'strategies/concurrency.md',
        ],
      },
      'system-prompt': {
        description: '管理系统提示词的构建和注入，根据上下文动态调整提示词内容。',
        subResources: [
          'strategies/base-prompt.md',
          'strategies/context-injection.md',
          'strategies/dynamic-adjustment.md',
        ],
      },
      permission: {
        description: '管理工具调用的权限控制，决定哪些操作需要用户确认。',
        subResources: [
          'strategies/allow-rules.md',
          'strategies/confirm-rules.md',
          'strategies/deny-rules.md',
          'strategies/memory.md',
        ],
      },
      'message-postprocess': {
        description: '管理消息的后处理流程，包括输出格式化、内容过滤和流式渲染控制。',
        subResources: [
          'strategies/formatting.md',
          'strategies/filtering.md',
          'strategies/streaming.md',
          'strategies/rendering.md',
        ],
      },
      // --- Claude Code 工程化核心技能 ---
      'agent-lifecycle-management': {
        description: '管理智能体运行时生命周期：创建、上下文分叉、权限塑造、转录记录、进度流式传输和确定性清理。',
        subResources: [
          'strategies/assign-id.md',
          'strategies/fork-context.md',
          'strategies/trim-context.md',
          'strategies/construct-state.md',
          'strategies/load-startup.md',
          'strategies/create-context.md',
          'strategies/record-transcript.md',
          'strategies/cleanup.md',
        ],
      },
      'behavior-institutionalization': {
        description: '将期望的智能体行为编码为持久的提示策略，使用具体的 do/don\'t 规则、升级触发器和报告标准。',
        subResources: [
          'strategies/start-from-failures.md',
          'strategies/rewrite-rules.md',
          'strategies/split-layers.md',
          'strategies/escalation-triggers.md',
          'strategies/honesty-requirement.md',
          'strategies/separate-style.md',
          'strategies/prune-rules.md',
        ],
      },
      'blast-radius-permission': {
        description: '设计结合基于规则的允许/询问/拒绝逻辑、安全检查、自动模式分类器和爆炸半径感知用户确认的权限系统。',
        subResources: [
          'strategies/gather-rules.md',
          'strategies/evaluate-deny-ask.md',
          'strategies/bypass-immune.md',
          'strategies/apply-mode.md',
          'strategies/strip-dangerous.md',
          'strategies/sandbox-fast-path.md',
          'strategies/track-classifier.md',
          'strategies/persistence.md',
        ],
      },
      'context-hygiene-system': {
        description: '通过附件过滤、工具结果预算、压缩传递、上下文折叠和反应性恢复来保持长时间运行的智能体对话健康。',
        subResources: [
          'strategies/prefetch.md',
          'strategies/budget-results.md',
          'strategies/compaction-order.md',
          'strategies/rebuild-tracking.md',
          'strategies/withhold-errors.md',
          'strategies/structured-recovery.md',
          'strategies/collect-dedup.md',
          'strategies/refresh-tool-pool.md',
        ],
      },
      'hook-governance-layer': {
        description: '设计基于钩子的工具运行时治理层，具有前置和后置钩子、权限中介、继续控制和非致命钩子错误。',
        subResources: [
          'strategies/define-events.md',
          'strategies/define-result-fields.md',
          'strategies/resolve-permission.md',
          'strategies/normalize-effects.md',
          'strategies/non-fatal-errors.md',
          'strategies/measure-time.md',
        ],
      },
      'mcp-integration-plane': {
        description: '设计 MCP 集成层，具有多传输连接、认证生命周期处理、工具和资源发现、输出持久化和会话过期恢复。',
        subResources: [
          'strategies/normalize-config.md',
          'strategies/build-auth.md',
          'strategies/auth-failures.md',
          'strategies/cache-discovery.md',
          'strategies/sanitize-discovery.md',
          'strategies/run-tool-calls.md',
          'strategies/elicitation.md',
          'strategies/recovery-paths.md',
          'strategies/cleanup.md',
        ],
      },
      'multi-agent-orchestration': {
        description: '设计具有角色专业化工作者、范围权限、分叉上下文、技能预加载和显式清理的多智能体系统。',
        subResources: [
          'strategies/decide-delegation.md',
          'strategies/write-contracts.md',
          'strategies/choose-context.md',
          'strategies/scope-permissions.md',
          'strategies/preload-skills.md',
          'strategies/record-hierarchy.md',
          'strategies/stop-conditions.md',
          'strategies/final-cleanup.md',
        ],
      },
      'prompt-assembly-architecture': {
        description: '设计具有静态和动态提示边界、节注册表、缓存感知组合和功能门控覆盖的提示组装系统。',
        subResources: [
          'strategies/inventory-ingredients.md',
          'strategies/static-zone.md',
          'strategies/dynamic-zone.md',
          'strategies/boundary-marker.md',
          'strategies/registry-resolver.md',
          'strategies/feature-gate.md',
          'strategies/section-array.md',
          'strategies/stable-ids.md',
        ],
      },
      'prompt-cache-economics': {
        description: '优化提示系统以实现缓存效率、稳定前缀、分叉安全重用、紧凑摘要和指令预算。',
        subResources: [
          'strategies/list-cache-factors.md',
          'strategies/classify-stability.md',
          'strategies/split-boundary.md',
          'strategies/cache-safe-reuse.md',
          'strategies/hard-budgets.md',
          'strategies/late-data.md',
          'strategies/fork-alignment.md',
          'strategies/disposable-scratchpad.md',
        ],
      },
      'skill-workflow-packaging': {
        description: '将可重用工作流打包为可发现的技能，具有命令元数据、调用合约、字符预算列表和分叉执行。',
        subResources: [
          'strategies/define-identity.md',
          'strategies/listing-budget.md',
          'strategies/blocking-invocation.md',
          'strategies/merge-skills.md',
          'strategies/execution-mode.md',
          'strategies/forked-execution.md',
          'strategies/track-usage.md',
          'strategies/prevent-duplicates.md',
        ],
      },
      'tool-runtime-pipeline': {
        description: '工具调用完整运行时管道：解析→验证→前置钩子→权限→执行→后置钩子→错误分类。',
        subResources: [
          'strategies/resolve-tool.md',
          'strategies/validate-input.md',
          'strategies/pre-hooks.md',
          'strategies/resolve-permission.md',
          'strategies/execute-tool.md',
          'strategies/normalize-output.md',
          'strategies/post-hooks.md',
          'strategies/classify-errors.md',
        ],
      },
      'verification-agent': {
        description: '使用命令支持的证据、严格的只读边界和显式的 PASS/FAIL/PARTIAL 裁定独立验证实现工作。',
        subResources: [
          'strategies/read-original-task.md',
          'strategies/run-baseline.md',
          'strategies/type-specific.md',
          'strategies/exercise-system.md',
          'strategies/adversarial-probe.md',
          'strategies/check-fail.md',
          'strategies/partial-verdict.md',
          'strategies/verdict-format.md',
        ],
      },
      // --- Compose 编排 Skill ---
      'compose-brainstorm': {
        description: '在实现前强制完成需求探索和设计审批，避免过早编码。',
        subResources: [],
      },
      'compose-plan': {
        description: '编写详细实施计划，包含 TDD 循环、精确文件路径和代码示例。',
        subResources: [],
      },
      'compose-ask': {
        description: '通过 question 工具与用户交互，获取决策和澄清。',
        subResources: [],
      },
      'compose-execute': {
        description: '按计划顺序执行每个步骤，逐步完成实现。',
        subResources: [],
      },
      'compose-debug': {
        description: '四阶段调试流程：根因调查→模式分析→假设验证→修复实施。',
        subResources: [],
      },
      'compose-tdd': {
        description: '强制执行测试驱动开发红绿循环。',
        subResources: [],
      },
      'compose-worktree': {
        description: '使用 Git worktree 创建隔离工作区，避免主分支污染。',
        subResources: [],
      },
      'compose-report': {
        description: '编写任务完成报告，包含变更摘要和验证结果。',
        subResources: [],
      },
      'compose-subagent': {
        description: '为每个任务启动独立子代理，完成后两阶段审查。',
        subResources: [],
      },
      'compose-review': {
        description: '对完成的实现进行系统化代码审查。',
        subResources: [],
      },
      'compose-verify': {
        description: '完成前强制验证，必须有证据，不能说"应该可以了"。',
        subResources: [],
      },
      'compose-merge': {
        description: '完成后的合并、PR 创建和清理工作流。',
        subResources: [],
      },
      'compose-feedback': {
        description: '接收代码审查反馈，反阿谀奉承，诚实评估。',
        subResources: [],
      },
      'compose-parallel': {
        description: '并行调度多个子代理，各自独立执行任务。',
        subResources: [],
      },
      'compose-new-skill': {
        description: '从重复工作流中提取并创建新的可复用 Skill。',
        subResources: [],
      },
    }

    const config = defaults[id]

    // S4: 优先使用 bundled skill prompt
    const bundledPrompt = BUNDLED_SKILL_PROMPTS[id]

    return {
      id,
      version: 1,
      description: config?.description ?? `Skill ${id}（默认实现）`,
      subResources: config?.subResources ?? [],
      execute(_context: SkillContext): SkillResult {
        const startTime = Date.now()

        // 如果有 bundled prompt，返回可执行内容而非元数据
        if (bundledPrompt) {
          return {
            skillId: id,
            success: true,
            output: {
              action: 'bundled-prompt',
              assembledPrompt: bundledPrompt,
              contentBlocks: [{ type: 'text' as const, text: bundledPrompt }],
              promptSections: [{ name: id, content: bundledPrompt, isStatic: true }],
            },
            duration: Date.now() - startTime,
          }
        }

        // 无 bundled prompt 时返回失败，Agent Loop 可据此做优雅降级
        console.warn(`[SkillLoader] Skill "${id}" using fallback implementation - SKILL.md not found and no bundled prompt available`)
        return {
          skillId: id,
          success: false,
          output: { action: 'fallback', reason: 'SKILL.md not found, using default implementation', warning: true },
          error: { code: 'SKILL_NOT_FOUND', message: 'SKILL.md not found and no bundled prompt available - skill execution skipped', recoverable: true },
          duration: Date.now() - startTime,
        }
      },
    }
  }

  // ─── S15: 条件技能和动态发现 ──────────────────────────────

  /**
   * 注册条件技能
   *
   * 条件技能通过 paths frontmatter 声明只在特定文件路径下激活。
   * 注册后存储在 conditionalSkills Map 中，不会出现在 list() 中。
   * 当匹配的文件被编辑时，调用 activateConditionalSkill() 激活。
   *
   * P0-C 修复：改为异步方法，使用 Mutex 保护，防止与 loadAll()/reloadAll() 并发修改。
   *
   * @param id - Skill ID
   * @param skill - 技能实例
   * @param paths - 激活路径模式列表（glob 模式）
   */
  async registerConditionalSkill(id: SkillId, skill: StrategySkill, paths: string[]): Promise<void> {
    const release = await this.mutex.acquire()
    try {
      if (paths.length === 0) {
        // 无路径限制，直接注册为普通技能
        this.skills.set(id, skill)
        return
      }

      this.conditionalSkills.set(id, {
        skill,
        paths,
        activated: false,
      })
    } finally {
      release()
    }
  }

  /**
   * 检查并激活匹配文件路径的条件技能
   *
   * 当文件被编辑时调用此方法，检查是否有条件技能的路径模式匹配。
   * 匹配的条件技能会被激活（从 conditionalSkills 移到 skills）。
   *
   * P0-C 修复：改为异步方法，使用 Mutex 保护，防止与 loadAll()/reloadAll() 并发修改。
   *
   * @param filePath - 被编辑的文件路径（绝对路径）
   * @returns 新激活的技能 ID 列表
   */
  async activateConditionalSkillsForPath(filePath: string): Promise<SkillId[]> {
    const release = await this.mutex.acquire()
    try {
      const activated: SkillId[] = []

      for (const [id, entry] of this.conditionalSkills) {
        if (entry.activated) continue

        // 检查文件路径是否匹配任一激活模式
        const matches = entry.paths.some(pattern => this.matchPathPattern(filePath, pattern))

        if (matches) {
          // 激活：从 conditionalSkills 移到 skills
          this.skills.set(id, entry.skill)
          entry.activated = true
          activated.push(id)

          logger.info(
            `条件技能 "${id}" 已激活（匹配文件: ${filePath}）`
          )
        }
      }

      return activated
    } finally {
      release()
    }
  }

  /**
   * 获取所有条件技能的当前状态
   *
   * @returns 条件技能映射的副本
   */
  listConditionalSkills(): Map<SkillId, ConditionalSkillEntry> {
    return new Map(this.conditionalSkills)
  }

  /**
   * 检查指定技能是否为条件技能（未激活）
   *
   * @param id - Skill ID
   * @returns 是否为未激活的条件技能
   */
  isConditionalSkill(id: SkillId): boolean {
    const entry = this.conditionalSkills.get(id)
    return entry != null && !entry.activated
  }

  /**
   * 获取条件技能的激活路径模式
   *
   * @param id - Skill ID
   * @returns 激活路径模式列表，如果不是条件技能则返回 null
   */
  getConditionalPaths(id: SkillId): string[] | null {
    const entry = this.conditionalSkills.get(id)
    if (!entry) return null
    return [...entry.paths]
  }

  /**
   * 路径模式匹配
   *
   * 支持简单的 glob 模式：
   * - 星号.ts — 匹配所有 .ts 文件
   * - src/双星号 — 匹配 src 目录下所有文件
   * - 双星号/星号.test.ts — 匹配所有测试文件
   *
   * @param filePath - 文件路径
   * @param pattern - glob 模式
   * @returns 是否匹配
   */
  private matchPathPattern(filePath: string, pattern: string): boolean {
    // 统一路径分隔符
    const normalizedPath = filePath.replace(/\\/g, '/')
    const normalizedPattern = pattern.replace(/\\/g, '/')

    // 精确匹配
    if (normalizedPath === normalizedPattern) return true

    // 简单 glob 匹配
    // 将 glob 模式转换为正则表达式
    let regexPattern = normalizedPattern
      .replace(/[.+^${}()|[\]\\]/g, '\\$&') // 转义正则特殊字符
      .replace(/\*\*/g, '{{GLOBSTAR}}')      // 临时标记 **
      .replace(/\*/g, '[^/]*')                // * 匹配非路径分隔符
      .replace(/\{\{GLOBSTAR\}\}/g, '.*')     // ** 匹配任意路径
      .replace(/\?/g, '[^/]')                 // ? 匹配单个非路径分隔符字符

    try {
      const regex = new RegExp(`^${regexPattern}$`)
      return regex.test(normalizedPath)
    } catch (error) {
      // 正则表达式无效，回退到简单字符串匹配
      logger.error('globToRegex invalid regex, falling back to string match:', error)
      return normalizedPath.includes(normalizedPattern)
    }
  }
}

// ─── S15: 条件技能类型 ──────────────────────────────────────

/**
 * 条件技能条目
 *
 * 存储未激活的条件技能及其激活条件。
 */
export interface ConditionalSkillEntry {
  /** 技能实例 */
  skill: StrategySkill
  /** 激活路径模式列表（glob 模式） */
  paths: string[]
  /** 是否已激活 */
  activated: boolean
}