/**
 * SnapshotValidator — Snapshot.md 与项目实际状态比对校验器
 *
 * 读取 Snapshot.md 文件内容，解析其中的项目信息、技能清单、路由清单、
 * 前端组件/Store 清单和引擎模块清单，与 SnapshotScanner 扫描到的实际项目状态
 * 逐项比对，输出结构化校验报告。
 *
 * 校验逻辑：
 * - 项目基本信息校验（名称、版本号 vs package.json）
 * - 技能清单校验（skills/ 目录 vs Snapshot.md 表格）
 * - 路由清单校验（src/server/routes/ vs Snapshot.md 表格）
 * - 前端组件/Store 校验（web/src/ vs Snapshot.md 表格）
 * - 引擎模块校验（src/engine/、src/evolution/ 等 vs Snapshot.md 表格）
 *
 * @module context/snapshot-validator
 */

import * as path from 'node:path'
import * as fs from 'node:fs/promises'
import { createLogger } from '../utils/logger.js'
import type { SnapshotScanResult } from './snapshot-scanner.js'
import { SnapshotScanner } from './snapshot-scanner.js'

const logger = createLogger('SnapshotValidator')

// ─── 类型定义 ──────────────────────────────────────────────

/** 校验结果 */
export interface SnapshotValidationResult {
  /** 校验时间 */
  validatedAt: string
  /** 是否通过校验 */
  valid: boolean
  /** 偏差列表 */
  discrepancies: Discrepancy[]
  /** 摘要统计 */
  summary: {
    totalChecks: number
    passed: number
    failed: number
  }
}

export interface Discrepancy {
  /** 校验类别 */
  category: 'project-info' | 'skills' | 'routes' | 'components' | 'stores' | 'engine-modules'
  /** 严重性 */
  severity: 'error' | 'warning'
  /** 描述 */
  message: string
  /** Snapshot.md 中的值 */
  expected?: string
  /** 实际值 */
  actual?: string
}

/** 从 Snapshot.md 解析出的结构化数据 */
interface ParsedSnapshot {
  /** 项目名称（从 Markdown 中提取） */
  projectName: string | null
  /** 项目版本（从 Markdown 中提取） */
  projectVersion: string | null
  /** 技能目录名列表 */
  skillDirectories: string[]
  /** 路由文件名列表 */
  routeFiles: string[]
  /** 前端组件文件名列表 */
  componentFiles: string[]
  /** 前端 Store 文件名列表 */
  storeFiles: string[]
  /** 引擎模块映射：目录路径 → 文件名列表 */
  engineModules: Record<string, string[]>
}

// ─── SnapshotValidator ──────────────────────────────────────────

/**
 * Snapshot.md 校验器
 *
 * 比对 Snapshot.md 中记录的项目状态与实际文件系统状态，
 * 检测偏差并输出结构化校验报告。
 */
export class SnapshotValidator {
  private readonly projectRoot: string
  private readonly scanner: SnapshotScanner

  constructor(projectRoot: string) {
    this.projectRoot = projectRoot
    this.scanner = new SnapshotScanner(projectRoot)
  }

  /**
   * 执行完整校验
   *
   * 1. 读取并解析 Snapshot.md
   * 2. 使用 SnapshotScanner 扫描实际项目状态
   * 3. 逐项比对，生成校验报告
   *
   * @returns 校验结果
   */
  async validate(): Promise<SnapshotValidationResult> {
    logger.info('开始校验 Snapshot.md 与项目实际状态', { root: this.projectRoot })
    const startTime = Date.now()

    // 并行：解析 Snapshot.md + 扫描实际项目
    const [snapshotContent, scanResult] = await Promise.all([
      this.readSnapshotMd(),
      this.scanner.scan(),
    ])

    const parsed = this.parseSnapshotMd(snapshotContent)
    const discrepancies = this.compare(parsed, scanResult)

    const totalChecks = this.countTotalChecks(parsed, scanResult)
    const failed = discrepancies.filter(d => d.severity === 'error').length
    const warningCount = discrepancies.filter(d => d.severity === 'warning').length
    const passed = totalChecks - failed - warningCount

    const duration = Date.now() - startTime
    logger.info(`校验完成，耗时 ${duration}ms`, {
      totalChecks,
      passed,
      failed,
      warnings: warningCount,
    })

    return {
      validatedAt: new Date().toISOString(),
      valid: discrepancies.filter(d => d.severity === 'error').length === 0,
      discrepancies,
      summary: {
        totalChecks,
        passed: Math.max(0, passed),
        failed,
      },
    }
  }

