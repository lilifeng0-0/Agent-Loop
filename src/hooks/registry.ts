/**
 * HookRegistry — Hook 注册表
 *
 * 从 hooks.json 文件加载 Hook 配置，管理 Hook 的注册和查询。
 * 支持按事件类型和工具名称匹配查询。
 *
 * 当 hooks.json 不存在或格式错误时，系统正常运行（功能降级）。
 *
 * @module hooks/registry
 */

import { readFile } from 'node:fs/promises'

import type {
  HookConfig,
  HookEvent,
  HooksConfigFile,
} from './types'
import { createLogger } from '../utils/logger'
import { PATHS } from '../config'

const logger = createLogger('HookRegistry')

/**
 * 简单的 glob 模式匹配
 *
 * 支持 * 和 ? 通配符，用于 Hook 的 matcher 字段匹配工具名称。
 * 不依赖外部 minimatch 库，避免引入额外依赖。
 *
 * @param str - 待匹配字符串
 * @param pattern - glob 模式
 * @returns 是否匹配
 */
function simpleGlobMatch(str: string, pattern: string): boolean {
  // 将 glob 模式转换为正则表达式
  const regexStr = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&') // 转义正则特殊字符
    .replace(/\*/g, '.*')                   // * 匹配任意字符序列
    .replace(/\?/g, '.')                    // ? 匹配单个字符

  const regex = new RegExp(`^${regexStr}$`, 'i')
  return regex.test(str)
}

/**
 * Hook 注册表
 *
 * 集中管理 Hook 的注册、查询和匹配，
 * 是 Hooks 子系统的核心数据结构。
 */
export class HookRegistry {
  /** 按事件类型分组的 Hook 配置映射 */
  private hooks: Map<HookEvent, HookConfig[]> = new Map()

  /** 是否已加载配置 */
  private loaded = false

  /** 加载过程中的错误信息 */
  private loadError: string | null = null

  /**
   * 从 hooks.json 文件加载配置
   *
   * 如果文件不存在或格式错误，跳过所有 hook 并记录错误。
   * 不阻塞调用方，系统正常运行。
   *
   * @param filePath - hooks.json 文件路径
   */
  async loadFromFile(filePath: string): Promise<void> {
    try {
      const content = await readFile(filePath, 'utf-8')
      const config: HooksConfigFile = JSON.parse(content)

      if (!Array.isArray(config.hooks)) {
        this.loadError = `hooks.json 格式错误：hooks 字段不是数组`
        this.hooks.clear()
        return
      }

      // 清空现有配置
      this.hooks.clear()

      // 逐个注册
      for (const hook of config.hooks) {
        this.register(hook)
      }

      this.loaded = true
      this.loadError = null
    } catch (error) {
      // 文件不存在或解析失败，不阻塞
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        // hooks.json 不存在，正常运行
        this.loaded = true
        this.loadError = null
      } else {
        this.loadError = `hooks.json 加载失败：${error instanceof Error ? error.message : String(error)}`
        this.hooks.clear()
      }
    }
  }

  /**
   * 从 ~/.claude/settings.json 文件加载 Hooks 配置
   *
   * Claude Code 兼容：读取 settings.json 中的 hooks 字段。
   *
   * @param filePath - settings.json 文件路径（默认 ~/.claude/settings.json）
   */
  async loadFromClaudeSettings(filePath?: string): Promise<void> {
    const settingsPath = filePath ?? PATHS.CLAUDE_SETTINGS
    try {
      const content = await readFile(settingsPath, 'utf-8')
      const settings = JSON.parse(content) as { hooks?: HookConfig[] | Record<string, HookConfig[]> }

      if (!settings.hooks) return

      if (Array.isArray(settings.hooks)) {
        for (const hook of settings.hooks) {
          this.register(hook)
        }
      } else if (typeof settings.hooks === 'object') {
        for (const hooks of Object.values(settings.hooks)) {
          if (Array.isArray(hooks)) {
            for (const hook of hooks) {
              this.register(hook)
            }
          }
        }
      }

      this.loaded = true
    } catch (error) {
      // settings.json 不存在或格式错误，不阻塞
      logger.error('claude settings load failed:', error)
    }
  }

  /**
   * 注册单个 Hook
   *
   * 将 Hook 配置添加到对应事件类型的列表中。
   *
   * @param config - Hook 配置
   */
  register(config: HookConfig): void {
    const event = config.event
    if (!this.hooks.has(event)) {
      this.hooks.set(event, [])
    }
    this.hooks.get(event)!.push(config)
  }

  /**
   * 获取指定事件的所有 Hook
   *
   * @param event - 生命周期事件
   * @returns Hook 配置列表
   */
  getHooks(event: HookEvent): HookConfig[] {
    return this.hooks.get(event) ?? []
  }

  /**
   * 获取匹配指定事件和工具名称的 Hook
   *
   * 如果 Hook 配置了 matcher，则使用 glob 模式匹配工具名称；
   * 如果没有配置 matcher，则匹配所有工具名称。
   *
   * @param event - 生命周期事件
   * @param toolName - 工具名称（可选）
   * @returns 匹配的 Hook 配置列表
   */
  getMatchingHooks(event: HookEvent, toolName?: string): HookConfig[] {
    const hooks = this.getHooks(event)

    if (toolName === undefined) {
      return hooks
    }

    return hooks.filter(hook => {
      // 没有 matcher 的 Hook 匹配所有工具
      if (!hook.matcher) {
        return true
      }
      // 使用简单 glob 模式匹配工具名称
      return simpleGlobMatch(toolName, hook.matcher)
    })
  }

  /**
   * 检查是否已加载配置
   */
  isLoaded(): boolean {
    return this.loaded
  }

  /**
   * 获取加载过程中的错误信息
   */
  getLoadError(): string | null {
    return this.loadError
  }

  /**
   * 按全局索引删除 Hook
   *
   * 将所有事件类型的 Hook 按顺序编号，删除指定索引的 Hook。
   *
   * @param globalIndex - 全局索引
   * @returns 是否删除成功
   */
  removeHookByIndex(globalIndex: number): boolean {
    let currentIndex = 0
    for (const [event, hooks] of this.hooks.entries()) {
      if (globalIndex < currentIndex + hooks.length) {
        const localIndex = globalIndex - currentIndex
        hooks.splice(localIndex, 1)
        if (hooks.length === 0) {
          this.hooks.delete(event)
        }
        return true
      }
      currentIndex += hooks.length
    }
    return false
  }

  /**
   * 清空所有已注册的 Hook
   */
  clear(): void {
    this.hooks.clear()
    this.loaded = false
    this.loadError = null
  }

  /**
   * 获取已注册的 Hook 总数
   */
  get size(): number {
    let count = 0
    for (const list of this.hooks.values()) {
      count += list.length
    }
    return count
  }
}