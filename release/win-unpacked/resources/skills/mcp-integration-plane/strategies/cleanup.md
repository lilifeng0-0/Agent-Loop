# 清理

## 来源
- 源码文件：src/services/mcp/client.ts, src/tools/AgentTool/runAgent.ts
- 关键函数：client.cleanup(), mcpCleanup(), registerCleanup()

## 核心逻辑
MCP 连接清理确保资源释放：

1. **智能体级清理**（runAgent.ts）：
   - mcpCleanup() 仅清理为该智能体新创建的连接（newlyCreatedClients）
   - 共享/引用的客户端（按名称查找）不被清理
   - 清理失败仅 logForDebugging，不抛出异常

2. **客户端级清理**：
   - client.cleanup() 关闭传输连接
   - 停止进程监控（stdio 服务器）
   - registerCleanup() 注册清理处理程序

3. **认证缓存清理**：
   - clearMcpAuthCache() 删除 mcp-needs-auth-cache.json
   - authCachePromise = null 使内存缓存失效

## 关键参数
- mcpCleanup: () => Promise<void>  # 智能体 MCP 清理函数
- newlyCreatedClients: MCPServerConnection[]  # 仅新创建的客户端
- registerCleanup(handler)  # 清理处理程序注册
- clearMcpAuthCache()  # 认证缓存清理

## 失败模式
- MCP 客户端清理失败 → 仅日志警告
- 共享客户端被误清理 → 仅清理 newlyCreatedClients
- 清理注册遗漏 → registerCleanup 确保注册
