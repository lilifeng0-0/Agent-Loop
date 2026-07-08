/**
 * WebFetch / WebSearch 工具单元测试
 *
 * 测试内容：
 * - WebFetchTool：URL 验证、格式转换、超时、错误处理
 * - WebSearchTool：参数验证、搜索后端、结果格式化

 */

import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http'
import { WebFetchTool } from '../src/tools/web-fetch.js'
import { WebSearchTool } from '../src/tools/web-search.js'
import type { SearchBackend, SearchResult } from '../src/tools/web-search.js'
import type { ToolExecutionContext } from '../src/tools/types.js'

/** 创建测试上下文 */
function makeContext(): ToolExecutionContext {
  return {
    workingDirectory: process.cwd(),
    sessionId: 'test-session',
    maxOutputLength: 10000,
  }
}

// ─── 测试用 HTTP 服务器 ────────────────────────────────────

/** 创建本地测试 HTTP 服务器 */
function createTestServer(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<{ server: Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = createServer(handler)
    server.listen(0, () => {
      const addr = server.address()
      if (addr && typeof addr === 'object') {
        resolve({ server, port: addr.port })
      } else {
        reject(new Error('无法获取服务器端口'))
      }
    })
    server.on('error', reject)
  })
}

/** 关闭测试服务器 */
function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => {
      if (err) reject(err)
      else resolve()
    })
  })
}

// ─── WebFetchTool 测试 ─────────────────────────────────────

