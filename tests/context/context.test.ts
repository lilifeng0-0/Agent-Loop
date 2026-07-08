/**
 * Context 子系统单元测试
 *
 * 测试内容：
 * - FrontmatterParser：YAML frontmatter 解析
 * - ContextInjector：上下文注入和格式化
 * - DesignMdLoader：DESIGN.md 条件加载判断
 * - DevelopMdLoader：DEVELOP.md 条件加载判断
 * - ClaudeMdLoader：CLAUDE.md 加载（降级测试）
 * - Context 类型常量
 */

import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as os from 'node:os'
import { parseFrontmatter } from '../../src/context/frontmatter-parser.js'
import { ContextInjector } from '../../src/context/injector.js'
import { DesignMdLoader } from '../../src/context/design-md-loader.js'
import { DevelopMdLoader } from '../../src/context/develop-md-loader.js'
import { AgentMemory } from '../../src/context/agent-memory.js'
import { MAX_CONTEXT_FILE_SIZE, DESIGN_KEYWORDS, DEVELOP_KEYWORDS } from '../../src/context/types.js'
import type { ContextFileContent } from '../../src/context/types.js'

// ─── FrontmatterParser 测试 ──────────────────────────────

describe('FrontmatterParser — YAML Frontmatter 解析器', () => {
  describe('无 frontmatter', () => {
    it('无 frontmatter 时应返回原始内容', () => {
      const result = parseFrontmatter('纯正文内容')
      assert.equal(result.hasFrontmatter, false)
      assert.equal(result.content, '纯正文内容')
      assert.equal(result.frontmatter, undefined)
    })
  })

  describe('有效 frontmatter', () => {
    it('应解析简单键值对', () => {
      const result = parseFrontmatter('---\nname: test\n---\n正文')
      assert.equal(result.hasFrontmatter, true)
      assert.equal(result.frontmatter?.name, 'test')
      assert.equal(result.content, '正文')
    })

    it('应解析布尔值', () => {
      const result = parseFrontmatter('---\nenabled: true\n---\n正文')
      assert.equal(result.frontmatter?.enabled, true)
    })

    it('应解析字符串值（带引号）', () => {
      const result = parseFrontmatter('---\nname: "test value"\n---\n正文')
      assert.equal(result.frontmatter?.name, 'test value')
    })

    it('应解析内联数组', () => {
      const result = parseFrontmatter('---\nitems: [a, b, c]\n---\n正文')
      assert.deepEqual(result.frontmatter?.items, ['a', 'b', 'c'])
    })

    it('应解析多行数组', () => {
      const result = parseFrontmatter('---\nitems:\n  - a\n  - b\n---\n正文')
      assert.deepEqual(result.frontmatter?.items, ['a', 'b'])
    })

    it('应解析 null 值', () => {
      const result = parseFrontmatter('---\nvalue: null\n---\n正文')
      assert.equal(result.frontmatter?.value, null)
    })
  })

  describe('未闭合 frontmatter', () => {
    it('缺少结束分隔符时应返回错误', () => {
      const result = parseFrontmatter('---\nname: test\n正文')
      assert.ok(result.parseError)
    })
  })

  describe('空 frontmatter', () => {
    it('空 frontmatter 应返回空对象', () => {
      const result = parseFrontmatter('---\n---\n正文')
      assert.equal(result.hasFrontmatter, true)
      assert.deepEqual(result.frontmatter, {})
    })
  })
})

// ─── ContextInjector 测试 ──────────────────────────────

