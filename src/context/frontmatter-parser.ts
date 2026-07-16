/**
 * YAML Frontmatter 解析器
 *
 * 从 Markdown 文件中提取 `---` 分隔的 YAML frontmatter 和正文内容。
 * 供 Rules 子系统和 Context 子系统共享使用。
 *
 * 支持的 YAML 格式：
 * - 简单键值对：`key: value`
 * - 字符串值：`key: "value"` 或 `key: 'value'`
 * - 布尔值：`key: true` / `key: false`
 * - 数组值（单行）：`key: [item1, item2]`
 * - 数组值（多行）：`key:\n  - item1\n  - item2`
 * - 字符串数组简写：`key: item`（自动包装为单元素数组）
 * - 多行纯文本标量值：`key: first line\n             second line`（续行缩进对齐到首个值位置）
 *
 * @module context/frontmatter-parser
 */

import { createLogger } from '../utils/logger.js'

const logger = createLogger('FrontmatterParser')

/** Frontmatter 解析结果 */
export interface FrontmatterParseResult {
  /** 解析后的 frontmatter 键值对，解析失败时为 undefined */
  frontmatter: Record<string, unknown> | undefined
  /** 正文内容（已去除 frontmatter 和分隔符） */
  content: string
  /** 是否检测到 frontmatter 分隔符 */
  hasFrontmatter: boolean
  /** frontmatter 解析是否出错 */
  parseError?: string
}

/** frontmatter 起始分隔符 */
const FRONTMATTER_DELIMITER = '---'

/**
 * 解析 Markdown 文件中的 YAML frontmatter
 *
 * 从文本中提取 `---` 包裹的 YAML frontmatter 和正文内容。
 * 如果 frontmatter 格式不正确，返回 parseError 并将 content 设为原始文本。
 *
 * @param text - 包含可选 frontmatter 的 Markdown 文本
 * @returns 解析结果
 */
