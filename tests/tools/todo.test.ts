/**
 * TodoStore 和 TodoTool 单元测试
 *
 * 测试内容：
 * - TodoStore：CRUD 操作、排序、ID 生成
 * - TodoTool：create/update/list/delete action、参数验证、错误处理
 * - ToolRegistry 集成：默认注册、context 共享 store
 */

import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { TodoStore } from '../../src/tools/todo-store.js'
import type { TodoItem } from '../../src/tools/todo-store.js'
import { TodoTool } from '../../src/tools/todo.js'
import { ToolRegistry } from '../../src/tools/registry.js'
import type { ToolExecutionContext } from '../../src/tools/types.js'

/** 创建测试上下文（不含 todoStore） */
function makeContext(store?: TodoStore): ToolExecutionContext {
  return {
    workingDirectory: process.cwd(),
    sessionId: 'test-session',
    maxOutputLength: 10000,
    todoStore: store,
  }
}

// ─── TodoStore 测试 ─────────────────────────────────────────

describe('TodoStore — 任务数据存储', () => {
  let store: TodoStore

  beforeEach(() => {
    store = new TodoStore()
  })

  describe('create', () => {
    it('应创建任务并返回 TodoItem', () => {
      const item = store.create('实现用户登录功能')

      assert.ok(item.id.startsWith('todo-'), 'ID 应以 todo- 开头')
      assert.equal(item.content, '实现用户登录功能')
      assert.equal(item.status, 'pending')
      assert.equal(item.priority, 'medium')
      assert.ok(item.createdAt > 0)
      assert.ok(item.updatedAt > 0)
    })

    it('应支持自定义优先级', () => {
      const item = store.create('紧急修复 Bug', 'high')
      assert.equal(item.priority, 'high')
    })

    it('应生成唯一 ID', () => {
      const item1 = store.create('任务 1')
      const item2 = store.create('任务 2')

      assert.notEqual(item1.id, item2.id)
    })

    it('创建后 size 应增加', () => {
      assert.equal(store.size, 0)
      store.create('任务 1')
      assert.equal(store.size, 1)
      store.create('任务 2')
      assert.equal(store.size, 2)
    })
  })

  describe('update', () => {
    it('应更新任务内容', () => {
      const item = store.create('原始内容')
      const updated = store.update(item.id, { content: '更新内容' })

      assert.ok(updated)
      assert.equal(updated!.content, '更新内容')
      assert.equal(updated!.id, item.id)
    })

    it('应更新任务状态', () => {
      const item = store.create('任务')
      const updated = store.update(item.id, { status: 'in_progress' })

      assert.ok(updated)
      assert.equal(updated!.status, 'in_progress')
    })

    it('应更新任务优先级', () => {
      const item = store.create('任务')
      const updated = store.update(item.id, { priority: 'high' })

      assert.ok(updated)
      assert.equal(updated!.priority, 'high')
    })

    it('应同时更新多个字段', () => {
      const item = store.create('任务')
      const updated = store.update(item.id, {
        content: '新内容',
        status: 'completed',
        priority: 'low',
      })

      assert.ok(updated)
      assert.equal(updated!.content, '新内容')
      assert.equal(updated!.status, 'completed')
      assert.equal(updated!.priority, 'low')
    })

    it('应更新 updatedAt 时间戳', async () => {
      const item = store.create('任务')
      // 短暂等待确保时间戳不同
      await new Promise(resolve => setTimeout(resolve, 2))
      const updated = store.update(item.id, { status: 'in_progress' })

      assert.ok(updated)
      assert.ok(updated!.updatedAt >= item.updatedAt)
    })

    it('任务不存在时应返回 null', () => {
      const result = store.update('nonexistent-id', { content: '新内容' })
      assert.equal(result, null)
    })
  })

  describe('list', () => {
    it('空存储应返回空数组', () => {
      const list = store.list()
      assert.deepEqual(list, [])
    })

    it('应返回所有任务', () => {
      store.create('任务 1')
      store.create('任务 2')
      store.create('任务 3')

      const list = store.list()
      assert.equal(list.length, 3)
    })

    it('应按状态排序（pending → in_progress → completed）', () => {
      const item1 = store.create('已完成')
      const item2 = store.create('进行中')
      const item3 = store.create('待办')

      store.update(item1.id, { status: 'completed' })
      store.update(item2.id, { status: 'in_progress' })

      const list = store.list()
      assert.equal(list[0]!.id, item3.id) // pending
      assert.equal(list[1]!.id, item2.id) // in_progress
      assert.equal(list[2]!.id, item1.id) // completed
    })

    it('应按优先级排序（high → medium → low）', () => {
      const item1 = store.create('低优先级', 'low')
      const item2 = store.create('高优先级', 'high')
      const item3 = store.create('中优先级', 'medium')

      const list = store.list()
      assert.equal(list[0]!.id, item2.id) // high
      assert.equal(list[1]!.id, item3.id) // medium
      assert.equal(list[2]!.id, item1.id) // low
    })

    it('同优先级同状态应按创建时间排序', () => {
      const item1 = store.create('先创建')
      const item2 = store.create('后创建')

      const list = store.list()
      assert.equal(list[0]!.id, item1.id)
      assert.equal(list[1]!.id, item2.id)
    })
  })

  describe('delete', () => {
    it('应删除任务', () => {
      const item = store.create('要删除的任务')
      assert.equal(store.size, 1)

      const deleted = store.delete(item.id)
      assert.equal(deleted, true)
      assert.equal(store.size, 0)
    })

    it('任务不存在时应返回 false', () => {
      const deleted = store.delete('nonexistent-id')
      assert.equal(deleted, false)
    })
  })

  describe('get', () => {
    it('应获取指定任务', () => {
      const item = store.create('查询任务')
      const found = store.get(item.id)

      assert.ok(found)
      assert.equal(found!.id, item.id)
      assert.equal(found!.content, '查询任务')
    })

    it('任务不存在时应返回 undefined', () => {
      const found = store.get('nonexistent-id')
      assert.equal(found, undefined)
    })
  })

  describe('clear', () => {
    it('应清空所有任务', () => {
      store.create('任务 1')
      store.create('任务 2')
      assert.equal(store.size, 2)

      store.clear()
      assert.equal(store.size, 0)
      assert.deepEqual(store.list(), [])
    })
  })
})

