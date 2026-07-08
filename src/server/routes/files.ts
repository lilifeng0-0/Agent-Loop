/**
 * REST API 路由 — 文件系统相关
 *
 * 提供文件树浏览、文件读取和文件写入的 REST API。
 * 支持 FileTree 和 CodeEditor 前端组件。
 *
 * @module server/routes/files
 */

import { Router } from 'express'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

/** 文件树节点 */
interface FileTreeNode {
  /** 文件/目录名称 */
  name: string
  /** 完整路径 */
  path: string
  /** 类型 */
  type: 'file' | 'directory'
  /** 子节点（仅目录有） */
  children?: FileTreeNode[]
}

/** Files 路由依赖项 */
export interface FilesRouterDeps {
  /** 工作根目录 */
  workingDirectory: string
}

/**
 * 校验文件路径安全性
 *
 * 确保请求的文件路径在配置的 workingDirectory 内，
 * 防止路径遍历攻击。
 *
 * @param filePath - 请求的文件路径
 * @param workingDirectory - 允许的工作根目录
 * @returns 校验结果，valid 为 true 表示安全，resolvedPath 为规范化后的绝对路径
 */
function validateFilePath(filePath: string, workingDirectory: string): { valid: boolean; resolvedPath?: string; error?: string } {
  // 拒绝包含 .. 的路径
  if (filePath.includes('..')) {
    return { valid: false, error: '路径不允许包含 ".."' }
  }

  // 规范化路径
  const resolvedPath = path.resolve(filePath)
  const resolvedWorkingDir = path.resolve(workingDirectory)

  // 前缀检查：确保路径在工作目录内
  if (!resolvedPath.startsWith(resolvedWorkingDir + path.sep) && resolvedPath !== resolvedWorkingDir) {
    return { valid: false, error: '路径超出工作目录范围' }
  }

  return { valid: true, resolvedPath }
}

/** 创建文件 API 路由 */
export function createFilesRouter(deps: FilesRouterDeps): Router {
  const router = Router()
  const { workingDirectory } = deps

  // ─── GET /api/files/tree — 获取目录树 ──────────────

  router.get('/tree', async (req, res) => {
    try {
      const rawPath = (req.query.path as string) || workingDirectory
      const validation = validateFilePath(rawPath, workingDirectory)
      if (!validation.valid) {
        res.status(400).json({ success: false, error: validation.error })
        return
      }
      const tree = await buildDirectoryTree(validation.resolvedPath!, 3, 0, workingDirectory) // 最多3层
      res.json({ success: true, data: tree })
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  })

  // ─── GET /api/files/read — 读取文件内容 ────────────

  router.get('/read', async (req, res) => {
    try {
      const rawPath = req.query.path as string
      if (!rawPath) {
        res.status(400).json({ success: false, error: '缺少 path 参数' })
        return
      }

      const validation = validateFilePath(rawPath, workingDirectory)
      if (!validation.valid) {
        res.status(400).json({ success: false, error: validation.error })
        return
      }

      const content = await fs.readFile(validation.resolvedPath!, 'utf-8')
      res.json({ success: true, data: { path: validation.resolvedPath, content } })
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  })

  // ─── POST /api/files/write — 写入文件内容 ──────────

  router.post('/write', async (req, res) => {
    try {
      const { path: rawPath, content } = req.body
      if (!rawPath || content === undefined) {
        res.status(400).json({ success: false, error: '缺少 path 或 content 参数' })
        return
      }

      const validation = validateFilePath(rawPath, workingDirectory)
      if (!validation.valid) {
        res.status(400).json({ success: false, error: validation.error })
        return
      }

      await fs.writeFile(validation.resolvedPath!, content, 'utf-8')
      res.json({ success: true })
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  })

  return router
}

/**
 * 构建目录树
 *
 * 递归扫描指定目录，构建文件树结构。
 * 跳过隐藏目录和 node_modules。
 *
 * @param dirPath - 目录路径
 * @param maxDepth - 最大递归深度
 * @param currentDepth - 当前递归深度
 * @returns 文件树节点列表
 */
async function buildDirectoryTree(
  dirPath: string,
  maxDepth: number,
  currentDepth: number = 0,
  workingDirectory?: string,
): Promise<FileTreeNode[]> {
  if (currentDepth >= maxDepth) return []

  // 路径校验（如果有 workingDirectory）
  if (workingDirectory) {
    const validation = validateFilePath(dirPath, workingDirectory)
    if (!validation.valid) {
      return []
    }
  }

  const entries = await fs.readdir(dirPath, { withFileTypes: true })
  const nodes: FileTreeNode[] = []

  for (const entry of entries) {
    // 跳过隐藏目录和 node_modules
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue

    const fullPath = path.join(dirPath, entry.name)
    if (entry.isDirectory()) {
      const children = await buildDirectoryTree(fullPath, maxDepth, currentDepth + 1, workingDirectory)
      nodes.push({ name: entry.name, path: fullPath, type: 'directory', children })
    } else {
      nodes.push({ name: entry.name, path: fullPath, type: 'file' })
    }
  }

  return nodes
}