export function parseFrontmatter(text: string): FrontmatterParseResult {
  const trimmed = text.trimStart()

  // 检查是否以 --- 开头
  if (!trimmed.startsWith(FRONTMATTER_DELIMITER)) {
    return {
      frontmatter: undefined,
      content: text,
      hasFrontmatter: false,
    }
  }

  // 查找闭合的 ---
  // 从第一个 --- 之后开始搜索
  const afterFirstDelimiter = trimmed.slice(FRONTMATTER_DELIMITER.length)

  // 跳过 --- 后紧跟的换行符
  const contentStart = afterFirstDelimiter.search(/\S/)
  if (contentStart === -1) {
    // --- 后面全是空白，没有闭合的 ---
    return {
      frontmatter: undefined,
      content: text,
      hasFrontmatter: false,
      parseError: 'frontmatter 未闭合：缺少结束分隔符 ---',
    }
  }

  // 从有效内容位置开始查找结束分隔符
  // 结束的 --- 必须在行首
  const remainingText = afterFirstDelimiter
  const closingMatch = remainingText.match(/\n---\s*(\n|$)/)

  if (!closingMatch) {
    return {
      frontmatter: undefined,
      content: text,
      hasFrontmatter: false,
      parseError: 'frontmatter 未闭合：缺少结束分隔符 ---',
    }
  }

  // 提取 frontmatter 文本和正文
  const closingIndex = closingMatch.index
  if (closingIndex === undefined) {
    return {
      frontmatter: undefined,
      content: text,
      hasFrontmatter: false,
      parseError: 'frontmatter 解析错误：无法定位结束分隔符位置',
    }
  }
  const frontmatterText = remainingText.slice(0, closingIndex).trim()
  const afterClosing = remainingText.slice(closingIndex + closingMatch[0].length)

  // 解析 YAML
  try {
    const frontmatter = parseSimpleYaml(frontmatterText)
    return {
      frontmatter,
      content: afterClosing.trimStart(),
      hasFrontmatter: true,
    }
  } catch (error) {
    logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
    return {
      frontmatter: undefined,
      content: afterClosing.trimStart(),
      hasFrontmatter: true,
      parseError: `YAML 解析错误：${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

/**
 * 简易 YAML 解析器
 *
 * 仅支持 CLAUDE.md / DESIGN.md / Rules 文件中常用的简单格式。
 * 支持基本嵌套对象（1 层）和简单数组。
 *
 * @param text - YAML 文本
 * @returns 解析后的键值对
 */
function parseSimpleYaml(text: string): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  const lines = text.split('\n')
  let currentKey = ''
  let currentArray: string[] = []
  let inArray = false
  /** 嵌套对象：当前父键 */
  let nestedParentKey = ''
  /** 嵌套对象：当前正在构建的子对象 */
  let nestedObject: Record<string, unknown> = {}
  /** 是否正在解析嵌套对象 */
  let inNestedObject = false
  /** 最近一个顶层键的缩进级别（前导空格数），用于检测多行纯文本标量值的续行 */
  let keyIndent = 0
  /** 最近一个顶层键名，用于追加多行纯文本标量值的续行 */
  let lastTopLevelKey = ''
  /** 是否正在构建多行纯文本标量值 */
  let buildingMultiline = false

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line) continue
    const trimmedLine = line.trim()

    // 跳过空行和注释
    if (trimmedLine === '' || trimmedLine.startsWith('#')) {
      continue
    }

    // 嵌套对象中的键值对（2 空格缩进 + key: value）
    if (inNestedObject && /^\s{2,}[^-\s]/.test(line) && !/^\s*-\s/.test(line)) {
      const colonIndex = trimmedLine.indexOf(':')
      if (colonIndex !== -1) {
        const subKey = trimmedLine.slice(0, colonIndex).trim()
        const subValue = trimmedLine.slice(colonIndex + 1).trim()
        if (subValue === '') {
          // 嵌套对象中的空值
          nestedObject[subKey] = null
        } else {
          nestedObject[subKey] = parseValue(subValue)
        }
        continue
      }
    }

    // 如果之前在解析嵌套对象，先保存
    if (inNestedObject) {
      result[nestedParentKey] = nestedObject
      inNestedObject = false
      nestedObject = {}
      nestedParentKey = ''
    }

    // 数组项（以 - 开头的缩进行）
    if (inArray && /^\s*-\s/.test(line)) {
      const itemValue = line.replace(/^\s*-\s*/, '').trim()
      currentArray.push(unquote(itemValue))
      continue
    }

    // 如果之前在解析数组，先保存
    if (inArray) {
      result[currentKey] = currentArray
      inArray = false
      currentArray = []
    }

    // 检测多行纯文本标量值的续行
    // 当 buildingMultiline 为 true 时，缩进大于 keyIndent 的行均为续行
    // 嵌套对象子键已在上方 inNestedObject 分支中处理，不会到达此处
    if (buildingMultiline && lastTopLevelKey) {
      const lineIndent = line.length - line.trimStart().length
      if (lineIndent > keyIndent && !/^\s*-\s/.test(line)) {
        // 这是续行，追加到当前值
        const currentValue = result[lastTopLevelKey]
        if (typeof currentValue === 'string') {
          result[lastTopLevelKey] = currentValue + ' ' + trimmedLine
          continue
        }
      }
      // 缩进回到顶层键级别，多行值结束
      buildingMultiline = false
    }

    // 键值对
    const colonIndex = trimmedLine.indexOf(':')
    if (colonIndex === -1) {
      throw new Error(`第 ${i + 1} 行格式错误：缺少冒号分隔符 "${trimmedLine}"`)
    }

    const key = trimmedLine.slice(0, colonIndex).trim()
    const value = trimmedLine.slice(colonIndex + 1).trim()

    if (value === '') {
      // 值为空，检查下一行是数组项还是嵌套对象
      const nextLine = lines[i + 1]
      if (nextLine && /^\s*-\s/.test(nextLine)) {
        // 多行数组
        currentKey = key
        currentArray = []
        inArray = true
      } else if (nextLine && /^\s{2,}\S/.test(nextLine) && !/^\s*-\s/.test(nextLine)) {
        // 嵌套对象（1 层）
        nestedParentKey = key
        nestedObject = {}
        inNestedObject = true
      } else {
        result[key] = null
      }
    } else if (value.startsWith('[') && value.endsWith(']')) {
      // 内联数组：[item1, item2]
      const items = value.slice(1, -1).split(',').map(s => parseValue(s.trim()))
      result[key] = items.length === 1 && items[0] === '' ? [] : items
    } else {
      result[key] = parseValue(value)
    }

    // 追踪多行纯文本标量值：记录最近顶层键的缩进和键名
    // 仅当值为非引号字符串时启用续行检测，引号字符串、布尔值、数字、数组等不支持续行
    const storedValue = result[key]
    if (typeof storedValue === 'string' && !value.startsWith('"') && !value.startsWith("'")) {
      lastTopLevelKey = key
      keyIndent = line.length - line.trimStart().length
      buildingMultiline = true
    } else {
      buildingMultiline = false
    }
  }

  // 保存最后的数组
  if (inArray) {
    result[currentKey] = currentArray
  }
  // 保存最后的嵌套对象
  if (inNestedObject) {
    result[nestedParentKey] = nestedObject
  }

  return result
}

/**
 * 解析 YAML 值
 *
 * 将字符串值转换为适当的类型（布尔、null、数字或字符串）。
 */
function parseValue(value: string): unknown {
  if (value === 'true') return true
  if (value === 'false') return false
  if (value === 'null' || value === '~') return null
  // 尝试解析为数字
  const num = Number(value)
  if (!isNaN(num) && value.trim() !== '') return num
  return unquote(value)
}

/**
 * 去除字符串值两端的引号
 *
 * @param value - 可能带引号的字符串值
 * @returns 去除引号后的值
 */
function unquote(value: string): string {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1)
  }
  return value
}