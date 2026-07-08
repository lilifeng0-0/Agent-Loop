/**
 * 新工具单元测试
 *
 * 测试内容：
 * - LspQueryTool：LSP 查询工具（降级模式）
 * - PlanModeTool：计划模式工具
 * - HistoryQueryTool：历史查询工具
 * - EditTool 多编辑：批量编辑操作
 */

import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import { LspQueryTool } from '../../src/tools/lsp-query.js'
import { PlanModeTool } from '../../src/tools/plan-mode.js'
import { HistoryQueryTool } from '../../src/tools/history-query.js'
import { EditTool } from '../../src/tools/edit.js'
import { ToolRegistry } from '../../src/tools/registry.js'
import type { ToolExecutionContext } from '../../src/tools/types.js'

/** 创建测试上下文 */
function makeContext(workDir?: string): ToolExecutionContext {
  return {
    workingDirectory: workDir ?? process.cwd(),
    sessionId: 'test-session',
    maxOutputLength: 10000,
  }
}

/** 创建临时目录 */
function createTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'skill-canvas-new-tools-test-'))
}

/** 递归删除目录 */
function removeDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true })
}

// ─── LspQueryTool 测试 ─────────────────────────────────────

describe('LspQueryTool — LSP 查询工具', () => {
  const lsp = new LspQueryTool(null) // 无 MCP，降级模式
  let tempDir: string

  beforeEach(() => {
    tempDir = createTempDir()
  })

  afterEach(() => {
    removeDir(tempDir)
  })

  describe('基本属性', () => {
    it('name 应为 lsp_query', () => {
      assert.equal(lsp.name, 'lsp_query')
    })

    it('concurrentSafe 应为 true', () => {
      assert.equal(lsp.concurrentSafe, true)
    })

    it('inputSchema 应包含 action 和 file_path 字段', () => {
      const schema = lsp.inputSchema
      assert.ok(schema.properties && 'action' in schema.properties)
      assert.ok(schema.properties && 'file_path' in schema.properties)
    })
  })

  describe('参数验证', () => {
    it('缺少 action 应返回错误', async () => {
      const result = await lsp.execute({ file_path: '/tmp/test.ts' }, makeContext())
      assert.equal(result.success, false)
      assert.equal(result.isError, true)
      assert.ok(result.output.includes('action'))
    })

    it('无效 action 应返回错误', async () => {
      const result = await lsp.execute({ action: 'invalid', file_path: '/tmp/test.ts' }, makeContext())
      assert.equal(result.success, false)
      assert.equal(result.isError, true)
      assert.ok(result.output.includes('action'))
    })

    it('缺少 file_path 应返回错误', async () => {
      const result = await lsp.execute({ action: 'definitions' }, makeContext())
      assert.equal(result.success, false)
      assert.equal(result.isError, true)
      assert.ok(result.output.includes('file_path'))
    })
  })

  describe('降级模式 - symbols 查询', () => {
    it('应在文件中搜索符号', async () => {
      const filePath = path.join(tempDir, 'code.ts')
      fs.writeFileSync(filePath, 'function hello() {}\nconst world = 1\nfunction helloWorld() {}')

      const result = await lsp.execute({
        action: 'symbols',
        file_path: filePath,
        query: 'hello',
      }, makeContext())

      assert.equal(result.success, true)
      assert.ok(result.output.includes('hello'))
      assert.ok(result.output.includes('降级模式'))
    })

    it('symbols 查询缺少 query 应返回错误', async () => {
      const filePath = path.join(tempDir, 'code.ts')
      fs.writeFileSync(filePath, 'function test() {}')

      const result = await lsp.execute({
        action: 'symbols',
        file_path: filePath,
      }, makeContext())

      assert.equal(result.success, false)
      assert.ok(result.output.includes('query'))
    })

    it('未找到符号应返回提示', async () => {
      const filePath = path.join(tempDir, 'code.ts')
      fs.writeFileSync(filePath, 'function test() {}')

      const result = await lsp.execute({
        action: 'symbols',
        file_path: filePath,
        query: 'nonexistent',
      }, makeContext())

      assert.equal(result.success, true)
      assert.ok(result.output.includes('未找到'))
    })
  })

  describe('降级模式 - 位置查询', () => {
    it('应返回指定位置附近的代码上下文', async () => {
      const filePath = path.join(tempDir, 'code.ts')
      fs.writeFileSync(filePath, 'line1\nline2\nfunction hello() {}\nline4\nline5')

      const result = await lsp.execute({
        action: 'definitions',
        file_path: filePath,
        line: 3,
        column: 10,
      }, makeContext())

      assert.equal(result.success, true)
      assert.ok(result.output.includes('降级模式'))
      assert.ok(result.output.includes('hello'))
    })

    it('缺少 line/column 应返回提示', async () => {
      const filePath = path.join(tempDir, 'code.ts')
      fs.writeFileSync(filePath, 'function test() {}')

      const result = await lsp.execute({
        action: 'definitions',
        file_path: filePath,
      }, makeContext())

      assert.equal(result.success, true)
      assert.ok(result.output.includes('LSP 服务器未连接'))
    })

    it('文件不存在应返回错误', async () => {
      const result = await lsp.execute({
        action: 'definitions',
        file_path: '/nonexistent/file.ts',
      }, makeContext())

      assert.equal(result.success, false)
      assert.ok(result.output.includes('不存在'))
    })
  })
})

