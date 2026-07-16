/**
 * RejectedEditBuffer — 拒绝编辑缓冲区
 *
 * 记录被拒绝的 patch，避免生成相似的无效修改。
 * 这是 SkillOpt 的关键机制之一。
 *
 * P1-5 修复：添加 JSON 文件持久化支持，确保跨会话的拒绝记录不丢失。
 * P1 修复：异步化 — 改用 fs.promises.writeFile 异步写入，
 * 移除 busy-wait 重试，改用指数退避异步重试，
 * 添加写入队列避免并发写入冲突。
 *
 * @module evolution/patch/rejected-buffer
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import type {
  SkillPatch,
  RejectedEditBuffer as IRejectedEditBuffer,
} from '../../types/patch.js'
import { EVOLUTION_THRESHOLDS } from '../../config/index.js'
import { getConfig } from '../../config/loader.js'
import { tokenizeToFreqMap } from '../utils/tokenizer.js'
import { PATHS } from '../../config/index.js'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('RejectedEditBuffer')

/** 缓冲区条目 */
interface RejectedEntry {
  /** 被拒绝的 patch */
  patch: SkillPatch
  /** 拒绝原因 */
  reason: string
  /** 拒绝时间 */
  rejectedAt: number
}

/** 相似度阈值 */
const SIMILARITY_THRESHOLD = EVOLUTION_THRESHOLDS.REJECTED_SIMILARITY

/** 默认最大缓冲区大小 */
const DEFAULT_MAX_BUFFER_SIZE = getConfig().evolution.rejectedBufferSize

/** P1-5 修复：默认持久化文件路径 */
const DEFAULT_PERSIST_PATH = () => path.join(PATHS.DATA_DIR, 'rejected-edits.json')

/** P1 修复：持久化重试最大次数 */
const PERSIST_MAX_RETRIES = 3

/** P1 修复：持久化重试基础延迟（毫秒） */
const PERSIST_BASE_DELAY_MS = 100

/**
 * 拒绝编辑缓冲区实现
 *
 * P1-5 修复：在内存中维护被拒绝的 patch 列表，
 * 同时持久化到 JSON 文件，确保跨会话的拒绝记录不丢失。
 * 新生成的 patch 会与缓冲区中的条目比较相似度，
 * 避免生成重复的无效修改。
 *
 * P1 修复：异步化持久化操作，移除 busy-wait 阻塞，
 * 使用写入队列避免并发写入冲突。
 */
export class RejectedEditBuffer implements IRejectedEditBuffer {
  /** 被拒绝的编辑列表 */
  private entries: RejectedEntry[] = []

  /** 最大缓冲区大小 */
  private maxSize: number

  /** P1-5 修复：持久化文件路径 */
  private readonly persistPath: string

  /** P1-5 修复：是否已从文件加载 */
  private loaded = false

  /** P1 修复：写入队列 Promise（用于串行化写入，避免并发冲突） */
  private writeQueue: Promise<void> = Promise.resolve()

  /**
   * @param maxSize - 最大缓冲区大小（默认 100）
   * @param persistPath - P1-5 修复：持久化文件路径
   */
  constructor(maxSize: number = DEFAULT_MAX_BUFFER_SIZE, persistPath?: string) {
    this.maxSize = maxSize
    this.persistPath = persistPath ?? DEFAULT_PERSIST_PATH()
  }

  /**
   * 记录被拒绝的编辑
   *
   * @param patch - 被拒绝的 patch
   * @param reason - 拒绝原因
   */
  add(patch: SkillPatch, reason: string): void {
    this.ensureLoadedSync()
    this.entries.push({
      patch,
      reason,
      rejectedAt: Date.now(),
    })

    // 如果超过最大大小，移除最旧的条目
    if (this.entries.length > this.maxSize) {
      this.entries.shift()
    }

    // P1 修复：异步持久化到文件（通过写入队列串行化）
    this.schedulePersist()
  }

  /**
   * 检查是否与之前被拒绝的编辑相似
   *
   * 通过比较 patch 的目标 Skill、修改类型和修改内容，
   * 判断新 patch 是否与之前被拒绝的 patch 过于相似。
   *
   * @param patch - 待检查的 patch
   * @returns 是否与被拒绝的编辑相似
   */
  isSimilar(patch: SkillPatch): boolean {
    this.ensureLoadedSync()
    for (const entry of this.entries) {
      // 只比较同一 Skill 的 patch
      if (entry.patch.skillId !== patch.skillId) continue

      // 计算相似度
      const similarity = this.computeSimilarity(entry.patch, patch)
      if (similarity >= SIMILARITY_THRESHOLD) {
        return true
      }
    }

    return false
  }

  /**
   * 获取所有被拒绝的编辑
   *
   * @returns 被拒绝的编辑列表
   */
  getAll(): Array<{ patch: SkillPatch; reason: string }> {
    this.ensureLoadedSync()
    return this.entries.map(entry => ({
      patch: entry.patch,
      reason: entry.reason,
    }))
  }

  /**
   * 获取指定 Skill 的被拒绝编辑
   *
   * @param skillId - Skill ID
   * @returns 该 Skill 的被拒绝编辑列表
   */
  getBySkill(skillId: string): Array<{ patch: SkillPatch; reason: string }> {
    this.ensureLoadedSync()
    return this.entries
      .filter(e => e.patch.skillId === skillId)
      .map(entry => ({
        patch: entry.patch,
        reason: entry.reason,
      }))
  }

  /**
   * 清除所有条目
   */
  clear(): void {
    this.entries = []
    // P1 修复：异步清除持久化文件
    this.schedulePersist()
  }