describe('WebFetchTool — URL 内容获取工具', () => {
  const webFetch = new WebFetchTool()
  const context = makeContext()

  it('工具名称应为 web_fetch', () => {
    assert.equal(webFetch.name, 'web_fetch')
  })

  it('应为并发安全工具', () => {
    assert.equal(webFetch.concurrentSafe, true)
  })

  it('缺少 url 参数应返回错误', async () => {
    const result = await webFetch.execute({}, context)
    assert.equal(result.success, false)
    assert.equal(result.isError, true)
    assert.ok(result.output.includes('缺少'))
  })

  it('非 HTTP/HTTPS URL 应返回错误', async () => {
    const result = await webFetch.execute({ url: 'ftp://example.com' }, context)
    assert.equal(result.success, false)
    assert.equal(result.isError, true)
    assert.ok(result.output.includes('http://') || result.output.includes('https://'))
  })

  it('无效 URL 格式应返回错误', async () => {
    const result = await webFetch.execute({ url: 'not-a-url' }, context)
    assert.equal(result.success, false)
    assert.equal(result.isError, true)
  })

  it('无效的超时参数应返回错误', async () => {
    const result = await webFetch.execute({ url: 'https://example.com', timeout: -1 }, context)
    assert.equal(result.success, false)
    assert.equal(result.isError, true)
    assert.ok(result.output.includes('超时'))
  })

  it('无效的格式参数应返回错误', async () => {
    const result = await webFetch.execute({ url: 'https://example.com', format: 'pdf' }, context)
    assert.equal(result.success, false)
    assert.equal(result.isError, true)
    assert.ok(result.output.includes('格式'))
  })

  describe('SSRF 防护测试', () => {
    let server: Server
    let port: number
    let baseUrl: string

    beforeEach(async () => {
      const result = await createTestServer((req, res) => {
        const url = req.url ?? '/'

        if (url === '/html') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end('<html><body><h1>Title</h1><p>Hello World</p></body></html>')
        } else if (url === '/text') {
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('Plain text content')
        } else if (url === '/error') {
          res.writeHead(500, { 'Content-Type': 'text/plain' })
          res.end('Internal Server Error')
        } else if (url === '/notfound') {
          res.writeHead(404, { 'Content-Type': 'text/plain' })
          res.end('Not Found')
        } else if (url === '/large') {
          res.writeHead(200, { 'Content-Type': 'text/plain' })
          res.end('x'.repeat(1024 * 1024 + 100))
        } else if (url === '/slow') {
          setTimeout(() => {
            res.writeHead(200, { 'Content-Type': 'text/plain' })
            res.end('Too slow')
          }, 5000)
        } else {
          res.writeHead(200, { 'Content-Type': 'text/plain' })
          res.end('OK')
        }
      })
      server = result.server
      port = result.port
      baseUrl = `http://127.0.0.1:${port}`
    })

    afterEach(async () => {
      await closeServer(server)
    })

    it('内网地址应被 SSRF 防护拦截', async () => {
      const result = await webFetch.execute({ url: `${baseUrl}/html`, format: 'markdown' }, context)
      assert.equal(result.success, false)
      assert.equal(result.isError, true)
      assert.ok(result.output.includes('SSRF'))
    })

    it('127.0.0.1 请求应被拦截', async () => {
      const result = await webFetch.execute({ url: `${baseUrl}/text`, format: 'text' }, context)
      assert.equal(result.success, false)
      assert.equal(result.isError, true)
      assert.ok(result.output.includes('SSRF') || result.output.includes('内网'))
    })

    it('localhost 请求应被拦截', async () => {
      const result = await webFetch.execute({ url: `http://localhost:${port}/html`, format: 'html' }, context)
      assert.equal(result.success, false)
      assert.equal(result.isError, true)
      // localhost 解析为 ::1（IPv6 回环），应被 SSRF 拦截
      assert.ok(result.output.includes('SSRF') || result.output.includes('内网') || result.output.includes('私有'))
    })

    it('非 2xx 响应 — 内网地址应被拦截而非返回 HTTP 错误', async () => {
      const result = await webFetch.execute({ url: `${baseUrl}/error` }, context)
      // SSRF 拦截优先于 HTTP 状态码检查
      assert.equal(result.success, false)
      assert.equal(result.isError, true)
      assert.ok(result.output.includes('SSRF') || result.output.includes('内网'))
    })

    it('超时请求 — 内网地址应被 SSRF 拦截', async () => {
      const result = await webFetch.execute({ url: `${baseUrl}/slow`, timeout: 100 }, context)
      assert.equal(result.success, false)
      assert.equal(result.isError, true)
      // SSRF 拦截优先于超时
      assert.ok(result.output.includes('SSRF') || result.output.includes('内网'))
    })

    it('应记录执行耗时（即使被 SSRF 拦截）', async () => {
      const result = await webFetch.execute({ url: `${baseUrl}/text` }, context)
      assert.ok(result.duration >= 0)
    })
  })

  describe('HTML 转换测试（通过 stripHtmlTags 工具函数）', () => {
    // 注意：WebFetchTool 现在有 SSRF 防护，会拦截内网地址请求。
    // HTML 转换逻辑已提取到 src/utils/html-utils.ts 的 stripHtmlTags 函数。
    // 这里直接测试 stripHtmlTags 工具函数，而非通过 HTTP 请求间接测试。
    it('stripHtmlTags 应去除 HTML 标签', async () => {
      // 动态导入 stripHtmlTags
      const { stripHtmlTags } = await import('../src/utils/html-utils.js')
      const result = stripHtmlTags('<p>段落1</p><p>段落2</p><br><div>块级元素</div>')
      assert.ok(!result.includes('<p>'))
      assert.ok(!result.includes('<div>'))
      assert.ok(result.includes('段落1'))
      assert.ok(result.includes('段落2'))
    })

    it('stripHtmlTags 应解码 HTML 实体', async () => {
      const { stripHtmlTags } = await import('../src/utils/html-utils.js')
      const result = stripHtmlTags('<p>A &amp; B &lt; C &gt; D</p>')
      assert.ok(result.includes('A & B < C > D'))
    })

    it('stripHtmlTags 应处理空输入', async () => {
      const { stripHtmlTags } = await import('../src/utils/html-utils.js')
      const result = stripHtmlTags('')
      assert.equal(result, '')
    })

    it('stripHtmlTags 应压缩多余空白', async () => {
      const { stripHtmlTags } = await import('../src/utils/html-utils.js')
      const result = stripHtmlTags('<p>  多余   空白  </p>')
      assert.ok(!result.includes('  '))
    })
  })
})

// ─── WebSearchTool 测试 ────────────────────────────────────

