/**
 * DynamicAgentManager — 动态 Agent 角色管理器
 *
 * 从 GitHub 仓库下载预定义的 Agent 角色（如 agency-agents），
 * 将其格式适配为 EvoForge 的 AgentDefinition，
 * 注册到 AgentDefinitionRegistry 中供 LLM 使用。
 *
 * 核心流程：
 * 1. 启动时从远程仓库下载角色文件
 * 2. 解析 YAML frontmatter + Markdown 正文
 * 3. 适配为 AgentDefinition 格式
 * 4. 注册到 AgentDefinitionRegistry
 * 5. 定期检查更新（默认 24 小时一次）
 *
 * @module skills/dynamic-agent-manager
 */

import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import type { AgentDefinition } from '../tools/agent-definition.js'
import { AgentDefinitionRegistry } from '../tools/agent-definition.js'
import { createLogger } from '../utils/logger.js'
import { getConfig } from '../config/loader.js'

const logger = createLogger('DynamicAgentManager')

/** meta.json 持久化数据 */
interface DynamicAgentMeta {
  /** 来源仓库 URL */
  sourceUrl: string
  /** 最后更新时间（毫秒时间戳） */
  lastUpdated: number
  /** 最后更新的 commit SHA（如果有） */
  lastCommitSha?: string
  /** 已下载的角色文件名列表 */
  downloadedAgents: string[]
  /** 版本号（本地递增） */
  version: number
}

/** DynamicAgentManager 配置 */
export interface DynamicAgentManagerConfig {
  /** 来源仓库 URL */
  sourceUrl?: string
  /** 角色存储目录（绝对路径） */
  agentsDir: string
  /** 元数据文件路径 */
  metaFilePath: string
  /** 更新检查间隔（毫秒，默认 24 小时） */
  updateCheckInterval?: number
}

// ─── 颜色映射（根据角色类别） ──────────────────────────────

/** 角色类别 → 颜色映射 */
const ROLE_COLOR_MAP: Record<string, string> = {
  'code-review': '#FF6B6B',
  'testing': '#4ECDC4',
  'debugging': '#FFE66D',
  'documentation': '#95E1D3',
  'architecture': '#6C5CE7',
  'security': '#E84393',
  'performance': '#00B894',
  'refactoring': '#0984E3',
  'database': '#FDCB6E',
  'api-design': '#A29BFE',
  'git': '#FF7675',
  'default': '#615FFF',
}

// ─── DynamicAgentManager ──────────────────────────────────

/**
 * 动态 Agent 角色管理器
 *
 * 负责从远程仓库下载、适配和注册动态 Agent 角色。
 */
export class DynamicAgentManager {
  private readonly config: DynamicAgentManagerConfig
  private readonly registry: AgentDefinitionRegistry
  private meta: DynamicAgentMeta
  private updateTimer: ReturnType<typeof setInterval> | null = null

  constructor(
    registry: AgentDefinitionRegistry,
    config: DynamicAgentManagerConfig,
  ) {
    this.registry = registry
    this.config = config
    this.meta = {
      sourceUrl: config.sourceUrl ?? getConfig().dynamicAgent.sourceUrl,
      lastUpdated: 0,
      downloadedAgents: [],
      version: 0,
    }
  }

  /**
   * 初始化：加载元数据 + 下载/更新角色
   *
   * 在 Agent Loop 启动时调用。
   * 如果距离上次更新超过阈值，重新下载。
   */
  async initialize(): Promise<void> {
    // 1. 加载本地元数据
    await this.loadMeta()

    // 2. 检查是否需要更新
    const now = Date.now()
    const checkInterval = this.config.updateCheckInterval ?? getConfig().dynamicAgent.updateCheckInterval
    const needsUpdate = (now - this.meta.lastUpdated) > checkInterval

    if (needsUpdate || this.meta.downloadedAgents.length === 0) {
      logger.info('需要更新 Dynamic Agent 角色...')
      await this.downloadAndRegister()
    } else {
      // 从本地缓存加载
      await this.registerFromLocal()
      logger.info(`从本地缓存加载了 ${this.meta.downloadedAgents.length} 个 Dynamic Agent`)
    }

    // 3. 启动定期检查
    this.startUpdateTimer(checkInterval)
  }

