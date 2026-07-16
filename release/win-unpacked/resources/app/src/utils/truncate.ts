/**
 * 输出截断工具函数
 *
 * 提供统一的输出截断功能，支持头尾保留和仅头部截断两种模式。
 *
 * @module utils/truncate
 */

/** 截断模式 */
export type TruncateMode = 'head-tail' | 'head-only'

/** 截断选项 */
export interface TruncateOptions {
  /** 截断模式，默认 'head-tail' */
  mode?: TruncateMode
}

/**
 * 截断超长输出
 *
 * 当输出超过最大长度时，根据模式进行截断：
 * - head-tail：保留头部和尾部，中间用省略标记替代（适用于需要保留首尾上下文的场景）
 * - head-only：仅保留头部，尾部用省略标记替代（适用于结果列表等场景）
 *
 * @param output 原始输出字符串
 * @param maxLength 最大长度，默认 30000
 * @param options 截断选项
 * @returns 截断后的输出字符串
 */
export function truncateOutput(
  output: string,
  maxLength: number = 30000,
  options?: TruncateOptions,
): string {
  if (output.length <= maxLength) {
    return output
  }

  const mode = options?.mode ?? 'head-tail'

  if (mode === 'head-only') {
    const headLength = Math.floor(maxLength * 0.7)
    const head = output.slice(0, headLength)
    return head + '\n...[输出已截断]'
  }

  // head-tail 模式
  const headLength = Math.floor(maxLength * 0.4)
  const tailLength = Math.floor(maxLength * 0.4)
  const head = output.slice(0, headLength)
  const tail = output.slice(-tailLength)
  const truncated = output.length - headLength - tailLength

  return head + `\n...[已截断 ${truncated} 字符]...\n` + tail
}