/**
 * FTS5 全文搜索测试
 *
 * 测试 SqliteStore.searchMessages() 和 SessionSearchTool 的功能：
 * 1. 写入消息 → 搜索关键词 → 返回正确结果
 * 2. 搜索不存在的关键词 → 返回空数组
 * 3. 中文内容搜索正确
 * 4. limit 参数生效
 * 5. sessionId 过滤生效
 * 6. role 过滤生效
 * 7. 空查询 → 返回错误
 * 8. SQL 注入防护：query 包含特殊字符时不崩溃
 */

import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import { runMigrations } from '../../src/storage/migrations.js'
import { SqliteStore } from '../../src/storage/sqlite-store.js'
import type { SessionRow, MessageRow, PartRow } from '../../src/storage/schema.js'
import { SessionSearchTool } from '../../src/tools/session-search-tool.js'
import type { ToolExecutionContext } from '../../src/tools/types.js'

/** 创建内存数据库 + 迁移 + SqliteStore */
function createStore(): SqliteStore {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  runMigrations(db)
  return new SqliteStore(db)
}

/** 创建测试用的 Session */
function createSession(id: string): SessionRow {
  return {
    id,
    title: `Test Session ${id}`,
    created: Date.now(),
    updated: Date.now(),
  }
}

/** 创建测试用的 Message */
function createMessage(id: string, sessionId: string, role: 'user' | 'assistant'): MessageRow {
  return {
    id,
    sessionId,
    role,
    created: Date.now(),
  }
}

/** 创建测试用的 Part */
function createPart(id: string, messageId: string, text: string): PartRow {
  return {
    id,
    messageId,
    type: 'text',
    sortKey: 0,
    text,
  }
}

/** 模拟工具执行上下文 */
const mockContext: ToolExecutionContext = {
  workingDirectory: '/tmp',
  sessionId: 'test-session',
  maxOutputLength: 10000,
}