  // ─── Snapshot.md 读取与解析 ──────────────────────────────

  /**
   * 读取 Snapshot.md 文件内容
   */
  private async readSnapshotMd(): Promise<string> {
    const filePath = path.join(this.projectRoot, 'Snapshot.md')

    try {
      const content = await fs.readFile(filePath, 'utf-8')
      logger.info('已读取 Snapshot.md', { size: content.length })
      return content
    } catch {
      logger.warn('无法读取 Snapshot.md，将使用空内容进行校验')
      return ''
    }
  }

  /**
   * 解析 Snapshot.md 内容为结构化数据
   *
   * 解析策略：
   * - 项目名/版本：查找 `项目名:` 或 `版本:` 格式的键值对，或从标题推断
   * - 技能列表：匹配 §1.1 表格第 2 列
   * - 路由列表：匹配 §2 表格第 3 列中的 .ts 文件名
   * - 组件列表：匹配 §3.1 表格中的 .tsx 文件名
   * - Store 列表：匹配 §3.2 表格中的 .ts 文件名
   * - 引擎模块：匹配 §4 各子表格中的 .ts 文件名
   *
   * @param content - Snapshot.md 文件内容
   * @returns 解析结果
   */
  private parseSnapshotMd(content: string): ParsedSnapshot {
    return {
      projectName: this.extractProjectName(content),
      projectVersion: this.extractProjectVersion(content),
      skillDirectories: this.extractSkillDirectories(content),
      routeFiles: this.extractRouteFiles(content),
      componentFiles: this.extractComponentFiles(content),
      storeFiles: this.extractStoreFiles(content),
      engineModules: this.extractEngineModules(content),
    }
  }

