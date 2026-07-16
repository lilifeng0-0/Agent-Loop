/**
 * ConfigPatcher — 配置文件安全修改器
 *
 * 让进化引擎能安全修改 config.json 中的配置项。
 *
 * 安全机制：
 * 1. 白名单：只允许修改预定义的配置键
 * 2. 范围约束：每个键都有 min/max 值范围
 * 3. 原子写入：先写临时文件，再 rename 替换
 * 4. 自动回滚：修改后验证，失败则回滚
 * 5. 审计日志：所有修改记录到 ~/.evo-forge/data/config-audit.jsonl
 * 6. 金丝雀：先在部分会话验证，再全量部署
 *
 * @module evolution/patch/config-patcher
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import type { ConfigPatchChange } from '../../types/patch.js'
import { getConfig, clearConfigCache } from '../../config/loader.js'
import { PATHS } from '../../config/paths.js'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('ConfigPatcher')

// ─── 类型定义 ──────────────────────────────────────────────

/** 可进化的配置键定义 */
export interface EvolvableConfigKey {
  /** 配置键路径（点分隔，如 'tools.bashTimeout'） */
  key: string
  /** 值类型 */
  type: 'number' | 'string' | 'boolean'
  /** 最小值（number 类型） */
  min?: number
  /** 最大值（number 类型） */
  max?: number
  /** 允许的值列表（enum 类型） */
  allowedValues?: unknown[]
  /** 默认值 */
  defaultValue: unknown
  /** 描述 */
  description: string
  /** 调优策略 */
  tuningStrategy: 'incremental' | 'categorical'
  /** 增量调优步长（number 类型） */
  step?: number
}

/** 配置修改结果 */
export interface ConfigPatchResult {
  /** 是否成功 */
  success: boolean
  /** 修改的配置键列表 */
  modifiedKeys: string[]
  /** 修改前的值 */
  previousValues: Record<string, unknown>
  /** 修改后的值 */
  newValues: Record<string, unknown>
  /** 回滚信息（如果需要回滚） */
  rollback?: {
    reason: string
    rolledBackKeys: string[]
  }
  /** 审计日志 ID */
  auditLogId: string
}

/** 审计日志条目 */
export interface ConfigAuditEntry {
  /** 审计日志 ID */
  id: string
  /** 操作时间戳 */
  timestamp: number
  /** 修改的配置键 */
  key: string
  /** 修改前的值 */
  previousValue: unknown
  /** 修改后的值 */
  newValue: unknown
  /** 修改原因 */
  reason: string
  /** 是否已回滚 */
  rolledBack: boolean
  /** 回滚时间（如果已回滚） */
  rollbackTimestamp?: number
  /** 金丝雀状态 */
  canaryStatus: 'pending' | 'validated' | 'failed' | 'promoted'
}

/** 金丝雀部署状态 */
interface CanaryState {
  /** 配置键 */
  key: string
  /** 金丝雀值 */
  canaryValue: unknown
  /** 原始值 */
  originalValue: unknown
  /** 开始时间 */
  startTime: number
  /** 验证会话数 */
  validatedSessions: number
  /** 失败会话数 */
  failedSessions: number
  /** 状态 */
  status: 'pending' | 'validated' | 'failed' | 'promoted'
}

// ─── 可进化的配置键白名单 ──────────────────────────────────

/** 可进化的配置键白名单 */
const EVOLVABLE_KEYS: EvolvableConfigKey[] = [
  { key: 'tools.bashTimeout', type: 'number', min: 5000, max: 300000, defaultValue: 120000, description: 'bash 命令超时时间（毫秒）', tuningStrategy: 'incremental', step: 5000 },
  { key: 'tools.searchBackendTimeout', type: 'number', min: 5000, max: 60000, defaultValue: 15000, description: '搜索后端超时时间（毫秒）', tuningStrategy: 'incremental', step: 2000 },
  { key: 'tools.webFetchTimeout', type: 'number', min: 5000, max: 60000, defaultValue: 30000, description: 'web-fetch 超时时间（毫秒）', tuningStrategy: 'incremental', step: 5000 },
  { key: 'tools.readLimit', type: 'number', min: 1000, max: 100000, defaultValue: 50000, description: '文件读取行数限制', tuningStrategy: 'incremental', step: 5000 },
  { key: 'skills.toolPipelineTimeout', type: 'number', min: 5000, max: 120000, defaultValue: 30000, description: '工具管道超时时间（毫秒）', tuningStrategy: 'incremental', step: 5000 },
  { key: 'evolution.learningRate', type: 'number', min: 0.05, max: 0.8, defaultValue: 0.3, description: '进化学习率', tuningStrategy: 'incremental', step: 0.05 },
  { key: 'evolution.clusterMinSize', type: 'number', min: 1, max: 10, defaultValue: 2, description: '失败聚类最小大小', tuningStrategy: 'incremental', step: 1 },
  { key: 'evolution.clusterSimilarity', type: 'number', min: 0.1, max: 0.9, defaultValue: 0.4, description: '聚类相似度阈值', tuningStrategy: 'incremental', step: 0.1 },
]