// ─── PlanModeTool 测试 ─────────────────────────────────────

describe('PlanModeTool — 计划模式工具', () => {
  let planMode = false
  let tool: PlanModeTool

  beforeEach(() => {
    planMode = false
    tool = new PlanModeTool(
      (mode: boolean) => { planMode = mode },
      () => planMode,
    )
  })

  describe('基本属性', () => {
    it('name 应为 plan_mode', () => {
      assert.equal(tool.name, 'plan_mode')
    })

    it('concurrentSafe 应为 true', () => {
      assert.equal(tool.concurrentSafe, true)
    })

    it('inputSchema 应包含 action 字段', () => {
      const schema = tool.inputSchema
      assert.ok(schema.properties && 'action' in schema.properties)
    })
  })

  describe('enter action', () => {
    it('应进入计划模式', async () => {
      const result = await tool.execute({ action: 'enter' }, makeContext())

      assert.equal(result.success, true)
      assert.equal(planMode, true)
      assert.ok(result.output.includes('进入计划模式'))
    })

    it('已在计划模式中应返回提示', async () => {
      planMode = true
      const result = await tool.execute({ action: 'enter' }, makeContext())

      assert.equal(result.success, true)
      assert.ok(result.output.includes('已在计划模式'))
    })
  })

  describe('exit action', () => {
    it('应退出计划模式', async () => {
      planMode = true
      const result = await tool.execute({ action: 'exit' }, makeContext())

      assert.equal(result.success, true)
      assert.equal(planMode, false)
      assert.ok(result.output.includes('退出计划模式'))
    })

    it('不在计划模式中应返回提示', async () => {
      const result = await tool.execute({ action: 'exit' }, makeContext())

      assert.equal(result.success, true)
      assert.ok(result.output.includes('不在计划模式'))
    })
  })

  describe('status action', () => {
    it('应返回正常模式状态', async () => {
      const result = await tool.execute({ action: 'status' }, makeContext())

      assert.equal(result.success, true)
      assert.ok(result.output.includes('正常模式'))
    })

    it('应返回计划模式状态', async () => {
      planMode = true
      const result = await tool.execute({ action: 'status' }, makeContext())

      assert.equal(result.success, true)
      assert.ok(result.output.includes('计划模式'))
    })
  })

  describe('参数验证', () => {
    it('缺少 action 应返回错误', async () => {
      const result = await tool.execute({}, makeContext())

      assert.equal(result.success, false)
      assert.equal(result.isError, true)
      assert.ok(result.output.includes('action'))
    })

    it('无效 action 应返回错误', async () => {
      const result = await tool.execute({ action: 'invalid' }, makeContext())

      assert.equal(result.success, false)
      assert.equal(result.isError, true)
      assert.ok(result.output.includes('action'))
    })
  })
})

// ─── HistoryQueryTool 测试 ─────────────────────────────────

