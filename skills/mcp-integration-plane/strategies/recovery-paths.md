# 恢复路径

## 来源
- 源码文件：src/services/mcp/client.ts
- 关键函数：isMcpSessionExpiredError(), createClaudeAiProxyFetch(), wrapFetchWithTimeout()

## 核心逻辑
不同错误类型的定向恢复策略：

1. **401 认证失败**：
   - McpAuthError 标识认证问题
   - handleOAuth401Error() 强制刷新 token
   - createClaudeAiProxyFetch() 自动重试一次
   - token 未变更时返回原始 401

2. **404 会话过期**（isMcpSessionExpiredError）：
   - 检查 HTTP 404 + JSON-RPC code -32001
   - McpSessionExpiredError 标识会话过期
   - 清除连接缓存 → 重新连接

3. **超时**：
   - wrapFetchWithTimeout() 使用 setTimeout（非 AbortSignal.timeout）
   - 每个请求创建新的 AbortController
   - GET 请求跳过超时（长连接 SSE 流）
   - MCP_REQUEST_TIMEOUT_MS = 60000

4. **连接丢失**：
   - 重新建立连接
   - 批量连接控制并发

## 关键参数
- MCP_REQUEST_TIMEOUT_MS: 60000  # 请求超时
- MCP_TOOL_TIMEOUT / DEFAULT_MCP_TOOL_TIMEOUT_MS  # 工具调用超时
- getConnectionTimeoutMs(): 30000  # 连接超时
- isMcpSessionExpiredError(error): boolean  # 会话过期检测
- handleOAuth401Error(sentToken): Promise<boolean>  # OAuth 刷新

## 失败模式
- AbortSignal.timeout() 内存泄漏 → 使用 setTimeout + clearTimeout
- 404 误判为会话过期 → 检查 JSON-RPC code -32001
- OAuth 刷新竞态 → token 传递避免读取新值
