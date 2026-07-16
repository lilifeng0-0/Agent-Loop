# 清理资源

## 来源
- 源码文件：src/tools/AgentTool/runAgent.ts
- 关键函数：runAgent() finally 块

## 核心逻辑
在 finally 块中执行确定性清理：1) 调用 mcpCleanup() 逐个关闭智能体特定的 MCP 客户端连接；2) 调用 clearSessionHooks(agentId) 注销该智能体的所有钩子监听器；3) 调用 cleanupAgentTracking() 清理提示缓存跟踪；4) 调用 killShellTasksForAgent() 终止该智能体的所有后台 shell 任务；5) 调用 clearAgentTranscriptSubdir() 移除转录映射；6) 注销 Perfetto 跟踪。MCP 清理仅针对内联定义的新建客户端，共享客户端不关闭。

## 关键参数
- mcpCleanup: () => Promise<void>  # 仅清理内联定义的 MCP 客户端
- agentId: AgentId  # 用于清理钩子、shell任务和转录映射

## 失败模式
- MCP 客户端清理异常：单个客户端清理失败不阻塞其他客户端
- 钩子注销不完整：残留监听器导致内存泄漏
- Shell 任务未被终止：后台进程成为孤儿进程
