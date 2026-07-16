# 前置钩子

## 来源
- 源码文件：src/services/tools/toolHooks.ts
- 关键函数：runPreToolUseHooks()

## 核心逻辑
前置钩子通过 AsyncGenerator 产生多种类型的结果：
1. **message** → 钩子产生的消息（进度或附件）
2. **hookPermissionResult** → 钩子权限决策（allow/ask/deny），含 updatedInput
3. **hookUpdatedInput** → 钩子修改了输入但未做权限决策（passthrough）
4. **preventContinuation** → 钩子要求停止执行
5. **stopReason** → 停止原因文本
6. **additionalContext** → 钩子附加上下文
7. **stop** → 中止执行（钩子错误或请求已取消）

核心约束：钩子 allow 不绕过 settings.json 的 deny/ask 规则（见 resolveHookPermissionDecision）

## 关键参数
- processedInput: Record<string, unknown>  # 已验证的工具输入
- tool.getToolUseSummary?.(processedInput)  # 工具使用摘要
- result.permissionBehavior: 'allow'|'ask'|'deny'  # 钩子权限行为
- result.updatedInput  # 钩子修改后的输入
- result.blockingError  # 阻塞错误
- result.hookSource  # 钩子来源标识

## 失败模式
- 钩子执行异常 → logError + 发出 hook_error_during_execution 附件 + yield stop
- 请求已取消 → 发出 hook_cancelled 附件 + yield stop
- 钩子 allow 但 deny/ask 规则仍适用 → 在 resolveHookPermissionDecision 中二次检查
