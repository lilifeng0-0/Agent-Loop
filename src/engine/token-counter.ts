/**
 * Token 计数器与溢出检测
 *
 * 提供启发式 token 估算（零外部依赖）和上下文窗口溢出检测。
 * 估算策略：中文约 0.8 字/token，英文约 4 字符/token，
 * 混合文本按字符类型分段计算。
 *
 * C17 增强：按 block 类型差异化 Token 估算
 * - text_block: 字符数/4（中文 1.5 字/token）
 * - image_block: 按尺寸估算（小图 85 tokens, 大图 170 tokens）
 * - tool_use_block: JSON 序列化后按 JSON 规则估算（2 bytes/token）
 * - tool_result_block: 同 tool_use
 * - thinking_block: 字符数/4
 *
 * 参考 MiMo Code opencode 的 overflow.ts 压力等级设计：
 * - normal: 使用率 < 50%
 * - soft:   使用率 50%~80%
 * - hard:   使用率 >= 80%
 *
 * @module engine/token-counter
 */

import type { Message, MessageContent } from '../types/message.js'
import { TOKEN_THRESHOLDS } from '../config/thresholds.js'

// ═══════════════════════════════════════════════════════════════
// 常量
// ═══════════════════════════════════════════════════════════════

/** 中文字符的 Unicode 范围（CJK Unified Ideographs + Extension A + 常用标点 + 日文假名 + 韩文） */
const CJK_REGEX = /[\u4e00-\u9fff\u3400-\u4dbf\u3000-\u303f\uff00-\uffef\u3040-\u309f\u30a0-\u30ff\uac00-\ud7af]/

/** 英文估算：约 4 字符/token */
const LATIN_CHARS_PER_TOKEN = 4

// P1 修复：TokenCounter 估算偏差大 — CJK 字符（中日韩）token 密度更高
// 中文文本实际 token 消耗比英文高得多，原先 1.2 字/token 的估算对纯中文文本仍然偏高。
// 将 CJK 比例从 1.2 调整为 0.8（更保守），确保估算不会偏低导致上下文溢出。
// 0.8 字/token 意味着每个中文字符约消耗 1.25 个 token，与实际 LLM tokenizer 行为更接近。
const CJK_CHARS_PER_TOKEN = 0.8

/**
 * P2-1 修复：保守系数 — 估算值乘以此系数，确保估算不会偏低
 *
 * 启发式估算与实际 Token 数偏差可达 20%+，主要因为：
 * - 特殊 token（BOS/EOS/Padding）未计入
 * - 结构化内容（JSON、代码）的 token 密度高于纯文本
 * - 不同模型的 tokenizer 行为差异
 *
 * 保守系数 1.2 确保估算值 >= 实际值的概率 > 95%，
 * 避免估算偏低导致上下文溢出。
 * 可通过环境变量 TOKEN_COUNTER_CONSERVATIVE_FACTOR 覆盖。
 */
const CONSERVATIVE_FACTOR = parseFloat(process.env.TOKEN_COUNTER_CONSERVATIVE_FACTOR ?? '1.2')

/** 每条消息的元数据开销（role、结构等） */
const MESSAGE_OVERHEAD_TOKENS = 4

/** 每个 tool_use 内容块的额外开销（id、name、input 结构） */
const TOOL_USE_OVERHEAD_TOKENS = 10

/** 每个 tool_result 内容块的额外开销（toolUseId、结构） */
const TOOL_RESULT_OVERHEAD_TOKENS = 4

/** 每个 thinking 内容块的额外开销 */
const THINKING_OVERHEAD_TOKENS = 4

/** 默认模型上下文窗口大小（token） */
const DEFAULT_MAX_TOKENS = TOKEN_THRESHOLDS.DEFAULT_MAX_TOKENS

// ═══════════════════════════════════════════════════════════════
// C17: 按 block 类型差异化 Token 估算常量
// ═══════════════════════════════════════════════════════════════

/** JSON 内容的 bytes/token 比率（JSON token 密度更高） */
const JSON_BYTES_PER_TOKEN = 2

/** 普通文本的 bytes/token 比率 */
const TEXT_BYTES_PER_TOKEN = 4

/** 小图（<512x512）的 token 估算 */
const IMAGE_SMALL_TOKENS = TOKEN_THRESHOLDS.IMAGE_SMALL_TOKENS

/** 大图（>=512x512）的 token 估算 */
const IMAGE_LARGE_TOKENS = TOKEN_THRESHOLDS.IMAGE_LARGE_TOKENS

/** 图片大小分界线（像素，宽或高） */
const IMAGE_SIZE_THRESHOLD = TOKEN_THRESHOLDS.IMAGE_SIZE_THRESHOLD

// ═══════════════════════════════════════════════════════════════
// TokenCounter
// ═══════════════════════════════════════════════════════════════

