/**
 * Bootstrap — 系统启动引导
 *
 * 实现系统启动时的 Skill 注册流程：
 * 1. 扫描内置 Skill 目录（skills/）
 * 2. 加载配置文件（skill-registry.json）— 含 override，在用户 Skill 注册之前
 * 3. 扫描用户 Skill 目录（user-skills/）— 此时 override 已生效
 * 4. 初始化 SkillRegistry
 * 5. 检测孤儿 Skill
 *
 * @module skills/bootstrap
 */

import * as path from 'node:path'
import { SkillScannerImpl, type ScannedSkill } from './skill-scanner.js'
import { SkillRegistryImpl, type SkillEntry } from './skill-registry.js'
import { ConfigMergerImpl } from './config-merger.js'
import { MarkdownStrategySkill } from './markdown-strategy-skill.js'
import { ScriptSkill } from './script-skill.js'
import { SystemPromptSkill } from './system-prompt.js'
import { BlastRadiusPermissionSkill } from './blast-radius-permission.js'
import { ToolRuntimePipelineSkill } from './tool-runtime-pipeline-skill.js'
import type { StrategySkill } from '../types/skill.js'
import type { MCPClientManager } from '../mcp/client-manager.js'
import type { WsServer } from '../server/websocket.js'
import type { ToolRegistry } from '../tools/registry.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('Bootstrap')

/** Bootstrap 配置 */
export interface BootstrapConfig {
  /** MCP 客户端管理器（可选，用于 MCP Skill 桥接） */
  mcpClientManager?: MCPClientManager
  /** WebSocket 服务器（可选，用于 MCP 状态通知） */
  wsServer?: WsServer
  /** 工具注册表（可选，用于 ToolRuntimePipelineSkill 共享主实例） */
  toolRegistry?: ToolRegistry
}

// ─── 启动引导主函数 ────────────────────────────────────────

/**
 * 系统启动引导
 *
 * 按顺序执行以下步骤：
 * 1. 创建 SkillScannerImpl 实例，扫描内置 Skill 目录并优先注册到 SkillRegistryImpl
 * 2. 加载并应用 skill-registry.json 配置覆盖（含 override）— 在用户 Skill 注册之前
 * 3. 扫描用户 Skill 目录并尝试注册（此时 override 已生效）
 * 4. 初始化 MCP Skill 桥接（可选）
 * 5. 检测孤儿 Skill
 *
 * P1-12 修复：Bootstrap 失败时加载内置的 fallback Skill（硬编码的最小安全策略），
 * 确保即使所有 Skill 加载失败，PermissionSkill 仍然可用。
 *
 * @param baseDir - EvoForge 根目录路径
 * @param config - Bootstrap 配置（可选）
 * @returns 初始化完成的 SkillRegistryImpl 实例
 *
 * @example
 * ```typescript
 * const registry = await bootstrap(process.cwd())
 * const skill = registry.get('compression')
 * ```
 */
export async function bootstrap(baseDir: string, config?: BootstrapConfig): Promise<SkillRegistryImpl> {
  try {
    return await _doBootstrap(baseDir, config)
  } catch (error) {
    // P1-12 修复：Bootstrap 完全失败时，返回包含 fallback Skill 的最小安全 registry
    logger.error(
      `Bootstrap 初始化失败，加载 fallback Skill: ${
        error instanceof Error ? error.message : String(error)
      }`
    )
    return createFallbackRegistry(config)
  }
}

/**
 * Bootstrap 的实际实现（内部函数）
 */