// ─── TodoTool 测试 ──────────────────────────────────────────

describe('TodoTool — 任务管理工具', () => {
  const todo = new TodoTool()
  let store: TodoStore

  beforeEach(() => {
    store = new TodoStore()
  })

  describe('基本属性', () => {
    it('name 应为 todo', () => {
      assert.equal(todo.name, 'todo')
    })

    it('concurrentSafe 应为 false', () => {
      assert.equal(todo.concurrentSafe, false)
    })

    it('inputSchema 应包含 action 字段', () => {
      const schema = todo.inputSchema
      assert.ok(schema.properties && 'action' in schema.properties)
    })
  })

  describe('create action', () => {
    it('应创建新任务', async () => {
      const result = await todo.execute(
        { action: 'create', content: '实现用户注册' },
        makeContext(store),
      )

      assert.equal(result.success, true)
      assert.equal(result.isError, false)
      assert.ok(result.output.includes('实现用户注册'))
      assert.ok(result.output.includes('pending'))
      assert.equal(store.size, 1)
    })

    it('应支持指定优先级', async () => {
      const result = await todo.execute(
        { action: 'create', content: '紧急修复', priority: 'high' },
        makeContext(store),
      )

      assert.equal(result.success, true)
      assert.ok(result.output.includes('high'))
    })

    it('默认优先级应为 medium', async () => {
      await todo.execute(
        { action: 'create', content: '普通任务' },
        makeContext(store),
      )

      const items = store.list()
      assert.equal(items[0]!.priority, 'medium')
    })

    it('缺少 content 应返回错误', async () => {
      const result = await todo.execute(
        { action: 'create' },
        makeContext(store),
      )

      assert.equal(result.success, false)
      assert.equal(result.isError, true)
      assert.ok(result.output.includes('content'))
    })

    it('空 content 应返回错误', async () => {
      const result = await todo.execute(
        { action: 'create', content: '   ' },
        makeContext(store),
      )

      assert.equal(result.success, false)
      assert.equal(result.isError, true)
    })

    it('无效 priority 应返回错误', async () => {
      const result = await todo.execute(
        { action: 'create', content: '任务', priority: 'urgent' },
        makeContext(store),
      )

      assert.equal(result.success, false)
      assert.equal(result.isError, true)
      assert.ok(result.output.includes('priority'))
    })
  })

  describe('update action', () => {
    it('应更新任务状态', async () => {
      const item = store.create('待办任务')
      const result = await todo.execute(
        { action: 'update', id: item.id, status: 'in_progress' },
        makeContext(store),
      )

      assert.equal(result.success, true)
      assert.ok(result.output.includes('in_progress'))

      const updated = store.get(item.id)
      assert.equal(updated!.status, 'in_progress')
    })

    it('应更新任务内容', async () => {
      const item = store.create('旧内容')
      const result = await todo.execute(
        { action: 'update', id: item.id, content: '新内容' },
        makeContext(store),
      )

      assert.equal(result.success, true)
      assert.equal(store.get(item.id)!.content, '新内容')
    })

    it('应更新任务优先级', async () => {
      const item = store.create('任务')
      const result = await todo.execute(
        { action: 'update', id: item.id, priority: 'low' },
        makeContext(store),
      )

      assert.equal(result.success, true)
      assert.equal(store.get(item.id)!.priority, 'low')
    })

    it('缺少 id 应返回错误', async () => {
      const result = await todo.execute(
        { action: 'update', status: 'completed' },
        makeContext(store),
      )

      assert.equal(result.success, false)
      assert.equal(result.isError, true)
      assert.ok(result.output.includes('id'))
    })

    it('任务不存在应返回错误', async () => {
      const result = await todo.execute(
        { action: 'update', id: 'nonexistent', status: 'completed' },
        makeContext(store),
      )

      assert.equal(result.success, false)
      assert.equal(result.isError, true)
      assert.ok(result.output.includes('不存在'))
    })

    it('无更新字段应返回错误', async () => {
      const item = store.create('任务')
      const result = await todo.execute(
        { action: 'update', id: item.id },
        makeContext(store),
      )

      assert.equal(result.success, false)
      assert.equal(result.isError, true)
      assert.ok(result.output.includes('至少'))
    })

    it('无效 status 应返回错误', async () => {
      const item = store.create('任务')
      const result = await todo.execute(
        { action: 'update', id: item.id, status: 'done' },
        makeContext(store),
      )

      assert.equal(result.success, false)
      assert.equal(result.isError, true)
      assert.ok(result.output.includes('status'))
    })
  })

  describe('list action', () => {
    it('空列表应返回提示', async () => {
      const result = await todo.execute(
        { action: 'list' },
        makeContext(store),
      )

      assert.equal(result.success, true)
      assert.ok(result.output.includes('暂无任务'))
    })

    it('应列出所有任务', async () => {
      store.create('任务 1')
      store.create('任务 2')

      const result = await todo.execute(
        { action: 'list' },
        makeContext(store),
      )

      assert.equal(result.success, true)
      assert.ok(result.output.includes('任务 1'))
      assert.ok(result.output.includes('任务 2'))
      assert.ok(result.output.includes('共 2 个任务'))
    })

    it('应显示任务统计', async () => {
      store.create('待办')
      const item = store.create('进行中')
      store.update(item.id, { status: 'in_progress' })

      const result = await todo.execute(
        { action: 'list' },
        makeContext(store),
      )

      assert.equal(result.success, true)
      assert.ok(result.output.includes('待办 1'))
      assert.ok(result.output.includes('进行中 1'))
    })
  })

  describe('delete action', () => {
    it('应删除任务', async () => {
      const item = store.create('要删除的任务')
      const result = await todo.execute(
        { action: 'delete', id: item.id },
        makeContext(store),
      )

      assert.equal(result.success, true)
      assert.ok(result.output.includes('已删除'))
      assert.equal(store.size, 0)
    })

    it('缺少 id 应返回错误', async () => {
      const result = await todo.execute(
        { action: 'delete' },
        makeContext(store),
      )

      assert.equal(result.success, false)
      assert.equal(result.isError, true)
      assert.ok(result.output.includes('id'))
    })

    it('任务不存在应返回错误', async () => {
      const result = await todo.execute(
        { action: 'delete', id: 'nonexistent' },
        makeContext(store),
      )

      assert.equal(result.success, false)
      assert.equal(result.isError, true)
      assert.ok(result.output.includes('不存在'))
    })
  })

  describe('参数验证', () => {
    it('缺少 action 应返回错误', async () => {
      const result = await todo.execute({}, makeContext(store))

      assert.equal(result.success, false)
      assert.equal(result.isError, true)
      assert.ok(result.output.includes('action'))
    })

    it('无效 action 应返回错误', async () => {
      const result = await todo.execute(
        { action: 'invalid' },
        makeContext(store),
      )

      assert.equal(result.success, false)
      assert.equal(result.isError, true)
      assert.ok(result.output.includes('action'))
    })
  })

  describe('context 中无 todoStore', () => {
    it('应自动创建 TodoStore 并正常工作', async () => {
      const result = await todo.execute(
        { action: 'create', content: '独立任务' },
        makeContext(), // 不传 store
      )

      assert.equal(result.success, true)
      assert.ok(result.output.includes('独立任务'))
    })
  })
})

// ─── ToolRegistry 集成测试 ──────────────────────────────────

describe('TodoTool + ToolRegistry 集成', () => {
  it('registerDefaults 应包含 todo 工具', () => {
    const registry = new ToolRegistry()
    registry.registerDefaults()

    const todo = registry.get('todo')
    assert.ok(todo, 'todo 工具应已注册')
    assert.equal(todo!.name, 'todo')
  })

  it('应通过 registry 执行 todo 工具', async () => {
    const registry = new ToolRegistry()
    registry.registerDefaults()
    const store = new TodoStore()

    const result = await registry.execute('todo', {
      action: 'create',
      content: '集成测试任务',
      priority: 'high',
    }, makeContext(store))

    assert.equal(result.success, true)
    assert.ok(result.output.includes('集成测试任务'))
    assert.equal(store.size, 1)
  })

  it('todo 工具应为非并发安全', () => {
    const registry = new ToolRegistry()
    registry.registerDefaults()

    assert.equal(registry.isConcurrentSafe('todo'), false)
  })
})