# Auto-Compact 策略

## 来源
- 源码文件：src/skills/compression.ts
- 关键函数：execute()（标记 needsAutoCompact）

## 核心逻辑
Auto-compact 策略是压缩管线中第四个执行的自动压缩策略，当 token 使用量超过模型限制时触发。与前三层策略不同，auto-compact 需要 1 次 LLM 调用来生成对话摘要。

### 触发条件

当 `tokenUsage.totalTokens > modelConfig.maxTokens`（token 超限）时，auto-compact 被触发。

### 执行逻辑

当前实现中，auto-compact **不直接执行压缩**，而是设置标记由 Agent Loop 执行实际压缩：

1. **设置标记**：`stats.needsAutoCompact = true`
2. **记录策略**：`stats.strategies.push('auto-compact')`
3. **返回结果**：将标记和压缩后的消息列表返回给 Agent Loop
4. **Agent Loop 执行**：Agent Loop 检测到 `needsAutoCompact === true` 后，调用 LLM 生成对话摘要

### Auto-Compact 的三步流程（由 Agent Loop 执行）

1. **保存转录**：将完整对话写入 `.transcripts/` 目录（JSONL 格式），保留可恢复的记录
2. **LLM 生成摘要**：发送对话历史给 LLM，要求保留关键信息：
   - 当前目标和进度
   - 重要发现和决策
   - 已修改的文件
   - 剩余工作
   - 用户约束和偏好
3. **替换消息列表**：所有旧消息被替换为单条摘要消息

### 与前三层策略的关系

- Budget、snip、micro-compact 是零 API 调用的预处理层
- Auto-compact 是第一个需要 API 调用的策略
- 只有当前三层无法将 token 降到限制以下时，才触发 auto-compact
- 执行顺序：budget → snip → micro-compact → auto-compact

参考实现（Claude Code `autoCompact`）：
- 触发阈值：`contextWindow - maxOutputTokens - 13_000`（精确 token 计算）
- 摘要输出上限：`MAX_OUTPUT_TOKENS_FOR_SUMMARY = 20,000`
- 连续失败上限：`MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES = 3`
- 压缩后恢复：自动重新读取最近文件、计划、agent/skill/tool 上下文
- 压缩提示词：禁止工具调用，要求先 `<analysis>` 再 `<summary>`
- `contextCollapse` 机制：启用时抑制主动 auto-compact，由 collapse 接管

参考实现（learn-claude-code s08 `compact_history`）：
- 保存转录到 `.transcripts/`
- LLM 生成摘要
- 替换为单条 `[Compacted]` 消息
- 熔断器：3 次连续失败后停止重试

参考实现（Hermes Agent `compress_context`）：
- `ContextCompressor` 类管理压缩逻辑
- 支持多种压缩引擎（摘要、裁剪等）
- 压缩后更新 `last_compression_rough_tokens`
- 会话状态管理：压缩结束旧会话，创建新子会话

## 关键参数
- needsAutoCompact: boolean  # 是否需要自动压缩的标记
- autoCompactThreshold: number  # 自动压缩触发比例，默认 0.8
- context.params.autoCompactThreshold: number  # 运行时可覆盖的触发比例
- maxConsecutiveFailures: number  # 连续失败上限（参考值 3）
- maxOutputTokensForSummary: number  # 摘要输出 token 上限（参考值 20000）

## 失败模式
- LLM 摘要生成失败 → 熔断器机制，3 次连续失败后停止重试
- 摘要丢失关键信息 → LLM 可能遗忘之前的决策和约束
- 压缩后 token 仍超限 → 需要触发 reactive-compact 紧急压缩
- needsAutoCompact 标记未被 Agent Loop 处理 → 压缩未实际执行
- autoCompactThreshold 设置过低 → 过早触发 LLM 调用，增加成本
- autoCompactThreshold 设置过高 → 延迟压缩，可能错过最佳压缩时机
- 压缩后 prompt cache 失效 → 后续请求成本显著增加