/**
 * 缓存诊断模块
 *
 * 追踪系统提示词和工具 Schema 的字节级稳定性，
 * 解释缓存未命中的原因，计算缓存命中率。
 *
 * 参考 Reasonix 的 internal/agent/cache_shape.go 设计：
 * - 对系统提示词和工具 Schema 计算哈希，形成前缀形状快照
 * - 比较相邻快照，诊断缓存未命中的根因
 * - 统计会话级缓存命中率
 *
 * @module engine/cache-diagnostics
 */

import type { ToolDefinition } from '../types/message.js'
import type { TokenUsage } from '../types/context.js'
import { shortHash } from '../utils/hash.js'

/** 前缀形状快照 */
export interface PrefixShape {
  /** 系统提示词哈希（SHA-256 前8字节hex） */
  systemHash: string
  /** 工具 Schema 哈希 */
  toolsHash: string
  /** 整体前缀哈希 */
  prefixHash: string
  /** 日志重写版本号 */
  logRewriteVersion: number
  /** 工具 Schema 估算 token 数 */
  toolSchemaTokens: number
}

/** 缓存诊断结果 */
export interface CacheDiagnostics {
  /** 当前前缀哈希 */
  prefixHash: string
  /** 前缀是否发生变化 */
  prefixChanged: boolean
  /** 前缀变化原因列表（'system' | 'tools' | 'log_rewrite'） */
  prefixChangeReasons: string[]
  /** 系统提示词哈希 */
  systemHash: string
  /** 工具 Schema 哈希 */
  toolsHash: string
  /** 日志重写版本 */
  logRewriteVersion: number
  /** 工具 Schema token 估算 */
  toolSchemaTokens: number
  /** 缓存未命中 token 数 */
  cacheMissTokens: number
  /** 缓存命中 token 数 */
  cacheHitTokens: number
}

/** 会话级缓存统计 */
export interface SessionCacheStats {
  /** 累计缓存命中 token */
  totalCacheHitTokens: number
  /** 累计缓存未命中 token */
  totalCacheMissTokens: number
  /** 缓存命中率（0-1） */
  cacheHitRate: number
  /** 前缀重建次数 */
  prefixRebuildCount: number
}

/**

 * 从字符串字节长度估算 token 数
 *
 * 粗略估算：约 4 字节 = 1 token（适用于英文和混合内容）。
 * 对于纯中文内容会低估，但作为缓存诊断的快速估算足够。
 */
export function estimateTokens(s: string): number {
  return Math.ceil(Buffer.byteLength(s, 'utf-8') / 4)
}

/**
 * 捕获当前前缀形状快照
 *
 * 对系统提示词和工具 Schema 分别计算哈希，
 * 再组合计算整体前缀哈希，形成完整的形状快照。
 *
 * @param systemPrompt - 系统提示词文本
 * @param tools - 工具定义列表
 * @param rewriteVersion - 日志重写版本号（每次重写递增）
 */
export function captureShape(
  systemPrompt: string,
  tools: ToolDefinition[],
  rewriteVersion: number,
): PrefixShape {
  const systemHash = shortHash(systemPrompt)

  // 工具 Schema 序列化：按工具名排序确保稳定性
  const sortedTools = [...tools].sort((a, b) => a.name.localeCompare(b.name))
  const toolsHash = shortHash(sortedTools)

  // 整体前缀哈希：组合系统提示词 + 工具 + 重写版本
  const prefixHash = shortHash(`${systemHash}:${toolsHash}:${rewriteVersion}`)

  // 估算工具 Schema 的 token 数
  const toolSchemaTokens = sortedTools.reduce(
    (sum, tool) => sum + estimateTokens(JSON.stringify(tool)),
    0,
  )

  return {
    systemHash,
    toolsHash,
    prefixHash,
    logRewriteVersion: rewriteVersion,
    toolSchemaTokens,
  }
}

/**
 * 比较两个前缀形状快照，生成缓存诊断结果
 *
 * 逐项比较系统提示词哈希、工具 Schema 哈希和日志重写版本，
 * 列出前缀变化的原因，并从 TokenUsage 中提取缓存命中/未命中数据。
 *
 * @param prev - 上一次的前缀形状快照
 * @param cur - 当前的前缀形状快照
 * @param usage - 可选的 TokenUsage 数据，用于提取缓存命中统计
 */
export function compareShape(
  prev: PrefixShape,
  cur: PrefixShape,
  usage?: TokenUsage,
): CacheDiagnostics {
  const prefixChangeReasons: string[] = []

  if (prev.systemHash !== cur.systemHash) {
    prefixChangeReasons.push('system')
  }
  if (prev.toolsHash !== cur.toolsHash) {
    prefixChangeReasons.push('tools')
  }
  if (prev.logRewriteVersion !== cur.logRewriteVersion) {
    prefixChangeReasons.push('log_rewrite')
  }

  const prefixChanged = prefixChangeReasons.length > 0

  return {
    prefixHash: cur.prefixHash,
    prefixChanged,
    prefixChangeReasons,
    systemHash: cur.systemHash,
    toolsHash: cur.toolsHash,
    logRewriteVersion: cur.logRewriteVersion,
    toolSchemaTokens: cur.toolSchemaTokens,
    cacheMissTokens: usage?.cacheMissTokens ?? 0,
    cacheHitTokens: usage?.cacheHitTokens ?? 0,
  }
}

/**
 * 创建会话级缓存统计累加器
 *
 * 返回一个可变对象，用于在会话生命周期内累计缓存命中/未命中数据，
 * 并实时计算缓存命中率。
 */
export function createSessionCacheStats(): SessionCacheStats {
  return {
    totalCacheHitTokens: 0,
    totalCacheMissTokens: 0,
    cacheHitRate: 0,
    prefixRebuildCount: 0,
  }
}

/**
 * 累加一次请求的缓存统计数据
 *
 * 将单次请求的缓存命中/未命中 token 数加到会话统计中，
 * 并重新计算缓存命中率。如果前缀发生了变化，同时递增重建计数。
 *
 * @param stats - 会话级缓存统计（可变）
 * @param diagnostics - 本次请求的缓存诊断结果
 */
export function accumulateSessionCacheStats(
  stats: SessionCacheStats,
  diagnostics: CacheDiagnostics,
): void {
  stats.totalCacheHitTokens += diagnostics.cacheHitTokens
  stats.totalCacheMissTokens += diagnostics.cacheMissTokens

  const total = stats.totalCacheHitTokens + stats.totalCacheMissTokens
  stats.cacheHitRate = total > 0 ? stats.totalCacheHitTokens / total : 0

  if (diagnostics.prefixChanged) {
    stats.prefixRebuildCount++
  }
}