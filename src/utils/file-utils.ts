/**
 * 文件系统工具函数
 *
 * 提供目录向上遍历和带大小限制的文件加载功能。
 *
 * @module utils/file-utils
 */

import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { CONTEXT_TRAVERSAL_THRESHOLDS } from '../config/thresholds.js'

/**
 * 从起始目录向上遍历到文件系统根目录
 *
 * 返回从 startDir 到根目录的所有目录路径列表，
 * 越靠近 startDir 的目录越靠前。
 *
 * @param startDir 起始目录路径
 * @param maxDepth 最大向上遍历层数，默认使用 CONTEXT_TRAVERSAL_THRESHOLDS.MAX_TRAVERSE_DEPTH
 * @returns 目录路径列表（从 startDir 到根）
 */
export function traverseUp(
  startDir: string,
  maxDepth: number = CONTEXT_TRAVERSAL_THRESHOLDS.MAX_TRAVERSE_DEPTH,
): string[] {
  const dirs: string[] = []
  let current = path.resolve(startDir)
  const root = path.parse(current).root

  let safety = 0
  while (current !== root && safety < maxDepth) {
    dirs.push(current)
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
    safety++
  }

  // 包含根目录
  if (current === root) {
    dirs.push(root)
  }

  return dirs
}

/**
 * 加载文件内容，带大小限制
 *
 * 读取文件内容，如果文件大小超过 maxSize 则截断。
 * 文件不存在或读取失败时返回 null。
 *
 * @param filePath 文件绝对路径
 * @param maxSize 最大文件大小（字节），默认 50KB
 * @returns 文件内容（body + size + truncated 标记），文件不存在或读取失败时返回 null
 */
export async function loadFileWithLimit(
  filePath: string,
  maxSize: number = 50 * 1024,
): Promise<{ body: string; size: number; truncated: boolean } | null> {
  try {
    const stat = await fs.stat(filePath)

    // 跳过目录
    if (!stat.isFile()) return null

    const rawContent = await fs.readFile(filePath, 'utf-8')
    let truncated = false
    let body = rawContent

    // 大小限制检查（基于原始文件大小）
    if (stat.size > maxSize) {
      body = rawContent.slice(0, maxSize)
      truncated = true
    }

    return {
      body,
      size: stat.size,
      truncated,
    }
  } catch {
    // 文件不存在或读取失败，返回 null
    return null
  }
}