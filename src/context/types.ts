/**
 * Context 子系统类型定义
 *
 * 定义 CLAUDE.md / DESIGN.md / DEVELOP.md 上下文注入子系统的所有核心类型，
 * 包括上下文文件类型、文件内容、注入结果等。
 *
 * @module context/types
 */

/** 上下文文件类型 */
export type ContextFileType = 'CLAUDE.md' | 'DESIGN.md' | 'DEVELOP.md' | 'Snapshot.md'

/** 上下文文件内容 */
export interface ContextFileContent {
  /** 文件类型 */
  type: ContextFileType
  /** 文件绝对路径 */
  filePath: string
  /** YAML frontmatter（可选，解析后的键值对） */
  frontmatter?: Record<string, unknown>
  /** 正文内容（已去除 frontmatter） */
  body: string
  /** 文件原始大小（字节） */
  size: number
  /** 是否因超过大小限制被截断 */
  truncated: boolean
}

/** 上下文注入结果 */
export interface ContextInjectionResult {
  /** CLAUDE.md 内容列表（从 CWD 向上遍历可能找到多个） */
  claudeMdFiles: ContextFileContent[]
  /** DESIGN.md 内容列表（仅当用户消息涉及 UI 设计时加载，可能包含全局+项目级） */
  designMdFiles: ContextFileContent[]
  /** DEVELOP.md 内容列表（仅当用户消息涉及编码/开发时加载，可能包含全局+项目级） */
  developMdFiles: ContextFileContent[]
  /** Snapshot.md 内容列表（项目画像，始终加载） */
  projectProfileFiles: ContextFileContent[]
  /** 记忆文件列表（从 CWD 向上遍历和用户主目录加载） */
  memories: MemoryFile[]
  /** 格式化后的注入文本（system-reminder 格式） */
  injectionText: string
  /** 加载耗时（毫秒） */
  duration: number
}

/** 单文件大小上限（50KB） */
export const MAX_CONTEXT_FILE_SIZE = 50 * 1024

/** UI 设计关键词列表（用于 DESIGN.md 条件加载判断） */
export const DESIGN_KEYWORDS = [
  '设计', 'UI', '界面', '页面', '组件',
  'layout', 'component', 'frontend',
] as const

/** 编码/开发关键词列表（用于 DEVELOP.md 条件加载判断） */
export const DEVELOP_KEYWORDS = [
  '代码', 'code', '实现', '开发', 'coding',
  'debug', '修复', '重构', '函数', '类',
  '接口', 'API', 'feature', 'bug', 'fix',
  'refactor', 'implement', 'develop', 'test',
  '测试', '编译', 'build', 'deploy',
] as const

/** 记忆文件层级 */
export type MemoryScope = 'session' | 'project' | 'global'

/** 记忆文件内容 */
export interface MemoryFile {
  /** 文件绝对路径 */
  filePath: string
  /** 记忆层级 */
  scope: MemoryScope
  /** 正文内容 */
  body: string
  /** 文件原始大小（字节） */
  size: number
}