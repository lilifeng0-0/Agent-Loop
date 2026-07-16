# 构建认证

## 来源
- 源码文件：src/services/mcp/client.ts, src/services/mcp/auth.ts
- 关键函数：connectToServer(), ClaudeAuthProvider, createClaudeAiProxyFetch()

## 核心逻辑
认证构建按传输类型分别处理：

1. **SSE 传输**：
   - ClaudeAuthProvider 作为认证提供者
   - getMcpServerHeaders() 获取组合头部（静态+动态）
   - wrapFetchWithStepUpDetection() 检测 403 升级
   - wrapFetchWithTimeout() 包装请求超时（60秒）
   - eventSourceInit 使用无超时的 fetch（长连接）

2. **claude.ai 代理**：
   - createClaudeAiProxyFetch() 包装 fetch
   - checkAndRefreshOAuthTokenIfNeeded() 检查并刷新 token
   - 401 时 handleOAuth401Error() 强制刷新
   - token 变更时重试请求

3. **stdio 传输**：
   - StdioClientTransport 子进程通信
   - subprocessEnv 传递环境变量

4. **HTTP/WS 传输**：
   - StreamableHTTPClientTransport / WebSocketTransport
   - MCP_STREAMABLE_HTTP_ACCEPT 头部保证

## 关键参数
- ClaudeAuthProvider: 认证提供者类
- MCP_REQUEST_TIMEOUT_MS: 60000  # 请求超时
- MCP_STREAMABLE_HTTP_ACCEPT: 'application/json, text/event-stream'
- getConnectionTimeoutMs(): number  # 连接超时（默认30秒）
- getMCPUserAgent(): string  # 用户代理

## 失败模式
- AbortSignal.timeout() 过期 → wrapFetchWithTimeout 使用 setTimeout
- Accept 头部丢失 → 显式设置 MCP_STREAMABLE_HTTP_ACCEPT
- OAuth token 过期 → 自动刷新 + 重试
