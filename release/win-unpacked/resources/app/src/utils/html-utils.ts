/**
 * HTML 处理工具函数
 *
 * 提供 HTML 标签剥离和文本提取功能。
 *
 * @module utils/html-utils
 */

/**
 * 去除 HTML 标签，保留纯文本
 *
 * 处理常见的 HTML 元素：
 * - 将 <br>、<p>、<div> 等块级元素替换为换行
 * - 去除所有 HTML 标签
 * - 解码常见 HTML 实体
 * - 压缩多余空白
 *
 * @param html HTML 内容
 * @returns 纯文本内容
 */
export function stripHtmlTags(html: string): string {
  let text = html

  // 将块级元素替换为换行
  text = text.replace(/<\/(p|div|h[1-6]|li|tr|br|hr|blockquote|pre|table|thead|tbody|tfoot|dl|dt|dd|section|article|header|footer|nav|aside|main|figure|figcaption|details|summary)>/gi, '\n')
  text = text.replace(/<br\s*\/?>/gi, '\n')

  // 去除所有 HTML 标签
  text = text.replace(/<[^>]*>/g, '')

  // 解码常见 HTML 实体
  text = text.replace(/&amp;/g, '&')
  text = text.replace(/&lt;/g, '<')
  text = text.replace(/&gt;/g, '>')
  text = text.replace(/&quot;/g, '"')
  text = text.replace(/&#39;/g, "'")
  text = text.replace(/&nbsp;/g, ' ')

  // 压缩多余空白（保留换行）
  text = text.replace(/[ \t]+/g, ' ')
  text = text.replace(/\n\s*\n\s*\n/g, '\n\n')
  text = text.trim()

  return text
}