  /**
   * 提取项目名称
   *
   * 尝试匹配 `项目名: xxx` 或 `项目名称: xxx` 格式。
   * Snapshot.md 中可能没有显式项目名，此时返回 null。
   */
  private extractProjectName(content: string): string | null {
    const match = content.match(/(?:项目名(?:称)?|Project\s*Name)\s*[:：]\s*(.+)/i)
    if (match && match[1]) {
      return match[1].trim()
    }

    // 从一级标题推断：# EvoForge 运行时快照 → EvoForge
    const titleMatch = content.match(/^#\s+(\S+)/m)
    if (titleMatch && titleMatch[1]) {
      return titleMatch[1].trim()
    }

    return null
  }

  /**
   * 提取项目版本号
   *
   * 尝试匹配 `版本: xxx` 或 `version: xxx` 格式。
   * Snapshot.md 中可能没有显式版本号，此时返回 null。
   */
  private extractProjectVersion(content: string): string | null {
    const match = content.match(/(?:版本|Version)\s*[:：]\s*(\S+)/i)
    return match && match[1] ? match[1].trim() : null
  }

  /**
   * 提取技能目录名列表
   *
   * 从 §1.1 的表格中提取第 2 列（技能目录）。
   * 表格格式：| # | 技能目录 | src/skills/ 对应实现 | 状态 |
   */
  private extractSkillDirectories(content: string): string[] {
    const section = this.extractSection(content, '1.1', '1.2')
    if (!section) return []

    return this.extractTableColumn(section, 2)
      .map(val => val.trim())
      .filter(val => val.length > 0 && val !== '技能目录')
  }

  /**
   * 提取路由文件名列表
   *
   * 从 §2 的表格中提取第 3 列（路由模块）。
   * 表格格式：| 版本 | 路径前缀 | 路由模块 | 说明 |
   * 值可能包含 .ts 后缀。
   */
  private extractRouteFiles(content: string): string[] {
    const section = this.extractSection(content, '2.', '3.')
    if (!section) return []

    return this.extractTableColumn(section, 3)
      .map(val => val.trim())
      .filter(val => val.endsWith('.ts'))
  }

  /**
   * 提取前端组件文件名列表
   *
   * 从 §3.1 的表格中提取 .tsx 文件名。
   * 表格格式：| 组件 | 说明 |
   */
  private extractComponentFiles(content: string): string[] {
    const section = this.extractSection(content, '3.1', '3.2')
    if (!section) return []

    return this.extractTableColumn(section, 1)
      .map(val => val.trim())
      .filter(val => val.endsWith('.tsx'))
  }

  /**
   * 提取前端 Store 文件名列表
   *
   * 从 §3.2 的表格中提取 .ts 文件名。
   * 表格格式：| Store | 说明 |
   */
  private extractStoreFiles(content: string): string[] {
    const section = this.extractSection(content, '3.2', '4.')
    if (!section) return []

    return this.extractTableColumn(section, 1)
      .map(val => val.trim())
      .filter(val => val.endsWith('.ts'))
  }

  /**
   * 提取引擎模块映射
   *
   * 从 §4 的各子节表格中提取模块文件名。
   * 子节：4.1 engine/、4.2 evolution/、4.3 tools/、4.4 mcp/、4.5 fork/
   */
  private extractEngineModules(content: string): Record<string, string[]> {
    const result: Record<string, string[]> = {}

    const sections: Array<{ key: string; dir: string }> = [
      { key: '4.1', dir: 'src/engine' },
      { key: '4.2', dir: 'src/evolution' },
      { key: '4.3', dir: 'src/tools' },
      { key: '4.4', dir: 'src/mcp' },
      { key: '4.5', dir: 'src/fork' },
    ]

    for (const { key, dir } of sections) {
      const nextKey = this.nextSectionKey(key)
      const section = this.extractSection(content, key, nextKey)
      if (!section) continue

      // 从表格第 1 列提取 .ts 文件名
      const files = this.extractTableColumn(section, 1)
        .map(val => val.trim())
        .filter(val => val.endsWith('.ts'))

      // 也提取子目录中的文件（如 llm/、feedback/ 等）
      const subDirFiles = this.extractSubDirFiles(section)
      const allFiles = [...new Set([...files, ...subDirFiles])]

      result[dir] = allFiles
    }

    return result
  }

  // ─── Markdown 解析工具 ──────────────────────────────────────

  /**
   * 提取两个标题之间的 Markdown 内容
   *
   * @param content - 完整 Markdown 内容
   * @param startMarker - 起始标题标识（如 '1.1' 或 '2.'）
   * @param endMarker - 结束标题标识（如 '1.2' 或 '3.'），null 表示到文件末尾
   * @returns 截取的内容片段
   */
  private extractSection(
    content: string,
    startMarker: string,
    endMarker: string | null,
  ): string | null {
    // 匹配标题行：### 1.1 或 ## 2. 或 #### 4.1
    const startRegex = new RegExp(`^#{1,4}\\s+${this.escapeRegex(startMarker)}`, 'm')
    const startMatch = startRegex.exec(content)
    if (!startMatch) {
      logger.debug(`未找到章节 ${startMarker}`)
      return null
    }

    const startIndex = startMatch.index

    let endIndex = content.length
    if (endMarker) {
      const endRegex = new RegExp(`^#{1,4}\\s+${this.escapeRegex(endMarker)}`, 'm')
      // 从 startIndex 之后搜索
      const remaining = content.substring(startIndex + startMatch[0].length)
      const endMatch = endRegex.exec(remaining)
      if (endMatch) {
        endIndex = startIndex + startMatch[0].length + endMatch.index
      }
    }

    return content.substring(startIndex, endIndex)
  }

  /**
   * 从 Markdown 表格中提取指定列的值
   *
   * @param section - Markdown 内容片段
   * @param columnIndex - 列索引（1-based）
   * @returns 该列所有值的列表
   */
  private extractTableColumn(section: string, columnIndex: number): string[] {
    const lines = section.split('\n')
    const results: string[] = []

    for (const line of lines) {
      const trimmed = line.trim()
      // 跳过非表格行和分隔行
      if (!trimmed.startsWith('|') || trimmed.match(/^\|[\s\-:|]+\|$/)) {
        continue
      }

      const cells = trimmed.split('|').filter((_cell, idx, arr) => idx > 0 && idx < arr.length - 1)
      if (cells.length >= columnIndex) {
        const cellValue = cells[columnIndex - 1]
        if (cellValue) results.push(cellValue.trim())
      }
    }

    return results
  }

  /**
   * 从引擎模块章节中提取子目录文件名
   *
   * 处理格式如：`feedback/ | 反馈收集（feedback-collector.ts, implicit-collector.ts, index.ts）`
   * 或独立的子目录行：`**llm/ 子目录**：anthropic-client.ts, circuit-breaker.ts, ...`
   */
  private extractSubDirFiles(section: string): string[] {
    const files: string[] = []

    // 匹配表格中括号内的 .ts 文件名
    const parenFileRegex = /\b(\w[\w-]*\.ts)\b/g
    let match: RegExpExecArray | null

    // 匹配 **xxx/** 格式的子目录说明行
    const subDirLines = section.split('\n').filter(line =>
      line.includes('**') && line.includes('子目录') || line.includes('子目录**')
    )

    for (const line of subDirLines) {
      while ((match = parenFileRegex.exec(line)) !== null) {
        const fileName = match[1]
        if (fileName) files.push(fileName)
      }
    }

    // 匹配表格中括号内的文件列表：如 `（feedback-collector.ts, implicit-collector.ts, index.ts）`
    const bracketRegex = /[（(]([^)）]+)[)）]/g
    let bracketMatch: RegExpExecArray | null
    while ((bracketMatch = bracketRegex.exec(section)) !== null) {
      const inner = bracketMatch[1]
      if (inner) {
        while ((match = parenFileRegex.exec(inner)) !== null) {
          const fileName = match[1]
          if (fileName) files.push(fileName)
        }
      }
    }

    return [...new Set(files)]
  }

