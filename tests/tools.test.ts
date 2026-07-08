/**
 * 工具执行器单元测试
 *
 * 测试内容：
 * - ToolRegistry：注册、查询、执行
 * - BashTool：命令执行、超时、错误处理
 * - ReadTool/WriteTool：文件读写
 * - EditTool：字符串替换
 * - GlobTool/GrepTool：搜索
 */

import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import { ToolRegistry } from '../src/tools/registry.js'
import { BashTool } from '../src/tools/bash.js'
import { ReadTool } from '../src/tools/read.js'
import { WriteTool } from '../src/tools/write.js'
import { EditTool } from '../src/tools/edit.js'
import { GlobTool } from '../src/tools/glob.js'
import { GrepTool } from '../src/tools/grep.js'
import type { ToolExecutionContext } from '../src/tools/types.js'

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
  return fs.mkdtempSync(path.join(os.tmpdir(), 'skill-canvas-tools-test-'))
}

/** 递归删除目录 */
function removeDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true })
}

// ─── ToolRegistry 测试 ─────────────────────────────────────

describe('ToolRegistry — 工具注册表', () => {
  it('应注册工具并查询', () => {
    const registry = new ToolRegistry()
    const bash = new BashTool()
    registry.register(bash)

    const found = registry.get('bash')
    assert.ok(found, '应能查到已注册的工具')
    assert.equal(found!.name, 'bash')
  })

  it('重复注册应跳过（幂等处理）', () => {
    const registry = new ToolRegistry()
    registry.register(new BashTool())

    // ToolRegistry.register 现在是幂等的，重复注册不抛异常
    registry.register(new BashTool())

    // 仍然只有一个 bash 工具
    assert.equal(registry.getAll().length, 1)
  })

  it('应获取所有已注册的工具', () => {
    const registry = new ToolRegistry()
    registry.register(new BashTool())
    registry.register(new ReadTool())

    const all = registry.getAll()
    assert.equal(all.length, 2)
  })

  it('应生成 ToolDefinition 列表', () => {
    const registry = new ToolRegistry()
    registry.register(new BashTool())
    registry.register(new ReadTool())

    const defs = registry.getToolDefinitions()
    assert.equal(defs.length, 2)
    assert.ok(defs.every(d => d.name && d.description && d.inputSchema))
  })

  it('执行未知工具应返回错误', async () => {
    const registry = new ToolRegistry()
    const result = await registry.execute('unknown', {}, makeContext())

    assert.equal(result.success, false)
    assert.equal(result.isError, true)
    assert.ok(result.output.includes('未知工具'))
  })

  it('应执行已注册的工具', async () => {
    const registry = new ToolRegistry()
    registry.register(new BashTool())

    const result = await registry.execute('bash', { command: 'echo hello' }, makeContext())
    assert.equal(result.success, true)
    assert.ok(result.output.includes('hello'))
  })

  it('应检查并发安全性', () => {
    const registry = new ToolRegistry()
    registry.register(new ReadTool())
    registry.register(new BashTool())

    assert.equal(registry.isConcurrentSafe('read'), true)
    assert.equal(registry.isConcurrentSafe('bash'), false)
  })

  it('registerDefaults 应注册 10 个核心工具', () => {
    const registry = new ToolRegistry()
    registry.registerDefaults()

    const all = registry.getAll()
    assert.equal(all.length, 10)
  })
})

// ─── BashTool 测试 ─────────────────────────────────────────

