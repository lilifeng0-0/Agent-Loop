/**
 * AgentRoleLoader — 从 markdown 文件加载 Agent 角色定义
 *
 * 扫描 `.evo-forge/agents/` 目录下的 `.md` 文件，
 * 解析 frontmatter 元数据和正文提示词，构建 AgentRoleDefinition 实例。
 *
 * 文件格式：
 * ---
 * mode: primary
 * hidden: false
 * model: deepseek-chat
 * color: "#44BA81"
 * tools:
 *   "*": false
 *   "bash": true
 * ---
 *
 * 你是一个代码审查智能体...
 *
 * 核心能力：
 * 1. 从目录批量加载角色定义
 * 2. 解析单个 markdown 文件的角色定义
 * 3. 内置默认主智能体角色
 * 4. frontmatter 缺失字段时使用合理默认值
 * 5. 工具权限的嵌套 YAML 解析（key: boolean 格式）
 *
 * @module agent/role-loader
 */

import { readFile, readdir, writeFile, mkdir, unlink } from 'node:fs/promises'
import * as path from 'node:path'
import { parseFrontmatter } from '../context/frontmatter-parser.js'
import type {
  AgentRoleDefinition,
  AgentRoleFrontmatter,
  AgentRoleMode,
  AgentRoleRegistry,
  PresetRoleInfo,
} from './role-types.js'
import { createLogger } from '../utils/logger.js'
import { PATHS } from '../config/paths.js'

const logger = createLogger('RoleLoader')

// ─── 常量 ──────────────────────────────────────────────────

/** 角色文件存放目录（相对于项目根目录） */
export const AGENTS_DIR = PATHS.AGENTS_DIR

/** 默认主题颜色 */
const DEFAULT_COLOR = '#615fff'

/** 默认运行模式 */
const DEFAULT_MODE: AgentRoleMode = 'primary'

/** 默认隐藏状态 */
const DEFAULT_HIDDEN = false

/** 默认工具权限（允许所有） */
const DEFAULT_TOOL_PERMISSIONS: Record<string, boolean> = { '*': true }

// ─── 默认内置角色 ──────────────────────────────────────────

/**
 * 默认主智能体角色
 *
 * 作为系统内置的默认角色，始终存在于角色注册表中。
 * 使用系统默认模型，允许所有工具。
 */
export const DEFAULT_PRIMARY_ROLE: AgentRoleDefinition = {
  id: 'primary',
  name: '主智能体',
  description: '默认的主智能体，负责处理用户的编码任务',
  mode: 'primary',
  hidden: false,
  model: undefined, // 使用系统默认模型
  color: '#615fff',
  toolPermissions: { '*': true },
  prompt: '你是一个编码助手，帮助用户完成软件工程任务。',
  source: 'builtin',
}

// ─── 角色注册表实现 ────────────────────────────────────────

/**
 * AgentRoleRegistryImpl — Agent 角色注册表实现
 *
 * 管理所有已注册的 Agent 角色，提供查询、注册、注销能力。
 * 内置角色（builtin）不允许注销。
 *
 * @example
 * ```typescript
 * const registry = new AgentRoleRegistryImpl()
 *
 * // 注册内置默认角色
 * registry.register(DEFAULT_PRIMARY_ROLE)
 *
 * // 注册用户角色
 * registry.register(userRole)
 *
 * // 查询
 * const all = registry.list()
 * const primary = registry.get('primary')
 * const visible = registry.listPrimary()
 * ```
 */
export class AgentRoleRegistryImpl implements AgentRoleRegistry {
  /** 角色映射：id → AgentRoleDefinition */
  private roles: Map<string, AgentRoleDefinition> = new Map()

  /**
   * 获取所有角色
   *
   * @returns 角色定义数组
   */
  list(): AgentRoleDefinition[] {
    return Array.from(this.roles.values())
  }

  /**
   * 获取指定角色
   *
   * @param id - 角色唯一标识
   * @returns 角色定义，不存在时返回 undefined
   */
  get(id: string): AgentRoleDefinition | undefined {
    return this.roles.get(id)
  }

  /**
   * 注册角色
   *
   * 如果角色 ID 已存在，覆盖原有定义。
   *
   * @param role - 角色定义
   */
  register(role: AgentRoleDefinition): void {
    this.roles.set(role.id, role)
  }

