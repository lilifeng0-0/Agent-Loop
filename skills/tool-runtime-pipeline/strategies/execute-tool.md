# 执行工具

## 来源
- 源码文件：src/services/tools/toolExecution.ts
- 关键函数：runToolUse(), checkPermissionsAndCallTool()

## 核心逻辑
工具执行管道的入口是 runToolUse()，它是一个 AsyncGenerator：
1. 通过 findToolByName() 解析工具身份，找不到时检查别名回退
2. 检查 abortController.signal 是否已中止
3. 委托给 streamedCheckPermissionsAndCallTool()，用 Stream 将进度和最终结果合并为单一异步迭代
4. checkPermissionsAndCallTool() 执行完整管道：输入验证 → 前置钩子 → 权限解析 → 工具调用 → 后置钩子
5. 工具调用通过 tool.call() 执行，结果映射为 ToolResultBlockParam

## 关键参数
- toolUse: ToolUseBlock  # 包含 name, id, input
- canUseTool: CanUseToolFn  # 权限检查回调
- toolUseContext: ToolUseContext  # 上下文（含 tools, mcpClients, abortController）
- onToolProgress: (progress) => void  # 进度回调
- HOOK_TIMING_DISPLAY_THRESHOLD_MS: 500  # 钩子计时显示阈值
- SLOW_PHASE_LOG_THRESHOLD_MS: 2000  # 慢阶段日志阈值

## 失败模式
- 工具未找到 → 返回 `<tool_use_error>No such tool available</tool_use_error>`
- 请求已中止 → 返回 CANCEL_MESSAGE
- 工具调用异常 → 捕获并返回 `<tool_use_error>Error calling tool</tool_use_error>`
