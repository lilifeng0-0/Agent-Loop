/**
 * 哈希工具函数
 *
 * 提供统一的短哈希计算，用于检测内容变化（系统提示词、工具 Schema 等）。
 * 取前 8 字节（16 字符 hex）足以在工程实践中区分不同内容，同时保持哈希短小。
 *
 * @module utils/hash
 */

import crypto from 'node:crypto'

/**
 * 对任意值计算 SHA-256 短哈希，返回前 8 字节（16 字符）hex 字符串
 *
 * - 如果输入是 string，直接对其计算哈希
 * - 如果输入是其他类型，先 JSON.stringify() 序列化后计算哈希
 *
 * @param v - 待哈希的值
 * @returns 16 字符的十六进制哈希值
 */
export function shortHash(v: unknown): string {
  const serialized = typeof v === 'string' ? v : JSON.stringify(v)
  return crypto.createHash('sha256').update(serialized, 'utf-8').digest('hex').slice(0, 16)
}