  /**
   * 注销角色
   *
   * 内置角色（source='builtin'）不允许注销。
   *
   * @param id - 角色唯一标识
   * @returns 是否成功注销
   */
  unregister(id: string): boolean {
    const role = this.roles.get(id)
    if (!role) return false

    // 内置角色不允许注销
    if (role.source === 'builtin') {
      logger.warn(`内置角色 "${id}" 不允许注销`)
      return false
    }

    return this.roles.delete(id)
  }

  /**
   * 获取主角色列表（mode=primary 且不隐藏）
   *
   * @returns 可见的主角色定义数组
   */
  listPrimary(): AgentRoleDefinition[] {
    return this.list().filter(r => r.mode === 'primary' && !r.hidden)
  }
}

// ─── 角色加载器 ────────────────────────────────────────────

/**
 * AgentRoleLoader — 从 markdown 文件加载 Agent 角色定义
 *
 * 扫描 `.evo-forge/agents/` 目录下的 `.md` 文件，
 * 解析 frontmatter 元数据和正文提示词。
 *
 * @example
 * ```typescript
 * const loader = new AgentRoleLoader('/path/to/project')
 * const roles = await loader.loadFromDir()
 *
 * // 解析单个文件
 * const role = await loader.parseRoleMarkdown('/path/to/agent.md')
 * ```
 */
export class AgentRoleLoader {
  /** 项目根目录 */
  private readonly baseDir: string

  /**
   * @param baseDir - 项目根目录路径
   */
  constructor(baseDir: string) {
    this.baseDir = baseDir
  }

  /**
   * 从 .evo-forge/agents/ 目录加载所有角色
   *
   * 扫描目录下所有 .md 文件，逐个解析角色定义。
   * 目录不存在时返回空数组，不抛异常。
   *
   * @returns 角色定义数组
   */
  async loadFromDir(): Promise<AgentRoleDefinition[]> {
    const agentsDir = path.join(this.baseDir, AGENTS_DIR)

    // 检查目录是否存在
    try {
      const entries = await readdir(agentsDir)
      const mdFiles = entries.filter(f => f.endsWith('.md'))

      const roles: AgentRoleDefinition[] = []
      for (const file of mdFiles) {
        const filePath = path.join(agentsDir, file)
        try {
          const role = await this.parseRoleMarkdown(filePath)
          roles.push(role)
        } catch (err) {
          logger.warn(
            `解析角色文件失败: ${filePath}:`,
            err instanceof Error ? err.message : String(err),
          )
        }
      }

      return roles
    } catch {
      // 目录不存在时返回空数组
      return []
    }
  }

  /**
   * 从 dynamic-agent/agents/ 目录加载预设角色
   *
   * 扫描 skills/dynamic-agent/agents/ 目录下的 .md 文件，
   * 解析 frontmatter 元数据和正文提示词，构建轻量级的预设角色信息。
   * 与 loadFromDir 不同，预设角色不会被注册到角色注册表。
   *
   * @returns 预设角色信息数组
   */
  async loadPresets(): Promise<PresetRoleInfo[]> {
    const presetsDir = path.join(this.baseDir, 'skills', 'dynamic-agent', 'agents')

    try {
      const entries = await readdir(presetsDir)
      const mdFiles = entries.filter(f => f.endsWith('.md') && !f.startsWith('QUICKSTART') && !f.startsWith('EXECUTIVE'))

      const presets: PresetRoleInfo[] = []
      for (const file of mdFiles) {
        const filePath = path.join(presetsDir, file)
        try {
          const preset = await this.parsePresetMarkdown(filePath)
          if (preset) {
            presets.push(preset)
          }
        } catch (err) {
          logger.warn(
            `解析预设角色文件失败: ${filePath}:`,
            err instanceof Error ? err.message : String(err),
          )
        }
      }

      logger.debug(`从 ${presetsDir} 加载了 ${presets.length} 个预设角色`)
      return presets
    } catch {
      logger.debug(`预设角色目录不存在或不可读: ${presetsDir}，返回空列表`)
      return []
    }
  }