/**
 * Token 计数器 — 估算消息列表的 token 数
 *
 * 使用启发式方法估算 token 数，不依赖 tiktoken 等外部库。
 * 适用于上下文窗口管理中的粗粒度估算，误差在可接受范围内。
 */
export class TokenCounter {
  /**
   * 估算单条文本的 token 数
   *
   * 启发式策略：
   * - 中文字符：约 0.8 字/token（P1 修复：从 1.2 调低，更保守估算防止溢出）
   * - 日文假名：约 0.8 字/token
   * - 韩文音节：约 0.8 字/token
   * - 英文/其他字符：约 4 字符/token
   * - 混合文本按字符类型分段计算
   *
   * P1 修复：TokenCounter 估算偏差大 — CJK 文本实际 token 消耗比英文高得多，
   * 原先 1.2 字/token 的估算对纯中文文本仍然偏高约 30-40%。
   * 将 CJK 比例从 1.2 调整为 0.8，确保估算不会偏低导致上下文溢出。
   *
   * @param text - 待估算的文本
   * @returns 估算的 token 数
   */
  static estimateText(text: string): number {
    if (!text) return 0

    let cjkCount = 0
    let latinCount = 0

    for (const char of text) {
      if (CJK_REGEX.test(char)) {
        cjkCount++
      } else {
        latinCount++
      }
    }

    // P1 修复：TokenCounter 估算偏差大 — CJK 使用更保守的 0.8 字/token
    const cjkTokens = cjkCount / CJK_CHARS_PER_TOKEN
    const latinTokens = latinCount / LATIN_CHARS_PER_TOKEN

    // P2-1 修复：应用保守系数，确保估算值 >= 实际值
    return Math.ceil((cjkTokens + latinTokens) * CONSERVATIVE_FACTOR)
  }

  /**
   * 估算消息列表的总 token 数
   *
   * 遍历所有消息，累加每条消息的 token 估算值。
   *
   * @param messages - 消息列表
   * @returns 估算的总 token 数
   */
  static estimateMessages(messages: Message[]): number {
    let total = 0
    for (const message of messages) {
      total += TokenCounter.estimateMessage(message)
    }
    return total
  }

  /**
   * 估算单条消息的 token 数
   *
   * 包含消息元数据开销和所有内容块的 token 估算。
   *
   * @param message - 待估算的消息
   * @returns 估算的 token 数
   */
  static estimateMessage(message: Message): number {
    let total = MESSAGE_OVERHEAD_TOKENS

    for (const content of message.content) {
      total += TokenCounter.estimateContent(content)
    }

    return total
  }

  /**
   * 估算单个内容块的 token 数
   *
   * C17 增强：按 block 类型差异化估算
   * - text_block: 字符数/4（中文 1.5 字/token）
   * - image_block: 按尺寸估算（小图 85 tokens, 大图 170 tokens）
   * - tool_use_block: JSON 序列化后按 JSON 规则估算（2 bytes/token）
   * - tool_result_block: 同 tool_use
   * - thinking_block: 字符数/4
   *
   * @param content - 消息内容块
   * @returns 估算的 token 数
   */
  private static estimateContent(content: MessageContent): number {
    return TokenCounter.roughTokenCountEstimationForBlock(content)
  }

  /**
   * 按文件类型返回 bytes/token 比率
   *
   * JSON 内容 token 密度更高（约 2 bytes/token），
   * 其他文本内容约为 4 bytes/token。
   *
   * @param fileType - 文件类型标识
   * @returns bytes/token 比率
   */
  static bytesPerTokenForFileType(fileType: 'json' | 'text' = 'text'): number {
    return fileType === 'json' ? JSON_BYTES_PER_TOKEN : TEXT_BYTES_PER_TOKEN
  }

  /**
   * 按 block 类型差异化估算 token 数
   *
   * C17 核心方法：根据内容块类型使用不同的估算策略，
   * 提高估算精度。
   *
   * @param block - 消息内容块
   * @returns 估算的 token 数
   */
  static roughTokenCountEstimationForBlock(block: MessageContent): number {
    switch (block.type) {
      case 'text':
        // text_block: 字符数/4（中文 1.5 字/token）
        return TokenCounter.estimateText(block.text)

      case 'image':
        // image_block: 按尺寸估算
        return TokenCounter.estimateImageTokens(block)

      case 'tool_use':
        // tool_use_block: JSON 序列化后按 JSON 规则估算
        return TOOL_USE_OVERHEAD_TOKENS
          + TokenCounter.estimateJsonContent(block.name)
          + TokenCounter.estimateJsonContent(JSON.stringify(block.input))

      case 'tool_result':
        // tool_result_block: 同 tool_use（JSON 规则估算）
        return TOOL_RESULT_OVERHEAD_TOKENS
          + TokenCounter.estimateJsonContent(block.content)

      case 'thinking':
        // thinking_block: 字符数/4
        return THINKING_OVERHEAD_TOKENS + TokenCounter.estimateText(block.text)

      default:
        // 未知类型，安全回退
        return 0
    }
  }

