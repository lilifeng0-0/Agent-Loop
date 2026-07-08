/**
 * MemoryReader + ContextInjector Memory 集成 + Plan Mode 单元测试
 *
 * 测试内容：
 * - MemoryReader：MEMORY.md 读取和层级标记
 * - ContextInjector：MEMORY.md 集成到注入文本
 * - MemoryFile 类型验证
 * - Plan Mode 相关逻辑
 */

import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as os from 'node:os'
import { MemoryReader } from '../../src/context/memory-reader.js'
import { ContextInjector } from '../../src/context/injector.js'
import { MemoryExtractor } from '../../src/context/extract-memories.js'
import { AgentMemory } from '../../src/context/agent-memory.js'
import type { MemoryFile } from '../../src/context/types.js'
import type { Message } from '../../src/types/message.js'

// ─── 测试临时目录管理 ──────────────────────────────

/** 测试临时目录路径 */
let testDir: string
/** 子目录路径（模拟 CWD） */
let subDir: string

/**
 * 创建测试临时目录结构
 *
 * 结构：
 * testDir/
 *   MEMORY.md          — project scope
 *   subDir/
 *     MEMORY.md        — session scope
 */
async function createTestDirs(): Promise<void> {
  testDir = path.join(os.tmpdir(), `memory-reader-test-${Date.now()}`)
  subDir = path.join(testDir, 'subDir')

  await fs.mkdir(subDir, { recursive: true })

  // project scope 的 MEMORY.md
  await fs.writeFile(
    path.join(testDir, 'MEMORY.md'),
    '# Project Memory\n\n项目级别的记忆内容',
    'utf-8',
  )

  // session scope 的 MEMORY.md
  await fs.writeFile(
    path.join(subDir, 'MEMORY.md'),
    '# Session Memory\n\n会话级别的记忆内容',
    'utf-8',
  )
}

/**
 * 清理测试临时目录
 */
async function cleanupTestDirs(): Promise<void> {
  try {
    await fs.rm(testDir, { recursive: true, force: true })
  } catch {
    // 清理失败不影响测试
  }
}

// ─── MemoryReader 测试 ──────────────────────────────

describe('MemoryReader — MEMORY.md 记忆读取器', () => {
  beforeEach(async () => {
    await createTestDirs()
  })

  afterEach(async () => {
    await cleanupTestDirs()
  })

  describe('read', () => {
    it('应从 CWD 向上查找 MEMORY.md 并标记 scope', async () => {
      const reader = new MemoryReader()
      const result = await reader.read(subDir)

      assert.equal(result.memories.length, 2)
      // session scope（CWD 下的）
      assert.equal(result.memories[0]!.scope, 'session')
      assert.ok(result.memories[0]!.body.includes('会话级别的记忆内容'))
      // project scope（父目录的）
      assert.equal(result.memories[1]!.scope, 'project')
      assert.ok(result.memories[1]!.body.includes('项目级别的记忆内容'))
    })

    it('CWD 下无 MEMORY.md 时应只返回父目录的', async () => {
      const reader = new MemoryReader()
      const result = await reader.read(testDir)

      assert.equal(result.memories.length, 1)
      assert.equal(result.memories[0]!.scope, 'session')
      assert.ok(result.memories[0]!.body.includes('项目级别的记忆内容'))
    })

    it('不存在的目录应返回空数组', async () => {
      const reader = new MemoryReader()
      const result = await reader.read('/nonexistent/directory/path')

      assert.equal(result.memories.length, 0)
    })

    it('应返回格式化后的注入文本', async () => {
      const reader = new MemoryReader()
      const result = await reader.read(subDir)

      assert.ok(result.injectionText.includes('<system-reminder>'))
      assert.ok(result.injectionText.includes('</system-reminder>'))
      assert.ok(result.injectionText.includes('MEMORY.md (session)'))
      assert.ok(result.injectionText.includes('MEMORY.md (project)'))
    })

    it('应返回加载耗时', async () => {
      const reader = new MemoryReader()
      const result = await reader.read(subDir)

      assert.ok(result.duration >= 0)
    })
  })

  describe('文件大小限制', () => {
    it('超过大小限制的文件应被截断', async () => {
      // 创建一个超过 100 字节的 MEMORY.md
      const largeContent = 'A'.repeat(200)
      await fs.writeFile(
        path.join(subDir, 'MEMORY.md'),
        largeContent,
        'utf-8',
      )
      // 删除父目录的 MEMORY.md，确保只测试子目录
      await fs.rm(path.join(testDir, 'MEMORY.md'))

      const reader = new MemoryReader({ maxFileSize: 100 })
      const result = await reader.read(subDir)

      assert.equal(result.memories.length, 1)
      // 截断后 body 长度不超过 maxFileSize
      assert.ok(result.memories[0]!.body.length <= 100)
    })
  })

  describe('空文件处理', () => {
    it('空 MEMORY.md 应返回空 body', async () => {
      await fs.writeFile(
        path.join(subDir, 'MEMORY.md'),
        '',
        'utf-8',
      )
      // 删除父目录的 MEMORY.md，确保只测试子目录
      await fs.rm(path.join(testDir, 'MEMORY.md'))

      const reader = new MemoryReader()
      const result = await reader.read(subDir)

      // 空文件仍然会被加载，但 body 为空
      assert.equal(result.memories.length, 1)
      assert.equal(result.memories[0]!.body, '')
    })
  })
})

