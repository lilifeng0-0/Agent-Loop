/**
 * RejectedEditBuffer — 拒绝编辑缓冲区
 *
 * 记录被拒绝的 patch，避免生成相似的无效修改。
 * 这是 SkillOpt 的关键机制之一。
 *
 * P1-5 修复：添加 JSON 文件持久化支持，确保跨会话的拒绝记录不丢失。
 *
 * @module evolution/patch/rejected-buffer
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import type {
  SkillPatch,
  RejectedEditBuffer as IRejectedEditBuffer,
} from '../../types/patch'
import { EVOLUTION_THRESHOLDS } from '../../config'
import { getConfig } from '../../config/loader'
import { tokenizeToFreqMap } from '../utils/tokenizer'
import { PATHS } from '../../config'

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

/**
 * 拒绝编辑缓冲区实现
 *
 * P1-5 修复：在内存中维护被拒绝的 patch 列表，
 * 同时持久化到 JSON 文件，确保跨会话的拒绝记录不丢失。
 * 新生成的 patch 会与缓冲区中的条目比较相似度，
 * 避免生成重复的无效修改。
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
    this.ensureLoaded()
    this.entries.push({
      patch,
      reason,
      rejectedAt: Date.now(),
    })

    // 如果超过最大大小，移除最旧的条目
    if (this.entries.length > this.maxSize) {
      this.entries.shift()
    }

    // P1-5 修复：持久化到文件
    this.persistToFile()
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
    this.ensureLoaded()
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
    this.ensureLoaded()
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
    this.ensureLoaded()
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
    // P1-5 修复：同步清除持久化文件
    this.persistToFile()
  }

  /**
   * 获取条目数量
   */
  get size(): number {
    return this.entries.length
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
    for (const path of set1) {
      if (set2.has(path)) common++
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
   * 确保已从持久化文件加载
   */
  private ensureLoaded(): void {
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
      this.entries = []
    }

    this.loaded = true
  }

  /**
   * 持久化到文件
   *
   * 将当前缓冲区内容写入 JSON 文件。
   * 写入失败时仅打印警告，不阻塞主流程。
   */
  private persistToFile(): void {
    try {
      // 确保目录存在
      const dir = path.dirname(this.persistPath)
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true })
      }

      fs.writeFileSync(this.persistPath, JSON.stringify(this.entries, null, 2), 'utf-8')
    } catch (error) {
      // 持久化失败不影响主流程
    }
  }
}