describe('HistoryQueryTool — 历史查询工具', () => {
  let tempDir: string
  let tool: HistoryQueryTool

  beforeEach(() => {
    tempDir = createTempDir()
    tool = new HistoryQueryTool(tempDir)
  })

  afterEach(() => {
    removeDir(tempDir)
  })

  describe('基本属性', () => {
    it('name 应为 history_query', () => {
      assert.equal(tool.name, 'history_query')
    })

    it('concurrentSafe 应为 true', () => {
      assert.equal(tool.concurrentSafe, true)
    })

    it('inputSchema 应包含 action 字段', () => {
      const schema = tool.inputSchema
      assert.ok(schema.properties && 'action' in schema.properties)
    })
  })

  describe('目录不存在', () => {
    it('应返回提示信息', async () => {
      const nonExistentTool = new HistoryQueryTool(path.join(tempDir, 'nonexistent'))
      const result = await nonExistentTool.execute({ action: 'sessions' }, makeContext())

      assert.equal(result.success, true)
      assert.ok(result.output.includes('暂无历史记录'))
    })
  })

  describe('sessions 操作', () => {
    it('应列出历史会话', async () => {
      // 创建测试 JSONL 文件
      const events = [
        { timestamp: Date.now() - 1000, sessionId: 'session-1', eventType: 'tool_call', toolName: 'bash', content: 'echo hello' },
        { timestamp: Date.now(), sessionId: 'session-1', eventType: 'tool_call', toolName: 'read', content: 'read file' },
        { timestamp: Date.now() - 500, sessionId: 'session-2', eventType: 'tool_call', toolName: 'edit', content: 'edit file' },
      ]
      const jsonlContent = events.map(e => JSON.stringify(e)).join('\n')
      fs.writeFileSync(path.join(tempDir, 'test.jsonl'), jsonlContent)

      const result = await tool.execute({ action: 'sessions' }, makeContext())

      assert.equal(result.success, true)
      assert.ok(result.output.includes('session-1'))
      assert.ok(result.output.includes('session-2'))
      assert.ok(result.output.includes('2 个会话'))
    })

    it('空历史应返回提示', async () => {
      // 创建空的 JSONL 文件
      fs.writeFileSync(path.join(tempDir, 'empty.jsonl'), '')

      const result = await tool.execute({ action: 'sessions' }, makeContext())

      assert.equal(result.success, true)
      assert.ok(result.output.includes('暂无历史会话'))
    })
  })

  describe('search 操作', () => {
    it('应按关键词搜索历史', async () => {
      const events = [
        { timestamp: Date.now(), sessionId: 's1', eventType: 'tool_call', toolName: 'bash', content: 'npm install express' },
        { timestamp: Date.now(), sessionId: 's1', eventType: 'tool_call', toolName: 'edit', content: '修改配置文件' },
      ]
      fs.writeFileSync(path.join(tempDir, 'test.jsonl'), events.map(e => JSON.stringify(e)).join('\n'))

      const result = await tool.execute({ action: 'search', query: 'express' }, makeContext())

      assert.equal(result.success, true)
      assert.ok(result.output.includes('express'))
    })

    it('缺少 query 应返回错误', async () => {
      const result = await tool.execute({ action: 'search' }, makeContext())

      assert.equal(result.success, false)
      assert.ok(result.output.includes('query'))
    })

    it('未找到匹配应返回提示', async () => {
      const events = [
        { timestamp: Date.now(), sessionId: 's1', eventType: 'tool_call', toolName: 'bash', content: 'echo hello' },
      ]
      fs.writeFileSync(path.join(tempDir, 'test.jsonl'), events.map(e => JSON.stringify(e)).join('\n'))

      const result = await tool.execute({ action: 'search', query: 'nonexistent' }, makeContext())

      assert.equal(result.success, true)
      assert.ok(result.output.includes('未找到'))
    })

    it('应支持 tool_name 过滤', async () => {
      const events = [
        { timestamp: Date.now(), sessionId: 's1', eventType: 'tool_call', toolName: 'bash', content: 'echo hello' },
        { timestamp: Date.now(), sessionId: 's1', eventType: 'tool_call', toolName: 'edit', content: 'edit file' },
      ]
      fs.writeFileSync(path.join(tempDir, 'test.jsonl'), events.map(e => JSON.stringify(e)).join('\n'))

      const result = await tool.execute({ action: 'search', query: 'hello', tool_name: 'bash' }, makeContext())

      assert.equal(result.success, true)
      assert.ok(result.output.includes('hello'))
    })
  })

  describe('detail 操作', () => {
    it('应返回指定会话的详情', async () => {
      const events = [
        { timestamp: Date.now() - 1000, sessionId: 'session-1', eventType: 'tool_call', toolName: 'bash', content: 'echo hello' },
        { timestamp: Date.now(), sessionId: 'session-1', eventType: 'tool_call', toolName: 'edit', content: 'edit file' },
        { timestamp: Date.now(), sessionId: 'session-2', eventType: 'tool_call', toolName: 'read', content: 'read file' },
      ]
      fs.writeFileSync(path.join(tempDir, 'test.jsonl'), events.map(e => JSON.stringify(e)).join('\n'))

      const result = await tool.execute({ action: 'detail', session_id: 'session-1' }, makeContext())

      assert.equal(result.success, true)
      assert.ok(result.output.includes('session-1'))
      assert.ok(result.output.includes('2 个事件'))
    })

    it('缺少 session_id 应返回错误', async () => {
      const result = await tool.execute({ action: 'detail' }, makeContext())

      assert.equal(result.success, false)
      assert.ok(result.output.includes('session_id'))
    })

    it('不存在的会话应返回提示', async () => {
      const result = await tool.execute({ action: 'detail', session_id: 'nonexistent' }, makeContext())

      assert.equal(result.success, true)
      assert.ok(result.output.includes('不存在'))
    })
  })

  describe('参数验证', () => {
    it('缺少 action 应返回错误', async () => {
      const result = await tool.execute({}, makeContext())

      assert.equal(result.success, false)
      assert.equal(result.isError, true)
      assert.ok(result.output.includes('action'))
    })

    it('无效 action 应返回错误', async () => {
      const result = await tool.execute({ action: 'invalid' }, makeContext())

      assert.equal(result.success, false)
      assert.equal(result.isError, true)
      assert.ok(result.output.includes('action'))
    })
  })
})