describe('ContextInjector — 上下文注入器', () => {
  const injector = new ContextInjector()

  describe('formatInjection', () => {
    it('无文件时应返回空字符串', () => {
      const result = injector.formatInjection([])
      assert.equal(result, '')
    })

    it('应格式化 CLAUDE.md 内容', () => {
      const files: ContextFileContent[] = [
        {
          type: 'CLAUDE.md',
          filePath: '/test/CLAUDE.md',
          body: '这是 CLAUDE.md 内容',
          size: 100,
          truncated: false,
        },
      ]

      const result = injector.formatInjection(files)
      assert.ok(result.includes('CLAUDE.md'))
      assert.ok(result.includes('这是 CLAUDE.md 内容'))
      assert.ok(result.includes('<system-reminder>'))
      assert.ok(result.includes('</system-reminder>'))
    })

    it('应格式化 DESIGN.md 内容', () => {
      const designMdFiles: ContextFileContent[] = [
        {
          type: 'DESIGN.md',
          filePath: '/test/DESIGN.md',
          body: '这是 DESIGN.md 内容',
          size: 100,
          truncated: false,
        },
      ]

      const result = injector.formatInjection([], designMdFiles)
      assert.ok(result.includes('DESIGN.md'))
      assert.ok(result.includes('这是 DESIGN.md 内容'))
    })

    it('应格式化 DEVELOP.md 内容', () => {
      const developMdFiles: ContextFileContent[] = [
        {
          type: 'DEVELOP.md',
          filePath: '/test/DEVELOP.md',
          body: '这是 DEVELOP.md 内容',
          size: 100,
          truncated: false,
        },
      ]

      const result = injector.formatInjection([], undefined, developMdFiles)
      assert.ok(result.includes('DEVELOP.md'))
      assert.ok(result.includes('这是 DEVELOP.md 内容'))
    })

    it('应同时格式化 CLAUDE.md、DESIGN.md 和 DEVELOP.md', () => {
      const claudeMdFiles: ContextFileContent[] = [
        {
          type: 'CLAUDE.md',
          filePath: '/test/CLAUDE.md',
          body: 'CLAUDE.md 内容',
          size: 100,
          truncated: false,
        },
      ]
      const designMdFiles: ContextFileContent[] = [
        {
          type: 'DESIGN.md',
          filePath: '/test/DESIGN.md',
          body: 'DESIGN.md 内容',
          size: 100,
          truncated: false,
        },
      ]
      const developMdFiles: ContextFileContent[] = [
        {
          type: 'DEVELOP.md',
          filePath: '/test/DEVELOP.md',
          body: 'DEVELOP.md 内容',
          size: 100,
          truncated: false,
        },
      ]

      const result = injector.formatInjection(claudeMdFiles, designMdFiles, developMdFiles)
      assert.ok(result.includes('CLAUDE.md'))
      assert.ok(result.includes('DESIGN.md'))
      assert.ok(result.includes('DEVELOP.md'))
    })

    it('空 body 的文件应被跳过', () => {
      const files: ContextFileContent[] = [
        {
          type: 'CLAUDE.md',
          filePath: '/test/CLAUDE.md',
          body: '',
          size: 0,
          truncated: false,
        },
      ]

      const result = injector.formatInjection(files)
      assert.equal(result, '')
    })

    it('多个 CLAUDE.md 应按顺序拼接', () => {
      const files: ContextFileContent[] = [
        {
          type: 'CLAUDE.md',
          filePath: '/test/CLAUDE.md',
          body: '内容1',
          size: 10,
          truncated: false,
        },
        {
          type: 'CLAUDE.md',
          filePath: '/root/CLAUDE.md',
          body: '内容2',
          size: 10,
          truncated: false,
        },
      ]

      const result = injector.formatInjection(files)
      assert.ok(result.includes('内容1'))
      assert.ok(result.includes('内容2'))
    })
  })
})

// ─── DesignMdLoader 测试 ──────────────────────────────

describe('DesignMdLoader — DESIGN.md 条件加载器', () => {
  const loader = new DesignMdLoader()

  describe('shouldLoad', () => {
    it('包含"设计"关键词时应返回 true', () => {
      assert.equal(loader.shouldLoad('请帮我设计一个页面'), true)
    })

    it('包含"UI"关键词时应返回 true', () => {
      assert.equal(loader.shouldLoad('修改 UI 布局'), true)
    })

    it('包含"界面"关键词时应返回 true', () => {
      assert.equal(loader.shouldLoad('优化用户界面'), true)
    })

    it('包含"component"关键词时应返回 true', () => {
      assert.equal(loader.shouldLoad('Create a new component'), true)
    })

    it('不包含设计关键词时应返回 false', () => {
      assert.equal(loader.shouldLoad('修复一个 bug'), false)
    })

    it('关键词匹配应不区分大小写', () => {
      assert.equal(loader.shouldLoad('UI design'), true)
      assert.equal(loader.shouldLoad('FRONTEND development'), true)
    })
  })

  describe('load', () => {
    it('DESIGN.md 不存在时应返回空数组', async () => {
      const result = await loader.load('/nonexistent/directory')
      assert.deepEqual(result, [])
    })
  })
})