describe('WebSearchTool — 网络搜索工具', () => {
  const context = makeContext()

  /** 空搜索后端（测试用） */
  const emptyBackend: SearchBackend = {
    async search(): Promise<SearchResult[]> {
      return []
    },
  }

  it('无 backend 参数应降级为不可用状态', async () => {
    const search = new WebSearchTool()
    const result = await search.execute({ query: 'test' }, context)
    assert.equal(result.success, false)
    assert.equal(result.isError, true)
    assert.ok(result.output.includes('未配置搜索后端'))
  })

  it('工具名称应为 web_search', () => {
    const search = new WebSearchTool(emptyBackend)
    assert.equal(search.name, 'web_search')
  })

  it('应为并发安全工具', () => {
    const search = new WebSearchTool(emptyBackend)
    assert.equal(search.concurrentSafe, true)
  })

  it('缺少 query 参数应返回错误', async () => {
    const search = new WebSearchTool(emptyBackend)
    const result = await search.execute({}, context)
    assert.equal(result.success, false)
    assert.equal(result.isError, true)
    assert.ok(result.output.includes('缺少'))
  })

  it('无效的 maxResults 参数应返回错误', async () => {
    const search = new WebSearchTool(emptyBackend)
    const result = await search.execute({ query: 'test', maxResults: -1 }, context)
    assert.equal(result.success, false)
    assert.equal(result.isError, true)
    assert.ok(result.output.includes('maxResults'))
  })

  it('空搜索后端应返回无结果', async () => {
    const search = new WebSearchTool(emptyBackend)
    const result = await search.execute({ query: 'test' }, context)
    assert.equal(result.success, true)
    assert.ok(result.output.includes('无结果'))
  })

  it('应注入自定义 SearchBackend', async () => {
    /** 模拟搜索后端 */
    const mockBackend: SearchBackend = {
      async search(query: string, maxResults: number): Promise<SearchResult[]> {
        return [
          {
            title: `${query} 的搜索结果`,
            url: 'https://example.com/result1',
            snippet: `关于 ${query} 的描述，最多 ${maxResults} 条结果`,
          },
        ]
      },
    }

    const search = new WebSearchTool(mockBackend)
    const result = await search.execute({ query: 'TypeScript' }, context)
    assert.equal(result.success, true)
    assert.ok(result.output.includes('TypeScript'))
    assert.ok(result.output.includes('https://example.com'))
    assert.ok(result.output.includes('1 条结果'))
  })

  it('应格式化多条搜索结果', async () => {
    /** 多条结果的后端 */
    const multiBackend: SearchBackend = {
      async search(query: string): Promise<SearchResult[]> {
        return [
          { title: `${query} 结果 1`, url: 'https://example.com/1', snippet: '摘要 1' },
          { title: `${query} 结果 2`, url: 'https://example.com/2', snippet: '摘要 2' },
          { title: `${query} 结果 3`, url: 'https://example.com/3', snippet: '摘要 3' },
        ]
      },
    }

    const search = new WebSearchTool(multiBackend)
    const result = await search.execute({ query: 'test' }, context)
    assert.equal(result.success, true)
    assert.ok(result.output.includes('1.'))
    assert.ok(result.output.includes('2.'))
    assert.ok(result.output.includes('3.'))
    assert.ok(result.output.includes('3 条结果'))
  })

  it('应传递 maxResults 给搜索后端', async () => {
    let capturedMaxResults = 0

    const captureBackend: SearchBackend = {
      async search(_query: string, maxResults: number): Promise<SearchResult[]> {
        capturedMaxResults = maxResults
        return []
      },
    }

    const search = new WebSearchTool(captureBackend)
    await search.execute({ query: 'test', maxResults: 5 }, context)
    assert.equal(capturedMaxResults, 5)
  })

  it('搜索后端抛出错误应返回 isError', async () => {
    const errorBackend: SearchBackend = {
      async search(): Promise<SearchResult[]> {
        throw new Error('搜索服务不可用')
      },
    }

    const search = new WebSearchTool(errorBackend)
    const result = await search.execute({ query: 'test' }, context)
    assert.equal(result.success, false)
    assert.equal(result.isError, true)
    assert.ok(result.output.includes('搜索失败'))
    assert.ok(result.output.includes('搜索服务不可用'))
  })

  it('应记录执行耗时', async () => {
    const search = new WebSearchTool(emptyBackend)
    const result = await search.execute({ query: 'test' }, context)
    assert.ok(result.duration >= 0)
  })
})
