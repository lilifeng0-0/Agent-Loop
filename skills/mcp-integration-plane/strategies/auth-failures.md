# 认证失败处理

## 来源
- 源码文件：src/services/mcp/client.ts
- 关键函数：handleRemoteAuthFailure(), McpAuthError, isMcpSessionExpiredError()

## 核心逻辑
认证失败处理将远程认证错误转换为显式状态：

1. **McpAuthError**：自定义错误类，标识 MCP 工具调用因认证失败（如 OAuth token 过期返回 401）
   - serverName: string  # 服务器名称
   - 在工具执行层捕获，更新客户端状态为 'needs-auth'

2. **handleRemoteAuthFailure()**：
   - 触发 tengu_mcp_server_needs_auth 事件
   - 调用 setMcpAuthCacheEntry() 缓存 needs-auth 状态（15分钟 TTL）
   - 返回 {name, type: 'needs-auth', config} 连接结果

3. **认证缓存**（MCP_AUTH_CACHE_TTL_MS = 15分钟）：
   - isMcpAuthCached() 检查缓存
   - setMcpAuthCacheEntry() 写入缓存
   - clearMcpAuthCache() 清除缓存
   - 写操作通过 writeChain 串行化防止竞态

## 关键参数
- MCP_AUTH_CACHE_TTL_MS: 15 * 60 * 1000  # 认证缓存 TTL
- McpAuthError.serverName: string  # 服务器名称
- authCachePromise: Promise<McpAuthCacheData> | null  # 缓存 Promise
- writeChain: Promise  # 写入串行化链

## 失败模式
- 401 被误分类为网络错误 → McpAuthError 显式标记
- 认证缓存写入竞态 → writeChain 串行化
- 过期 token 批量 401 → claude.ai proxy fetch 重试机制