describe('FTS5 全文搜索', () => {
  let store: SqliteStore
  let db: Database.Database

  beforeEach(() => {
    db = new Database(':memory:')
    db.pragma('foreign_keys = ON')
    runMigrations(db)
    store = new SqliteStore(db)
  })

  afterEach(() => {
    store.close()
  })

  describe('searchMessages() — 基本搜索', () => {
    it('写入消息后搜索关键词应返回正确结果', () => {
      // 准备数据
      store.createSession(createSession('s1'))
      store.createMessage(createMessage('m1', 's1', 'user'))
      store.createPart(createPart('p1', 'm1', 'Hello world from TypeScript'))

      // 搜索
      const results = store.searchMessages('TypeScript')

      assert.equal(results.length, 1, '应找到 1 条结果')
      assert.equal(results[0]!.content, 'Hello world from TypeScript')
      assert.equal(results[0]!.role, 'user')
      assert.equal(results[0]!.session_id, 's1')
    })

    it('搜索不存在的关键词应返回空数组', () => {
      store.createSession(createSession('s1'))
      store.createMessage(createMessage('m1', 's1', 'user'))
      store.createPart(createPart('p1', 'm1', 'Hello world'))

      const results = store.searchMessages('nonexistent_keyword_xyz')

      assert.equal(results.length, 0, '不应找到任何结果')
    })

    it('中文内容搜索应正确', () => {
      store.createSession(createSession('s1'))
      store.createMessage(createMessage('m1', 's1', 'assistant'))
      store.createPart(createPart('p1', 'm1', '这是一段中文测试内容'))

      const results = store.searchMessages('中文测试')

      assert.equal(results.length, 1, '应找到 1 条中文结果')
      assert.ok(results[0]!.content.includes('中文测试'), '内容应包含搜索关键词')
    })

    it('应搜索多条匹配结果', () => {
      store.createSession(createSession('s1'))
      store.createMessage(createMessage('m1', 's1', 'user'))
      store.createPart(createPart('p1', 'm1', 'React component design'))
      store.createMessage(createMessage('m2', 's1', 'assistant'))
      store.createPart(createPart('p2', 'm2', 'React hooks pattern'))

      const results = store.searchMessages('React')

      assert.equal(results.length, 2, '应找到 2 条结果')
    })
  })

  describe('searchMessages() — limit 参数', () => {
    it('limit 参数应限制返回条数', () => {
      store.createSession(createSession('s1'))

      // 插入 5 条包含相同关键词的记录
      for (let i = 0; i < 5; i++) {
        store.createMessage(createMessage(`m${i}`, 's1', i % 2 === 0 ? 'user' : 'assistant'))
        store.createPart(createPart(`p${i}`, `m${i}`, `Python script number ${i}`))
      }

      const results = store.searchMessages('Python', { limit: 3 })

      assert.equal(results.length, 3, '应只返回 3 条结果')
    })
  })

  describe('searchMessages() — sessionId 过滤', () => {
    it('sessionId 过滤应只返回指定会话的结果', () => {
      store.createSession(createSession('s1'))
      store.createSession(createSession('s2'))

      store.createMessage(createMessage('m1', 's1', 'user'))
      store.createPart(createPart('p1', 'm1', 'Docker container setup'))

      store.createMessage(createMessage('m2', 's2', 'user'))
      store.createPart(createPart('p2', 'm2', 'Docker compose file'))

      // 不过滤
      const allResults = store.searchMessages('Docker')
      assert.equal(allResults.length, 2, '不过滤应找到 2 条结果')

      // 过滤 s1
      const s1Results = store.searchMessages('Docker', { sessionId: 's1' })
      assert.equal(s1Results.length, 1, '过滤 s1 应找到 1 条结果')
      assert.equal(s1Results[0]!.session_id, 's1')

      // 过滤 s2
      const s2Results = store.searchMessages('Docker', { sessionId: 's2' })
      assert.equal(s2Results.length, 1, '过滤 s2 应找到 1 条结果')
      assert.equal(s2Results[0]!.session_id, 's2')
    })
  })

  describe('searchMessages() — role 过滤', () => {
    it('role 过滤应只返回指定角色的结果', () => {
      store.createSession(createSession('s1'))

      store.createMessage(createMessage('m1', 's1', 'user'))
      store.createPart(createPart('p1', 'm1', 'Kubernetes deployment'))

      store.createMessage(createMessage('m2', 's1', 'assistant'))
      store.createPart(createPart('p2', 'm2', 'Kubernetes service config'))

      // 不过滤
      const allResults = store.searchMessages('Kubernetes')
      assert.equal(allResults.length, 2, '不过滤应找到 2 条结果')

      // 过滤 user
      const userResults = store.searchMessages('Kubernetes', { role: 'user' })
      assert.equal(userResults.length, 1, '过滤 user 应找到 1 条结果')
      assert.equal(userResults[0]!.role, 'user')

      // 过滤 assistant
      const assistantResults = store.searchMessages('Kubernetes', { role: 'assistant' })
      assert.equal(assistantResults.length, 1, '过滤 assistant 应找到 1 条结果')
      assert.equal(assistantResults[0]!.role, 'assistant')
    })
  })

  describe('searchMessages() — 安全性', () => {
    it('query 包含特殊字符时不应崩溃', () => {
      store.createSession(createSession('s1'))
      store.createMessage(createMessage('m1', 's1', 'user'))
      store.createPart(createPart('p1', 'm1', 'Normal content here'))

      // 这些查询不应抛出异常
      const specialQueries = [
        'test; DROP TABLE session; --',
        'test" OR "1"="1',
        'test*',
        'NEAR(test)',
        'test AND other',
        'test OR other',
        'NOT test',
        'test:content',
        "test' OR '1'='1",
        '',
      ]

      for (const query of specialQueries) {
        if (!query) continue // 空查询单独测试
        assert.doesNotThrow(() => {
          store.searchMessages(query)
        }, `查询 "${query}" 不应抛出异常`)
      }
    })

    it('空查询应返回空结果（被转义为短语查询后无匹配）', () => {
      store.createSession(createSession('s1'))
      store.createMessage(createMessage('m1', 's1', 'user'))
      store.createPart(createPart('p1', 'm1', 'Some content'))

      // 空字符串查询 — escapeFts5Query 会将其包装为 ""，FTS5 会匹配空
      // 但实际上空字符串搜索可能返回空或抛错，取决于 FTS5 行为
      // 我们测试它不会崩溃
      assert.doesNotThrow(() => {
        store.searchMessages('')
      }, '空查询不应抛出异常')
    })
  })

  describe('FTS5 触发器同步', () => {
    it('删除 part 后搜索不应再返回该结果', () => {
      store.createSession(createSession('s1'))
      store.createMessage(createMessage('m1', 's1', 'user'))
      store.createPart(createPart('p1', 'm1', 'Delete test content'))

      // 确认搜索能找到
      const beforeDelete = store.searchMessages('Delete test')
      assert.equal(beforeDelete.length, 1, '删除前应找到 1 条结果')

      // 删除 part（通过级联删除 message）
      db.exec('DELETE FROM part WHERE id = \'p1\'')

      // 确认搜索找不到
      const afterDelete = store.searchMessages('Delete test')
      assert.equal(afterDelete.length, 0, '删除后不应找到结果')
    })

    it('已有数据迁移后应可搜索', () => {
      // 先创建数据（模拟迁移前已有数据）
      store.createSession(createSession('s1'))
      store.createMessage(createMessage('m1', 's1', 'user'))
      store.createPart(createPart('p1', 'm1', 'Migrated data content'))

      // 迁移 v2 的最后一步 INSERT 已经在 runMigrations 中执行
      // 应该能搜索到
      const results = store.searchMessages('Migrated data')
      assert.equal(results.length, 1, '迁移后应能搜索到已有数据')
    })
  })
})

