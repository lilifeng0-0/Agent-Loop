/**
 * AgentDirectoryLoader — 从目录加载自定义 Agent 定义
 *
 * S11: 从 .claude/agents/ 目录加载自定义 Agent 定义。
 * 每个目录下的 .md 文件定义一个 Agent（agentType + prompt + tools + permissions）。
 *
 * 文件格式（与 agent/role-loader.ts 兼容）：
 * ---
 * agentType: explore
 * tools:
 *   - read
 *   - glob
 *   - grep
 * permissionMode: readonly
 * maxTurns: 15
 * color: "#4ECDC4"
 * effort: low
 * background: true
 * ---
 *
 * 你是一个探索型 Agent...
 *
 * @module tools/agent-directory-loader
 */

import { readFile, readdir } from 'node:fs/promises'
import * as path from 'node:path'
import { parseFrontmatter } from '../context/frontmatter-parser.js'
import type { AgentDefinition, AgentPermissionMode, AgentEffort, AgentIsolation } from './agent-definition.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('AgentDirectoryLoader')

/** Agent 目录路径（相对于项目根目录） */
export const AGENT_DIRECTORY = '.claude/agents'

/** 从 markdown 文件解析的 frontmatter 格式 */
interface AgentFrontmatter {
  agentType?: string
  tools?: string[]
  permissionMode?: string
  maxTurns?: number
  model?: string
  color?: string
  isolation?: string
  skills?: string[]
  background?: boolean
  effort?: string
}

/**
 * AgentDirectoryLoader — 从目录加载自定义 Agent 定义
 *
 * 扫描指定目录下的 .md 文件，解析 frontmatter 元数据和正文提示词，
 * 构建 AgentDefinition 实例。
 *
 * @example
 * ```typescript
 * const loader = new AgentDirectoryLoader('/path/to/project')
 * const definitions = await loader.loadFromDirectory()
 *
 * // 注册到 AgentDefinitionRegistry
 * for (const def of definitions) {
 *   registry.register(def)
 * }
 * ```
 */
export class AgentDirectoryLoader {
  /** 项目根目录 */
  private readonly baseDir: string

  /**
   * @param baseDir - 项目根目录路径
   */
  constructor(baseDir: string) {
    this.baseDir = baseDir
  }

  /**
   * 从 .claude/agents/ 目录加载所有自定义 Agent 定义
   *
   * 扫描目录下所有 .md 文件，逐个解析 Agent 定义。
   * 目录不存在时返回空数组，不抛异常。
   *
   * @returns AgentDefinition 数组
   */
  async loadFromDirectory(): Promise<AgentDefinition[]> {
    const agentsDir = path.join(this.baseDir, AGENT_DIRECTORY)

    try {
      const entries = await readdir(agentsDir)
      const mdFiles = entries.filter(f => f.endsWith('.md'))

      const definitions: AgentDefinition[] = []
      for (const file of mdFiles) {
        const filePath = path.join(agentsDir, file)
        try {
          const def = await this.parseAgentMarkdown(filePath)
          definitions.push(def)
        } catch (err) {
          logger.warn(
            `解析 Agent 文件失败: ${filePath}:`,
            err instanceof Error ? err.message : String(err),
          )
        }
      }

      return definitions
    } catch {
      // 目录不存在时返回空数组
      return []
    }
  }

