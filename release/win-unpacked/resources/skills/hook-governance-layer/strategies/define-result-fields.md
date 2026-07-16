# 定义结果字段

## 来源
- 源码文件：src/services/tools/toolHooks.ts
- 关键函数：runPreToolUseHooks(), runPostToolUseHooks(), runPostToolUseFailureHooks()

## 核心逻辑
每个事件类型的允许结果字段从源码中精确提取：

**PreToolUse 结果字段**（7种类型）：
1. `type: 'message'` → message: MessageUpdateLazy（进度或附件消息）
2. `type: 'hookPermissionResult'` → hookPermissionResult: PermissionResult（allow/ask/deny + updatedInput）
3. `type: 'hookUpdatedInput'` → updatedInput: Record<string, unknown>（passthrough 输入修改）
4. `type: 'preventContinuation'` → shouldPreventContinuation: boolean
5. `type: 'stopReason'` → stopReason: string
6. `type: 'additionalContext'` → message: MessageUpdateLazy<AttachmentMessage>
7. `type: 'stop'` → 无附加字段

**PostToolUse 结果字段**：
- message, blockingError, preventContinuation, additionalContexts, updatedMCPToolOutput

**PostToolUseFailure 结果字段**：
- message, blockingError, additionalContexts

## 关键参数
- hookPermissionResult.behavior: 'allow'|'ask'|'deny'  # 权限行为
- hookPermissionResult.updatedInput  # 修改后的输入
- hookPermissionResult.decisionReason: PermissionDecisionReason  # 决策原因
- result.blockingError  # 阻塞错误
- result.preventContinuation: boolean  # 是否阻止继续
- result.updatedMCPToolOutput  # MCP 工具输出更新

## 失败模式
- updatedInput 在非 PreToolUse 事件中使用 → 仅 PreToolUse 支持
- updatedMCPToolOutput 对非 MCP 工具使用 → isMcpTool() 检查
- blockingError 双重显示 → 跳过 result.message 中的重复
