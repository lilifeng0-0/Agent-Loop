/**
 * SnapshotScanner — 代码库快照扫描器
 *
 * 从项目实际文件系统收集结构化数据，输出为 JSON。
 * 纯文件系统扫描，不依赖 LLM，确保数据与项目真实状态一致。
 *
 * 扫描目标：
 * - 项目基本信息（package.json）
 * - 技能清单（skills/ 目录 + src/skills/ 实现文件）
 * - REST API 路由清单（src/server/routes/）
 * - 前端组件清单（web/src/components/）
 * - 前端 Store 清单（web/src/store/）
 * - 引擎模块清单（src/engine/、src/evolution/、src/tools/、src/mcp/、src/fork/）
 * - 运行时配置摘要（config.json）
 *
 * @module context/snapshot-scanner
 */

import * as path from 'node:path'
import * as fs from 'node:fs/promises'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('SnapshotScanner')

// ─── 类型定义 ──────────────────────────────────────────────

/** 扫描结果 */
export interface SnapshotScanResult {
  /** 扫描时间戳 */
  scannedAt: string
  /** 项目基本信息 */
  project: ProjectInfo
  /** 技能清单 */
  skills: SkillEntry[]
  /** 路由清单 */
  routes: RouteEntry[]
  /** 前端组件清单 */
  components: string[]
  /** 前端 Store 清单 */
  stores: string[]
  /** 引擎模块清单 */
  engineModules: Record<string, string[]>
  /** 运行时配置摘要 */
  configSummary: Record<string, unknown>
}

export interface ProjectInfo {
  name: string
  version: string
  description: string
  dependencies: Record<string, string>
  devDependencies: Record<string, string>
  scripts: Record<string, string>
}

export interface SkillEntry {
  /** 技能目录名 */
  directoryName: string
  /** 对应的实现文件（相对路径），无则为 null */
  implementationFile: string | null
  /** 是否有 SKILL.md */
  hasSkillMd: boolean
}

export interface RouteEntry {
  /** 路由文件名 */
  fileName: string
  /** 路径前缀（如果能从注册代码中提取） */
  pathPrefix: string | null
}

// ─── 特殊映射表 ──────────────────────────────────────────────

/**
 * 已知的不规则技能目录名 → 实现文件映射
 *
 * 当精确匹配和模糊匹配都无法命中时，查此表。
 * 值为数组以支持一个目录对应多个实现文件的情况。
 */
const SKILL_SPECIAL_MAPPINGS: Record<string, string[]> = {
  'behavior-institutionalization': ['behavior-institution.ts'],
  'permission-guard': ['fine-grained-permission.ts'],
  'mcp-integration-plane': ['mcp-skill-adapter.ts', 'mcp-tool-skill-proxy.ts'],
  'context-hygiene-system': ['context-hygiene.ts'],
  'hook-governance-layer': ['hook-governance.ts'],
  'advisor-review': ['advisor-skill.ts', 'advisor-hook-config.ts'],
  'dynamic-agent': ['dynamic-agent-manager.ts'],
  'verification-agent': ['verification-agent-skill.ts'],
  'tool-runtime-pipeline': ['tool-runtime-pipeline-skill.ts'],
}

/** 需要扫描的引擎模块目录 */
const ENGINE_MODULE_DIRS = [
  'src/engine',
  'src/evolution',
  'src/tools',
  'src/mcp',
  'src/fork',
]

/** 需要从 config.json 中提取的配置键 */
const CONFIG_SUMMARY_KEYS = [
  'server',
  'llm',
  'evolution',
  'agentLoop',
  'mcp',
  'fork',
  'storage',
  'websocket',
  'pruning',
]

// ─── SnapshotScanner ──────────────────────────────────────────

/**
 * 代码库快照扫描器
 *
 * 从项目实际文件系统收集结构化数据。
 * 所有 I/O 操作使用 async/await，文件/目录不存在时返回空结果，不抛异常。
 */
export class SnapshotScanner {
  private readonly projectRoot: string

  constructor(projectRoot: string) {
    this.projectRoot = projectRoot
  }