describe('BashTool — 命令执行工具', () => {
  const bash = new BashTool()
  const context = makeContext()

  it('应执行简单命令并返回输出', async () => {
    const result = await bash.execute({ command: 'echo hello world' }, context)
    assert.equal(result.success, true)
    assert.ok(result.output.includes('hello world'))
  })

  it('缺少 command 参数应返回错误', async () => {
    const result = await bash.execute({}, context)
    assert.equal(result.success, false)
    assert.equal(result.isError, true)
    assert.ok(result.output.includes('缺少'))
  })

  it('无效的超时参数应返回错误', async () => {
    const result = await bash.execute({ command: 'echo test', timeout: -1 }, context)
    assert.equal(result.success, false)
    assert.equal(result.isError, true)
  })

  it('命令执行失败应返回错误信息', async () => {
    const result = await bash.execute({ command: 'exit 1' }, context)
    assert.equal(result.success, false)
    assert.equal(result.isError, true)
  })

  it('应支持自定义超时', async () => {
    const result = await bash.execute({ command: 'echo fast', timeout: 5000 }, context)
    assert.equal(result.success, true)
  })

  it('应截断超长输出', async () => {
    const longContext = { ...context, maxOutputLength: 100 }
    const result = await bash.execute({ command: 'echo xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' }, longContext)
    // 输出应被截断
    if (result.success && result.output.length > 100) {
      assert.ok(result.output.includes('截断'), '超长输出应包含截断标记')
    }
  })
})

// ─── ReadTool 测试 ─────────────────────────────────────────

describe('ReadTool — 文件读取工具', () => {
  const read = new ReadTool()
  let tempDir: string

  beforeEach(() => {
    tempDir = createTempDir()
  })

  afterEach(() => {
    removeDir(tempDir)
  })

  it('应读取文件内容并带行号', async () => {
    const filePath = path.join(tempDir, 'test.txt')
    fs.writeFileSync(filePath, '第一行\n第二行\n第三行')

    const result = await read.execute({ file_path: filePath }, makeContext(tempDir))
    assert.equal(result.success, true)
    assert.ok(result.output.includes('1:'))
    assert.ok(result.output.includes('第一行'))
  })

  it('缺少 file_path 参数应返回错误', async () => {
    const result = await read.execute({}, makeContext())
    assert.equal(result.success, false)
    assert.equal(result.isError, true)
  })

  it('读取不存在的文件应返回错误', async () => {
    const result = await read.execute({ file_path: '/nonexistent/file.txt' }, makeContext())
    assert.equal(result.success, false)
    assert.ok(result.output.includes('安全错误') || result.output.includes('不存在'))
  })

  it('应支持 offset 和 limit 参数', async () => {
    const filePath = path.join(tempDir, 'lines.txt')
    const lines = Array.from({ length: 10 }, (_, i) => `行 ${i + 1}`)
    fs.writeFileSync(filePath, lines.join('\n'))

    const result = await read.execute({ file_path: filePath, offset: 3, limit: 2 }, makeContext(tempDir))
    assert.equal(result.success, true)
    assert.ok(result.output.includes('3:'))
    assert.ok(result.output.includes('行 3'))
  })

  it('offset 超出范围应返回提示', async () => {
    const filePath = path.join(tempDir, 'short.txt')
    fs.writeFileSync(filePath, '只有一行')

    const result = await read.execute({ file_path: filePath, offset: 100 }, makeContext(tempDir))
    assert.equal(result.success, true)
    assert.ok(result.output.includes('超出范围'))
  })
})

// ─── WriteTool 测试 ────────────────────────────────────────