  /**
   * 计算下一个章节编号
   *
   * 例如：'4.1' → '4.2'，'4.5' → '5.'
   */
  private nextSectionKey(key: string): string | null {
    const parts = key.split('.')
    if (parts.length !== 2) return null

    const majorStr = parts[0]
    const minorStr = parts[1]
    if (!majorStr || !minorStr) return null

    const major = parseInt(majorStr, 10)
    const minor = parseInt(minorStr, 10)

    // 如果当前是 x.5（假设最多 5 个子节），下一个是 (x+1).
    if (minor >= 5) {
      return `${major + 1}.`
    }

    return `${major}.${minor + 1}`
  }

  /**
   * 转义正则表达式特殊字符
   */
  private escapeRegex(str: string): string {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }

  // ─── 比对逻辑 ──────────────────────────────────────────────

  /**
   * 比对解析结果与扫描结果，生成偏差列表
   */
  private compare(
    parsed: ParsedSnapshot,
    scanResult: SnapshotScanResult,
  ): Discrepancy[] {
    const discrepancies: Discrepancy[] = []

    // 1. 项目基本信息校验
    discrepancies.push(...this.compareProjectInfo(parsed, scanResult))

    // 2. 技能清单校验
    discrepancies.push(...this.compareSkills(parsed, scanResult))

    // 3. 路由清单校验
    discrepancies.push(...this.compareRoutes(parsed, scanResult))

    // 4. 前端组件校验
    discrepancies.push(...this.compareComponents(parsed, scanResult))

    // 5. 前端 Store 校验
    discrepancies.push(...this.compareStores(parsed, scanResult))

    // 6. 引擎模块校验
    discrepancies.push(...this.compareEngineModules(parsed, scanResult))

    return discrepancies
  }

  /**
   * 校验项目基本信息
   */
  private compareProjectInfo(
    parsed: ParsedSnapshot,
    scanResult: SnapshotScanResult,
  ): Discrepancy[] {
    const discrepancies: Discrepancy[] = []

    // 项目名称
    if (parsed.projectName !== null) {
      const actualName = scanResult.project.name
      if (parsed.projectName !== actualName) {
        discrepancies.push({
          category: 'project-info',
          severity: 'error',
          message: '项目名称不一致',
          expected: parsed.projectName,
          actual: actualName,
        })
      }
    } else {
      discrepancies.push({
        category: 'project-info',
        severity: 'warning',
        message: 'Snapshot.md 中未找到项目名称，无法校验',
      })
    }

    // 项目版本
    if (parsed.projectVersion !== null) {
      const actualVersion = scanResult.project.version
      if (parsed.projectVersion !== actualVersion) {
        discrepancies.push({
          category: 'project-info',
          severity: 'error',
          message: '项目版本号不一致',
          expected: parsed.projectVersion,
          actual: actualVersion,
        })
      }
    } else {
      discrepancies.push({
        category: 'project-info',
        severity: 'warning',
        message: 'Snapshot.md 中未找到项目版本号，无法校验',
      })
    }

    return discrepancies
  }

