# 后置钩子

## 来源
- 源码文件：src/services/tools/toolHooks.ts
- 关键函数：runPostToolUseHooks(), runPostToolUseFailureHooks()

## 核心逻辑
后置钩子分两条路径：
1. **PostToolUse**（成功时）：遍历 executePostToolHooks() 结果
   - hook_cancelled → 发出 hook_cancelled 附件消息，continue
   - hook_blocking_error → 跳过 result.message 中的重复显示，仅通过 blockingError 路径发出
   - preventContinuation → 发出 hook_stopped_continuation 附件，return 终止
   - additionalContexts → 发出 hook_additional_context 附件
   - updatedMCPToolOutput → 仅 MCP 工具更新输出

2. **PostToolUseFailure**（失败时）：类似流程但无 updatedMCPToolOutput 和 preventContinuation

## 关键参数
- toolResponse: Output  # 工具执行结果（可被 MCP hooks 修改）
- permissionMode: string  # 权限模式
- toolUseContext.abortController.signal  # 中止信号
- result.blockingError  # 阻塞错误信息
- result.preventContinuation: boolean  # 是否阻止继续
- result.updatedMCPToolOutput  # MCP 工具输出更新

## 失败模式
- 钩子执行错误 → 发出 hook_error_during_execution 附件，不杀死管道
- 外层 try/catch 捕获未预期错误 → logError 后静默
- hook_blocking_error 双重显示问题（#31301）→ 跳过 result.message 中的重复