  /**
   * 执行完整扫描
   *
   * @returns 扫描结果
   */
  async scan(): Promise<SnapshotScanResult> {
    logger.info('开始扫描项目代码库', { root: this.projectRoot })
    const startTime = Date.now()

    const [
      project,
      skills,
      routes,
      components,
      stores,
      engineModules,
      configSummary,
    ] = await Promise.all([
      this.scanProjectInfo(),
      this.scanSkills(),
      this.scanRoutes(),
      this.scanComponents(),
      this.scanStores(),
      this.scanEngineModules(),
      this.scanConfigSummary(),
    ])

    const duration = Date.now() - startTime
    logger.info(`项目扫描完成，耗时 ${duration}ms`, {
      skills: skills.length,
      routes: routes.length,
      components: components.length,
      stores: stores.length,
      engineModuleDirs: Object.keys(engineModules).length,
    })

    return {
      scannedAt: new Date().toISOString(),
      project,
      skills,
      routes,
      components,
      stores,
      engineModules,
      configSummary,
    }
  }

  // ─── 项目基本信息 ──────────────────────────────────────────

  /**
   * 从 package.json 读取项目基本信息
   */
  private async scanProjectInfo(): Promise<ProjectInfo> {
    const filePath = path.join(this.projectRoot, 'package.json')

    try {
      const content = await fs.readFile(filePath, 'utf-8')
      const pkg = JSON.parse(content) as Record<string, unknown>

      return {
        name: typeof pkg.name === 'string' ? pkg.name : '',
        version: typeof pkg.version === 'string' ? pkg.version : '',
        description: typeof pkg.description === 'string' ? pkg.description : '',
        dependencies: typeof pkg.dependencies === 'object' && pkg.dependencies !== null
          ? pkg.dependencies as Record<string, string>
          : {},
        devDependencies: typeof pkg.devDependencies === 'object' && pkg.devDependencies !== null
          ? pkg.devDependencies as Record<string, string>
          : {},
        scripts: typeof pkg.scripts === 'object' && pkg.scripts !== null
          ? pkg.scripts as Record<string, string>
          : {},
      }
    } catch {
      logger.warn('无法读取 package.json，返回空项目信息')
      return {
        name: '',
        version: '',
        description: '',
        dependencies: {},
        devDependencies: {},
        scripts: {},
      }
    }
  }

  // ─── 技能清单 ──────────────────────────────────────────────

  /**
   * 扫描技能目录和实现文件，建立对应关系
   */
  private async scanSkills(): Promise<SkillEntry[]> {
    const [skillDirs, implFiles] = await Promise.all([
      this.listSkillDirectories(),
      this.listSkillImplementationFiles(),
    ])

    const implFileNames = new Set(implFiles.map(f => path.basename(f, '.ts')))

    const entries: SkillEntry[] = []

    for (const dirName of skillDirs) {
      const implementationFile = this.matchSkillToImplementation(
        dirName,
        implFileNames,
        implFiles,
      )

      // 检查是否有 SKILL.md
      const skillMdPath = path.join(this.projectRoot, 'skills', dirName, 'SKILL.md')
      const hasSkillMd = await this.fileExists(skillMdPath)

      entries.push({
        directoryName: dirName,
        implementationFile,
        hasSkillMd,
      })
    }

    return entries
  }

  /**
   * 列出 skills/ 目录下的所有子目录
   */
  private async listSkillDirectories(): Promise<string[]> {
    const skillsDir = path.join(this.projectRoot, 'skills')
    return this.listSubdirectories(skillsDir)
  }

  /**
   * 列出 src/skills/ 目录下所有 .ts 实现文件
   */
  private async listSkillImplementationFiles(): Promise<string[]> {
    const srcSkillsDir = path.join(this.projectRoot, 'src', 'skills')
    return this.listFilesWithExtension(srcSkillsDir, '.ts')
  }

