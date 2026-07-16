/** 沙箱实例状态 */
export type SandboxInstanceStatus = 'booting' | 'ready' | 'busy' | 'error' | 'destroyed' | 'none'

/** 沙箱实例 */
export interface SandboxInstance {
  instanceId: string
  status: SandboxInstanceStatus
  createdAt: string
  commandCount: number
  memoryUsage: number
  lastSyncAt: string | null
}

/** 沙箱状态（API 响应格式） */
export interface SandboxStatus {
  status: SandboxInstanceStatus
  instanceId: string | null
  uptime: number
  commandCount: number
  memoryUsage: number
}

/** 执行上下文 */
export interface ExecutionContext {
  workingDirectory: string
  env?: Record<string, string>
  timeout?: number
  maxOutputLength?: number
}

/** 执行路径类型 */
export type ExecutionPath = 'sandbox' | 'local' | 'local-fallback'

/** 回退原因类型 */
export type FallbackReason = 'command_not_sandboxable' | 'sandbox_unavailable' | 'sandbox_error' | null

/** 执行结果 */
export interface ExecutionResult {
  stdout: string
  stderr: string
  exitCode: number
  executionPath: ExecutionPath
  fallbackReason: FallbackReason
  duration: number
}

/** 沙箱执行选项 */
export interface SandboxExecutionOptions {
  cwd: string
  env?: Record<string, string>
  timeout?: number
}

/** 沙箱执行结果 */
export interface SandboxExecutionResult {
  stdout: string
  stderr: string
  exitCode: number
  duration: number
}

/** 文件同步方向 */
export type FileSyncDirection = 'host-to-sandbox' | 'sandbox-to-host'

/** 文件同步结果 */
export interface FileSyncResult {
  direction: FileSyncDirection
  totalFiles: number
  syncedFiles: number
  skippedFiles: number
  failedFiles: number
  conflictedFiles: number
  duration: number
  /** 同步过程中的错误列表 */
  errors: Array<{ file: string; error: string }>
}

/** 沙箱审计条目 */
export interface SandboxAuditEntry {
  timestamp: string
  command: string
  executionPath: ExecutionPath
  hookRunMode: 'sandbox' | 'local'
  isSandboxable: boolean
  fallbackReason: FallbackReason
  exitCode: number
  duration: number
}

/** 沙箱配置 */
export interface SandboxConfig {
  bootTimeout: number
  maxMemory: number
  rebuildDelay: number
  maxRebuildAttempts: number
  syncExcludePatterns: string[]
  sandboxableCommands: string[]
  maxSyncFileSize: number
  statusCacheTtl: number
}

/** Preload 暴露的沙箱 API */
export interface EvoForgeSandboxAPI {
  boot(): Promise<{ instanceId: string }>
  execute(command: string, options: { cwd?: string; env?: Record<string, string>; timeout?: number }): Promise<{ stdout: string; stderr: string; exitCode: number }>
  destroy(): Promise<void>
  syncFiles(direction: FileSyncDirection, files: Array<{ path: string; content: string }>): Promise<{ synced: number; failed: number }>
  onStatusChange(callback: (status: SandboxStatus) => void): () => void
}


/** 文件同步项 */
export interface FileSyncItem {
  path: string
  content: string
}

/** 审计事件（通用格式，供外部模块记录自定义审计事件） */
export interface AuditEvent {
  /** 事件类型（如 sandbox_fallback） */
  event: string
  /** 关联的命令 */
  command: string
  /** 事件原因 */
  reason?: string
  /** 事件来源（如 evolution） */
  source?: string
  /** 事件时间戳（ISO 8601） */
  timestamp: string
  /** 额外的扩展字段 */
  [key: string]: unknown
}