  /**
   * 从远程仓库下载并注册角色
   */
  async downloadAndRegister(): Promise<void> {
    try {
      // 1. 获取仓库 agents/ 目录的文件列表
      const agentFiles = await this.fetchAgentFiles()

      if (agentFiles.length === 0) {
        logger.warn('远程仓库未找到 Agent 角色文件')
        return
      }

      // 2. 确保本地目录存在
      await fs.mkdir(this.config.agentsDir, { recursive: true })

      // 3. 并发下载并适配每个角色（控制并发数，避免网络超时）
      const downloadedNames: string[] = []
      const CONCURRENCY = 10
      let index = 0

      const processFile = async (file: { name: string; downloadUrl: string }): Promise<void> => {
        try {
          const content = await this.fetchFileContent(file.downloadUrl)
          if (content) {
            const localPath = path.join(this.config.agentsDir, file.name)
            await fs.writeFile(localPath, content, 'utf-8')
            const definition = this.adaptToDefinition(file.name, content)
            if (definition) {
              this.registry.register(definition)
              downloadedNames.push(file.name)
              logger.info(`注册 Dynamic Agent: ${definition.agentType} (${definition.name})`)
            }
          }
        } catch (error) {
          logger.warn(`下载/注册角色 "${file.name}" 失败: ${error instanceof Error ? error.message : String(error)}`)
        }
      }

      // 批次处理：每批 CONCURRENCY 个文件并发下载
      while (index < agentFiles.length) {
        const batch = agentFiles.slice(index, index + CONCURRENCY)
        await Promise.allSettled(batch.map(processFile))
        index += CONCURRENCY
      }

      // 4. 更新元数据
      this.meta.downloadedAgents = downloadedNames
      this.meta.lastUpdated = Date.now()
      this.meta.version++
      await this.saveMeta()

      logger.info(`Dynamic Agent 更新完成: ${downloadedNames.length} 个角色已注册`)
    } catch (error) {
      logger.warn(`Dynamic Agent 下载失败: ${error instanceof Error ? error.message : String(error)}`)
      // 降级：尝试从本地缓存加载
      await this.registerFromLocal()
    }
  }

  /**
   * 从本地缓存注册角色
   */
  private async registerFromLocal(): Promise<void> {
    for (const fileName of this.meta.downloadedAgents) {
      try {
        const filePath = path.join(this.config.agentsDir, fileName)
        const content = await fs.readFile(filePath, 'utf-8')
        const definition = this.adaptToDefinition(fileName, content)
        if (definition) {
          this.registry.register(definition)
        }
      } catch {
        // 本地文件读取失败，跳过
      }
    }
  }

  /**
   * 适配角色文件为 AgentDefinition
   *
   * agency-agents 格式：YAML frontmatter (name, description, model, tools) + Markdown 正文
   */
  adaptToDefinition(fileName: string, content: string): AgentDefinition | null {
    // 从文件名生成 agentType（去掉 .md 后缀，kebab-case）
    const agentType = fileName.replace(/\.md$/i, '').toLowerCase()
    if (!agentType) return null

    // 解析 YAML frontmatter
    const { frontmatter, body } = this.parseFrontmatter(content)

    const name = (frontmatter.name as string) || this.humanize(agentType)
    const description = (frontmatter.description as string) || `${name} Agent`
    const model = frontmatter.model as string | undefined
    const rawTools = frontmatter.tools as string[] | string | undefined

    // 适配 tools：agency-agents 用 PascalCase（如 "Read", "Bash"），
    // evo-forge 用 kebab-case（如 "read", "bash"）
    // 注意：有些 agent 的 tools 是单个字符串而非数组
    const tools = Array.isArray(rawTools)
      ? rawTools.map(t => t.toLowerCase())
      : typeof rawTools === 'string'
        ? [rawTools.toLowerCase()]
        : []

    // 自动分配颜色
    const colorKey = Object.keys(ROLE_COLOR_MAP).find(k => agentType.includes(k)) ?? 'default'
    const color = ROLE_COLOR_MAP[colorKey] ?? ROLE_COLOR_MAP['default']

    return {
      agentType: `dyn-${agentType}`,
      name,
      description,
      tools,
      maxTurns: 10,
      model: model ?? '',
      permissionMode: 'readonly',
      color: color ?? '',
      isolation: 'none',
      effort: 'medium',
      promptExtension: body.trim(),
      source: 'user',
    }
  }