  /**
   * 校验技能清单
   *
   * 比对 Snapshot.md 中的技能目录名与 skills/ 实际子目录。
   */
  private compareSkills(
    parsed: ParsedSnapshot,
    scanResult: SnapshotScanResult,
  ): Discrepancy[] {
    const discrepancies: Discrepancy[] = []

    const expectedDirs = new Set(parsed.skillDirectories)
    const actualDirs = new Set(scanResult.skills.map(s => s.directoryName))

    // 缺失的技能：目录中有但文件中无
    for (const dir of actualDirs) {
      if (!expectedDirs.has(dir)) {
        discrepancies.push({
          category: 'skills',
          severity: 'error',
          message: `技能目录 "${dir}" 存在于项目中但未记录在 Snapshot.md`,
          expected: undefined,
          actual: dir,
        })
      }
    }

    // 多余的技能：文件中有但目录中无
    for (const dir of expectedDirs) {
      if (!actualDirs.has(dir)) {
        discrepancies.push({
          category: 'skills',
          severity: 'error',
          message: `技能目录 "${dir}" 记录在 Snapshot.md 中但项目中不存在`,
          expected: dir,
          actual: undefined,
        })
      }
    }

    return discrepancies
  }

  /**
   * 校验路由清单
   *
   * 比对 Snapshot.md 中的路由文件名与 src/server/routes/ 实际 .ts 文件。
   */
  private compareRoutes(
    parsed: ParsedSnapshot,
    scanResult: SnapshotScanResult,
  ): Discrepancy[] {
    const discrepancies: Discrepancy[] = []

    // 从扫描结果中提取文件名（不含路径前缀）
    const expectedFiles = new Set(parsed.routeFiles)
    const actualFiles = new Set(
      scanResult.routes.map(r => r.fileName),
    )

    // 缺失的路由：目录中有但文件中无
    for (const file of actualFiles) {
      if (!expectedFiles.has(file)) {
        discrepancies.push({
          category: 'routes',
          severity: 'error',
          message: `路由文件 "${file}" 存在于项目中但未记录在 Snapshot.md`,
          expected: undefined,
          actual: file,
        })
      }
    }

    // 多余的路由：文件中有但目录中无
    for (const file of expectedFiles) {
      if (!actualFiles.has(file)) {
        discrepancies.push({
          category: 'routes',
          severity: 'error',
          message: `路由文件 "${file}" 记录在 Snapshot.md 中但项目中不存在`,
          expected: file,
          actual: undefined,
        })
      }
    }

    return discrepancies
  }

  /**
   * 校验前端组件清单
   *
   * 比对 Snapshot.md 中的组件名与 web/src/components/ 实际 .tsx 文件。
   */
  private compareComponents(
    parsed: ParsedSnapshot,
    scanResult: SnapshotScanResult,
  ): Discrepancy[] {
    const discrepancies: Discrepancy[] = []

    // 扫描结果中的组件是相对路径（如 web/src/components/ABTestPanel.tsx），
    // 需要提取文件名用于比对
    const expectedComponents = new Set(parsed.componentFiles)
    const actualComponentNames = new Set(
      scanResult.components.map(c => path.basename(c)),
    )

    // 缺失的组件：目录中有但文件中无
    for (const comp of actualComponentNames) {
      if (!expectedComponents.has(comp)) {
        discrepancies.push({
          category: 'components',
          severity: 'warning',
          message: `组件 "${comp}" 存在于项目中但未记录在 Snapshot.md`,
          expected: undefined,
          actual: comp,
        })
      }
    }

    // 多余的组件：文件中有但目录中无
    for (const comp of expectedComponents) {
      if (!actualComponentNames.has(comp)) {
        discrepancies.push({
          category: 'components',
          severity: 'warning',
          message: `组件 "${comp}" 记录在 Snapshot.md 中但项目中不存在`,
          expected: comp,
          actual: undefined,
        })
      }
    }

    return discrepancies
  }

  /**
   * 校验前端 Store 清单
   *
   * 比对 Snapshot.md 中的 Store 名与 web/src/store/ 实际 .ts 文件。
   */
  private compareStores(
    parsed: ParsedSnapshot,
    scanResult: SnapshotScanResult,
  ): Discrepancy[] {
    const discrepancies: Discrepancy[] = []

    const expectedStores = new Set(parsed.storeFiles)
    const actualStoreNames = new Set(
      scanResult.stores.map(s => path.basename(s)),
    )

    // 缺失的 Store：目录中有但文件中无
    for (const store of actualStoreNames) {
      if (!expectedStores.has(store)) {
        discrepancies.push({
          category: 'stores',
          severity: 'warning',
          message: `Store "${store}" 存在于项目中但未记录在 Snapshot.md`,
          expected: undefined,
          actual: store,
        })
      }
    }

    // 多余的 Store：文件中有但目录中无
    for (const store of expectedStores) {
      if (!actualStoreNames.has(store)) {
        discrepancies.push({
          category: 'stores',
          severity: 'warning',
          message: `Store "${store}" 记录在 Snapshot.md 中但项目中不存在`,
          expected: store,
          actual: undefined,
        })
      }
    }

    return discrepancies
  }

