# 定义生命周期事件

## 来源
- 源码文件：src/services/tools/toolHooks.ts, src/utils/hooks.ts
- 关键函数：executePreToolHooks(), executePostToolHooks(), executePostToolUseFailureHooks()

## 核心逻辑
钩子系统定义了三种生命周期事件，每种有独立的执行器和结果类型：

1. **PreToolUse**（executePreToolHooks）：
   - 触发时机：工具执行前
   - 输入：tool.name, toolUseID, processedInput, toolUseContext, permissionMode
   - 可选输入：timeoutMs, requestPrompt, toolUseSummary
   - 结果类型：message, hookPermissionResult, hookUpdatedInput, preventContinuation, stopReason, additionalContext, stop

2. **PostToolUse**（executePostToolHooks）：
   - 触发时机：工具成功执行后
   - 输入：tool.name, toolUseID, toolInput, toolOutput, toolUseContext, permissionMode
   - 结果类型：message, blockingError, preventContinuation, additionalContexts, updatedMCPToolOutput

3. **PostToolUseFailure**（executePostToolUseFailureHooks）：
   - 触发时机：工具执行失败后
   - 输入：tool.name, toolUseID, processedInput, error, isInterrupt
   - 结果类型：message, blockingError, additionalContexts

## 关键参数
- tool.name: string  # 工具名称
- toolUseID: string  # 工具使用唯一标识
- processedInput: Record<string, unknown>  # 已处理的工具输入
- permissionMode: string  # 权限模式
- abortController.signal  # 中止信号

## 失败模式
- 事件类型混淆 → 强类型区分
- 缺少必要输入 → 函数签名保证
- 钩子执行超时 → timeoutMs 控制