// ─── ContextInjector Memory 集成测试 ──────────────────────────────

describe('ContextInjector — MEMORY.md 集成', () => {
  beforeEach(async () => {
    await createTestDirs()
  })

  afterEach(async () => {
    await cleanupTestDirs()
  })

  describe('formatInjection', () => {
    it('应格式化 MEMORY.md 内容', () => {
      const injector = new ContextInjector()
      const memories: MemoryFile[] = [
        {
          filePath: '/test/MEMORY.md',
          scope: 'session',
          body: '这是 MEMORY.md 内容',
          size: 100,
        },
      ]

      const result = injector.formatInjection([], undefined, undefined, memories)
      assert.ok(result.includes('MEMORY.md (session)'))
      assert.ok(result.includes('这是 MEMORY.md 内容'))
      assert.ok(result.includes('<system-reminder>'))
      assert.ok(result.includes('</system-reminder>'))
    })

    it('应同时格式化 CLAUDE.md、DESIGN.md、DEVELOP.md 和 MEMORY.md', () => {
      const injector = new ContextInjector()
      const claudeMdFiles = [
        {
          type: 'CLAUDE.md' as const,
          filePath: '/test/CLAUDE.md',
          frontmatter: undefined,
          body: 'CLAUDE.md 内容',
          size: 100,
          truncated: false,
        },
      ]
      const designMdFiles = [
        {
          type: 'DESIGN.md' as const,
          filePath: '/test/DESIGN.md',
          frontmatter: undefined,
          body: 'DESIGN.md 内容',
          size: 100,
          truncated: false,
        },
      ]
      const developMdFiles = [
        {
          type: 'DEVELOP.md' as const,
          filePath: '/test/DEVELOP.md',
          frontmatter: undefined,
          body: 'DEVELOP.md 内容',
          size: 100,
          truncated: false,
        },
      ]
      const memories: MemoryFile[] = [
        {
          filePath: '/test/MEMORY.md',
          scope: 'project' as const,
          body: 'MEMORY.md 内容',
          size: 100,
        },
      ]

      const result = injector.formatInjection(claudeMdFiles, designMdFiles, developMdFiles, memories)
      assert.ok(result.includes('CLAUDE.md'))
      assert.ok(result.includes('DESIGN.md'))
      assert.ok(result.includes('DEVELOP.md'))
      assert.ok(result.includes('MEMORY.md (project)'))
    })

    it('空 body 的记忆文件应被跳过', () => {
      const injector = new ContextInjector()
      const memories: MemoryFile[] = [
        {
          filePath: '/test/MEMORY.md',
          scope: 'session',
          body: '',
          size: 0,
        },
      ]

      const result = injector.formatInjection([], undefined, undefined, memories)
      assert.equal(result, '')
    })

    it('不传 memories 参数时应正常工作', () => {
      const injector = new ContextInjector()
      const result = injector.formatInjection([])
      assert.equal(result, '')
    })
  })

  describe('loadContext', () => {
    it('应加载 MEMORY.md 并返回在 memories 字段中', async () => {
      const injector = new ContextInjector()
      const result = await injector.loadContext(subDir)

      assert.ok(result.memories.length >= 1)
      assert.ok(result.injectionText.includes('MEMORY.md'))
    })

    it('不存在的目录应返回空 memories', async () => {
      const injector = new ContextInjector()
      const result = await injector.loadContext('/nonexistent/directory')

      assert.equal(result.memories.length, 0)
    })
  })
})