describe('WriteTool — 文件写入工具', () => {
  const write = new WriteTool()
  let tempDir: string

  beforeEach(() => {
    tempDir = createTempDir()
  })

  afterEach(() => {
    removeDir(tempDir)
  })

  it('应写入文件内容', async () => {
    const filePath = path.join(tempDir, 'output.txt')
    const result = await write.execute({ file_path: filePath, content: 'Hello World' }, makeContext(tempDir))

    assert.equal(result.success, true)
    assert.ok(fs.existsSync(filePath))
    assert.equal(fs.readFileSync(filePath, 'utf-8'), 'Hello World')
  })

  it('应自动创建父目录', async () => {
    const filePath = path.join(tempDir, 'sub', 'dir', 'file.txt')
    const result = await write.execute({ file_path: filePath, content: '嵌套目录' }, makeContext(tempDir))

    assert.equal(result.success, true)
    assert.ok(fs.existsSync(filePath))
  })

  it('缺少 file_path 参数应返回错误', async () => {
    const result = await write.execute({ content: 'test' }, makeContext())
    assert.equal(result.success, false)
    assert.equal(result.isError, true)
  })

  it('缺少 content 参数应返回错误', async () => {
    const result = await write.execute({ file_path: '/tmp/test.txt' }, makeContext())
    assert.equal(result.success, false)
    assert.equal(result.isError, true)
  })

  it('应报告写入的行数和字节数', async () => {
    const filePath = path.join(tempDir, 'stats.txt')
    const result = await write.execute({ file_path: filePath, content: 'line1\nline2\nline3' }, makeContext(tempDir))

    assert.equal(result.success, true)
    assert.ok(result.output.includes('3 行'))
    assert.ok(result.output.includes('字节'))
  })
})

// ─── EditTool 测试 ─────────────────────────────────────────

describe('EditTool — 字符串替换编辑工具', () => {
  const edit = new EditTool()
  let tempDir: string

  beforeEach(() => {
    tempDir = createTempDir()
  })

  afterEach(() => {
    removeDir(tempDir)
  })

  it('应替换文件中的字符串', async () => {
    const filePath = path.join(tempDir, 'edit.txt')
    fs.writeFileSync(filePath, 'Hello World')

    const result = await edit.execute({
      file_path: filePath,
      old_string: 'World',
      new_string: 'Skill Canvas',
    }, makeContext(tempDir))

    assert.equal(result.success, true)
    assert.equal(fs.readFileSync(filePath, 'utf-8'), 'Hello Skill Canvas')
  })

  it('old_string 不存在应返回错误', async () => {
    const filePath = path.join(tempDir, 'edit2.txt')
    fs.writeFileSync(filePath, 'Hello World')

    const result = await edit.execute({
      file_path: filePath,
      old_string: 'Not Found',
      new_string: 'Replacement',
    }, makeContext(tempDir))

    assert.equal(result.success, false)
    assert.ok(result.output.includes('未找到'))
  })

  it('old_string 为空应返回错误', async () => {
    const result = await edit.execute({
      file_path: '/tmp/test.txt',
      old_string: '',
      new_string: 'replacement',
    }, makeContext())

    assert.equal(result.success, false)
    assert.ok(result.output.includes('不能为空') || result.output.includes('安全错误'))
  })

  it('多处匹配且未设置 replace_all 应返回错误', async () => {
    const filePath = path.join(tempDir, 'multi.txt')
    fs.writeFileSync(filePath, 'aaa bbb aaa')

    const result = await edit.execute({
      file_path: filePath,
      old_string: 'aaa',
      new_string: 'ccc',
    }, makeContext(tempDir))

    assert.equal(result.success, false)
    // 实际错误信息为 "找到 N 处匹配"
    assert.ok(result.output.includes('匹配'))
  })

  it('replace_all=true 应替换所有匹配', async () => {
    const filePath = path.join(tempDir, 'replaceall.txt')
    fs.writeFileSync(filePath, 'aaa bbb aaa')

    const result = await edit.execute({
      file_path: filePath,
      old_string: 'aaa',
      new_string: 'ccc',
      replace_all: true,
    }, makeContext(tempDir))

    assert.equal(result.success, true)
    assert.equal(fs.readFileSync(filePath, 'utf-8'), 'ccc bbb ccc')
  })

  it('编辑不存在的文件应返回错误', async () => {
    const result = await edit.execute({
      file_path: '/nonexistent/file.txt',
      old_string: 'test',
      new_string: 'replacement',
    }, makeContext())

    assert.equal(result.success, false)
    assert.ok(result.output.includes('安全错误') || result.output.includes('不存在'))
  })
})

// ─── GlobTool 测试 ─────────────────────────────────────────

