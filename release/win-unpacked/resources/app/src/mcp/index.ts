/**
 * MCP 模块导出
 *
 * 统一导出 MCP 子系统的所有公共类型和类。
 *
 * @module mcp
 */

// ─── 类型定义 ─────────────────────────────────────────────

export type {
  MCPTransportType,
  MCPServerConfig,
  MCPConnectionStatus,
  MCPServerInfo,
  MCPServerRuntimeState,
  MCPToolDef,
  MCPToolCallRequest,
  MCPToolCallResponse,
  MCPResource,
  MCPResourceReadRequest,
  MCPResourceContent,
  MCPPromptTemplate,
  MCPPromptGetRequest,
  MCPPromptMessage,
  MCPConnectionConfig,
  MCPOAuthConfig,
  MCPClientManagerConfig,
  MCPToolDiscoveryResult,
  MCPServerApprovalStatus,
  MCPServerApprovalInfo,
  ElicitRequestMode,
  ElicitFormField,
  ElicitRequest,
  ElicitResult,
  ElicitQueueEntry,
} from './types.js'

export {
  DEFAULT_CONNECT_TIMEOUT,
  DEFAULT_MAX_RETRIES,
  DEFAULT_RETRY_INTERVAL,
  MCP_TOOL_PREFIX,
  MCP_TOOL_DESCRIPTION_MAX_LENGTH,
} from './types.js'

// ─── 连接层 ─────────────────────────────────────────────

export { MCPConnection } from './connection.js'
export { StdioMCPConnection } from './stdio-connection.js'
export { SSEMCPConnection } from './sse-connection.js'

// ─── OAuth 2.0 ─────────────────────────────────────────────

export { McpOAuthProvider, OAuthError } from './oauth-provider.js'
export type {
  OAuthConfig,
  TokenData,
  DynamicRegistrationResult,
  OAuthCallbacks,
} from './oauth-provider.js'

// ─── 客户端管理 ─────────────────────────────────────────────

export { MCPClientManager } from './client-manager.js'

// ─── 工具发现 ─────────────────────────────────────────────

export { MCPToolDiscovery } from './tool-discovery.js'

// ─── 资源访问 ─────────────────────────────────────────────

export { MCPResourceAccess } from './resource-access.js'

// ─── Prompt 模板 ─────────────────────────────────────────────

export { MCPPromptTemplateManager } from './prompt-template.js'

// ─── 配置加载 ─────────────────────────────────────────────

export {
  loadMcpJson,
  loadUserMcpJson,
  loadProjectMcpJson,
  loadAllMcpConfigs,
  isCommandSuspicious,
} from './config-loader.js'

// ─── Elicitation 处理 ─────────────────────────────────────────────

export { ElicitationHandler } from './elicitation-handler.js'
export type { ElicitationCallbacks } from './elicitation-handler.js'