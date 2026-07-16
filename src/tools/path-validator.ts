/**
 * 路径校验工具函数
 *
 * 防止路径穿越攻击，确保文件操作仅限于工作目录内。
 * 支持 Windows 和 POSIX 路径格式。
 * 包含符号链接穿越防护：解析符号链接的真实路径后检查是否在工作目录内。
 *
 * @module tools/path-validator
 */

import { resolve, normalize, isAbsolute } from 'node:path'
import { realpathSync } from 'node:fs'
import { createLogger } from '../utils/logger.js'
const logger = createLogger('PathValidator')

/**
 * 校验文件路径是否安全
 *
 * 检查规则：
 * 1. 使用 path.resolve 将相对路径解析为绝对路径
 * 2. 检查解析后的路径是否以工作目录为前缀（防止路径穿越）
 * 3. 拒绝包含 `..` 穿越的原始路径
 * 4. 解析符号链接的真实路径，确保真实路径也在工作目录内（防止符号链接穿越）
 *
 * @param filePath 用户提供的文件路径（绝对或相对）
 * @param workingDirectory 工作目录（安全边界）
 * @returns 校验结果，包含解析后的绝对路径或错误信息
 */
export function validateFilePath(
  filePath: string,
  workingDirectory: string,
): { valid: true; resolvedPath: string } | { valid: false; error: string } {
  // 防护：工作目录为空时拒绝所有路径校验，避免安全边界失效
  if (!workingDirectory || workingDirectory.trim() === '') {
    return {
      valid: false,
      error: '安全错误：工作目录未设置，无法校验路径安全性',
    }
  }

  // 拒绝原始路径中包含路径穿越
  const normalizedInput = filePath.replace(/\\/g, '/')
  if (normalizedInput.includes('..')) {
    return {
      valid: false,
      error: `安全错误：路径不允许包含 ".." 穿越 — ${filePath}`,
    }
  }

  // 解析为绝对路径
  const resolvedPath = isAbsolute(filePath)
    ? normalize(filePath)
    : resolve(workingDirectory, filePath)

  // 规范化工作目录用于比较
  const normalizedWorkDir = normalize(workingDirectory)

  // 确保路径分隔符一致后比较前缀
  const pathToCheck = resolvedPath.replace(/\\/g, '/')
  const workDirToCheck = normalizedWorkDir.replace(/\\/g, '/')

  if (!pathToCheck.startsWith(workDirToCheck)) {
    return {
      valid: false,
      error: `安全错误：路径超出工作目录范围 — ${filePath}（解析后：${resolvedPath}，工作目录：${normalizedWorkDir}）`,
    }
  }

  // 符号链接穿越防护：解析符号链接的真实路径
  // 如果路径中存在指向工作目录外的符号链接，应拒绝访问
  try {
    const realPath = realpathSync(resolvedPath)
    const realWorkDir = realpathSync(normalizedWorkDir)

    const realPathToCheck = realPath.replace(/\\/g, '/')
    const realWorkDirToCheck = realWorkDir.replace(/\\/g, '/')

    if (!realPathToCheck.startsWith(realWorkDirToCheck)) {
      return {
        valid: false,
        error: `安全错误：路径的符号链接指向超出工作目录范围 — ${filePath}（真实路径：${realPath}，工作目录真实路径：${realWorkDir}）`,
      }
    }
  } catch (error: unknown) {
    // realpathSync 可能因文件不存在而抛出异常
    // 对于不存在的文件，仅检查解析后的逻辑路径即可（前面的检查已通过）
    // 但如果错误不是 ENOENT（文件不存在），则拒绝访问
    logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
    const code = (error as NodeJS.ErrnoException)?.code
    if (code !== 'ENOENT') {
      return {
        valid: false,
        error: `安全错误：路径解析失败 — ${filePath}（${error instanceof Error ? error.message : String(error)}）`,
      }
    }
    // ENOENT：文件不存在，逻辑路径已通过检查，允许继续（后续操作会自然失败）
  }

  return {
    valid: true,
    resolvedPath,
  }
}