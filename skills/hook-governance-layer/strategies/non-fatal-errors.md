# 非致命错误

## 来源
- 源码文件：src/services/tools/toolHooks.ts
- 关键函数：runPreToolUseHooks(), runPostToolUseHooks(), runPostToolUseFailureHooks()

## 核心逻辑
钩子错误和取消的处理策略：

1. **PreToolUse 错误处理**：
   - 内层 try/catch 捕获单个钩子错误 → logError + 发出 hook_error_during_execution 附件 + yield stop
   - 外层 try/catch 捕获整体错误 → logError + yield stop
   - 中止信号检查 → 发出 hook_cancelled 附件 + yield stop

2. **PostToolUse 错误处理**：
   - 内层 try/catch → 发出 hook_error_during_execution 附件，继续执行
   - 外层 try/catch → logError，静默继续
   - hook_cancelled → 发出附件，continue（不终止其他钩子）

3. **PostToolUseFailure 错误处理**：
   - 同 PostToolUse 模式
   - 失败钩子不应阻止错误处理

## 关键参数
- hook_cancelled: 附件类型  # 钩子被取消
- hook_error_during_execution: 附件类型  # 钩子执行错误
- logError(error)  # 错误日志记录
- toolUseContext.abortController.signal.aborted  # 中止信号

## 失败模式
- 单个钩子错误杀死整个管道 → 内层 try/catch 隔离
- 钩子取消阻止后续钩子 → continue 而非 return
- 外层异常未处理 → 外层 try/catch 兜底
