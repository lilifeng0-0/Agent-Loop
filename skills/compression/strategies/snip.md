# Snip 策略

## 来源
- 源码文件：src/skills/compression.ts
- 关键函数：applySnip(), loadParams()

## 核心逻辑
Snip 策略是压缩管线中第二个执行的消息裁剪策略（零 API 调用），负责裁剪对话中间的历史消息，保留头部和尾部的关键上下文。

### 触发条件

当 token 使用比例 `ratio >= 0.5` 时，snip 策略在 budget 之后被触发。

### 裁剪流程

1. **分离消息**：
   - `systemMessages`：所有 `role === 'system'` 的消息
   - `conversationMessages`：所有 `role !== 'system'` 的消息
2. **判断是否需要裁剪**：
   - 计算 `keepTotal = snipKeepHead + snipKeepTail`（默认 3 + 47 = 50）
   - 如果 `conversationMessages.length <= keepTotal`，不需要裁剪，返回原消息
3. **分割消息**：
   - `headMessages`：前 `snipKeepHead`（3）条对话消息
   - `tailMessages`：后 `snipKeepTail`（47）条对话消息
4. **计算裁剪数**：`snippedCount = conversationMessages.length - headMessages.length - tailMessages.length`
5. **插入裁剪标记**：
   - 创建一条 system 角色的标记消息，内容为 `[{snippedCount} 条消息已被 snip 策略裁剪以节省上下文空间]`
   - 标记消息的 `timestamp` 为当前时间
6. **组装结果**：`[...systemMessages, ...headMessages, snipMarker, ...tailMessages]`

### System 消息保护

System 消息始终被保留，不参与裁剪。这确保了：
- 系统提示不会被意外删除
- 身份信息和行为规则始终可用
- 裁剪标记本身也是 system 消息

参考实现（Claude Code `snipCompact`）：
- 仅在主线程启用（`HISTORY_SNIP` feature gate）
- 接口：`snipCompactIfNeeded(messages)` → `{ messages, tokensFreed, boundaryMessage? }`
- 额外暴露 `SnipTool` 供模型主动触发 snip
- 边界规则：`assistant(tool_use)` 不能与后续 `user(tool_result)` 分离

参考实现（learn-claude-code s08 `snip_compact`）：
- 保留头部 3 条 + 尾部 47 条
- 边界保护：如果头部末尾是 `tool_use`，向后扩展到 `tool_result` 之后
- 如果尾部开头是 `tool_result` 且前一条是 `tool_use`，向前扩展包含 `tool_use`
- 裁剪标记为 user 角色

## 关键参数
- snipKeepHead: number  # 裁剪时保留头部消息数，默认 3
- snipKeepTail: number  # 裁剪时保留尾部消息数，默认 47
- context.params.snipKeepHead: number  # 运行时可覆盖的头部保留数
- context.params.snipKeepTail: number  # 运行时可覆盖的尾部保留数

## 失败模式
- snipKeepHead + snipKeepTail 大于消息总数 → 不触发裁剪，返回原消息
- snipKeepHead 设置为 0 → 头部不保留任何对话消息，可能丢失初始上下文
- snipKeepTail 设置过小 → 丢失近期对话，LLM 缺乏当前工作上下文
- 裁剪恰好切断了 tool_use/tool_result 配对 → 当前实现未做边界保护，可能导致未配对的 tool_use
- System 消息过多 → 即使对话消息很少，system 消息也会全部保留，可能占用大量空间
- 裁剪后 token 仍超限 → 需要后续策略（micro-compact、auto-compact）继续压缩