async function _doBootstrap(baseDir: string, config?: BootstrapConfig): Promise<SkillRegistryImpl> {
  const scanner = new SkillScannerImpl()
  const merger = new ConfigMergerImpl()
  const registry = new SkillRegistryImpl()

  // 1. 扫描内置 Skill（优先注册）
  const builtinSkills = await scanner.scanBuiltinSkills(baseDir)
  for (const scanned of builtinSkills) {
    const skill = await createSkillFromScanned(scanned, baseDir, config?.toolRegistry)
    const entry: SkillEntry = {
      skill,
      manifest: scanned.manifest,
      source: 'builtin',
      disabled: false,
    }
    const result = registry.register(entry)
    logRegistration(result, scanned)
  }

  // 2. 加载并应用配置覆盖（含 override）— 在用户 Skill 注册之前！
  //    这样配置的 override: true 在用户 Skill 注册时已生效
  const configPath = path.join(baseDir, 'skill-registry.json')
  try {
    const config = await merger.loadConfig(configPath)
    // 不可变合并：返回新 entries，原始 entries 不被修改
    const mergedEntries = merger.applyConfig(registry.listEntries(), config, registry)
    // 将合并结果写回 registry
    registry.replaceEntries(mergedEntries)
    logger.info(`配置文件加载成功: ${configPath}`)
  } catch (err) {
    // 配置文件不存在或格式错误，使用默认配置
    // P1-B 同类修复：安全处理非 Error 类型异常
    const errorMessage = err instanceof Error ? err.message : String(err)
    if (errorMessage.includes('不存在')) {
      logger.info('配置文件不存在，使用默认配置')
    } else {
      logger.warn(`配置文件加载失败: ${errorMessage}`)
    }
  }

  // 3. 扫描用户 Skill（此时 override 已生效）
  const userSkills = await scanner.scanUserSkills(baseDir)
  for (const scanned of userSkills) {
    const skill = await createSkillFromScanned(scanned, baseDir, config?.toolRegistry)
    const entry: SkillEntry = {
      skill,
      manifest: scanned.manifest,
      source: 'user',
      disabled: false,
    }
    const result = registry.register(entry)
    logRegistration(result, scanned)
  }

  // 4. 检测孤儿 Skill
  detectOrphanSkills(builtinSkills, registry)

  // 5. 初始化 MCP Skill 桥接（可选）
  if (config?.mcpClientManager) {
    try {
      const { McpSkillAdapter } = await import('./mcp-skill-adapter.js')
      const mcpAdapter = new McpSkillAdapter(
        config.mcpClientManager,
        registry,
        config.wsServer,
      )
      await mcpAdapter.initialize()

      // P1-3 修复：McpSkillAdapter.initialize() 已内聚注册 onStatusChange 回调，
      // 不再需要将适配器注入到 WsServer

      logger.info('MCP Skill 桥接初始化完成')
    } catch (error) {
      // MCP 桥接初始化失败不阻塞系统启动
      logger.warn(
        `MCP Skill 桥接初始化失败: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
  }

  logger.info(`Skill 注册完成: ${registry.listAvailable().length} 个可用 Skill`)

  return registry
}

// ─── 辅助函数 ──────────────────────────────────────────────

/**
 * 从扫描结果创建 StrategySkill 实例
 *
 * 根据 manifest.type 决定创建哪种 Skill 实例：
 * - type='script'：创建 ScriptSkill（脚本策略执行器）
 * - type='prompt'|'rules'：创建 MarkdownStrategySkill（Markdown 策略执行器）
 *
 * @param scanned - 扫描结果
 * @returns StrategySkill 实例
 */
async function createSkillFromScanned(scanned: ScannedSkill, baseDir: string, toolRegistry?: ToolRegistry): Promise<StrategySkill> {
  // 脚本 Skill：创建 ScriptSkill 实例
  if (scanned.manifest.type === 'script') {
    const scriptRelPath = scanned.manifest.script
    if (!scriptRelPath) {
      throw new Error(`脚本 Skill "${scanned.manifest.id}" 缺少 script 字段`)
    }

    // 将相对路径解析为绝对路径
    const scriptAbsPath = path.resolve(scanned.dirPath, scriptRelPath)

    return new ScriptSkill({
      id: scanned.manifest.id,
      description: scanned.manifest.description,
      scriptPath: scriptAbsPath,
      runtime: scanned.manifest.runtime,
      timeout: scanned.manifest.timeout,
    })
  }

  // system-prompt：使用 SystemPromptSkill（支持动态内容注入、Provider 切换、边界标记）
  if (scanned.manifest.id === 'system-prompt') {
    const skill = new SystemPromptSkill()
    if (scanned.strategiesDirPath) {
      try {
        await skill.loadStrategies(baseDir)
      } catch (err) {
        logger.warn(`⚠ Skill "${scanned.manifest.id}" 策略加载失败: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    return skill
  }

  // blast-radius-permission：使用 BlastRadiusPermissionSkill（支持 securityParams.mode 权限模式）
  if (scanned.manifest.id === 'blast-radius-permission') {
    const skill = new BlastRadiusPermissionSkill()
    // 加载策略文件 — baseDir 应为项目根目录，因为 strategiesDir 是相对路径
    if (scanned.strategiesDirPath) {
      try {
        await skill.loadStrategies(baseDir)
      } catch (err) {
        logger.warn(`⚠ Skill "${scanned.manifest.id}" 策略加载失败: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    return skill
  }

  // advisor-review：使用 AdvisorSkill（需要 LLM 客户端进行策略审查）
  if (scanned.manifest.id === 'advisor-review') {
    const { AdvisorSkill } = await import('./advisor-skill.js')
    // LLM 客户端通过 SkillContext 传入，构造时不需要
    return new AdvisorSkill()
  }

  // tool-runtime-pipeline：使用 ToolRuntimePipelineSkill（工具调用完整运行时管道）
  // P0 修复：使用传入的主 toolRegistry 实例，而非创建空实例，确保工具列表非空
  if (scanned.manifest.id === 'tool-runtime-pipeline') {
    let effectiveRegistry = toolRegistry
    if (!effectiveRegistry) {
      logger.warn(`⚠ Skill "${scanned.manifest.id}" 未收到主 toolRegistry，V3 管道工具列表将为空`)
      // 兜底：创建空 ToolRegistry，避免构造函数报错
      const { ToolRegistry } = await import('../tools/registry.js')
      effectiveRegistry = new ToolRegistry()
    }
    const skill = new ToolRuntimePipelineSkill(effectiveRegistry)
    if (scanned.strategiesDirPath) {
      try {
        await skill.loadStrategies(baseDir)
      } catch (err) {
        logger.warn(`⚠ Skill "${scanned.manifest.id}" 策略加载失败: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    return skill
  }

  // Markdown 策略 Skill：创建 MarkdownStrategySkill 实例
  const skill = new MarkdownStrategySkill({
    id: scanned.manifest.id,
    description: scanned.manifest.description,
    strategiesDir: scanned.strategiesDirPath ?? scanned.manifest.strategiesDir ?? '',
    type: scanned.manifest.type,
    sectionOrder: scanned.manifest.sectionOrder,
    boundaryMarker: scanned.manifest.boundaryMarker,
  })

  // 加载策略文件（MarkdownStrategySkill 必须调用 loadStrategies 才能在 execute 时返回有效结果）
  if (scanned.strategiesDirPath) {
    try {
      await skill.loadStrategies(scanned.dirPath)
    } catch (err) {
      logger.warn(`⚠ Skill "${scanned.manifest.id}" 策略加载失败: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  return skill
}

/**
 * 输出结构化注册日志
 *
 * @param result - 注册结果
 * @param scanned - 扫描结果
 */
function logRegistration(
  result: { success: boolean; action?: string; reason?: string; message?: string },
  scanned: ScannedSkill,
): void {
  const id = scanned.manifest.id
  const source = scanned.source

  if (result.success) {
    logger.info(`✓ ${source} Skill "${id}" 注册成功 (${result.action})`)
  } else {
    logger.warn(`✗ ${source} Skill "${id}" 注册失败: ${result.message}`)
  }

  // 输出扫描警告
  for (const warning of scanned.warnings) {
    logger.warn(`⚠ Skill "${id}": ${warning}`)
  }
}

/**
 * 检测孤儿 Skill
 *
 * 孤儿 Skill 是指在 skills/ 目录中存在但未成功注册的 Skill。
 * 可能原因：SKILL.md 缺失、ID 格式不合法、解析失败等。
 *
 * @param builtinSkills - 扫描到的内置 Skill 列表
 * @param registry - 已初始化的 SkillRegistry
 */
function detectOrphanSkills(
  builtinSkills: ScannedSkill[],
  registry: SkillRegistryImpl,
): void {
  const registeredIds = new Set(registry.listEntries().keys())
  const scannedIds = new Set(builtinSkills.map(s => s.manifest.id))

  // 扫描到但未注册的 Skill
  for (const id of scannedIds) {
    if (!registeredIds.has(id)) {
      logger.warn(`⚠ 孤儿 Skill: "${id}" 已扫描但未注册`)
    }
  }
}

// ─── P1-12 修复：Fallback Registry ─────────────────────────────────

/**
 * 创建包含 fallback Skill 的最小安全 registry
 *
 * 当 Bootstrap 完全失败时调用，确保系统至少有最基本的 Skill 可用。
 * 核心 Skill 列表：
 * - blast-radius-permission：权限控制（安全底线，必须可用）
 * - error-recovery：错误恢复（防止错误被吞掉）
 * - system-prompt：系统提示（确保 LLM 调用有基本提示）
 *
 * @param config - Bootstrap 配置（可选，用于获取 WsServer 发送告警）
 * @returns 包含 fallback Skill 的 SkillRegistryImpl
 */
async function createFallbackRegistry(config?: BootstrapConfig): Promise<SkillRegistryImpl> {
  const registry = new SkillRegistryImpl()

  // 1. blast-radius-permission（安全底线，必须可用）
  const permissionSkill = new BlastRadiusPermissionSkill()
  const permissionEntry: SkillEntry = {
    skill: permissionSkill,
    manifest: {
      id: 'blast-radius-permission',
      version: 1,
      description: '[FALLBACK] 爆炸半径权限控制 — Bootstrap 失败后的降级版本',
      type: 'rules',
      label: '[降级] 权限控制',
      category: 'strategy',
      strategiesDir: '',
    },
    source: 'builtin',
    disabled: false,
  }
  registry.register(permissionEntry)

  // 2. error-recovery（防止错误被吞掉）
  let errorRecoverySkill: StrategySkill
  try {
    const { ErrorRecoverySkill } = await import('./error-recovery.js')
    errorRecoverySkill = new ErrorRecoverySkill()
  } catch {
    // ErrorRecoverySkill 加载失败，使用内联的最小实现
    errorRecoverySkill = {
      id: 'error-recovery',
      version: 1,
      description: '[FALLBACK] 最小错误恢复 — ErrorRecoverySkill 加载失败',
      subResources: [],
      execute: (context: import('../types/context.js').SkillContext) => {
        const error = context.params.error as import('../types/context.js').SkillError | undefined
        return {
          skillId: 'error-recovery',
          success: false,
          output: { error, recoveryPlan: null, recovered: false },
          duration: 0,
          error: error ?? { code: 'FALLBACK_ERROR_RECOVERY', message: 'Fallback error recovery - no recovery action taken', recoverable: false },
        }
      },
    }
  }
  const errorRecoveryEntry: SkillEntry = {
    skill: errorRecoverySkill,
    manifest: {
      id: 'error-recovery',
      version: 1,
      description: '[FALLBACK] 错误恢复 — Bootstrap 失败后的降级版本',
      type: 'rules',
      label: '[降级] 错误恢复',
      category: 'strategy',
      strategiesDir: '',
    },
    source: 'builtin',
    disabled: false,
  }
  registry.register(errorRecoveryEntry)

  // 3. system-prompt（确保 LLM 调用有基本提示）
  const systemPromptSkill = new SystemPromptSkill()
  const systemPromptEntry: SkillEntry = {
    skill: systemPromptSkill,
    manifest: {
      id: 'system-prompt',
      version: 1,
      description: '[FALLBACK] 系统提示 — Bootstrap 失败后的降级版本',
      type: 'prompt',
      label: '[降级] 系统提示',
      category: 'strategy',
      strategiesDir: '',
    },
    source: 'builtin',
    disabled: false,
  }
  registry.register(systemPromptEntry)

  logger.warn(
    `P1-12: Fallback Registry 已创建，包含 ${registry.listAvailable().length} 个核心 Skill: ` +
    registry.listAvailable().map(e => e.skill.id).join(', ')
  )

  // P1-12 修复：通过 WebSocket 广播 Bootstrap 失败告警
  if (config?.wsServer) {
    try {
      config.wsServer.broadcastToAll('system:fallback', {
        module: 'bootstrap',
        message: 'Bootstrap 初始化失败，系统运行在降级模式。仅核心 Skill 可用，部分功能受限。',
        availableSkills: registry.listAvailable().map(e => e.skill.id),
      })
    } catch (wsError) {
      logger.warn(`Bootstrap 失败告警广播失败: ${wsError instanceof Error ? wsError.message : String(wsError)}`)
    }
  }

  return registry
}