  /**
   * 获取条目数量
   */
  get size(): number {
    return this.entries.length
  }

  /**
   * P1 修复：等待所有待处理的写入完成
   *
   * 在程序退出前调用，确保数据持久化。
   */
  async flush(): Promise<void> {
    await this.writeQueue
  }

  /**
   * 计算两个 patch 的相似度
   *
   * 基于修改类型、修改路径和修改内容的相似度。
   */
  private computeSimilarity(patch1: SkillPatch, patch2: SkillPatch): number {
    let similarity = 0

    // 修改类型相同 → +0.3
    if (patch1.type === patch2.type) {
      similarity += 0.3
    }

    // 修改路径相似 → +0.3
    const pathSimilarity = this.computePathSimilarity(
      patch1.changes.map(c => c.path),
      patch2.changes.map(c => c.path),
    )
    similarity += pathSimilarity * 0.3

    // 诊断问题相似 → +0.4
    if (patch1.diagnosis.problem === patch2.diagnosis.problem) {
      similarity += 0.4
    } else {
      const textSimilarity = this.computeTextSimilarity(
        patch1.diagnosis.problem,
        patch2.diagnosis.problem,
      )
      similarity += textSimilarity * 0.4
    }

    return similarity
  }

  /**
   * 计算路径列表的相似度
   */
  private computePathSimilarity(paths1: string[], paths2: string[]): number {
    if (paths1.length === 0 && paths2.length === 0) return 1
    if (paths1.length === 0 || paths2.length === 0) return 0

    const set1 = new Set(paths1)
    const set2 = new Set(paths2)

    let common = 0
    for (const p of set1) {
      if (set2.has(p)) common++
    }

    return common / Math.max(set1.size, set2.size)
  }

  /**
   * 计算文本相似度（CJK 感知的词频余弦相似度）
   *
   * 使用 tokenizeToFreqMap 对中文做 bigram 拆分，对英文保持空白+标点分词，
   * 然后计算余弦相似度。
   */
  private computeTextSimilarity(text1: string, text2: string): number {
    const freq1 = tokenizeToFreqMap(text1, 'bigram')
    const freq2 = tokenizeToFreqMap(text2, 'bigram')

    let dotProduct = 0
    for (const [word, count1] of freq1) {
      const count2 = freq2.get(word)
      if (count2 !== undefined) {
        dotProduct += count1 * count2
      }
    }

    const norm1 = Math.sqrt([...freq1.values()].reduce((s, c) => s + c * c, 0))
    const norm2 = Math.sqrt([...freq2.values()].reduce((s, c) => s + c * c, 0))

    if (norm1 === 0 || norm2 === 0) return 0

    return dotProduct / (norm1 * norm2)
  }

  // ─── P1-5 修复：持久化方法 ──────────────────────────────────

  /**
   * 确保已从持久化文件加载（同步版本，用于同步方法中）
   *
   * 保留同步加载以兼容现有的同步 API（add, isSimilar 等）。
   * 这些方法在进化引擎的同步上下文中被调用。
   */
  private ensureLoadedSync(): void {
    if (this.loaded) return

    try {
      if (fs.existsSync(this.persistPath)) {
        const content = fs.readFileSync(this.persistPath, 'utf-8')
        const data = JSON.parse(content) as RejectedEntry[]
        if (Array.isArray(data)) {
          this.entries = data.filter(entry =>
            entry.patch && entry.reason && entry.rejectedAt,
          )
        }
      }
    } catch (error) {
      // 加载失败时使用空列表，不影响运行
      logger.warn('操作失败', { error: error instanceof Error ? error.message : String(error) })
      this.entries = []
    }

    this.loaded = true
  }

  /**
   * P1 修复：调度异步持久化
   *
   * 通过写入队列串行化写入操作，避免并发写入冲突。
   * 每次写入等待上一次写入完成后再执行。
   */
  private schedulePersist(): void {
    this.writeQueue = this.writeQueue
      .catch(() => { /* 忽略上一次写入的错误，继续下一次 */ })
      .then(() => this.persistToFileAsync())
  }

  /**
   * P1 修复：异步持久化到文件
   *
   * 将当前缓冲区内容写入 JSON 文件。
   * 写入失败时使用指数退避异步重试（最多 3 次），
   * 确保拒绝缓冲区数据不因临时 I/O 故障而丢失。
   * 不再使用 busy-wait 阻塞事件循环。
   */
  private async persistToFileAsync(): Promise<void> {
    for (let attempt = 1; attempt <= PERSIST_MAX_RETRIES; attempt++) {
      try {
        // 确保目录存在
        const dir = path.dirname(this.persistPath)
        await fs.promises.mkdir(dir, { recursive: true })

        await fs.promises.writeFile(
          this.persistPath,
          JSON.stringify(this.entries, null, 2),
          'utf-8',
        )
        return // 成功则直接返回
      } catch (error) {
        if (attempt < PERSIST_MAX_RETRIES) {
          const delayMs = PERSIST_BASE_DELAY_MS * Math.pow(2, attempt - 1)
          logger.warn(
            `persistToFile attempt ${attempt}/${PERSIST_MAX_RETRIES} failed, retrying in ${delayMs}ms: ${
              error instanceof Error ? error.message : String(error)
            }`,
          )
          // P1 修复：使用异步等待替代 busy-wait
          await new Promise(resolve => setTimeout(resolve, delayMs))
        } else {
          logger.warn(
            `persistToFile failed after ${PERSIST_MAX_RETRIES} attempts, data may be lost on process restart: ${
              error instanceof Error ? error.message : String(error)
            }`,
          )
        }
      }
    }
  }
}
