# 运行工具调用

## 来源
- 源码文件：src/services/mcp/client.ts
- 关键函数：MCPTool.call(), MCPTool.mapToolResultToToolResultBlockParam()

## 核心逻辑
MCP 工具调用的完整生命周期管理：

1. **超时管理**：
   - getMcpToolTimeoutMs() 获取超时（默认 ~27.8 小时）
   - 每个请求创建新的 AbortController（不重用过期信号）
   - wrapFetchWithTimeout() 包装每个请求

2. **进度报告**：
   - MCPProgress 类型跟踪工具调用进度
   - onProgress 回调实时更新

3. **_meta 保留**：
   - McpToolCallError 携带 mcpMeta（含 _meta）
   - 即使工具返回 isError: true，_meta 仍传递给 SDK 消费者

4. **大结果持久化**：
   - mcpContentNeedsTruncation() 检查是否需要截断
   - truncateMcpContentIfNeeded() 执行截断
   - persistToolResult() 持久化到磁盘
   - isPersistError() 检查持久化错误

5. **图片处理**：
   - IMAGE_MIME_TYPES 支持的图片类型
   - maybeResizeAndDownsampleImageBuffer() 调整图片大小

## 关键参数
- DEFAULT_MCP_TOOL_TIMEOUT_MS: 100_000_000  # 默认工具超时
- MAX_MCP_DESCRIPTION_LENGTH: 2048  # 描述上限
- IMAGE_MIME_TYPES: Set<string>  # 图片 MIME 类型
- MCP_TOOL_TIMEOUT: 环境变量  # 自定义工具超时
- persistToolResult()  # 结果持久化

## 失败模式
- 工具调用超时 → AbortController 中止
- 结果过大 → 截断或持久化
- 图片过大 → 调整大小和降采样
