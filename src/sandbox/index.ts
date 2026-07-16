/**
 * 沙箱模块入口
 *
 * 统一导出沙箱子系统的类型和类。
 *
 * @module sandbox
 */

export type {
  SandboxInstanceStatus,
  SandboxStatus,
  SandboxInstance,
  ExecutionContext,
  ExecutionResult,
  ExecutionPath,
  FallbackReason,
  SandboxExecutionOptions,
  SandboxExecutionResult,
  FileSyncDirection,
  FileSyncResult,
  SandboxAuditEntry,
  SandboxConfig,
  EvoForgeSandboxAPI,

  FileSyncItem,
  AuditEvent,
} from './types.js'

export { SandboxableCommandJudge } from './sandboxable-judge.js'
export { SandboxAuditLogger } from './sandbox-audit-logger.js'
export { ExecutionRouter } from './execution-router.js'
export type { UserSettingsReader } from './execution-router.js'
export { FileSyncService, FileSyncError } from './file-sync-service.js'
export type { FileSyncOptions, FileSyncStatus } from './file-sync-service.js'
export { IpcSandboxTransport } from './ipc-transport.js'