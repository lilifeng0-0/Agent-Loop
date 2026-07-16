# 最终清理

## 来源
- 源码文件：src/tools/AgentTool/runAgent.ts
- 关键函数：runAgent() 的 finally 块

## 核心逻辑
清理在 runAgent() 的 finally 块中执行，确保资源释放：

1. **MCP 客户端清理**：
   - mcpCleanup() 仅清理为该智能体新创建的连接（inline definitions）
   - 共享/引用的客户端（按名称查找）不被清理（父上下文仍在使用）
   - 清理失败仅 logForDebugging，不抛出异常

2. **会话钩子注销**：
   - clearSessionHooks() 清除智能体作用域的钩子注册

3. **提示缓存跟踪清理**：
   - cleanupAgentTracking() 清理缓存断点检测

4. **Perfetto 跟踪注销**：
   - unregisterPerfettoAgent(agentId) 移除层次结构记录

5. **转录目录清理**：
   - clearAgentTranscriptSubdir() 清理分组目录

## 关键参数
- mcpCleanup: () => Promise<void>  # MCP 清理函数
- newlyCreatedClients: MCPServerConnection[]  # 仅新创建的客户端
- agentId: AgentId  # 智能体唯一标识
- isPerfettoTracingEnabled(): boolean  # Perfetto 跟踪是否启用

## 失败模式
- MCP 客户端清理失败 → 仅日志警告，不阻止其他清理
- 钩子注销失败 → 不影响主流程
- 共享 MCP 客户端被误清理 → 仅清理 newlyCreatedClients
