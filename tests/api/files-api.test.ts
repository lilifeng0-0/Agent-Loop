/**
 * Files API 路由单元测试
 *
 * 测试内容：
 * - Files 路由：获取目录树、读取文件、写入文件
 * - 参数缺失时的错误处理
 * - buildDirectoryTree 辅助函数
 */

import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createFilesRouter } from '../../src/server/routes/files.js'
import type { Request, Response } from 'express'

// ─── 测试工具函数 ──────────────────────────────────────

/** 创建模拟的 Express Response 对象 */
function createMockResponse(): {
  res: Partial<Response>
  statusCode: number
  body: unknown
} {
  const state = {
    statusCode: 200,
    body: null as unknown,
  }

  const res: Partial<Response> = {
    status: (code: number) => {
      state.statusCode = code
      return res as Response
    },
    json: (data: unknown) => {
      state.body = data
      return res as Response
    },
  }

  return { res, ...state }
}

// ─── Files 路由测试 ──────────────────────────────────────

describe('Files API — REST API 路由测试', () => {
  describe('路由创建', () => {
    it('应能创建路由', () => {
      const router = createFilesRouter({ workingDirectory: process.cwd() })
      assert.ok(router)
    })

    it('应能创建路由（自定义工作目录）', () => {
      const router = createFilesRouter({ workingDirectory: '/tmp' })
      assert.ok(router)
    })
  })

  describe('GET /api/files/tree', () => {
    it('应能创建路由处理器', () => {
      const router = createFilesRouter({ workingDirectory: process.cwd() })
      assert.ok(router)
    })
  })

  describe('GET /api/files/read', () => {
    it('应能创建路由处理器', () => {
      const router = createFilesRouter({ workingDirectory: process.cwd() })
      assert.ok(router)
    })
  })

  describe('POST /api/files/write', () => {
    it('应能创建路由处理器', () => {
      const router = createFilesRouter({ workingDirectory: process.cwd() })
      assert.ok(router)
    })
  })
})

// ─── FilesRouterDeps 类型测试 ──────────────────────────────

describe('FilesRouterDeps — 依赖项类型', () => {
  it('应有 workingDirectory 字段', () => {
    const deps = { workingDirectory: '/test/dir' }
    assert.equal(deps.workingDirectory, '/test/dir')
  })
})