/** 审计日志文件路径 */
const AUDIT_LOG_PATH = path.join(PATHS.DATA_DIR, 'config-audit.jsonl')

/** 金丝雀验证所需的最少成功会话数 */
const CANARY_MIN_SUCCESS_SESSIONS = 3

/** 金丝雀最大失败会话数（超过则回滚） */
const CANARY_MAX_FAILURE_SESSIONS = 2

/** 金丝雀超时时间（毫秒，默认 5 分钟） */
const CANARY_TIMEOUT_MS = 5 * 60 * 1000

// ─── ConfigPatcher 类 ──────────────────────────────────────

/**
 * ConfigPatcher — 配置文件安全修改器
 *
 * 让进化引擎能安全修改 config.json 中的配置项。
 * 所有修改都经过白名单验证、范围约束、原子写入和审计日志。
 */
export class ConfigPatcher {
  /** 审计日志缓存（内存中） */
  private auditLogCache: ConfigAuditEntry[] = []

  /** 金丝雀部署状态 */
  private canaryStates: Map<string, CanaryState> = new Map()

  /** 审计日志是否已从文件加载 */
  private auditLogLoaded = false

  /** 配置文件路径 */
  private configPath: string

  constructor(configPath?: string) {
    this.configPath = configPath ?? path.resolve(process.cwd(), 'config.json')
  }

  // ─── 公共接口 ─────────────────────────────────────────────

  /**
   * 应用配置修改
   *
   * 安全流程：
   * 1. 验证所有修改是否在白名单内
   * 2. 验证值是否在允许范围内
   * 3. 读取当前配置，记录修改前的值
   * 4. 应用修改，原子写入配置文件
   * 5. 验证修改后的配置是否可正常加载
   * 6. 如果验证失败，自动回滚
   * 7. 记录审计日志
   *
   * @param changes - 要修改的配置项列表
   * @param configPath - config.json 文件路径（可选，覆盖构造函数中的路径）
   * @returns 修改结果
   */
  async applyPatch(changes: ConfigPatchChange[], configPath?: string): Promise<ConfigPatchResult> {
    const targetPath = configPath ?? this.configPath
    const auditLogId = this.generateAuditLogId()

    // 1. 验证所有修改
    const validation = this.validatePatch(changes)
    if (!validation.valid) {
      logger.warn(`配置修改验证失败: ${validation.violations.join('; ')}`)
      return {
        success: false,
        modifiedKeys: [],
        previousValues: {},
        newValues: {},
        auditLogId,
      }
    }

    // 2. 读取当前配置
    let currentConfig: Record<string, unknown>
    try {
      currentConfig = await this.readConfigFile(targetPath)
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error)
      logger.error(`读取配置文件失败: ${errorMsg}`)
      return {
        success: false,
        modifiedKeys: [],
        previousValues: {},
        newValues: {},
        auditLogId,
      }
    }

    // 3. 记录修改前的值并应用修改
    const previousValues: Record<string, unknown> = {}
    const newValues: Record<string, unknown> = {}
    const modifiedKeys: string[] = []

    for (const change of changes) {
      const configKey = change.configKey
      const previousValue = this.getNestedValue(currentConfig, configKey)
      previousValues[configKey] = previousValue
      newValues[configKey] = change.newValue
      modifiedKeys.push(configKey)

      // 应用修改到配置对象
      this.setNestedValue(currentConfig, configKey, change.newValue)
    }

