# Micro-Compact 策略

## 来源
- 源码文件：src/skills/compression.ts
- 关键函数：applyMicroCompact(), loadParams()

## 核心逻辑
Micro-compact 策略是压缩管线中第三个执行的微压缩策略（零 API 调用），负责将旧的 tool_result 替换为简短占位符，仅保留最近几个完整的 tool_result。

### 触发条件

当 token 使用比例 `ratio > autoCompactThreshold`（默认 0.8，即 80%）时，micro-compact 在 budget 和 snip 之后被触发。

### 微压缩流程

1. **收集 tool_result 位置信息**：
   - 遍历所有消息的所有 content block
   - 对每个 `block.type === 'tool_result'` 的块，记录 `{ msgIdx, blockIdx, toolUseId }`
   - 位置信息按消息顺序排列（即按时间顺序）
2. **判断是否需要微压缩**：
   - 如果 `toolResultPositions.length <= this.microKeepRecent`（默认 3），不需要压缩
3. **确定替换范围**：
   - 需要替换的旧 tool_result：`toolResultPositions.slice(0, -this.microKeepRecent)`
   - 保留的最近 tool_result：`toolResultPositions.slice(-this.microKeepRecent)`
4. **深拷贝消息**：`messages.map(msg => ({ ...msg, content: [...msg.content] }))`
5. **替换旧 tool_result**：
   - 对每个需要替换的位置，将 `ToolResultContent.content` 替换为占位符
   - 占位符格式：`[tool_result for ${block.toolUseId} has been compacted]`
   - 保留其他字段（`toolUseId`、`isError` 等）不变
6. **统计压缩数**：每替换一个，`compactedCount++`

### 设计考量

- **零 API 调用**：纯文本替换，不调用 LLM
- **保留 toolUseId**：占位符中包含原始 ID，LLM 可以通过重新调用工具获取内容
- **仅替换内容**：不删除消息或 content block，保持消息结构完整
- **按位置而非时间**：使用消息中的位置顺序，与时间顺序一致

参考实现（Claude Code `microCompact`）：
- 两种触发路径：基于时间间隔（60 分钟）和基于缓存计数
- 时间路径：直接清除内容
- 缓存路径：使用 API `cache_edits`（旧路径已移除）
- 保留最近 N 个完整 tool_result
- 维护独立的 `readFileState`：未变更文件的重复读取返回 `FILE_UNCHANGED_STUB`
- 压缩后恢复最近读取的文件内容（最多 5 文件，每文件 5K token，总计 50K token）

参考实现（learn-claude-code s08 `micro_compact`）：
- 保留最近 3 个完整的 tool_result
- 只替换内容长度 > 120 字符的旧 tool_result
- 占位符：`[Earlier tool result compacted. Re-run if needed.]`

## 关键参数
- microKeepRecent: number  # 微压缩保留最近 tool_result 数，默认 3
- context.params.microKeepRecent: number  # 运行时可覆盖的保留数
- 占位符格式: string  # `[tool_result for ${toolUseId} has been compacted]`

## 失败模式
- microKeepRecent 设置为 0 → 所有 tool_result 被替换为占位符，LLM 完全无法参考历史工具结果
- microKeepRecent 设置过大 → 微压缩几乎不生效，保留过多完整内容
- tool_result 数量不超过 microKeepRecent → 不触发微压缩，`compactedCount = 0`
- 占位符替换后 LLM 需要旧结果 → 必须重新调用工具，增加额外 API 调用
- read_file 结果被压缩后 → LLM 可能需要重新读取文件，降低 prompt cache 命中率
- 深拷贝消息时 content 引用未完全隔离 → 修改拷贝可能影响原始数据（当前实现使用 `[...msg.content]` 浅拷贝 content 数组）