  /**
   * 解析单个 markdown 文件的 Agent 定义
   *
   * 从文件中提取 frontmatter 元数据和正文提示词，
   * 构建 AgentDefinition 实例。
   *
   * 文件名（去掉 .md 后缀）作为 agentType 的默认值。
   *
   * @param filePath - markdown 文件路径
   * @returns Agent 定义
   */
  async parseAgentMarkdown(filePath: string): Promise<AgentDefinition> {
    const content = await readFile(filePath, 'utf-8')
    const fileName = path.basename(filePath, '.md')

    // 使用项目已有的 frontmatter 解析器
    const parsed = parseFrontmatter(content)

    // 提取 frontmatter 数据
    const fm: AgentFrontmatter = {}
    if (parsed.frontmatter) {
      const raw = parsed.frontmatter

      if (raw.agentType !== undefined) {
        fm.agentType = String(raw.agentType)
      }
      if (raw.tools !== undefined && Array.isArray(raw.tools)) {
        fm.tools = raw.tools.map(String)
      }
      if (raw.permissionMode !== undefined) {
        fm.permissionMode = String(raw.permissionMode)
      }
      if (raw.maxTurns !== undefined) {
        fm.maxTurns = Number(raw.maxTurns)
      }
      if (raw.model !== undefined) {
        fm.model = String(raw.model)
      }
      if (raw.color !== undefined) {
        fm.color = String(raw.color)
      }
      if (raw.isolation !== undefined) {
        fm.isolation = String(raw.isolation)
      }
      if (raw.skills !== undefined && Array.isArray(raw.skills)) {
        fm.skills = raw.skills.map(String)
      }
      if (raw.background !== undefined) {
        fm.background = Boolean(raw.background)
      }
      if (raw.effort !== undefined) {
        fm.effort = String(raw.effort)
      }
    }

    // 从 frontmatter 和文件名构建 Agent 定义
    return this.buildAgentDefinition(fm, parsed.content, fileName, filePath)
  }

  /**
   * 从 frontmatter 和正文构建 Agent 定义
   */
  private buildAgentDefinition(
    fm: AgentFrontmatter,
    prompt: string,
    defaultAgentType: string,
    _filePath: string,
  ): AgentDefinition {
    // 验证 permissionMode
    const validPermissionModes: ReadonlySet<string> = new Set(['full', 'restricted', 'readonly'])
    const permissionMode: AgentPermissionMode =
      fm.permissionMode && validPermissionModes.has(fm.permissionMode)
        ? fm.permissionMode as AgentPermissionMode
        : 'full'

    // 验证 effort
    const validEfforts: ReadonlySet<string> = new Set(['low', 'medium', 'high'])
    const effort: AgentEffort =
      fm.effort && validEfforts.has(fm.effort)
        ? fm.effort as AgentEffort
        : 'medium'

    // 验证 isolation
    const validIsolations: ReadonlySet<string> = new Set(['none', 'logical', 'worktree'])
    const isolation: AgentIsolation =
      fm.isolation && validIsolations.has(fm.isolation)
        ? fm.isolation as AgentIsolation
        : 'none'

    // 从提示词中提取名称和描述
    const { name, description } = this.extractNameAndDescription(prompt, defaultAgentType)

    return {
      agentType: this.sanitizeAgentType(fm.agentType ?? defaultAgentType),
      name,
      description,
      tools: fm.tools ?? [],
      maxTurns: fm.maxTurns ?? 10,
      model: fm.model,
      permissionMode,
      color: fm.color ?? '#615fff',
      isolation,
      skills: fm.skills,
      background: fm.background,
      effort,
      promptExtension: prompt.trim(),
      source: 'user',
    }
  }

  /**
   * 从提示词中提取名称和描述
   */
  private extractNameAndDescription(
    prompt: string,
    defaultName: string,
  ): { name: string; description: string } {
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
      description: description || `${name} Agent`,
    }
  }

  /**
   * 清理 agentType 为 kebab-case 格式
   */
  private sanitizeAgentType(id: string): string {
    return id
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
  }
}

/**
 * 便捷函数：从目录加载自定义 Agent 定义到注册表
 *
 * @param baseDir - 项目根目录路径
 * @param registry - Agent 定义注册表
 * @returns 加载的定义数量
 */
export async function loadAgentsFromDirectory(
  baseDir: string,
  registry: { register: (def: AgentDefinition) => void },
): Promise<number> {
  const loader = new AgentDirectoryLoader(baseDir)
  const definitions = await loader.loadFromDirectory()

  for (const def of definitions) {
    registry.register(def)
  }

  return definitions.length
}