    // 4. 原子写入配置文件
    try {
      await this.atomicWriteConfig(targetPath, currentConfig)
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error)
      logger.error(`原子写入配置文件失败: ${errorMsg}`)
      return {
        success: false,
        modifiedKeys: [],
        previousValues,
        newValues,
        auditLogId,
      }
    }

    // 5. 验证修改后的配置是否可正常加载
    let needsRollback = false
    let rollbackReason = ''
    try {
      clearConfigCache()
      const reloadedConfig = getConfig()
      // 基本验证：配置对象不为空，且修改的值确实生效
      for (const key of modifiedKeys) {
        const actualValue = this.getNestedValue(reloadedConfig as unknown as Record<string, unknown>, key)
        const expectedValue = newValues[key]
        if (actualValue !== expectedValue) {
          needsRollback = true
          rollbackReason = `配置键 ${key} 写入后验证失败：期望 ${JSON.stringify(expectedValue)}，实际 ${JSON.stringify(actualValue)}`
          break
        }
      }
    } catch (error) {
      needsRollback = true
      const errorMsg = error instanceof Error ? error.message : String(error)
      rollbackReason = `配置加载验证失败: ${errorMsg}`
    }

    // 6. 如果验证失败，自动回滚
    let rollbackInfo: ConfigPatchResult['rollback'] | undefined
    if (needsRollback) {
      logger.warn(`配置修改验证失败，自动回滚: ${rollbackReason}`)
      // 回滚：恢复修改前的值
      for (const key of modifiedKeys) {
        this.setNestedValue(currentConfig, key, previousValues[key])
      }
      try {
        await this.atomicWriteConfig(targetPath, currentConfig)
        clearConfigCache()
      } catch (rollbackError) {
        const errorMsg = rollbackError instanceof Error ? rollbackError.message : String(rollbackError)
        logger.error(`回滚配置文件失败: ${errorMsg}`)
      }

      rollbackInfo = {
        reason: rollbackReason,
        rolledBackKeys: [...modifiedKeys],
      }
    }

    // 7. 记录审计日志
    for (const key of modifiedKeys) {
      const entry: ConfigAuditEntry = {
        id: auditLogId,
        timestamp: Date.now(),
        key,
        previousValue: previousValues[key],
        newValue: newValues[key],
        reason: changes.find(c => c.configKey === key)?.reason ?? '进化引擎自动调优',
        rolledBack: needsRollback,
        canaryStatus: needsRollback ? 'failed' : 'pending',
      }
      await this.appendAuditLog(entry)
    }

    return {
      success: !needsRollback,
      modifiedKeys: needsRollback ? [] : modifiedKeys,
      previousValues,
      newValues,
      rollback: rollbackInfo,
      auditLogId,
    }
  }

  /**
   * 验证配置修改是否安全
   *
   * 检查：
   * 1. 所有配置键是否在白名单内
   * 2. 值类型是否匹配
   * 3. 数值是否在允许范围内
   * 4. 枚举值是否在允许列表中
   *
   * @param changes - 要验证的配置修改列表
   * @returns 验证结果和违规列表
   */
  validatePatch(changes: ConfigPatchChange[]): { valid: boolean; violations: string[] } {
    const violations: string[] = []

    for (const change of changes) {
      const keyDef = this.getEvolvableKeyDef(change.configKey)

      // 检查白名单
      if (!keyDef) {
        violations.push(`配置键 '${change.configKey}' 不在可进化白名单中`)
        continue
      }

      // 检查值类型
      if (typeof change.newValue !== keyDef.type) {
        violations.push(`配置键 '${change.configKey}' 类型不匹配：期望 ${keyDef.type}，实际 ${typeof change.newValue}`)
        continue
      }

      // 数值范围检查
      if (keyDef.type === 'number') {
        const numValue = change.newValue as number
        if (keyDef.min !== undefined && numValue < keyDef.min) {
          violations.push(`配置键 '${change.configKey}' 值 ${numValue} 低于最小值 ${keyDef.min}`)
        }
        if (keyDef.max !== undefined && numValue > keyDef.max) {
          violations.push(`配置键 '${change.configKey}' 值 ${numValue} 超过最大值 ${keyDef.max}`)
        }
      }

      // 枚举值检查
      if (keyDef.allowedValues && !keyDef.allowedValues.includes(change.newValue)) {
        violations.push(`配置键 '${change.configKey}' 值 ${JSON.stringify(change.newValue)} 不在允许列表 [${keyDef.allowedValues.map(v => JSON.stringify(v)).join(', ')}] 中`)
      }
    }

    return {
      valid: violations.length === 0,
      violations,
    }
  }

  /**
   * 回滚到指定审计日志记录的状态
   *
   * 根据审计日志 ID 找到对应的修改记录，恢复修改前的值。
   *
   * @param auditLogId - 审计日志 ID
   * @returns 是否成功回滚
   */
  async rollback(auditLogId: string): Promise<boolean> {
    await this.ensureAuditLogLoaded()
    const entries = this.auditLogCache.filter(e => e.id === auditLogId && !e.rolledBack)

    if (entries.length === 0) {
      logger.warn(`未找到审计日志 ID ${auditLogId} 对应的可回滚记录`)
      return false
    }

    // 读取当前配置
    let currentConfig: Record<string, unknown>
    try {
      currentConfig = await this.readConfigFile(this.configPath)
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error)
      logger.error(`回滚时读取配置文件失败: ${errorMsg}`)
      return false
    }

    // 恢复修改前的值
    const rolledBackKeys: string[] = []
    for (const entry of entries) {
      this.setNestedValue(currentConfig, entry.key, entry.previousValue)
      rolledBackKeys.push(entry.key)
    }

    // 原子写入
    try {
      await this.atomicWriteConfig(this.configPath, currentConfig)
      clearConfigCache()
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error)
      logger.error(`回滚时写入配置文件失败: ${errorMsg}`)
      return false
    }

    // 更新审计日志
    for (const entry of entries) {
      entry.rolledBack = true
      entry.rollbackTimestamp = Date.now()
      entry.canaryStatus = 'failed'
    }
    await this.persistAuditLog()

    logger.info(`已回滚审计日志 ID ${auditLogId} 的 ${rolledBackKeys.length} 个配置修改`)
    return true
  }

  /**
   * 获取可进化的配置键列表
   *
   * @returns 可进化的配置键定义列表
   */
  getEvolvableKeys(): EvolvableConfigKey[] {
    return [...EVOLVABLE_KEYS]
  }

  /**
   * 获取配置修改历史
   *
   * @param limit - 返回的最大条目数（默认 100）
   * @returns 审计日志条目列表（按时间倒序）
   */
  async getAuditLog(limit?: number): Promise<ConfigAuditEntry[]> {
    await this.ensureAuditLogLoaded()
    const sorted = [...this.auditLogCache].sort((a, b) => b.timestamp - a.timestamp)
    return sorted.slice(0, limit ?? 100)
  }

  // ─── 金丝雀部署 ──────────────────────────────────────────

  /**
   * 启动金丝雀部署
   *
   * 配置修改先在部分会话中验证，再全量部署。
   * 金丝雀期间，修改的值仅对标记为 canary 的会话生效。
   *
   * @param key - 配置键
   * @param value - 金丝雀值
   * @returns 金丝雀部署是否成功启动
   */
  async startCanary(key: string, value: unknown): Promise<boolean> {
    const keyDef = this.getEvolvableKeyDef(key)
    if (!keyDef) {
      logger.warn(`金丝雀部署失败：配置键 '${key}' 不在白名单中`)
      return false
    }

    // 获取当前值
    const config = getConfig() as unknown as Record<string, unknown>
    const originalValue = this.getNestedValue(config, key)

    // 验证金丝雀值
    const validation = this.validatePatch([{
      path: `config.json#${key}`,
      operation: 'replace',
      newValue: value,
      description: `金丝雀部署 ${key}`,
      configPath: 'config.json',
      configKey: key,
      reason: '金丝雀验证',
      allowedKeys: [key],
      valueRange: keyDef.min !== undefined || keyDef.max !== undefined
        ? { min: keyDef.min, max: keyDef.max }
        : undefined,
    }])

    if (!validation.valid) {
      logger.warn(`金丝雀值验证失败: ${validation.violations.join('; ')}`)
      return false
    }

    // 记录金丝雀状态
    const canaryState: CanaryState = {
      key,
      canaryValue: value,
      originalValue,
      startTime: Date.now(),
      validatedSessions: 0,
      failedSessions: 0,
      status: 'pending',
    }
    this.canaryStates.set(key, canaryState)

    logger.info(`金丝雀部署已启动: ${key} = ${JSON.stringify(value)}（原始值: ${JSON.stringify(originalValue)}）`)
    return true
  }

  /**
   * 报告金丝雀会话结果
   *
   * 金丝雀期间，每个会话完成后应调用此方法报告结果。
   * 当成功会话数达到阈值时，金丝雀自动晋升为全量部署。
   * 当失败会话数达到阈值时，金丝雀自动回滚。
   *
   * @param key - 配置键
   * @param success - 会话是否成功
   * @returns 金丝雀当前状态
   */
  reportCanaryResult(key: string, success: boolean): CanaryState['status'] {
    const canaryState = this.canaryStates.get(key)
    if (!canaryState) {
      logger.warn(`未找到配置键 '${key}' 的金丝雀状态`)
      return 'failed'
    }

    // 检查金丝雀是否超时
    if (Date.now() - canaryState.startTime > CANARY_TIMEOUT_MS) {
      canaryState.status = 'failed'
      logger.warn(`金丝雀部署超时: ${key}`)
      return canaryState.status
    }

    if (success) {
      canaryState.validatedSessions++
    } else {
      canaryState.failedSessions++
    }

    // 检查是否达到晋升或回滚阈值
    if (canaryState.validatedSessions >= CANARY_MIN_SUCCESS_SESSIONS) {
      canaryState.status = 'validated'
      logger.info(`金丝雀部署验证通过: ${key}（${canaryState.validatedSessions} 个成功会话）`)
    } else if (canaryState.failedSessions >= CANARY_MAX_FAILURE_SESSIONS) {
      canaryState.status = 'failed'
      logger.warn(`金丝雀部署验证失败: ${key}（${canaryState.failedSessions} 个失败会话）`)
    }

    return canaryState.status
  }

  /**
   * 晋升金丝雀为全量部署
   *
   * 金丝雀验证通过后，将修改应用到所有会话。
   *
   * @param key - 配置键
   * @returns 是否成功晋升
   */
  async promoteCanary(key: string): Promise<boolean> {
    const canaryState = this.canaryStates.get(key)
    if (!canaryState) {
      logger.warn(`未找到配置键 '${key}' 的金丝雀状态`)
      return false
    }

    if (canaryState.status !== 'validated') {
      logger.warn(`金丝雀部署尚未验证通过，无法晋升: ${key}（当前状态: ${canaryState.status}）`)
      return false
    }

    // 应用金丝雀值为全量配置
    const change: ConfigPatchChange = {
      path: `config.json#${key}`,
      operation: 'replace',
      newValue: canaryState.canaryValue,
      description: `金丝雀晋升: ${key}`,
      configPath: 'config.json',
      configKey: key,
      reason: `金丝雀验证通过（${canaryState.validatedSessions} 个成功会话）`,
      allowedKeys: [key],
    }

    const result = await this.applyPatch([change])
    if (result.success) {
      canaryState.status = 'promoted'
      logger.info(`金丝雀已晋升为全量部署: ${key}`)
    }

    return result.success
  }

  /**
   * 获取金丝雀部署状态
   *
   * @param key - 配置键（可选，不传则返回所有金丝雀状态）
   * @returns 金丝雀部署状态
   */
  getCanaryState(key?: string): Map<string, CanaryState> | CanaryState | undefined {
    if (key) {
      return this.canaryStates.get(key)
    }
    return new Map(this.canaryStates)
  }

  // ─── 内部方法 ─────────────────────────────────────────────

  /**
   * 获取可进化配置键的定义
   */
  private getEvolvableKeyDef(key: string): EvolvableConfigKey | undefined {
    return EVOLVABLE_KEYS.find(k => k.key === key)
  }

  /**
   * 生成审计日志 ID
   */
  private generateAuditLogId(): string {
    return `cfg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  }

  /**
   * 读取配置文件
   */
  private async readConfigFile(filePath: string): Promise<Record<string, unknown>> {
    const raw = await fs.promises.readFile(filePath, 'utf-8')
    return JSON.parse(raw) as Record<string, unknown>
  }

  /**
   * 原子写入配置文件
   *
   * 先写临时文件，再 rename 替换，确保写入的原子性。
   * 在 Windows 上 rename 可能失败（目标文件已存在），使用先删后写策略。
   */
  private async atomicWriteConfig(filePath: string, config: Record<string, unknown>): Promise<void> {
    const dir = path.dirname(filePath)
    const tmpPath = path.join(dir, `.config-${Date.now()}.tmp`)

    // 确保目录存在
    await fs.promises.mkdir(dir, { recursive: true })

    // 写入临时文件
    const content = JSON.stringify(config, null, 2)
    await fs.promises.writeFile(tmpPath, content, 'utf-8')

    // 原子替换：Windows 上 rename 不支持覆盖已存在的文件
    try {
      await fs.promises.rename(tmpPath, filePath)
    } catch (renameError) {
      // Windows fallback：先删除目标文件，再重命名
      try {
        await fs.promises.unlink(filePath)
        await fs.promises.rename(tmpPath, filePath)
      } catch (fallbackError) {
        // 清理临时文件
        try {
          await fs.promises.unlink(tmpPath)
        } catch {
          // 忽略清理失败
        }
        throw fallbackError
      }
    }
  }

  /**
   * 获取嵌套对象的值
   *
   * 支持点分隔的键路径，如 'tools.bashTimeout'。
   */
  private getNestedValue(obj: Record<string, unknown>, keyPath: string): unknown {
    const parts = keyPath.split('.')
    let current: unknown = obj
    for (const part of parts) {
      if (current === null || current === undefined || typeof current !== 'object') {
        return undefined
      }
      current = (current as Record<string, unknown>)[part]
    }
    return current
  }

  /**
   * 设置嵌套对象的值
   *
   * 支持点分隔的键路径，如 'tools.bashTimeout'。
   * 如果中间层级不存在，会自动创建空对象。
   */
  private setNestedValue(obj: Record<string, unknown>, keyPath: string, value: unknown): void {
    const parts = keyPath.split('.')
    let current: Record<string, unknown> = obj
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i]!
      if (!(part in current) || typeof current[part] !== 'object' || current[part] === null) {
        current[part] = {}
      }
      current = current[part] as Record<string, unknown>
    }
    const lastPart = parts[parts.length - 1]!
    current[lastPart] = value
  }

  /**
   * 确保审计日志已从文件加载
   */
  private async ensureAuditLogLoaded(): Promise<void> {
    if (this.auditLogLoaded) return
    this.auditLogLoaded = true

    try {
      await fs.promises.mkdir(path.dirname(AUDIT_LOG_PATH), { recursive: true })
      const content = await fs.promises.readFile(AUDIT_LOG_PATH, 'utf-8')
      const lines = content.split('\n').filter(line => line.trim().length > 0)
      this.auditLogCache = lines.map(line => {
        try {
          return JSON.parse(line) as ConfigAuditEntry
        } catch {
          return null
        }
      }).filter((entry): entry is ConfigAuditEntry => entry !== null)
    } catch {
      // 文件不存在或无法读取，使用空缓存
      this.auditLogCache = []
    }
  }

  /**
   * 追加审计日志条目
   */
  private async appendAuditLog(entry: ConfigAuditEntry): Promise<void> {
    await this.ensureAuditLogLoaded()
    this.auditLogCache.push(entry)

    // 持久化到文件（追加模式）
    try {
      await fs.promises.mkdir(path.dirname(AUDIT_LOG_PATH), { recursive: true })
      const line = JSON.stringify(entry) + '\n'
      await fs.promises.appendFile(AUDIT_LOG_PATH, line, 'utf-8')
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error)
      logger.error(`写入审计日志失败: ${errorMsg}`)
    }
  }

  /**
   * 持久化审计日志（全量写入）
   *
   * 用于回滚操作后更新已有条目的状态。
   */
  private async persistAuditLog(): Promise<void> {
    try {
      await fs.promises.mkdir(path.dirname(AUDIT_LOG_PATH), { recursive: true })
      const lines = this.auditLogCache.map(entry => JSON.stringify(entry)).join('\n') + '\n'
      await fs.promises.writeFile(AUDIT_LOG_PATH, lines, 'utf-8')
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error)
      logger.error(`持久化审计日志失败: ${errorMsg}`)
    }
  }
}