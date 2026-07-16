# 解析工具身份

## 来源
- 源码文件：src/services/tools/toolExecution.ts
- 关键函数：runToolUse(), findMcpServerConnection(), getMcpServerType()

## 核心逻辑
工具身份解析是管道的第一步：
1. 通过 findToolByName() 在可用工具列表中查找
2. 未找到时检查别名回退（deprecated tool aliases，如 "KillShell" → "TaskStop"）
3. MCP 工具附加服务器元数据：
   - getMcpServerType() 提取传输类型（stdio/sse/http/ws/sdk 等）
   - getMcpServerBaseUrlFromToolName() 提取服务器基础 URL
4. MCP 工具名通过 mcpInfoFromString() 解析，normalizeNameForMCP() 处理名称匹配

## 关键参数
- toolUse.name: string  # 工具调用名称
- toolUseContext.options.tools  # 可用工具列表
- toolUseContext.options.mcpClients: MCPServerConnection[]  # MCP 客户端连接
- tool.aliases?: string[]  # 工具别名列表
- serverConnection.config.type  # MCP 服务器类型（默认 stdio）

## 失败模式
- 工具未找到且无别名匹配 → 返回 No such tool available 错误
- MCP 服务器未连接 → mcpServerType 返回 undefined
- MCP 工具名解析失败 → findMcpServerConnection 返回 undefined