  /**
   * 解析单个 markdown 文件的角色定义
   *
   * 从文件中提取 frontmatter 元数据和正文提示词，
   * 构建 AgentRoleDefinition 实例。
   *
   * 文件名（去掉 .md 后缀）作为角色 ID 的默认值。
   * frontmatter 缺失字段时使用合理默认值。
   *
   * @param filePath - markdown 文件路径
   * @returns 角色定义
   */
  async parseRoleMarkdown(filePath: string): Promise<AgentRoleDefinition> {
    const content = await readFile(filePath, 'utf-8')
    const fileName = path.basename(filePath, '.md')

    // 使用项目已有的 frontmatter 解析器
    const parsed = parseFrontmatter(content)

    // 提取 frontmatter 数据
    const frontmatter: AgentRoleFrontmatter = {}
    if (parsed.frontmatter) {
      // 从解析结果中提取已知字段
      const fm = parsed.frontmatter

      if (fm.mode !== undefined) {
        frontmatter.mode = String(fm.mode)
      }
      if (fm.hidden !== undefined) {
        frontmatter.hidden = Boolean(fm.hidden)
      }
      if (fm.model !== undefined) {
        frontmatter.model = String(fm.model)
      }
      if (fm.color !== undefined) {
        frontmatter.color = String(fm.color)
      }
      if (fm.tools !== undefined && typeof fm.tools === 'object') {
        // 解析工具权限配置
        frontmatter.tools = this.parseToolPermissions(fm.tools as Record<string, unknown>)
      }
    }

    // 从 frontmatter 和文件名构建角色定义
    return this.buildRoleDefinition(frontmatter, parsed.content, fileName, filePath)
  }

  /**
   * 将角色定义写入 markdown 文件
   *
   * 生成包含 frontmatter 和提示词的 markdown 文件，
   * 写入 .evo-forge/agents/ 目录。
   *
   * @param role - 角色定义
   * @returns 写入的文件路径
   */
  async writeRoleMarkdown(role: AgentRoleDefinition): Promise<string> {
    const agentsDir = path.join(this.baseDir, AGENTS_DIR)

    // 确保目录存在
    await mkdir(agentsDir, { recursive: true })

    const filePath = path.join(agentsDir, `${role.id}.md`)

    // 构建 frontmatter
    const frontmatterLines: string[] = [
      '---',
      `mode: ${role.mode}`,
      `hidden: ${role.hidden}`,
    ]

    if (role.model) {
      frontmatterLines.push(`model: ${role.model}`)
    }

    frontmatterLines.push(`color: "${role.color}"`)

    // 写入工具权限
    if (Object.keys(role.toolPermissions).length > 0) {
      frontmatterLines.push('tools:')
      for (const [tool, allowed] of Object.entries(role.toolPermissions)) {
        frontmatterLines.push(`  "${tool}": ${allowed}`)
      }
    }

    frontmatterLines.push('---')
    frontmatterLines.push('')

    // 组装完整内容
    const content = frontmatterLines.join('\n') + role.prompt

    await writeFile(filePath, content, 'utf-8')

    return filePath
  }

  /**
   * 删除角色定义文件
   *
   * 仅允许删除用户角色（source='user'）的文件。
   *
   * @param role - 角色定义
   */
  async deleteRoleMarkdown(role: AgentRoleDefinition): Promise<void> {
    if (role.source === 'builtin') {
      throw new Error(`内置角色 "${role.id}" 不允许删除`)
    }

    if (!role.filePath) {
      throw new Error(`角色 "${role.id}" 没有关联的文件路径`)
    }

    await unlink(role.filePath)
  }

  // ─── 内部方法 ──────────────────────────────────────────

  /**
   * 解析工具权限配置
   *
   * 将 frontmatter 中的 tools 字段解析为 Record<string, boolean>。
   * 支持简单键值对和嵌套格式。
   *
   * @param raw - 原始 tools 数据
   * @returns 工具权限映射
   */
  private parseToolPermissions(raw: Record<string, unknown>): Record<string, boolean> {
    const result: Record<string, boolean> = {}

    for (const [key, value] of Object.entries(raw)) {
      if (typeof value === 'boolean') {
        result[key] = value
      } else if (typeof value === 'string') {
        // 字符串 "true" / "false" 转换
        result[key] = value === 'true'
      } else if (value === null || value === undefined) {
        // 空值默认为 true（声明即允许）
        result[key] = true
      }
    }

    return result
  }

  /**
   * 从 frontmatter 和正文构建角色定义
   *
   * 合并 frontmatter 元数据和正文提示词，
   * 缺失字段使用合理默认值。
   *
   * @param fm - frontmatter 数据
   * @param prompt - 正文提示词
   * @param defaultId - 默认角色 ID（来自文件名）
   * @param filePath - 文件路径
   * @returns 完整的角色定义
   */
  private buildRoleDefinition(
    fm: AgentRoleFrontmatter,
    prompt: string,
    defaultId: string,
    filePath: string,
  ): AgentRoleDefinition {
    // 验证 mode 值
    const mode: AgentRoleMode =
      fm.mode === 'primary' || fm.mode === 'subagent'
        ? fm.mode
        : DEFAULT_MODE

    // 从提示词中提取角色名称和描述
    const { name, description, cleanPrompt } = this.extractNameAndDescription(prompt, defaultId)

    return {
      id: this.sanitizeRoleId(defaultId),
      name,
      description,
      mode,
      hidden: fm.hidden ?? DEFAULT_HIDDEN,
      model: fm.model,
      color: fm.color ?? DEFAULT_COLOR,
      toolPermissions: fm.tools ?? { ...DEFAULT_TOOL_PERMISSIONS },
      prompt: cleanPrompt,
      source: 'user',
      filePath,
    }
  }