// ─── MemoryFile 类型验证测试 ──────────────────────────────

describe('MemoryFile 类型', () => {
  it('应正确创建 MemoryFile 对象', () => {
    const memory: MemoryFile = {
      filePath: '/test/MEMORY.md',
      scope: 'session',
      body: '记忆内容',
      size: 100,
    }

    assert.equal(memory.filePath, '/test/MEMORY.md')
    assert.equal(memory.scope, 'session')
    assert.equal(memory.body, '记忆内容')
    assert.equal(memory.size, 100)
  })

  it('scope 应支持三种层级', () => {
    const scopes: Array<'session' | 'project' | 'global'> = ['session', 'project', 'global']

    for (const scope of scopes) {
      const memory: MemoryFile = {
        filePath: '/test/MEMORY.md',
        scope,
        body: '内容',
        size: 10,
      }
      assert.equal(memory.scope, scope)
    }
  })
})

// ─── MemoryExtractor 写入集成测试 ──────────────────────────────

describe('MemoryExtractor — 写入到项目根目录 MEMORY.md', () => {
  let extractorDir: string
  let agentMemory: AgentMemory

  beforeEach(async () => {
    extractorDir = path.join(os.tmpdir(), `memory-extractor-test-${Date.now()}`)
    await fs.mkdir(extractorDir, { recursive: true })

    agentMemory = new AgentMemory({
      userMemoryRoot: path.join(extractorDir, 'user-memory'),
      projectMemoryDir: '.skill-canvas/memory',
      localMemoryDir: '.skill-canvas/memory/local',
    })
  })

  afterEach(async () => {
    try {
      await fs.rm(extractorDir, { recursive: true, force: true })
    } catch {
      // 清理失败不影响测试
    }
  })

  it('应将提取的记忆写入 <cwd>/MEMORY.md', async () => {
    const extractor = new MemoryExtractor(agentMemory, {
      throttleInterval: 0,
      enabled: true,
    })

    const messages: Message[] = [
      {
        role: 'assistant',
        content: [
          { type: 'text' as const, text: '用户偏好使用 TypeScript 进行开发' },
        ],
        timestamp: Date.now(),
      },
    ]

    const result = await extractor.extractMemories(messages, 'main', extractorDir)

    assert.equal(result.extracted, true)
    assert.ok(result.entryCount > 0)

    // 验证 MEMORY.md 文件被创建
    const memoryFilePath = path.join(extractorDir, 'MEMORY.md')
    const content = await fs.readFile(memoryFilePath, 'utf-8')
    assert.ok(content.includes('用户偏好'))
  })

  it('应识别多种记忆模式并写入', async () => {
    const extractor = new MemoryExtractor(agentMemory, {
      throttleInterval: 0,
      enabled: true,
    })

    const messages: Message[] = [
      {
        role: 'assistant',
        content: [
          { type: 'text' as const, text: '用户偏好使用暗色主题。修复了内存泄漏问题。决定采用微服务架构。' },
        ],
        timestamp: Date.now(),
      },
    ]

    const result = await extractor.extractMemories(messages, 'main', extractorDir)

    assert.equal(result.extracted, true)
    assert.ok(result.entryCount >= 2)

    const memoryFilePath = path.join(extractorDir, 'MEMORY.md')
    const content = await fs.readFile(memoryFilePath, 'utf-8')
    assert.ok(content.includes('用户偏好'))
    assert.ok(content.includes('修复'))
    assert.ok(content.includes('决策'))
  })

  it('MemoryReader 应能从写入路径读取到内容', async () => {
    const extractor = new MemoryExtractor(agentMemory, {
      throttleInterval: 0,
      enabled: true,
    })

    const messages: Message[] = [
      {
        role: 'assistant',
        content: [
          { type: 'text' as const, text: '用户偏好使用暗色主题' },
        ],
        timestamp: Date.now(),
      },
    ]

    await extractor.extractMemories(messages, 'main', extractorDir)

    // 使用 MemoryReader 从同一目录读取
    const reader = new MemoryReader()
    const readResult = await reader.read(extractorDir)

    assert.ok(readResult.memories.length >= 1)
    assert.ok(readResult.memories[0]!.body.includes('用户偏好'))
  })

  it('无记忆模式的消息不应创建 MEMORY.md', async () => {
    const extractor = new MemoryExtractor(agentMemory, {
      throttleInterval: 0,
      enabled: true,
    })

    const messages: Message[] = [
      {
        role: 'assistant',
        content: [
          { type: 'text' as const, text: '今天天气不错，适合出去散步。' },
        ],
        timestamp: Date.now(),
      },
    ]

    const result = await extractor.extractMemories(messages, 'main', extractorDir)

    assert.equal(result.extracted, false)
    assert.ok(result.skipReason?.includes('未提取到'))

    // MEMORY.md 不应被创建
    const memoryFilePath = path.join(extractorDir, 'MEMORY.md')
    await assert.rejects(() => fs.readFile(memoryFilePath, 'utf-8'))
  })
})

