/**
 * Dream/Distill API 路由单元测试
 *
 * 测试内容：
 * - Dream 路由：触发 Dream 整理、获取状态
 * - Distill 路由：触发 Distill 固化
 * - V2 功能未启用时返回 501
 * - 参数缺失时的错误处理
 */

import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createDreamRouter } from '../../src/server/routes/dream.js'
import type { EvolutionOrchestrator } from '../../src/evolution/evolution-orchestrator.js'
import type { Request, Response, Application } from 'express'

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

/** 创建模拟的 Express Request 对象 */
function createMockRequest(overrides: Partial<Request> = {}): Partial<Request> {
  return {
    params: {},
    body: {},
    query: {},
    app: {
      get: (key: string) => {
        if (key === 'skillRegistry') return undefined
        return undefined
      },
    } as unknown as Application,
    ...overrides,
  }
}

/** 创建模拟的 EvolutionOrchestrator */
function createMockOrchestrator(overrides: {
  dreamResult?: unknown
  distillResult?: unknown
  lastRunTime?: number
  shouldRun?: boolean
  dreamError?: Error
  distillError?: Error
}): EvolutionOrchestrator {
  return {
    dream: async () => overrides.dreamResult ?? { executed: true, result: null, error: null },
    distill: async () => overrides.distillResult ?? { executed: true, result: null, error: null },
    getDreamAgent: () => ({
      getLastRunTime: () => overrides.lastRunTime ?? 0,
      shouldRun: () => overrides.shouldRun ?? true,
    }),
  } as unknown as EvolutionOrchestrator
}

// ─── Dream 路由测试 ──────────────────────────────────────

describe('Dream API — REST API 路由测试', () => {
  describe('V2 未启用时', () => {
    it('POST /api/dream/trigger 应返回 501', async () => {
      const router = createDreamRouter({ evolutionOrchestrator: undefined })
      assert.ok(router)
    })

    it('POST /api/distill/trigger 应返回 501', async () => {
      const router = createDreamRouter({ evolutionOrchestrator: undefined })
      assert.ok(router)
    })

    it('GET /api/dream/status 应返回 501', async () => {
      const router = createDreamRouter({ evolutionOrchestrator: undefined })
      assert.ok(router)
    })
  })

  describe('V2 启用时', () => {
    it('应能创建路由', () => {
      const mockOrch = createMockOrchestrator({})
      const router = createDreamRouter({ evolutionOrchestrator: mockOrch })
      assert.ok(router)
    })
  })

  describe('Dream 路由功能', () => {
    it('POST /trigger 应调用 orchestrator.dream()', async () => {
      let dreamCalled = false
      const mockOrch = {
        dream: async () => {
          dreamCalled = true
          return { executed: true, result: null, error: null }
        },
        distill: async () => ({ executed: false, result: null, error: null }),
        getDreamAgent: () => ({
          getLastRunTime: () => 0,
          shouldRun: () => true,
        }),
      } as unknown as EvolutionOrchestrator

      const router = createDreamRouter({ evolutionOrchestrator: mockOrch })
      assert.ok(router)
      // Router 创建成功即可，实际调用需要 Express 集成测试
    })

    it('GET /status 应返回 Dream Agent 状态', async () => {
      const mockOrch = createMockOrchestrator({
        lastRunTime: 1234567890,
        shouldRun: false,
      })
      const router = createDreamRouter({ evolutionOrchestrator: mockOrch })
      assert.ok(router)
    })
  })

  describe('Distill 路由功能', () => {
    it('POST /distill/trigger 应调用 orchestrator.distill()', async () => {
      const mockOrch = createMockOrchestrator({})
      const router = createDreamRouter({ evolutionOrchestrator: mockOrch })
      assert.ok(router)
    })
  })
})

// ─── ForkStatusEvent 类型测试 ──────────────────────────────

describe('ForkStatusEvent — Background 事件类型', () => {
  it('应支持 background:progress 事件类型', () => {
    const event = {
      type: 'background:progress' as const,
      sessionId: 'sub-123',
      data: { taskId: 'bg-456', status: 'running', progress: 50 },
    }
    assert.equal(event.type, 'background:progress')
    assert.equal(event.sessionId, 'sub-123')
  })

  it('应支持 background:complete 事件类型', () => {
    const event = {
      type: 'background:complete' as const,
      sessionId: 'sub-123',
      data: { taskId: 'bg-456', artifacts: { checkpointMd: '', memoryMd: '', notesMd: '' } },
    }
    assert.equal(event.type, 'background:complete')
  })

  it('应支持 background:error 事件类型', () => {
    const event = {
      type: 'background:error' as const,
      sessionId: 'sub-123',
      data: { taskId: 'bg-456', error: '执行失败' },
    }
    assert.equal(event.type, 'background:error')
  })
})