  /**
   * 解析预设角色 markdown 文件
   *
   * 从 dynamic-agent/agents/ 目录的 .md 文件中提取角色信息。
   * 预设角色的 frontmatter 格式与用户角色略有不同：
   * - name: 角色显示名称
   * - description: 角色描述
   * - color: 主题颜色
   * - model: 指定模型（可选）
   *
   * @param filePath - markdown 文件路径
   * @returns 预设角色信息，解析失败时返回 null
   */
  private async parsePresetMarkdown(filePath: string): Promise<PresetRoleInfo | null> {
    const content = await readFile(filePath, 'utf-8')
    const fileName = path.basename(filePath, '.md')

    // 使用项目已有的 frontmatter 解析器
    const parsed = parseFrontmatter(content)

    // 从 frontmatter 提取数据
    const fm = parsed.frontmatter ?? {}

    // 从提示词中提取名称和描述
    const { name, description } = this.extractNameAndDescription(parsed.content, fileName)

    // 处理颜色值：预设角色的 color 可能是颜色名称（如 "indigo"）而非 HEX
    let color = String(fm.color ?? '#615fff')
    // 如果 color 不是 HEX 格式，使用默认颜色
    if (!/^#[0-9a-fA-F]{6}$/.test(color)) {
      color = '#615fff'
    }

    return {
      id: this.sanitizeRoleId(fileName),
      name: fm.name ? String(fm.name) : name,
      description: fm.description ? String(fm.description) : description,
      color,
      mode: (fm.mode === 'primary' || fm.mode === 'subagent') ? fm.mode : 'subagent',
      model: fm.model ? String(fm.model) : undefined,
      prompt: parsed.content,
    }
  }

  /**
   * 从提示词中提取角色名称和描述
   *
   * 识别一级标题作为角色名称，首段文本作为描述。
   * 返回清理后的提示词（去除已提取的标题和描述标记）。
   *
   * @param prompt - 原始提示词
   * @param defaultName - 默认名称
   * @returns 名称、描述和清理后的提示词
   */
  private extractNameAndDescription(
    prompt: string,
    defaultName: string,
  ): { name: string; description: string; cleanPrompt: string } {
    let name = defaultName
    let description = ''
    const lines = prompt.split('\n')

    // 从一级标题提取名称
    const h1Index = lines.findIndex(l => /^#\s+/.test(l))
    if (h1Index !== -1) {
      const h1Match = lines[h1Index]!.match(/^#\s+(.+)$/)
      if (h1Match) {
        name = h1Match[1]!.trim()
      }
    }

    // 从第一个非空、非标题行提取描述
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      description = trimmed
      break
    }

    return {
      name,
      description: description || `${name}角色`,
      cleanPrompt: prompt,
    }
  }

  /**
   * 清理角色 ID 为 kebab-case 格式
   *
   * 将非字母数字字符替换为连字符，确保 ID 格式规范。
   *
   * @param id - 原始 ID
   * @returns kebab-case 格式的 ID
   */
  private sanitizeRoleId(id: string): string {
    return id
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
  }
}

// ─── 便捷函数 ──────────────────────────────────────────────

/**
 * 初始化角色注册表
 *
 * 加载内置默认角色和用户自定义角色到注册表。
 *
 * @param baseDir - 项目根目录路径
 * @returns 已初始化的角色注册表
 */
export async function initializeRoleRegistry(baseDir: string): Promise<AgentRoleRegistryImpl> {
  const registry = new AgentRoleRegistryImpl()

  // 注册内置默认角色
  registry.register(DEFAULT_PRIMARY_ROLE)

  // 加载用户角色
  const loader = new AgentRoleLoader(baseDir)
  const userRoles = await loader.loadFromDir()

  for (const role of userRoles) {
    // 避免覆盖内置角色
    if (registry.get(role.id)) {
      logger.warn(`用户角色 "${role.id}" 与内置角色冲突，跳过注册`)
      continue
    }
    registry.register(role)
  }

  return registry
}