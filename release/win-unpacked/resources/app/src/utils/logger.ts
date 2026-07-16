/**
 * 结构化日志工具
 *
 * 提供带模块前缀的日志输出，替代裸 console.log/warn/error 调用。
 * 支持通过环境变量 DEBUG 控制调试日志输出。
 *
 * 用法：
 * ```ts
 * import { createLogger } from '../utils/logger.js'
 * const logger = createLogger('SkillRegistry')
 *
 * logger.info('技能已加载', { count: 5 })
 * // → [SkillRegistry] 技能已加载 { count: 5 }
 *
 * logger.warn('配置缺失，使用默认值')
 * // → [SkillRegistry] 配置缺失，使用默认值
 *
 * logger.error('数据库连接失败', new Error('ECONNREFUSED'))
 * // → [SkillRegistry] 数据库连接失败 Error: ECONNREFUSED
 *
 * logger.debug('详细调试信息', { payload: data })
 * // → 仅在 DEBUG 环境变量设置时输出
 * ```
 *
 * 迁移指南：
 * 1. 在文件顶部导入：`import { createLogger } from '../utils/logger.js'`
 * 2. 创建模块 logger：`const logger = createLogger('ModuleName')`
 * 3. 将 `console.log(msg)` 替换为 `logger.info(msg)`
 * 4. 将 `console.warn(msg)` 替换为 `logger.warn(msg)`
 * 5. 将 `console.error(msg)` 替换为 `logger.error(msg)`
 * 6. 调试日志使用 `logger.debug(msg)`（仅 DEBUG 模式输出）
 *
 * @module utils/logger
 */

/** Logger 接口定义 */
export interface Logger {
  /** 信息日志（替代 console.log） */
  info(msg: string, data?: unknown): void
  /** 警告日志（替代 console.warn） */
  warn(msg: string, data?: unknown): void
  /** 错误日志（替代 console.error） */
  error(msg: string, data?: unknown): void
  /** 调试日志（仅 DEBUG 环境变量设置时输出） */
  debug(msg: string, data?: unknown): void
}

/**
 * 检查调试模式是否启用
 *
 * 当环境变量 DEBUG 被设置（非空字符串）时启用调试输出。
 */
function isDebugEnabled(): boolean {
  return Boolean(process.env.DEBUG)
}

/**
 * 格式化日志前缀
 *
 * 格式：[module] message
 */
function formatPrefix(module: string): string {
  return `[${module}]`
}

/**
 * 创建带模块前缀的结构化 logger
 *
 * @param module - 模块名称，用于日志前缀标识
 * @returns Logger 实例
 *
 * @example
 * ```ts
 * const logger = createLogger('CredentialStore')
 * logger.info('从文件加载了 3 个凭证')
 * // 输出：[CredentialStore] 从文件加载了 3 个凭证
 * ```
 */
export function createLogger(module: string): Logger {
  const prefix = formatPrefix(module)

  return {
    info(msg: string, data?: unknown): void {
      if (data !== undefined) {
        console.log(`${prefix} ${msg}`, data)
      } else {
        console.log(`${prefix} ${msg}`)
      }
    },

    warn(msg: string, data?: unknown): void {
      if (data !== undefined) {
        console.warn(`${prefix} ${msg}`, data)
      } else {
        console.warn(`${prefix} ${msg}`)
      }
    },

    error(msg: string, data?: unknown): void {
      if (data !== undefined) {
        console.error(`${prefix} ${msg}`, data)
      } else {
        console.error(`${prefix} ${msg}`)
      }
    },

    debug(msg: string, data?: unknown): void {
      if (!isDebugEnabled()) return
      if (data !== undefined) {
        console.log(`${prefix} [DEBUG] ${msg}`, data)
      } else {
        console.log(`${prefix} [DEBUG] ${msg}`)
      }
    },
  }
}