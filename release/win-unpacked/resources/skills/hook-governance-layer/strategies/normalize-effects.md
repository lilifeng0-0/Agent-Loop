# 规范化副作用

## 来源
- 源码文件：src/services/tools/toolHooks.ts
- 关键函数：runPostToolUseHooks(), runPreToolUseHooks()

## 核心逻辑
副作用规范化将不同类型的钩子输出分离到独立通道：

1. **消息通道**（result.message）：
   - 进度消息 → onToolProgress 回调
   - 附件消息 → resultingMessages 数组
   - hook_cancelled → createAttachmentMessage({type: 'hook_cancelled'})
   - hook_additional_context → createAttachmentMessage({type: 'hook_additional_context'})

2. **阻塞通道**（result.blockingError）：
   - PreToolUse → 转换为 hookPermissionResult: {behavior: 'deny'}
   - PostToolUse → createAttachmentMessage({type: 'hook_blocking_error'})
   - 去重：跳过 result.message 中的 hook_blocking_error（#31301）

3. **继续控制通道**（result.preventContinuation）：
   - PreToolUse → yield preventContinuation + stopReason
   - PostToolUse → createAttachmentMessage({type: 'hook_stopped_continuation'}) + return

4. **MCP 输出通道**（result.updatedMCPToolOutput）：
   - 仅 PostToolUse + isMcpTool(tool) 时生效
   - 更新 toolOutput 变量

## 关键参数
- createAttachmentMessage()  # 附件消息创建
- isMcpTool(tool): boolean  # MCP 工具检查
- result.blockingError  # 阻塞错误
- result.preventContinuation: boolean  # 继续控制
- result.additionalContexts: string[]  # 附加上下文

## 失败模式
- blockingError 双重显示 → 跳过 result.message 中的重复
- MCP 输出修改对非 MCP 工具 → isMcpTool() 检查
- preventContinuation 未正确传播 → 专用信号通道
