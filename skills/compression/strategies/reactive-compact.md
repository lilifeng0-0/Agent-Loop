# Reactive-Compact 策略

## 来源
- 源码文件：src/skills/compression.ts
- 关键函数：verifyCompressionIntegrity(), execute()

## 核心逻辑
Reactive-compact 策略是压缩管线中的紧急压缩策略，当 API 返回 `prompt-too-long` 错误时触发。这是最激进的压缩手段，在所有常规压缩策略都无法解决上下文溢出时作为最后防线。

### 触发条件

当 LLM API 返回 `prompt-too-long`（HTTP 413 或等效错误）时，由 Agent Loop 触发 reactive-compact。这不是由 Compression Skill 主动触发的，而是由错误恢复流程（error-recovery Skill）检测到 API 错误后触发。

### 执行逻辑

Reactive-compact 的实际执行由 Agent Loop 完成，Compression Skill 负责提供压缩后的消息列表和完整性校验。关键流程：

1. **API 返回 prompt-too-long** → Agent Loop 捕获错误
2. **触发 reactive-compact** → 比 auto-compact 更激进的压缩
3. **压缩后重试** → 使用压缩后的消息列表重新发送请求
4. **重试限制** → 最多重试 `maxRetries`（默认 3）次
5. **超过重试限制** → 抛出异常，Agent Loop 终止

### 完整性校验（verifyCompressionIntegrity）

P2-8 修复引入了压缩后完整性校验，确保压缩不会破坏消息结构的关键不变量：

1. **统计压缩前后**：
   - `tool_use` ID 集合（`beforeToolUseIds` / `afterToolUseIds`）
   - `tool_result` ID 集合（`beforeToolResultIds` / `afterToolResultIds`）
   - `system` 消息数量（`beforeSystemCount` / `afterSystemCount`）

2. **tool_use/tool_result 配对检查**：
   - 遍历压缩后的所有 `tool_use` ID
   - 检查是否存在对应的 `tool_result`（通过 `toolUseId` 匹配）
   - 未配对的 `tool_use` 记入 `unpairedToolUseIds`
   - 如果存在未配对的 tool_use，记为问题：`存在 N 个未配对的 tool_use`

3. **System 消息完整性检查**：
   - 如果压缩后 system 消息数减少
   - 提取原始和压缩后的 system 消息文本内容
   - 过滤掉裁剪标记和截断标记（非关键 system 消息）
   - 检查关键 system 消息是否被保留（通过前 50 字符匹配）
   - 丢失的关键 system 消息记为问题

4. **校验结果**：
   - `passed: issues.length === 0`
   - 未通过时，`logger.warn()` 输出问题列表
   - 校验结果记入 `stats.integrityCheck`

### CompressionIntegrityCheck 数据结构

```typescript
interface CompressionIntegrityCheck {
  toolUseCountBefore: number       // 压缩前 tool_use 数量
  toolUseCountAfter: number        // 压缩后 tool_use 数量
  toolResultCountBefore: number    // 压缩前 tool_result 数量
  toolResultCountAfter: number     // 压缩后 tool_result 数量
  systemMessageCountBefore: number // 压缩前 system 消息数量
  systemMessageCountAfter: number  // 压缩后 system 消息数量
  hasUnpairedToolUse: boolean      // 是否存在未配对的 tool_use
  unpairedToolUseIds: string[]     // 未配对的 tool_use ID 列表
  passed: boolean                  // 是否通过完整性校验
  issues: string[]                 // 校验发现的问题列表
}
```

参考实现（Claude Code `compact.ts`）：
- `truncateHeadForPTLRetry()`：按消息组从头部撤退
- `MAX_COMPACT_STREAMING_RETRIES = 2`
- 压缩后自动恢复：重新读取最近文件、计划、agent/skill/tool 上下文
- `POST_COMPACT_TOKEN_BUDGET = 50,000`
- `POST_COMPACT_MAX_FILES_TO_RESTORE = 5`
- `POST_COMPACT_MAX_TOKENS_PER_FILE = 5,000`

参考实现（learn-claude-code s08 `reactive_compact`）：
- 比 compact_history 更激进
- 保留尾部 5 条消息
- 边界保护：避免 tool_result 与 tool_use 分离
- 重试限制：默认 1 次
- 保存转录到 `.transcripts/`
- 对头部消息生成 LLM 摘要

参考实现（learn-claude-code s11 `reactive_compact`）：
- `RecoveryState.has_attempted_reactive_compact` 标记
- 压缩后重试，但只压缩一次
- 如果压缩后仍超限，退出循环

参考实现（Hermes Agent `compress_context`）：
- 压缩后更新 `last_compression_rough_tokens`
- 压缩结束旧会话，创建新子会话
- `awaiting_real_usage_after_compression = True` 标记

## 关键参数
- maxRetries: number  # reactive compact 最大重试次数，默认 3
- context.params.maxRetries: number  # 运行时可覆盖的重试次数
- CompressionIntegrityCheck: interface  # 完整性校验结果数据结构
- hasUnpairedToolUse: boolean  # 是否存在未配对的 tool_use
- unpairedToolUseIds: string[]  # 未配对的 tool_use ID 列表

## 失败模式
- 压缩后仍 prompt-too-long → 重试 maxRetries 次后抛出异常
- tool_use/tool_result 配对被破坏 → 完整性校验检测到未配对的 tool_use，LLM 可能无法理解上下文
- 关键 system 消息丢失 → LLM 失去身份信息和行为规则
- maxRetries 设置过小 → 可能未充分压缩就放弃
- maxRetries 设置过大 → 浪费 API 调用在无法恢复的上下文上
- 完整性校验误报 → snip 策略的裁剪标记被误判为丢失的 system 消息
- reactive-compact 与 auto-compact 重复执行 → 可能过度压缩