  /**
   * 解析简易 YAML frontmatter
   *
   * agency-agents 使用标准 YAML frontmatter 格式。
   */
  private parseFrontmatter(content: string): { frontmatter: Record<string, unknown>; body: string } {
    const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/)
    if (!match) return { frontmatter: {}, body: content }

    const yamlText = match[1]
    const body = match[2]
    const frontmatter: Record<string, unknown> = {}

    // 简易 YAML 解析（仅支持简单的 key: value 和 key: [array]）
    let currentKey = ''
    let keyIndent = 0
    let inArray = false
    const arrayValues: string[] = []

    for (const line of (yamlText ?? '').split('\n')) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue

      // 检测多行纯文本标量值的续行
      // 条件：行缩进 > 当前键的缩进，且不是数组项
      // 本解析器不支持嵌套对象，所以缩进大于 keyIndent 的行均为续行
      if (currentKey && !inArray) {
        const lineIndent = line.length - line.trimStart().length
        if (lineIndent > keyIndent && !trimmed.startsWith('- ')) {
          // 续行文本：追加到当前键的值
          const existingValue = frontmatter[currentKey]
          if (typeof existingValue === 'string') {
            frontmatter[currentKey] = existingValue + ' ' + trimmed
          }
          continue
        }
      }

      // 数组项
      if (inArray && trimmed.startsWith('- ')) {
        arrayValues.push(trimmed.slice(2).trim().replace(/^["']|["']$/g, ''))
        continue
      }

      // 结束数组
      if (inArray) {
        frontmatter[currentKey] = arrayValues.splice(0)
        inArray = false
      }

      // 键值对
      const colonIdx = trimmed.indexOf(':')
      if (colonIdx > 0) {
        const key = trimmed.slice(0, colonIdx).trim()
        let value: unknown = trimmed.slice(colonIdx + 1).trim()

        // 字符串值去引号
        if (typeof value === 'string') {
          value = value.replace(/^["']|["']$/g, '')
        }

        // 检查是否是数组
        if (value === '' || value === '[]') {
          currentKey = key
          keyIndent = line.length - line.trimStart().length
          inArray = true
          continue
        }

        frontmatter[key] = value
        currentKey = key
        keyIndent = line.length - line.trimStart().length
      }
    }

    // 处理最后一个数组
    if (inArray) {
      frontmatter[currentKey] = arrayValues
    }

    return { frontmatter, body: body ?? '' }
  }

  /**
   * 将 kebab-case 转为人类可读名称
   */
  private humanize(str: string): string {
    return str
      .split('-')
      .map(w => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ')
  }

  /**
   * 获取仓库 agents/ 目录的文件列表
   *
   * 使用 GitHub API 获取目录内容。
   * 降级：如果 API 不可用，使用已知的文件名列表。
   */
  /**
   * 获取仓库中所有 division 目录下的 Agent 文件
   *
   * 在 agency-agents 仓库中，Agent 按 division 目录组织（如 engineering/、design/），
   * 每个 .md 文件对应一个 Agent 角色。
   * 使用 GitHub Git Trees API 一次性获取整个仓库的文件树，避免多次 API 调用。
   *
   * 注意：GitHub API 未认证时有 60 次/小时的速率限制。
   * 可通过设置 GITHUB_TOKEN 环境变量提升限制（5000 次/小时）。
   */
  private async fetchAgentFiles(): Promise<Array<{ name: string; downloadUrl: string }>> {
    const repoPath = this.extractRepoPath(this.meta.sourceUrl)
    if (!repoPath) return []

    const headers: Record<string, string> = { 'User-Agent': 'evo-forge-dynamic-agent/1.0' }
    const token = process.env.GITHUB_TOKEN
    if (token) {
      headers['Authorization'] = `Bearer ${token}`
    }

    // 排除的非 Agent 文件（仓库根目录的 README、CONTRIBUTING 等）
    const EXCLUDED_FILES = new Set([
      'readme.md', 'contributing.md', 'contributing_zh-cn.md',
      'security.md', 'license', 'license.md', '.gitattributes', '.gitignore',
    ])

    // 排除的非 division 目录
    const EXCLUDED_DIRS = new Set(['.github', 'scripts', '.git', 'examples', 'playbooks'])

    try {
      // 使用 Git Trees API 获取整个仓库文件树（recursive=1，单次调用）
      const treeResp = await fetch(
        `https://api.github.com/repos/${repoPath}/git/trees/main?recursive=1`,
        { headers, signal: AbortSignal.timeout(30000) },
      )

      if (!treeResp.ok) {
        throw new Error(`GitHub API 返回 ${treeResp.status}`)
      }

      const treeData = await treeResp.json() as {
        tree: Array<{ path: string; type: string; url: string }>
      }

      // 解析文件树：只取 division 目录下的 .md 文件
      // 格式：{division}/{division}-{agent-name}.md
      const results: Array<{ name: string; downloadUrl: string }> = []
      const divisionSet = new Set<string>()

      for (const item of treeData.tree) {
        if (item.type !== 'blob') continue

        const parts = item.path.split('/')
        if (parts.length !== 2) continue // 只取 division/xxx.md 格式

        const [divisionDir, fileName] = parts
        const lowerName = (fileName ?? '').toLowerCase()

        // 跳过排除的目录和文件
        if (EXCLUDED_DIRS.has(divisionDir ?? '')) continue
        if (!(fileName ?? '').endsWith('.md')) continue
        if (EXCLUDED_FILES.has(lowerName)) continue

        divisionSet.add(divisionDir ?? '')
        results.push({
          name: fileName ?? '',
          downloadUrl: `https://raw.githubusercontent.com/${repoPath}/main/${item.path}`,
        })
      }

      logger.info(
        `GitHub 仓库: ${divisionSet.size} 个 division, ${results.length} 个 Agent 文件`,
      )
      return results
    } catch (error) {
      logger.warn(`获取 GitHub 仓库内容失败: ${error instanceof Error ? error.message : String(error)}`)
      // 降级：尝试从本地缓存加载
      return []
    }
  }

  /**
   * 下载文件内容
   */
  private async fetchFileContent(url: string): Promise<string | null> {
    try {
      const response = await fetch(url, {
        headers: { 'User-Agent': 'evo-forge-dynamic-agent/1.0' },
        signal: AbortSignal.timeout(10000),
      })

      if (!response.ok) return null
      return await response.text()
    } catch {
      return null
    }
  }

  /**
   * 从 GitHub URL 提取 owner/repo 路径
   */
  private extractRepoPath(url: string): string | null {
    const match = url.match(/github\.com\/([^/]+\/[^/]+)/)
    return match ? (match[1] ?? '').replace(/\.git$/, '') : null
  }

  /**
   * 加载本地元数据
   */
  private async loadMeta(): Promise<void> {
    try {
      const raw = await fs.readFile(this.config.metaFilePath, 'utf-8')
      this.meta = { ...this.meta, ...JSON.parse(raw) as Partial<DynamicAgentMeta> }
    } catch {
      // 文件不存在，使用默认值
    }
  }

  /**
   * 保存元数据
   */
  private async saveMeta(): Promise<void> {
    try {
      const dir = path.dirname(this.config.metaFilePath)
      await fs.mkdir(dir, { recursive: true })
      await fs.writeFile(this.config.metaFilePath, JSON.stringify(this.meta, null, 2), 'utf-8')
    } catch (error) {
      logger.warn('元数据保存失败:', error instanceof Error ? error.message : String(error))
    }
  }

  /**
   * 启动定期更新检查定时器
   */
  private startUpdateTimer(interval: number): void {
    if (this.updateTimer) clearInterval(this.updateTimer)
    this.updateTimer = setInterval(() => {
      this.downloadAndRegister().catch((error) => {
        logger.warn('定期更新检查失败:', error instanceof Error ? error.message : String(error))
      })
    }, interval)
  }

  /**
   * 停止定期更新检查
   */
  destroy(): void {
    if (this.updateTimer) {
      clearInterval(this.updateTimer)
      this.updateTimer = null
    }
  }

  /**
   * 获取已注册的 Dynamic Agent 列表
   */
  listAgents(): AgentDefinition[] {
    return this.registry.list().filter(d =>
      d.agentType.startsWith('dyn-') && d.source === 'user',
    )
  }

  /**
   * 获取元数据
   */
  getMeta(): DynamicAgentMeta {
    return { ...this.meta }
  }
}