  /**
   * 匹配技能目录名到实现文件
   *
   * 匹配策略：
   * 1. 精确匹配：目录名 === 实现文件名（去掉 .ts 后缀）
   * 2. 特殊映射表：已知的不规则映射
   * 3. 模糊匹配：目录名 kebab-case 与实现文件名做包含关系检查
   *
   * @param dirName - 技能目录名
   * @param implFileNames - 实现文件名集合（不含 .ts 后缀）
   * @param implFiles - 实现文件相对路径列表
   * @returns 匹配到的实现文件相对路径，未匹配返回 null
   */
  matchSkillToImplementation(
    dirName: string,
    implFileNames: Set<string>,
    implFiles: string[],
  ): string | null {
    // 1. 精确匹配
    if (implFileNames.has(dirName)) {
      const match = implFiles.find(f => path.basename(f, '.ts') === dirName)
      return match ?? null
    }

    // 2. 特殊映射表
    const specialMatches = SKILL_SPECIAL_MAPPINGS[dirName]
    if (specialMatches) {
      // 返回第一个找到的匹配文件
      for (const candidate of specialMatches) {
        const candidateName = path.basename(candidate, '.ts')
        const match = implFiles.find(f => path.basename(f, '.ts') === candidateName)
        if (match) return match
      }
    }

    // 3. 模糊匹配：包含关系检查
    for (const implFileName of implFileNames) {
      // 目录名包含实现文件名，或实现文件名包含目录名
      if (dirName.includes(implFileName) || implFileName.includes(dirName)) {
        const match = implFiles.find(f => path.basename(f, '.ts') === implFileName)
        if (match) return match
      }
    }

    return null
  }

  // ─── REST API 路由清单 ──────────────────────────────────────

  /**
   * 扫描路由文件，尝试提取路径前缀
   */
  private async scanRoutes(): Promise<RouteEntry[]> {
    const routesDir = path.join(this.projectRoot, 'src', 'server', 'routes')
    const routeFiles = await this.listFilesWithExtension(routesDir, '.ts')

    if (routeFiles.length === 0) return []

    // 尝试从路由注册文件中提取路径前缀
    const prefixMap = await this.extractRoutePrefixes()

    return routeFiles.map(fileName => {
      const baseName = path.basename(fileName, '.ts')
      return {
        fileName,
        pathPrefix: prefixMap.get(baseName) ?? null,
      }
    })
  }

