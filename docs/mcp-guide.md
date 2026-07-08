# MCP 服务器配置和使用指南

> skill-canvas V2 — MCP（Model Context Protocol）协议支持

## 目录

- [MCP 协议简介](#mcp-协议简介)
- [stdio 传输方式配置](#stdio-传输方式配置)
- [SSE 传输方式配置](#sse-传输方式配置)
- [工具发现和注册](#工具发现和注册)
- [资源访问](#资源访问)
- [Prompt 模板](#prompt-模板)
- [WebSocket 事件](#websocket-事件)
- [REST API 参考](#rest-api-参考)
- [故障排除](#故障排除)

---

## MCP 协议简介

MCP（Model Context Protocol）是由 Anthropic 定义的开放协议，用于 LLM 应用与外部工具/资源之间的标准化通信。skill-canvas 作为 MCP 客户端，可以连接外部 MCP 服务器，发现并调用其提供的工具、资源和 Prompt 模板。

### 核心概念

| 概念 | 说明 |
|------|------|
| **MCP Server** | 实现 MCP 协议的服务端，提供工具、资源和 Prompt 模板 |
| **MCP Client** | 实现 MCP 协议的客户端，连接 MCP Server 并发现/调用其能力 |
| **Transport** | 传输方式，支持 stdio（子进程）和 SSE（HTTP）两种 |
| **Tool** | MCP 服务器提供的可调用工具 |
| **Resource** | MCP 服务器提供的可读资源 |
| **Prompt Template** | MCP 服务器提供的参数化 Prompt 模板 |

### 架构概览

```mermaid
sequenceDiagram
    participant AL as Agent Loop
    participant MCM as MCPClientManager
    participant MC as MCPConnection
    participant MS as MCP Server
    participant TR as ToolRegistry

    AL->>MCM: initialize(config[])
    MCM->>MC: connect(stdio/sse)
    MC->>MS: initialize handshake
    MS-->>MC: capabilities
    MC->>MS: tools/list
    MS-->>MC: Tool[]
    MC-->>MCM: MCPToolDef[]
    MCM->>MCM: 转换为内部 ToolDefinition
    MCM->>TR: register(mcp__{name}__{tool})
    MCM-->>AL: 连接状态 + 工具数量

    Note over AL: Agent Loop 迭代中

    AL->>TR: getAvailableTools()
    TR-->>AL: 含 MCP 工具的完整列表
```

### 配置入口

MCP 服务器通过 `AgentLoopConfig.mcpServers` 字段配置：

```typescript
import { AgentLoop } from 'skill-canvas'

const loop = new AgentLoop({
  modelConfig: { model: 'claude-sonnet-4-20250514', maxTokens: 8192 },
  workingDirectory: process.cwd(),
  maxIterations: 20,

  // MCP 服务器配置列表
  mcpServers: [
    // stdio 方式
    {
      serverName: 'filesystem',
      transportType: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', '/path/to/dir'],
    },
    // SSE 方式
    {
      serverName: 'github',
      transportType: 'sse',
      endpoint: 'http://localhost:8080/sse',
      headers: { Authorization: 'Bearer xxx' },
    },
  ],
})
```

---

## stdio 传输方式配置

stdio 传输方式通过启动子进程与 MCP 服务器通信，适用于本地安装的 MCP 服务器。

### 配置格式

```typescript
interface MCPServerConfig {
  /** 服务器唯一标识，不可包含双下划线 `__` */
  serverName: string
  /** 传输方式 */
  transportType: 'stdio'
  /** 启动命令（必填） */
  command: string
  /** 命令参数 */
  args?: string[]
  /** 环境变量 */
  env?: Record<string, string>
}
```

### 示例：连接文件系统 MCP 服务器

```typescript
{
  serverName: 'filesystem',
  transportType: 'stdio',
  command: 'npx',
  args: ['-y', '@modelcontextprotocol/server-filesystem', '/home/user/projects'],
  env: {
    NODE_ENV: 'production',
  },
}
```

### 示例：连接自定义 MCP 服务器

```typescript
{
  serverName: 'my-tools',
  transportType: 'stdio',
  command: 'node',
  args: ['./mcp-servers/my-tools/index.js'],
  env: {
    API_KEY: process.env.MY_API_KEY,
  },
}
```

### 连接流程

1. Agent Loop 初始化时，MCPClientManager 启动子进程
2. 通过 stdin/stdout 与子进程进行 JSON-RPC 通信
3. 发送 `initialize` 请求完成握手
4. 发送 `initialized` 通知确认初始化完成
5. 发送 `tools/list` 请求发现工具

---

## SSE 传输方式配置

SSE（Server-Sent Events）传输方式通过 HTTP 连接与 MCP 服务器通信，适用于远程部署的 MCP 服务器。

### 配置格式

```typescript
interface MCPServerConfig {
  /** 服务器唯一标识，不可包含双下划线 `__` */
  serverName: string
  /** 传输方式 */
  transportType: 'sse'
  /** SSE 端点 URL（必填） */
  endpoint: string
  /** 自定义请求头 */
  headers?: Record<string, string>
}
```

### 示例：连接远程 MCP 服务器

```typescript
{
  serverName: 'github',
  transportType: 'sse',
  endpoint: 'http://localhost:8080/sse',
  headers: {
    Authorization: 'Bearer ghp_xxxxxxxxxxxx',
    'X-Custom-Header': 'value',
  },
}
```

### 示例：连接带认证的 MCP 服务器

```typescript
{
  serverName: 'internal-api',
  transportType: 'sse',
  endpoint: 'https://mcp.internal.company.com/sse',
  headers: {
    Authorization: `Bearer ${process.env.INTERNAL_API_TOKEN}`,
  },
}
```

### 连接流程

1. Agent Loop 初始化时，MCPClientManager 创建 SSE 连接
2. 通过 HTTP POST 发送请求，通过 SSE 接收响应
3. 发送 `initialize` 请求完成握手
4. 发送 `tools/list` 请求发现工具

---

## 工具发现和注册

### 自动发现

MCP 服务器连接成功后，系统自动发现该服务器提供的所有工具：

```mermaid
sequenceDiagram
    participant MCM as MCPClientManager
    participant MS as MCP Server
    participant TR as ToolRegistry

    MCM->>MS: tools/list
    MS-->>MCM: Tool[]
    MCM->>MCM: 转换为内部 ToolDefinition
    MCM->>TR: register(mcp__{serverName}__{toolName})
    TR-->>MCM: 注册成功
```

### 命名空间前缀

MCP 工具注册到 ToolRegistry 时，使用 `mcp__{serverName}__{toolName}` 格式命名，防止不同服务器之间的工具名称冲突：

| MCP 服务器 | 原始工具名 | 注册后工具名 |
|-----------|----------|------------|
| filesystem | read_file | mcp__filesystem__read_file |
| filesystem | write_file | mcp__filesystem__write_file |
| github | create_issue | mcp__github__create_issue |

> ⚠️ `serverName` 不可包含双下划线 `__`，因为双下划线用于命名空间前缀分隔符。

### 工具描述

MCP 工具的描述添加 `[MCP:{serverName}]` 前缀，便于在工具列表中区分来源：

```
[MCP:filesystem] 读取文件内容
[MCP:github] 创建 GitHub Issue
```

### 工具刷新

在 Agent Loop 每轮迭代开始时，系统检查 MCP 工具列表是否变更，自动注册新工具：

```typescript
// Agent Loop 每轮迭代开始时
if (this.mcpIntegration) {
  await this.mcpIntegration.refreshTools()
}
```

### 工具调用

MCP 工具被调用时，通过 MCP Client 将请求转发到对应的 MCP Server：

```typescript
// 工具调用流程
Agent 调用 mcp__filesystem__read_file
  → Permission Skill 权限检查
  → Tool Execution Skill 执行
  → MCPClientManager.callTool('filesystem', 'read_file', args)
  → MCP Server 执行工具
  → 返回工具结果
```

### 工具 Schema 转换

MCP 服务器返回的工具定义（JSON Schema 格式）自动转换为 skill-canvas 内部的 ToolDefinition 格式：

```typescript
// MCP 工具定义（从服务器发现）
interface MCPToolDef {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

// 转换为内部 ToolDefinition
interface ToolDefinition {
  name: string           // mcp__{serverName}__{toolName}
  description: string    // [MCP:{serverName}] {description}
  inputSchema: Record<string, unknown>
}
```

---

## 资源访问

MCP 服务器可以提供可读资源，Agent 通过 MCP 协议读取资源内容。

### 资源类型

```typescript
interface MCPResource {
  /** 资源 URI */
  uri: string
  /** 资源名称 */
  name: string
  /** 资源描述 */
  description?: string
  /** 资源 MIME 类型 */
  mimeType?: string
}
```

### 读取资源

```typescript
// 通过 MCPClientManager 读取资源
const content = await mcpManager.readResource('file:///path/to/resource')

// 资源内容
interface MCPResourceContent {
  uri: string
  text?: string          // 文本资源
  blob?: string          // 二进制资源（Base64 编码）
  mimeType?: string
}
```

### 读取流程

```mermaid
sequenceDiagram
    participant AL as Agent Loop
    participant MCM as MCPClientManager
    participant MS as MCP Server

    AL->>MCM: readResource(uri)
    MCM->>MS: resources/read(uri)
    MS-->>MCM: 资源内容
    MCM-->>AL: 返回资源数据
```

---

## Prompt 模板

MCP 服务器可以提供参数化的 Prompt 模板，Agent 可以获取模板内容并注入到对话上下文中。

### 模板定义

```typescript
interface MCPPromptTemplate {
  /** 模板名称 */
  name: string
  /** 模板描述 */
  description?: string
  /** 模板参数定义 */
  arguments?: Array<{
    name: string
    description?: string
    required?: boolean
  }>
}
```

### 获取 Prompt 模板

```typescript
// 列出所有 Prompt 模板
const templates = await mcpManager.listPrompts('filesystem')

// 获取模板内容（带参数填充）
const content = await mcpManager.getPrompt('filesystem', 'code-review', {
  language: 'typescript',
  file_path: 'src/index.ts',
})
```

### 模板消息格式

```typescript
interface MCPPromptMessage {
  role: 'user' | 'assistant'
  content: string
}
```

---

## WebSocket 事件

MCP 相关的 WebSocket 事件用于实时推送 MCP 服务器状态变更。

### `mcp:status` — MCP 服务器状态变更

**方向**：服务端 → 客户端

```json
{
  "type": "mcp:status",
  "data": {
    "serverName": "filesystem",
    "status": "connected",
    "toolCount": 5,
    "resourceCount": 3,
    "promptCount": 2
  }
}
```

**status 取值**：

| 值 | 说明 |
|----|------|
| `connecting` | 正在连接 |
| `connected` | 已连接 |
| `disconnected` | 已断开 |
| `error` | 连接错误 |

### `mcp:tools_updated` — MCP 工具列表更新

**方向**：服务端 → 客户端

```json
{
  "type": "mcp:tools_updated",
  "data": {
    "serverName": "filesystem",
    "tools": [
      { "name": "read_file", "description": "读取文件内容" },
      { "name": "write_file", "description": "写入文件内容" }
    ]
  }
}
```

---

## REST API 参考

### 获取 MCP 服务器状态

```
GET /api/mcp/servers
```

**响应**：

```json
[
  {
    "serverName": "filesystem",
    "status": "connected",
    "toolCount": 5,
    "resourceCount": 3,
    "promptCount": 2,
    "lastConnectedAt": 1719504000000,
    "retryCount": 0
  },
  {
    "serverName": "github",
    "status": "error",
    "toolCount": 0,
    "resourceCount": 0,
    "promptCount": 0,
    "lastConnectedAt": null,
    "retryCount": 3
  }
]
```

### 获取 MCP 工具列表

```
GET /api/mcp/tools
```

**响应**：

```json
[
  {
    "name": "mcp__filesystem__read_file",
    "description": "[MCP:filesystem] 读取文件内容",
    "inputSchema": {
      "type": "object",
      "properties": {
        "path": { "type": "string", "description": "文件路径" }
      },
      "required": ["path"]
    }
  }
]
```

### 调用 MCP 工具

```
POST /api/mcp/tools/call
```

**请求体**：

```json
{
  "serverName": "filesystem",
  "toolName": "read_file",
  "arguments": {
    "path": "/home/user/projects/README.md"
  }
}
```

**响应**：

```json
{
  "success": true,
  "output": "# My Project\n\nThis is a sample project...",
  "isError": false,
  "duration": 150
}
```

### 读取 MCP 资源

```
POST /api/mcp/resources/read
```

**请求体**：

```json
{
  "serverName": "filesystem",
  "uri": "file:///home/user/projects/README.md"
}
```

**响应**：

```json
{
  "uri": "file:///home/user/projects/README.md",
  "text": "# My Project\n\nThis is a sample project...",
  "mimeType": "text/markdown"
}
```

---

## 故障排除

### MCP 服务器连接超时

**现象**：MCP 服务器在 5 秒内未响应连接请求。

**原因**：
- MCP 服务器未启动
- 网络不通（SSE 模式）
- 命令路径错误（stdio 模式）

**解决方案**：
1. 检查 MCP 服务器是否正常运行
2. 检查端点 URL 是否正确（SSE 模式）
3. 检查命令和参数是否正确（stdio 模式）
4. 系统会自动重试 3 次，间隔 5 秒

### MCP 服务器运行中断开

**现象**：Agent Loop 运行过程中 MCP 服务器断开连接。

**系统行为**：
1. 标记该服务器为不可用
2. 触发自动重连机制（最多 3 次）
3. 重连失败后降级为无 MCP 工具模式
4. Agent Loop 不阻塞，继续运行

**用户感知**：
- Web UI 显示 MCP 服务器连接断开提示
- MCP 工具调用返回"服务暂时不可用"提示

### MCP 工具名称冲突

**现象**：多个 MCP 服务器提供相同名称的工具。

**系统行为**：为每个 MCP 工具添加服务器名称前缀（`mcp__{serverName}__{toolName}`），确保唯一性。

**示例**：
- 服务器 A 提供 `read` 工具 → 注册为 `mcp__serverA__read`
- 服务器 B 提供 `read` 工具 → 注册为 `mcp__serverB__read`

### MCP 工具 Schema 解析失败

**现象**：MCP 服务器返回的工具定义不符合 JSON Schema 规范。

**系统行为**：
1. 跳过该工具，记录警告日志
2. 该工具不出现在可用工具列表中
3. 其他工具正常注册

### serverName 包含双下划线

**现象**：`serverName` 设置为包含 `__` 的字符串。

**错误**：serverName 不可包含双下划线 `__`，因为双下划线用于工具命名空间前缀分隔符。

**解决方案**：使用不含双下划线的服务器名称，如 `my-server` 而非 `my__server`。

### 连接配置参数校验失败

**现象**：提交的 MCP 配置缺少必填字段。

**校验规则**：

| 传输方式 | 必填字段 |
|---------|---------|
| stdio | `serverName`, `transportType`, `command` |
| sse | `serverName`, `transportType`, `endpoint` |

**解决方案**：检查配置是否包含所有必填字段。

### MCP 工具调用被权限拒绝

**现象**：Agent 调用 MCP 工具时被 Permission Skill 拒绝。

**原因**：MCP 工具同样纳入 Permission Skill 的权限检查范围。

**解决方案**：
1. 检查 Permission Skill 的权限规则
2. 检查 settings.json 中是否有 deny 规则
3. 检查 Hooks 的 PreToolUse 决策