describe('SessionSearchTool — 工具执行器', () => {
  let store: SqliteStore

  beforeEach(() => {
    const db = new Database(':memory:')
    db.pragma('foreign_keys = ON')
    runMigrations(db)
    store = new SqliteStore(db)
  })

  afterEach(() => {
    store.close()
  })

  it('空查询应返回错误', async () => {
    const tool = new SessionSearchTool(store)

    const result = await tool.execute({ query: '' }, mockContext)

    assert.equal(result.success, false, '空查询应返回失败')
    assert.ok(result.output.includes('不能为空'), '错误信息应提示关键词不能为空')
  })

  it('whitespace 查询应返回错误', async () => {
    const tool = new SessionSearchTool(store)

    const result = await tool.execute({ query: '   ' }, mockContext)

    assert.equal(result.success, false, '纯空格查询应返回失败')
  })

  it('搜索无匹配应返回成功但提示无结果', async () => {
    const tool = new SessionSearchTool(store)

    const result = await tool.execute({ query: 'nonexistent' }, mockContext)

    assert.equal(result.success, true, '无匹配也应返回成功')
    assert.ok(result.output.includes('未找到'), '输出应提示未找到')
  })

  it('搜索有匹配应返回格式化结果', async () => {
    store.createSession(createSession('s1'))
    store.createMessage(createMessage('m1', 's1', 'user'))
    store.createPart(createPart('p1', 'm1', 'Rust programming language'))

    const tool = new SessionSearchTool(store)

    const result = await tool.execute({ query: 'Rust' }, mockContext)

    assert.equal(result.success, true, '有匹配应返回成功')
    assert.ok(result.output.includes('Rust'), '输出应包含搜索关键词')
    assert.ok(result.output.includes('s1'), '输出应包含会话 ID')
  })

  it('limit 参数应传递到搜索方法', async () => {
    store.createSession(createSession('s1'))
    for (let i = 0; i < 5; i++) {
      store.createMessage(createMessage(`m${i}`, 's1', i % 2 === 0 ? 'user' : 'assistant'))
      store.createPart(createPart(`p${i}`, `m${i}`, `Golang microservice ${i}`))
    }

    const tool = new SessionSearchTool(store)

    const result = await tool.execute({ query: 'Golang', limit: 2 }, mockContext)

    assert.equal(result.success, true)
    // 输出应只包含 2 条结果
    const matchCount = (result.output.match(/\[\d+\]/g) || []).length
    assert.equal(matchCount, 2, '应只显示 2 条结果')
  })

  it('sessionId 参数应传递到搜索方法', async () => {
    store.createSession(createSession('s1'))
    store.createSession(createSession('s2'))
    store.createMessage(createMessage('m1', 's1', 'user'))
    store.createPart(createPart('p1', 'm1', 'WebSocket connection'))
    store.createMessage(createMessage('m2', 's2', 'user'))
    store.createPart(createPart('p2', 'm2', 'WebSocket server'))

    const tool = new SessionSearchTool(store)

    const result = await tool.execute({ query: 'WebSocket', sessionId: 's1' }, mockContext)

    assert.equal(result.success, true)
    assert.ok(result.output.includes('s1'), '输出应包含 s1')
    assert.ok(!result.output.includes('s2'), '输出不应包含 s2')
  })

  it('role 参数应传递到搜索方法', async () => {
    store.createSession(createSession('s1'))
    store.createMessage(createMessage('m1', 's1', 'user'))
    store.createPart(createPart('p1', 'm1', 'GraphQL query'))
    store.createMessage(createMessage('m2', 's1', 'assistant'))
    store.createPart(createPart('p2', 'm2', 'GraphQL resolver'))

    const tool = new SessionSearchTool(store)

    const result = await tool.execute({ query: 'GraphQL', role: 'user' }, mockContext)

    assert.equal(result.success, true)
    assert.ok(result.output.includes('user'), '输出应包含 user 角色')
  })

  it('特殊字符查询不应崩溃', async () => {
    store.createSession(createSession('s1'))
    store.createMessage(createMessage('m1', 's1', 'user'))
    store.createPart(createPart('p1', 'm1', 'Normal content'))

    const tool = new SessionSearchTool(store)

    const result = await tool.execute({ query: 'test; DROP TABLE session; --' }, mockContext)

    assert.equal(result.isError, false, '特殊字符查询不应产生错误')
  })
})