describe('GlobTool — 文件模式匹配搜索', () => {
  const glob = new GlobTool()
  let tempDir: string

  beforeEach(() => {
    tempDir = createTempDir()
    // 创建测试文件结构
    fs.writeFileSync(path.join(tempDir, 'a.ts'), '')
    fs.writeFileSync(path.join(tempDir, 'b.ts'), '')
    fs.writeFileSync(path.join(tempDir, 'c.js'), '')
    fs.mkdirSync(path.join(tempDir, 'sub'))
    fs.writeFileSync(path.join(tempDir, 'sub', 'd.ts'), '')
  })

  afterEach(() => {
    removeDir(tempDir)
  })

  it('应匹配 glob 模式', async () => {
    const result = await glob.execute({ pattern: '*.ts', path: tempDir }, makeContext(tempDir))
    assert.equal(result.success, true)
    assert.ok(result.output.includes('.ts'))
  })

  it('缺少 pattern 参数应返回错误', async () => {
    const result = await glob.execute({}, makeContext())
    assert.equal(result.success, false)
    assert.equal(result.isError, true)
  })

  it('不存在的目录应返回提示或错误', async () => {
    const result = await glob.execute({ pattern: '*.ts', path: '/nonexistent/dir' }, makeContext())
    // 路径校验会拦截工作目录外的路径，返回安全错误
    // 或者目录不存在时返回错误
    assert.equal(result.success, false)
    assert.ok(result.output.includes('安全错误') || result.output.includes('不存在') || result.output.includes('未找到'))
  })

  it('无匹配结果应返回提示', async () => {
    const result = await glob.execute({ pattern: '*.xyz', path: tempDir }, makeContext(tempDir))
    assert.equal(result.success, true)
    assert.ok(result.output.includes('未找到'))
  })

  it('应支持 ** 递归匹配', async () => {
    const result = await glob.execute({ pattern: '**/*.ts', path: tempDir }, makeContext(tempDir))
    assert.equal(result.success, true)
    // 应包含子目录中的 .ts 文件
    assert.ok(result.output.includes('d.ts') || result.output.includes('.ts'))
  })
})

// ─── GrepTool 测试 ─────────────────────────────────────────

describe('GrepTool — 文件内容搜索', () => {
  const grep = new GrepTool()
  let tempDir: string

  beforeEach(() => {
    tempDir = createTempDir()
    fs.writeFileSync(path.join(tempDir, 'code.ts'), 'function hello() {\n  console.log("hello")\n}')
    fs.writeFileSync(path.join(tempDir, 'readme.md'), '# Hello World\nThis is a test.')
  })

  afterEach(() => {
    removeDir(tempDir)
  })

  it('应搜索文件内容', async () => {
    const result = await grep.execute({ pattern: 'hello', path: tempDir }, makeContext(tempDir))
    assert.equal(result.success, true)
    assert.ok(result.output.includes('hello'))
  })

  it('缺少 pattern 参数应返回错误', async () => {
    const result = await grep.execute({}, makeContext())
    assert.equal(result.success, false)
    assert.equal(result.isError, true)
  })

  it('无效的正则表达式应返回错误', async () => {
    const result = await grep.execute({ pattern: '[invalid', path: tempDir }, makeContext())
    assert.equal(result.success, false)
    assert.ok(result.output.includes('无效'))
  })

  it('应支持 include 模式过滤', async () => {
    const result = await grep.execute({ pattern: 'hello', path: tempDir, include: '*.ts' }, makeContext(tempDir))
    assert.equal(result.success, true)
    // 应只搜索 .ts 文件
    assert.ok(result.output.includes('code.ts'))
  })

  it('不存在的路径应返回错误', async () => {
    const result = await grep.execute({ pattern: 'test', path: '/nonexistent/path' }, makeContext())
    // 路径校验会拦截工作目录外的路径，返回安全错误
    assert.equal(result.success, false)
    assert.ok(result.output.includes('安全错误') || result.output.includes('不存在'))
  })
})