// ─── EditTool 多编辑测试 ───────────────────────────────────

describe('EditTool — 多编辑操作', () => {
  const edit = new EditTool()
  let tempDir: string

  beforeEach(() => {
    tempDir = createTempDir()
  })

  afterEach(() => {
    removeDir(tempDir)
  })

  describe('edits 数组模式', () => {
    it('应执行多个编辑操作', async () => {
      const filePath = path.join(tempDir, 'multi.txt')
      fs.writeFileSync(filePath, 'Hello World\nFoo Bar\nTest Line')

      const result = await edit.execute({
        file_path: filePath,
        edits: [
          { old_string: 'Hello', new_string: 'Hi' },
          { old_string: 'Bar', new_string: 'Baz' },
          { old_string: 'Test', new_string: 'Check' },
        ],
      }, makeContext(tempDir))

      assert.equal(result.success, true)
      assert.equal(fs.readFileSync(filePath, 'utf-8'), 'Hi World\nFoo Baz\nCheck Line')
      assert.ok(result.output.includes('3 个编辑'))
      assert.ok(result.output.includes('成功 3'))
    })

    it('部分失败应继续执行', async () => {
      const filePath = path.join(tempDir, 'partial.txt')
      fs.writeFileSync(filePath, 'Hello World\nFoo Bar')

      const result = await edit.execute({
        file_path: filePath,
        edits: [
          { old_string: 'Hello', new_string: 'Hi' },
          { old_string: 'NotFound', new_string: 'Replacement' },
          { old_string: 'Bar', new_string: 'Baz' },
        ],
      }, makeContext(tempDir))

      // 部分成功
      assert.equal(result.success, true)
      assert.equal(fs.readFileSync(filePath, 'utf-8'), 'Hi World\nFoo Baz')
      assert.ok(result.output.includes('成功 2'))
      assert.ok(result.output.includes('失败 1'))
    })

    it('空 old_string 应记录错误并继续', async () => {
      const filePath = path.join(tempDir, 'empty.txt')
      fs.writeFileSync(filePath, 'Hello World')

      const result = await edit.execute({
        file_path: filePath,
        edits: [
          { old_string: '', new_string: 'Replacement' },
          { old_string: 'Hello', new_string: 'Hi' },
        ],
      }, makeContext(tempDir))

      assert.equal(result.success, true)
      assert.equal(fs.readFileSync(filePath, 'utf-8'), 'Hi World')
      assert.ok(result.output.includes('失败 1'))
    })

    it('所有编辑失败应返回错误', async () => {
      const filePath = path.join(tempDir, 'allfail.txt')
      fs.writeFileSync(filePath, 'Hello World')

      const result = await edit.execute({
        file_path: filePath,
        edits: [
          { old_string: 'NotFound1', new_string: 'Replacement1' },
          { old_string: 'NotFound2', new_string: 'Replacement2' },
        ],
      }, makeContext(tempDir))

      assert.equal(result.isError, true)
      assert.equal(fs.readFileSync(filePath, 'utf-8'), 'Hello World')
    })

    it('edits 优先于 old_string/new_string', async () => {
      const filePath = path.join(tempDir, 'priority.txt')
      fs.writeFileSync(filePath, 'Hello World\nFoo Bar')

      const result = await edit.execute({
        file_path: filePath,
        old_string: 'Hello',
        new_string: 'Ignored',
        edits: [
          { old_string: 'Hello', new_string: 'Hi' },
        ],
      }, makeContext(tempDir))

      assert.equal(result.success, true)
      // edits 优先，所以替换为 Hi 而不是 Ignored
      assert.equal(fs.readFileSync(filePath, 'utf-8'), 'Hi World\nFoo Bar')
    })

    it('空 edits 数组应回退到单次编辑模式', async () => {
      const filePath = path.join(tempDir, 'empty-edits.txt')
      fs.writeFileSync(filePath, 'Hello World')

      const result = await edit.execute({
        file_path: filePath,
        old_string: 'Hello',
        new_string: 'Hi',
        edits: [],
      }, makeContext(tempDir))

      assert.equal(result.success, true)
      assert.equal(fs.readFileSync(filePath, 'utf-8'), 'Hi World')
    })

    it('应支持 replace_all 在 edits 中', async () => {
      const filePath = path.join(tempDir, 'replaceall.txt')
      fs.writeFileSync(filePath, 'aaa bbb aaa ccc aaa')

      const result = await edit.execute({
        file_path: filePath,
        edits: [
          { old_string: 'aaa', new_string: 'xxx', replace_all: true },
        ],
      }, makeContext(tempDir))

      assert.equal(result.success, true)
      assert.equal(fs.readFileSync(filePath, 'utf-8'), 'xxx bbb xxx ccc xxx')
    })
  })

  describe('单次编辑兼容性', () => {
    it('原有单次编辑仍应正常工作', async () => {
      const filePath = path.join(tempDir, 'single.txt')
      fs.writeFileSync(filePath, 'Hello World')

      const result = await edit.execute({
        file_path: filePath,
        old_string: 'World',
        new_string: 'Skill Canvas',
      }, makeContext(tempDir))

      assert.equal(result.success, true)
      assert.equal(fs.readFileSync(filePath, 'utf-8'), 'Hello Skill Canvas')
    })
  })
})