  /**
   * 从路由注册文件中提取路径前缀映射
   *
   * 尝试读取 src/server/routes/index.ts 和 src/server/index.ts，
   * 解析形如 `router.use('/api/skills', skillsRouter)` 的路由注册语句。
   */
  private async extractRoutePrefixes(): Promise<Map<string, string>> {
    const prefixMap = new Map<string, string>()

    const candidateFiles = [
      path.join(this.projectRoot, 'src', 'server', 'routes', 'index.ts'),
      path.join(this.projectRoot, 'src', 'server', 'index.ts'),
    ]

    for (const filePath of candidateFiles) {
      const content = await this.readFileSafe(filePath)
      if (!content) continue

      // 匹配形如 router.use('/api/xxx', xxxRouter) 或 app.use('/api/xxx', xxxRouter) 的语句
      const routeRegex = /(?:router|app)\s*\.\s*use\s*\(\s*['"`](\/api\/[^'"`]+)['"`]\s*,\s*(\w+)\s*\)/g
      let match: RegExpExecArray | null

      while ((match = routeRegex.exec(content)) !== null) {
        const prefix = match[1]
        const routerVarName = match[2]

        // 从变量名推断路由文件名：skillsRouter → skills
        if (prefix && routerVarName) {
          const inferredName = this.inferRouteFileName(routerVarName)
          if (inferredName) {
            prefixMap.set(inferredName, prefix)
          }
        }
      }
    }

    return prefixMap
  }

  /**
   * 从路由变量名推断路由文件名
   *
   * 例如：skillsRouter → skills, abTestRouter → ab-test
   */
  private inferRouteFileName(varName: string): string | null {
    // 移除 Router/router 后缀
    const suffixPattern = /[Rr]outer$/
    if (!suffixPattern.test(varName)) return null

    const namePart = varName.replace(suffixPattern, '')
    if (!namePart) return null

    // PascalCase/camelCase → kebab-case
    const kebabName = namePart
      .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
      .toLowerCase()

    return kebabName
  }

  // ─── 前端组件清单 ──────────────────────────────────────────

  /**
   * 扫描 web/src/components/ 目录下所有 .tsx 文件及子目录
   */
  private async scanComponents(): Promise<string[]> {
    const componentsDir = path.join(this.projectRoot, 'web', 'src', 'components')
    return this.listFilesWithExtension(componentsDir, '.tsx', true)
  }

  // ─── 前端 Store 清单 ──────────────────────────────────────

  /**
   * 扫描 web/src/store/ 目录下所有 .ts 文件
   */
  private async scanStores(): Promise<string[]> {
    const storesDir = path.join(this.projectRoot, 'web', 'src', 'store')
    return this.listFilesWithExtension(storesDir, '.ts')
  }

  // ─── 引擎模块清单 ──────────────────────────────────────────

  /**
   * 扫描各引擎模块目录下的 .ts 文件
   */
  private async scanEngineModules(): Promise<Record<string, string[]>> {
    const result: Record<string, string[]> = {}

    const scanPromises = ENGINE_MODULE_DIRS.map(async (dir) => {
      const absDir = path.join(this.projectRoot, dir)
      const files = await this.listFilesWithExtension(absDir, '.ts', true)
      result[dir] = files
    })

    await Promise.all(scanPromises)
    return result
  }

  // ─── 运行时配置摘要 ──────────────────────────────────────

  /**
   * 读取 config.json 中的关键配置值
   */
  private async scanConfigSummary(): Promise<Record<string, unknown>> {
    const filePath = path.join(this.projectRoot, 'config.json')

    try {
      const content = await fs.readFile(filePath, 'utf-8')
      const config = JSON.parse(content) as Record<string, unknown>

      const summary: Record<string, unknown> = {}
      for (const key of CONFIG_SUMMARY_KEYS) {
        if (key in config) {
          summary[key] = config[key]
        }
      }

      return summary
    } catch {
      logger.warn('无法读取 config.json，返回空配置摘要')
      return {}
    }
  }

  // ─── 工具方法 ──────────────────────────────────────────────

  /**
   * 列出目录下指定扩展名的文件
   *
   * @param dirPath - 目录绝对路径
   * @param ext - 文件扩展名（如 '.ts'）
   * @param recursive - 是否递归子目录
   * @returns 文件相对路径列表（相对于项目根目录）
   */
  private async listFilesWithExtension(
    dirPath: string,
    ext: string,
    recursive: boolean = false,
  ): Promise<string[]> {
    try {
      const entries = await fs.readdir(dirPath, { withFileTypes: true })
      const results: string[] = []

      for (const entry of entries) {
        const entryPath = path.join(dirPath, entry.name)

        if (entry.isFile() && entry.name.endsWith(ext)) {
          results.push(path.relative(this.projectRoot, entryPath))
        } else if (recursive && entry.isDirectory()) {
          const subFiles = await this.listFilesWithExtension(entryPath, ext, true)
          results.push(...subFiles)
        }
      }

      return results
    } catch {
      return []
    }
  }

  /**
   * 列出目录下所有子目录名
   *
   * @param dirPath - 目录绝对路径
   * @returns 子目录名列表
   */
  private async listSubdirectories(dirPath: string): Promise<string[]> {
    try {
      const entries = await fs.readdir(dirPath, { withFileTypes: true })
      return entries
        .filter(entry => entry.isDirectory())
        .map(entry => entry.name)
    } catch {
      return []
    }
  }

  /**
   * 安全读取文件内容，不存在时返回空字符串
   */
  private async readFileSafe(filePath: string): Promise<string> {
    try {
      return await fs.readFile(filePath, 'utf-8')
    } catch {
      return ''
    }
  }

  /**
   * 检查文件是否存在
   */
  private async fileExists(filePath: string): Promise<boolean> {
    try {
      const stat = await fs.stat(filePath)
      return stat.isFile()
    } catch {
      return false
    }
  }
}