/**
 * Context 子系统模块导出
 *
 * 统一导出 CLAUDE.md / DESIGN.md / DEVELOP.md / MEMORY.md 上下文注入子系统的所有公共 API。
 *
 * @module context
 */

// 类型定义
export type {
  ContextFileType,
  ContextFileContent,
  ContextInjectionResult,
  MemoryScope,
  MemoryFile,
} from './types'

export {
  MAX_CONTEXT_FILE_SIZE,
  DESIGN_KEYWORDS,
  DEVELOP_KEYWORDS,
} from './types'

// Frontmatter 解析器
export {
  parseFrontmatter,
} from './frontmatter-parser'

export type {
  FrontmatterParseResult,
} from './frontmatter-parser'

// CLAUDE.md 加载器
export {
  ClaudeMdLoader,
} from './claude-md-loader'

export type {
  ClaudeMdLoaderConfig,
} from './claude-md-loader'

// DESIGN.md 条件加载器
export {
  DesignMdLoader,
} from './design-md-loader'

export type {
  DesignMdLoaderConfig,
} from './design-md-loader'

// DEVELOP.md 条件加载器
export {
  DevelopMdLoader,
} from './develop-md-loader'

export type {
  DevelopMdLoaderConfig,
} from './develop-md-loader'

// MEMORY.md 记忆读取器
export {
  MemoryReader,
} from './memory-reader'

export type {
  MemoryReaderConfig,
  MemoryReadResult,
} from './memory-reader'

// Agent 级记忆管理
export {
  AgentMemory,
} from './agent-memory'

export type {
  AgentMemoryScope,
  AgentMemoryEntry,
  AgentMemoryReadResult,
  AgentMemoryWriteOptions,
  AgentMemoryConfig,
} from './agent-memory'

// Agent 记忆快照同步
export {
  AgentMemorySnapshot,
} from './agent-memory-snapshot'

export type {
  SnapshotSyncState,
  SnapshotSyncResult,
  AgentMemorySnapshotConfig,
} from './agent-memory-snapshot'

// 记忆提取器
export {
  MemoryExtractor,
} from './extract-memories'

export type {
  MemoryExtractionResult,
  MemoryExtractionConfig,
  MemoryCursor,
} from './extract-memories'

// 会话级记忆持久化
export {
  SessionMemory,
} from './session-memory'

export type {
  SessionMemoryConfig,
  SessionMemoryState,
  SessionMemoryUpdateResult,
} from './session-memory'

// 上下文注入器
export {
  ContextInjector,
} from './injector'

export type {
  ContextInjectorConfig,
} from './injector'