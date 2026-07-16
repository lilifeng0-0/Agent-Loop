# 缓存发现

## 来源
- 源码文件：src/services/mcp/client.ts
- 关键函数：connectToServer (memoized), getServerCacheKey(), fetchToolsForClient()

## 核心逻辑
连接和发现缓存通过 memoize 实现：

1. **连接记忆化**：
   - connectToServer 使用 lodash memoize
   - 缓存键：`${name}-${jsonStringify(serverRef)}`
   - 相同配置的重复连接返回缓存结果

2. **工具发现**：
   - fetchToolsForClient() 获取已连接服务器的工具列表
   - ListToolsResultSchema 验证工具列表
   - 工具名通过 buildMcpToolName() 构建（mcp__server__tool 格式）

3. **会话过期检测**：
   - isMcpSessionExpiredError() 检测 404 + JSON-RPC code -32001
   - McpSessionExpiredError 标识会话过期
   - 过期后需要获取新客户端并重试

4. **批量连接**：
   - getMcpServerConnectionBatchSize(): 本地服务器批次大小（默认3）
   - getRemoteMcpServerConnectionBatchSize(): 远程服务器批次大小（默认20）

## 关键参数
- getServerCacheKey(name, serverRef): string  # 缓存键
- memoize(connectToServer)  # 记忆化连接
- MCP_SERVER_CONNECTION_BATCH_SIZE: 默认3
- MCP_REMOTE_SERVER_CONNECTION_BATCH_SIZE: 默认20
- isMcpSessionExpiredError(error): boolean  # 会话过期检测

## 失败模式
- 缓存键冲突 → 使用完整配置序列化
- 会话过期 → 清除缓存 + 重新连接
- 批量连接过多 → 并发控制