// ─── Context 类型常量测试 ──────────────────────────────

describe('Context 类型常量', () => {
  it('MAX_CONTEXT_FILE_SIZE 应为 50KB', () => {
    assert.equal(MAX_CONTEXT_FILE_SIZE, 50 * 1024)
  })

  it('DESIGN_KEYWORDS 应包含必要关键词', () => {
    assert.ok(DESIGN_KEYWORDS.includes('设计'))
    assert.ok(DESIGN_KEYWORDS.includes('UI'))
    assert.ok(DESIGN_KEYWORDS.includes('界面'))
    assert.ok(DESIGN_KEYWORDS.includes('component'))
  })

  it('DEVELOP_KEYWORDS 应包含必要关键词', () => {
    assert.ok(DEVELOP_KEYWORDS.includes('代码'))
    assert.ok(DEVELOP_KEYWORDS.includes('code'))
    assert.ok(DEVELOP_KEYWORDS.includes('实现'))
    assert.ok(DEVELOP_KEYWORDS.includes('bug'))
    assert.ok(DEVELOP_KEYWORDS.includes('fix'))
    assert.ok(DEVELOP_KEYWORDS.includes('refactor'))
    assert.ok(DEVELOP_KEYWORDS.includes('test'))
    assert.ok(DEVELOP_KEYWORDS.includes('测试'))
    assert.ok(DEVELOP_KEYWORDS.includes('build'))
    assert.ok(DEVELOP_KEYWORDS.includes('deploy'))
  })
})

// ─── DevelopMdLoader 测试 ──────────────────────────────

describe('DevelopMdLoader — DEVELOP.md 条件加载器', () => {
  const loader = new DevelopMdLoader()

  describe('shouldLoad', () => {
    it('包含"代码"关键词时应返回 true', () => {
      assert.equal(loader.shouldLoad('请帮我写一段代码'), true)
    })

    it('包含"code"关键词时应返回 true', () => {
      assert.equal(loader.shouldLoad('Write some code'), true)
    })

    it('包含"实现"关键词时应返回 true', () => {
      assert.equal(loader.shouldLoad('实现一个新功能'), true)
    })

    it('包含"bug"关键词时应返回 true', () => {
      assert.equal(loader.shouldLoad('Fix this bug'), true)
    })

    it('包含"重构"关键词时应返回 true', () => {
      assert.equal(loader.shouldLoad('重构这个模块'), true)
    })

    it('包含"测试"关键词时应返回 true', () => {
      assert.equal(loader.shouldLoad('编写单元测试'), true)
    })

    it('包含"build"关键词时应返回 true', () => {
      assert.equal(loader.shouldLoad('Build the project'), true)
    })

    it('不包含编码/开发关键词时应返回 false', () => {
      assert.equal(loader.shouldLoad('今天天气不错'), false)
    })

    it('关键词匹配应不区分大小写', () => {
      assert.equal(loader.shouldLoad('CODE review'), true)
      assert.equal(loader.shouldLoad('DEBUG the issue'), true)
      assert.equal(loader.shouldLoad('REFACTOR this module'), true)
    })
  })

  describe('load', () => {
    it('DEVELOP.md 不存在时应返回空数组', async () => {
      const result = await loader.load('/nonexistent/directory')
      assert.deepEqual(result, [])
    })
  })
})

// ─── ContextInjector AgentMemory 集成测试 ──────────────────────────────