// ─── ToolRegistry 集成测试 ─────────────────────────────────

describe('新工具 + ToolRegistry 集成', () => {
  it('registerDefaults 应包含 history_query 工具', () => {
    const registry = new ToolRegistry()
    registry.registerDefaults()

    const historyQuery = registry.get('history_query')
    assert.ok(historyQuery, 'history_query 工具应已注册')
    assert.equal(historyQuery!.name, 'history_query')
  })

  it('registerLspQueryTool 应注册 lsp_query 工具', () => {
    const registry = new ToolRegistry()
    registry.registerDefaults()
    registry.registerLspQueryTool(null)

    const lspQuery = registry.get('lsp_query')
    assert.ok(lspQuery, 'lsp_query 工具应已注册')
    assert.equal(lspQuery!.name, 'lsp_query')
  })

  it('lsp_query 应为并发安全', () => {
    const registry = new ToolRegistry()
    registry.registerLspQueryTool(null)

    assert.equal(registry.isConcurrentSafe('lsp_query'), true)
  })

  it('history_query 应为并发安全', () => {
    const registry = new ToolRegistry()
    registry.registerDefaults()

    assert.equal(registry.isConcurrentSafe('history_query'), true)
  })

  it('plan_mode 不应在 registerDefaults 中注册', () => {
    const registry = new ToolRegistry()
    registry.registerDefaults()

    const planMode = registry.get('plan_mode')
    assert.equal(planMode, undefined, 'plan_mode 不应在 registerDefaults 中注册')
  })

  it('plan_mode 应由 AgentLoop 动态注册', () => {
    const registry = new ToolRegistry()
    registry.registerDefaults()

    let planMode = false
    const planModeTool = new PlanModeTool(
      (mode: boolean) => { planMode = mode },
      () => planMode,
    )
    registry.register(planModeTool)

    const found = registry.get('plan_mode')
    assert.ok(found, 'plan_mode 工具应已注册')
    assert.equal(found!.name, 'plan_mode')
  })

  it('registerDefaults 应注册 10 个核心工具', () => {
    const registry = new ToolRegistry()
    registry.registerDefaults()

    const all = registry.getAll()
    assert.equal(all.length, 10)
  })
})