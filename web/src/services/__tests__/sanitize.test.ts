/**
 * sanitize.ts 测试
 *
 * P1-9 修复：添加基础测试覆盖
 * 测试 HTML 清洗功能，包括：
 * - 基本危险标签移除
 * - 事件处理器属性移除
 * - 危险协议链接移除
 * - HTML 实体编码绕过防护（P1-1）
 */
import { describe, it, expect } from 'vitest'
import { sanitizeHtml, escapeHtml, sanitizeToolOutput } from '../services/sanitize'

describe('sanitizeHtml', () => {
  it('应返回空字符串当输入为空', () => {
    expect(sanitizeHtml('')).toBe('')
    expect(sanitizeHtml(null as any)).toBe('')
    expect(sanitizeHtml(undefined as any)).toBe('')
  })

  it('应移除 script 标签及其内容', () => {
    expect(sanitizeHtml('<script>alert("xss")</script>')).toBe('')
    expect(sanitizeHtml('<script src="evil.js"></script>')).toBe('')
    expect(sanitizeHtml('before<script>alert(1)</script>after')).toBe('beforeafter')
  })

  it('应移除 iframe 标签', () => {
    expect(sanitizeHtml('<iframe src="evil.com"></iframe>')).toBe('')
  })

  it('应移除事件处理器属性', () => {
    expect(sanitizeHtml('<div onclick="alert(1)">safe</div>')).toBe('<div >safe</div>')
    expect(sanitizeHtml('<img onerror="alert(1)" src="x">')).toBe('<img  src="x">')
    expect(sanitizeHtml('<div onload="evil()">content</div>')).toBe('<div >content</div>')
  })

  it('应移除危险协议链接', () => {
    expect(sanitizeHtml('<a href="javascript:alert(1)">click</a>')).toBe('<a >click</a>')
    expect(sanitizeHtml('<a href="vbscript:evil()">click</a>')).toBe('<a >click</a>')
  })

  it('应移除 HTML 注释', () => {
    expect(sanitizeHtml('before<!-- comment -->after')).toBe('beforeafter')
    expect(sanitizeHtml('<!--[if IE]><script>alert(1)</script><![endif]-->')).toBe('')
  })

  it('应保留安全的 HTML', () => {
    expect(sanitizeHtml('<p>Hello <b>world</b></p>')).toBe('<p>Hello <b>world</b></p>')
    expect(sanitizeHtml('<a href="https://example.com">link</a>')).toBe('<a href="https://example.com">link</a>')
  })

  // P1-1 修复：HTML 实体编码绕过测试
  it('应处理 HTML 十进制实体编码的事件处理器', () => {
    // &#111;nerror= → onerror=
    const malicious = '<img &#111;nerror=alert(1) src=x>'
    const result = sanitizeHtml(malicious)
    expect(result).not.toContain('onerror')
    expect(result).not.toContain('alert')
  })

  it('应处理 HTML 十六进制实体编码的事件处理器', () => {
    // &#x6f;nerror= → onerror=
    const malicious = '<img &#x6f;nerror=alert(1) src=x>'
    const result = sanitizeHtml(malicious)
    expect(result).not.toContain('onerror')
    expect(result).not.toContain('alert')
  })
})

describe('escapeHtml', () => {
  it('应转义 HTML 特殊字符', () => {
    expect(escapeHtml('<script>')).toBe('&lt;script&gt;')
    expect(escapeHtml('"quotes"')).toBe('&quot;quotes&quot;')
    expect(escapeHtml("'single'")).toBe('&#x27;single&#x27;')
    expect(escapeHtml('a&b')).toBe('a&amp;b')
  })

  it('应返回空字符串当输入为空', () => {
    expect(escapeHtml('')).toBe('')
    expect(escapeHtml(null as any)).toBe('')
  })
})

describe('sanitizeToolOutput', () => {
  it('应转义工具输出中的危险内容', () => {
    expect(sanitizeToolOutput('</code><script>alert(1)</script>')).not.toContain('<script>')
  })
})