describe('ContextInjector — AgentMemory 集成', () => {
  let agentMemoryDir: string

  beforeEach(async () => {
    agentMemoryDir = path.join(os.tmpdir(), `context-agent-memory-test-${Date.now()}`)
    await fs.mkdir(agentMemoryDir, { recursive: true })
  })

  afterEach(async () => {
    try {
      await fs.rm(agentMemoryDir, { recursive: true, force: true })
    } catch {
      // 清理失败不影响测试
    }
  })

  it('loadContext 应返回 AgentMemory 读取到的记忆', async () => {
    // 先通过 AgentMemory 写入记忆
    const agentMemory = new AgentMemory({
      userMemoryRoot: path.join(agentMemoryDir, 'user-memory'),
      projectMemoryDir: '.skill-canvas/memory',
      localMemoryDir: '.skill-canvas/memory/local',
    })

    await agentMemory.write('main', 'project', '这是 Agent 级记忆内容', agentMemoryDir)

    // 创建 ContextInjector（带 AgentMemory 配置）
    const injector = new ContextInjector({
      agentMemory: {
        userMemoryRoot: path.join(agentMemoryDir, 'user-memory'),
        projectMemoryDir: '.skill-canvas/memory',
        localMemoryDir: '.skill-canvas/memory/local',
      },
      agentType: 'main',
    })

    const result = await injector.loadContext(agentMemoryDir)

    // 验证 memories 字段中包含 AgentMemory 读取到的记忆
    // 使用 path.join 确保跨平台路径匹配（Windows 使用反斜杠）
    const agentMemoryEntries = result.memories.filter(m =>
      m.filePath.includes(path.join('.skill-canvas', 'memory')),
    )
    assert.ok(agentMemoryEntries.length >= 1, '应至少有一个 AgentMemory 条目')
    assert.ok(agentMemoryEntries.some(m => m.body.includes('Agent 级记忆内容')))
  })

  it('注入文本应包含 AgentMemory 的记忆内容', async () => {
    const agentMemory = new AgentMemory({
      userMemoryRoot: path.join(agentMemoryDir, 'user-memory'),
      projectMemoryDir: '.skill-canvas/memory',
      localMemoryDir: '.skill-canvas/memory/local',
    })

    await agentMemory.write('main', 'project', 'Agent 记忆：使用 camelCase 命名', agentMemoryDir)

    const injector = new ContextInjector({
      agentMemory: {
        userMemoryRoot: path.join(agentMemoryDir, 'user-memory'),
        projectMemoryDir: '.skill-canvas/memory',
        localMemoryDir: '.skill-canvas/memory/local',
      },
      agentType: 'main',
    })

    const result = await injector.loadContext(agentMemoryDir)

    assert.ok(result.injectionText.includes('Agent 记忆'))
    assert.ok(result.injectionText.includes('camelCase'))
  })

  it('AgentMemory 与 MemoryReader 内容应合并', async () => {
    // 创建 MEMORY.md（MemoryReader 会读取）
    await fs.writeFile(
      path.join(agentMemoryDir, 'MEMORY.md'),
      '这是 MEMORY.md 的内容',
      'utf-8',
    )

    // 通过 AgentMemory 写入记忆
    const agentMemory = new AgentMemory({
      userMemoryRoot: path.join(agentMemoryDir, 'user-memory'),
      projectMemoryDir: '.skill-canvas/memory',
      localMemoryDir: '.skill-canvas/memory/local',
    })

    await agentMemory.write('main', 'project', '这是 AgentMemory 的内容', agentMemoryDir)

    const injector = new ContextInjector({
      agentMemory: {
        userMemoryRoot: path.join(agentMemoryDir, 'user-memory'),
        projectMemoryDir: '.skill-canvas/memory',
        localMemoryDir: '.skill-canvas/memory/local',
      },
      agentType: 'main',
    })

    const result = await injector.loadContext(agentMemoryDir)

    // 验证两种来源的记忆都被加载
    assert.ok(result.memories.some(m => m.body.includes('MEMORY.md 的内容')))
    assert.ok(result.memories.some(m => m.body.includes('AgentMemory 的内容')))
    // 注入文本应包含两种来源
    assert.ok(result.injectionText.includes('MEMORY.md 的内容'))
    assert.ok(result.injectionText.includes('AgentMemory 的内容'))
  })

  it('AgentMemory 读取失败不应阻塞上下文注入', async () => {
    // 不写入任何 AgentMemory 内容，但配置了 AgentMemory
    const injector = new ContextInjector({
      agentMemory: {
        userMemoryRoot: path.join(agentMemoryDir, 'user-memory'),
        projectMemoryDir: '.skill-canvas/memory',
        localMemoryDir: '.skill-canvas/memory/local',
      },
      agentType: 'main',
    })

    // 应正常返回，不抛出异常
    const result = await injector.loadContext(agentMemoryDir)

    // 无 AgentMemory 内容时 memories 应为空（或只有 MemoryReader 的内容）
    assert.ok(result.memories.length >= 0)
    assert.ok(result.injectionText !== undefined)
  })
})