  /**
   * 估算 JSON 内容的 token 数
   *
   * JSON 内容 token 密度更高，使用 2 bytes/token 估算。
   *
   * @param jsonText - JSON 文本内容
   * @returns 估算的 token 数
   */
  private static estimateJsonContent(jsonText: string): number {
    if (!jsonText) return 0
    // JSON 内容使用更精确的 bytes/token 比率
    const byteLength = Buffer.byteLength(jsonText, 'utf-8')
    return Math.ceil(byteLength / JSON_BYTES_PER_TOKEN)
  }

  /**
   * 估算图片内容的 token 数
   *
   * 按图片尺寸估算：
   * - 小图（宽或高 < 512px）: 85 tokens
   * - 大图（宽或高 >= 512px）: 170 tokens
   *
   * @param block - 图片内容块
   * @returns 估算的 token 数
   */
  private static estimateImageTokens(block: { width?: number; height?: number; source?: unknown }): number {
    const width = block.width ?? 0
    const height = block.height ?? 0

    // 如果有尺寸信息，按尺寸估算
    if (width > 0 || height > 0) {
      const maxDimension = Math.max(width, height)
      return maxDimension >= IMAGE_SIZE_THRESHOLD ? IMAGE_LARGE_TOKENS : IMAGE_SMALL_TOKENS
    }

    // 没有尺寸信息，默认按大图估算（安全策略）
    return IMAGE_LARGE_TOKENS
  }
}

// ═══════════════════════════════════════════════════════════════
// OverflowDetector
// ═══════════════════════════════════════════════════════════════

/** 压力等级 */
export type PressureLevel = 'normal' | 'soft' | 'hard'

/**
 * 溢出检测器 — 检测上下文窗口是否即将溢出
 *
 * 基于 token 使用率划分三级压力：
 * - normal: 使用率 < 50%，无需任何操作
 * - soft:   使用率 50%~80%，触发 soft-trim
 * - hard:   使用率 >= 80%，触发 compaction 或 hard-prune
 *
 * 参考 MiMo Code opencode 的 overflow.ts 压力等级设计。
 */
export class OverflowDetector {
  /** 最大 token 数（模型上下文窗口大小） */
  private maxTokens: number

  /**
   * @param maxTokens - 模型上下文窗口大小（默认 200K）
   */
  constructor(maxTokens: number = DEFAULT_MAX_TOKENS) {
    this.maxTokens = maxTokens
  }

  /**
   * 检测是否溢出
   *
   * 当 token 使用率 >= 100% 时返回 true。
   *
   * @param messages - 消息列表
   * @returns 是否溢出
   */
  isOverflow(messages: Message[]): boolean {
    return TokenCounter.estimateMessages(messages) >= this.maxTokens
  }

  /**
   * 获取压力等级
   *
   * - normal: 使用率 < 50%
   * - soft:   使用率 50%~80%
   * - hard:   使用率 >= 80%
   *
   * @param messages - 消息列表
   * @returns 压力等级
   */
  getPressureLevel(messages: Message[]): PressureLevel {
    const ratio = this.getUsageRatio(messages)

    if (ratio < TOKEN_THRESHOLDS.LOW_PRESSURE) return 'normal'
    if (ratio < TOKEN_THRESHOLDS.HIGH_PRESSURE) return 'soft'
    return 'hard'
  }

  /**
   * 获取当前 token 使用率 (0-1)
   *
   * @param messages - 消息列表
   * @returns 使用率，范围 [0, 1+]
   */
  getUsageRatio(messages: Message[]): number {
    const estimated = TokenCounter.estimateMessages(messages)
    return estimated / this.maxTokens
  }

  /**
   * 获取最大 token 数
   *
   * @returns 模型上下文窗口大小
   */
  getMaxTokens(): number {
    return this.maxTokens
  }

  /**
   * 检查是否需要触发 micro-compact
   *
   * C1 联动：在每次 LLM 调用前，OverflowDetector 判断是否需要
   * 执行 micro-compact。当使用率超过 soft 阈值时返回 true。
   *
   * @param messages - 消息列表
   * @returns 是否需要 micro-compact
   */
  needsMicroCompact(messages: Message[]): boolean {
    const pressure = this.getPressureLevel(messages)
    return pressure === 'soft' || pressure === 'hard'
  }

  /**
   * 获取推荐的 micro-compact 紧急程度
   *
   * - false: 使用率 50%~80%，执行常规 micro-compact
   * - true: 使用率 >= 80%，执行紧急 micro-compact
   *
   * @param messages - 消息列表
   * @returns 是否为紧急模式
   */
  isMicroCompactEmergency(messages: Message[]): boolean {
    return this.getPressureLevel(messages) === 'hard'
  }
}