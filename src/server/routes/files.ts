/**
 * REST API 路由 — 文件系统相关
 *
 * 提供文件树浏览、文件读取和文件写入的 REST API。
 * 支持 FileTree 和 CodeEditor 前端组件。
 *
 * 安全措施：
 * - URL 编码防护：decodeURIComponent 解码后再检查路径遍历
 * - 文件类型限制：BLOCKED_EXTENSIONS 阻止读取/写入敏感文件
 * - 目录范围限制：ALLOWED_DIRECTORIES 限制可访问目录
 * - 符号链接防护：realpathSync 解析后再次校验
 *
 * @module server/routes/files
 */

import { Router } from 'express'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import {
  validatePathInput,
  isBlockedExtension,
  buildAllowedDirectories,
  BLOCKED_EXTENSIONS,
} from '../middleware/input-validator.js'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('FilesRoute')

/** 文件树节点 */
interface FileTreeNode {
  /** 文件/目录名称 */
  name: string
  /** P2-10 修复：相对路径（相对于工作根目录），防止泄露服务器绝对路径 */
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

/** 创建文件 API 路由 */
export function createFilesRouter(deps: FilesRouterDeps): Router {
  const router = Router()
  const { workingDirectory } = deps

  // 构建允许访问的目录列表
  const allowedDirectories = buildAllowedDirectories(workingDirectory)

  // ─── GET /api/files/tree — 获取目录树 ──────────────

  router.get('/tree', async (req, res) => {
    try {
      const rawPath = (req.query.path as string) || workingDirectory

      // 如果 rawPath 就是 workingDirectory，直接使用（不需要路径校验中的相对路径限制）
      let resolvedPath: string
      if (rawPath === workingDirectory) {
        resolvedPath = path.resolve(workingDirectory)
      } else {
        const validation = validatePathInput(rawPath, workingDirectory, allowedDirectories)
        if (!validation.valid) {
          res.status(400).json({ success: false, error: validation.error })
          return
        }
        resolvedPath = validation.resolvedPath!
      }

      const tree = await buildDirectoryTree(resolvedPath, 3, 0, workingDirectory, allowedDirectories)
      res.json({ success: true, data: tree })
    } catch (error) {
      logger.error('获取目录树失败:', error)
      // P2-10 修复：错误消息中不暴露服务器绝对路径
      res.status(500).json({
        success: false,
        error: '获取目录树失败',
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

      // 路径校验（含 URL 编码防护、路径遍历防护、符号链接防护）
      const validation = validatePathInput(rawPath, workingDirectory, allowedDirectories)
      if (!validation.valid) {
        res.status(400).json({ success: false, error: validation.error })
        return
      }

      // 文件类型限制：阻止读取敏感文件
      if (isBlockedExtension(validation.resolvedPath!)) {
        // P2-10 修复：日志中记录完整路径，但错误消息中不暴露
        logger.warn(`阻止读取敏感文件: ${validation.resolvedPath}`)
        res.status(403).json({ success: false, error: '不允许读取此类型的文件' })
        return
      }

      const content = await fs.readFile(validation.resolvedPath!, 'utf-8')
      // P2-10 修复：返回相对路径而非绝对路径，防止泄露服务器目录结构
      const relativePath = path.relative(workingDirectory, validation.resolvedPath!)
      res.json({ success: true, data: { path: relativePath, content } })
    } catch (error) {
      logger.error('读取文件失败:', error)
      // P2-10 修复：错误消息中不暴露服务器绝对路径
      res.status(500).json({
        success: false,
        error: '读取文件失败',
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

      // 路径校验（含 URL 编码防护、路径遍历防护、符号链接防护）
      const validation = validatePathInput(rawPath, workingDirectory, allowedDirectories)
      if (!validation.valid) {
        res.status(400).json({ success: false, error: validation.error })
        return
      }

      // 文件类型限制：阻止写入敏感文件
      if (isBlockedExtension(validation.resolvedPath!)) {
        // P2-10 修复：日志中记录完整路径，但错误消息中不暴露
        logger.warn(`阻止写入敏感文件: ${validation.resolvedPath}`)
        res.status(403).json({ success: false, error: '不允许写入此类型的文件' })
        return
      }

      await fs.writeFile(validation.resolvedPath!, content, 'utf-8')
      res.json({ success: true })
    } catch (error) {
      logger.error('写入文件失败:', error)
      // P2-10 修复：错误消息中不暴露服务器绝对路径
      res.status(500).json({
        success: false,
        error: '写入文件失败',
      })
    }
  })

  // ─── GET /api/files/blocked-extensions — 查询阻止的文件扩展名 ──

  router.get('/blocked-extensions', (_req, res) => {
    res.json({ success: true, data: { extensions: BLOCKED_EXTENSIONS } })
  })

  return router
}

/**
 * 构建目录树
 *
 * 递归扫描指定目录，构建文件树结构。
 * 跳过隐藏目录和 node_modules。
 *
 * P2-10 修复：节点路径使用相对路径（相对于 workingDirectory），
 * 防止泄露服务器绝对路径。
 *
 * @param dirPath - 目录路径
 * @param maxDepth - 最大递归深度
 * @param currentDepth - 当前递归深度
 * @param workingDirectory - 工作根目录
 * @param allowedDirectories - 允许访问的目录列表
 * @returns 文件树节点列表
 */
async function buildDirectoryTree(
  dirPath: string,
  maxDepth: number,
  currentDepth: number = 0,
  workingDirectory?: string,
  allowedDirectories?: string[],
): Promise<FileTreeNode[]> {
  if (currentDepth >= maxDepth) return []

  // 路径校验（如果有 workingDirectory）
  if (workingDirectory) {
    const validation = validatePathInput(dirPath, workingDirectory, allowedDirectories)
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
    // P2-10 修复：使用相对路径
    const relativePath = workingDirectory ? path.relative(workingDirectory, fullPath) : fullPath

    if (entry.isDirectory()) {
      const children = await buildDirectoryTree(fullPath, maxDepth, currentDepth + 1, workingDirectory, allowedDirectories)
      nodes.push({ name: entry.name, path: relativePath, type: 'directory', children })
    } else {
      // 跳过被阻止的文件类型
      if (isBlockedExtension(fullPath)) continue
      nodes.push({ name: entry.name, path: relativePath, type: 'file' })
    }
  }

  return nodes
}