// ─── MemoryExtractor 写入路径与 MemoryReader 读取路径一致性 ──────────────────

describe('MemoryExtractor 写入路径与 MemoryReader 读取路径一致性', () => {
  let consistencyDir: string
  let agentMemory: AgentMemory

  beforeEach(async () => {
    consistencyDir = path.join(os.tmpdir(), `memory-consistency-test-${Date.now()}`)
    await fs.mkdir(consistencyDir, { recursive: true })

    agentMemory = new AgentMemory({
      userMemoryRoot: path.join(consistencyDir, 'user-memory'),
      projectMemoryDir: '.skill-canvas/memory',
      localMemoryDir: '.skill-canvas/memory/local',
    })
  })

  afterEach(async () => {
    try {
      await fs.rm(consistencyDir, { recursive: true, force: true })
    } catch {
      // 清理失败不影响测试
    }
  })

  it('写入后 MemoryReader 应能立即读取到', async () => {
    const extractor = new MemoryExtractor(agentMemory, {
      throttleInterval: 0,
      enabled: true,
    })

    const messages: Message[] = [
      {
        role: 'assistant',
        content: [
          { type: 'text' as const, text: '修复了登录页面的认证逻辑' },
        ],
        timestamp: Date.now(),
      },
    ]

    await extractor.extractMemories(messages, 'main', consistencyDir)

    // 立即使用 MemoryReader 读取
    const reader = new MemoryReader()
    const readResult = await reader.read(consistencyDir)

    assert.ok(readResult.memories.length >= 1)
    assert.equal(readResult.memories[0]!.scope, 'session')
    assert.ok(readResult.memories[0]!.body.includes('修复'))
  })

  it('多次追加写入后 MemoryReader 应能读取全部内容', async () => {
    // 第一次写入
    const extractor1 = new MemoryExtractor(agentMemory, {
      throttleInterval: 0,
      enabled: true,
    })

    const messages1: Message[] = [
      {
        role: 'assistant',
        content: [
          { type: 'text' as const, text: '用户偏好使用 Vim 键位绑定' },
        ],
        timestamp: Date.now(),
      },
    ]

    await extractor1.extractMemories(messages1, 'main', consistencyDir)

    // 第二次写入（新的 extractor 实例，避免 cursor 问题）
    const extractor2 = new MemoryExtractor(agentMemory, {
      throttleInterval: 0,
      enabled: true,
    })

    const messages2: Message[] = [
      {
        role: 'assistant',
        content: [
          { type: 'text' as const, text: '修复了数据导出的编码问题' },
        ],
        timestamp: Date.now() + 1000,
      },
    ]

    await extractor2.extractMemories(messages2, 'main', consistencyDir)

    // 使用 MemoryReader 读取
    const reader = new MemoryReader()
    const readResult = await reader.read(consistencyDir)

    assert.ok(readResult.memories.length >= 1)
    // 两次写入的内容都应该在文件中
    const fullContent = readResult.memories[0]!.body
    assert.ok(fullContent.includes('用户偏好'))
    assert.ok(fullContent.includes('修复'))
  })

  it('写入的 MEMORY.md 应被标记为 session scope', async () => {
    const extractor = new MemoryExtractor(agentMemory, {
      throttleInterval: 0,
      enabled: true,
    })

    const messages: Message[] = [
      {
        role: 'assistant',
        content: [
          { type: 'text' as const, text: '约定使用 camelCase 命名规范' },
        ],
        timestamp: Date.now(),
      },
    ]

    await extractor.extractMemories(messages, 'main', consistencyDir)

    const reader = new MemoryReader()
    const readResult = await reader.read(consistencyDir)

    assert.ok(readResult.memories.length >= 1)
    // CWD 下的 MEMORY.md 应标记为 session scope
    const sessionMemory = readResult.memories.find(m => m.scope === 'session')
    assert.ok(sessionMemory)
    assert.ok(sessionMemory.body.includes('约定'))
  })
})