  /**
   * 校验引擎模块清单
   *
   * 比对 Snapshot.md 中的引擎模块与 src/engine/、src/evolution/ 等实际 .ts 文件。
   */
  private compareEngineModules(
    parsed: ParsedSnapshot,
    scanResult: SnapshotScanResult,
  ): Discrepancy[] {
    const discrepancies: Discrepancy[] = []

    // 合并所有引擎目录
    const allExpectedDirs = new Set(Object.keys(parsed.engineModules))
    const allActualDirs = new Set(Object.keys(scanResult.engineModules))

    // 检查目录级别差异
    for (const dir of allActualDirs) {
      if (!allExpectedDirs.has(dir)) {
        discrepancies.push({
          category: 'engine-modules',
          severity: 'warning',
          message: `引擎模块目录 "${dir}" 存在于项目中但未记录在 Snapshot.md`,
          actual: dir,
        })
      }
    }

    for (const dir of allExpectedDirs) {
      if (!allActualDirs.has(dir)) {
        discrepancies.push({
          category: 'engine-modules',
          severity: 'warning',
          message: `引擎模块目录 "${dir}" 记录在 Snapshot.md 中但项目中不存在`,
          expected: dir,
        })
      }
    }

    // 检查各目录内的文件差异
    for (const dir of allExpectedDirs) {
      const expectedFiles = parsed.engineModules[dir] ?? []
      const actualFiles = scanResult.engineModules[dir] ?? []

      // 提取文件名用于比对（扫描结果可能是相对路径）
      const expectedFileNames = new Set(expectedFiles)
      const actualFileNames = new Set(actualFiles.map(f => path.basename(f)))

      // 缺失的模块：实际有但 Snapshot.md 无
      for (const file of actualFileNames) {
        if (!expectedFileNames.has(file)) {
          discrepancies.push({
            category: 'engine-modules',
            severity: 'warning',
            message: `引擎模块 "${file}"（${dir}/）存在于项目中但未记录在 Snapshot.md`,
            actual: `${dir}/${file}`,
          })
        }
      }

      // 多余的模块：Snapshot.md 有但实际无
      for (const file of expectedFileNames) {
        if (!actualFileNames.has(file)) {
          discrepancies.push({
            category: 'engine-modules',
            severity: 'warning',
            message: `引擎模块 "${file}"（${dir}/）记录在 Snapshot.md 中但项目中不存在`,
            expected: `${dir}/${file}`,
          })
        }
      }
    }

    return discrepancies
  }

  // ─── 辅助方法 ──────────────────────────────────────────────

  /**
   * 计算总校验项数
   *
   * 用于摘要统计。包括：
   * - 项目信息校验项（名称 + 版本 = 2）
   * - 技能清单数量
   * - 路由清单数量
   * - 组件清单数量
   * - Store 清单数量
   * - 引擎模块总数量
   */
  private countTotalChecks(
    parsed: ParsedSnapshot,
    scanResult: SnapshotScanResult,
  ): number {
    let count = 0

    // 项目信息：名称 + 版本
    count += 2

    // 技能：取并集大小
    const skillUnion = new Set([
      ...parsed.skillDirectories,
      ...scanResult.skills.map(s => s.directoryName),
    ])
    count += skillUnion.size

    // 路由：取并集大小
    const routeUnion = new Set([
      ...parsed.routeFiles,
      ...scanResult.routes.map(r => r.fileName),
    ])
    count += routeUnion.size

    // 组件：取并集大小
    const componentUnion = new Set([
      ...parsed.componentFiles,
      ...scanResult.components.map(c => path.basename(c)),
    ])
    count += componentUnion.size

    // Store：取并集大小
    const storeUnion = new Set([
      ...parsed.storeFiles,
      ...scanResult.stores.map(s => path.basename(s)),
    ])
    count += storeUnion.size

    // 引擎模块：各目录文件并集大小 + 目录数量
    const allDirs = new Set([
      ...Object.keys(parsed.engineModules),
      ...Object.keys(scanResult.engineModules),
    ])
    count += allDirs.size // 目录级别校验
    for (const dir of allDirs) {
      const expectedFiles = parsed.engineModules[dir] ?? []
      const actualFiles = scanResult.engineModules[dir] ?? []
      const fileUnion = new Set([
        ...expectedFiles,
        ...actualFiles.map(f => path.basename(f)),
      ])
      count += fileUnion.size
    }

    return count
  }
}