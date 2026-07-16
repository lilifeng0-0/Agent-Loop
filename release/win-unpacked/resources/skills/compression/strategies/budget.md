# Budget 策略

## 来源
- 源码文件：src/skills/compression.ts
- 关键函数：applyBudget(), loadParams()

## 核心逻辑
Budget 策略是压缩管线中最先执行的策略（零 API 调用），负责截断过长的工具结果，防止单个 tool_result 占用过多上下文空间。

### 触发条件

当 token 使用比例 `ratio >= 0.5`（即达到上下文窗口的 50%）时，budget 策略被触发。

### 截断流程

1. **遍历消息列表**：对每条消息的每个 content block 进行检查
2. **识别 tool_result**：只处理 `block.type === 'tool_result'` 的内容块
3. **长度判断**：如果 `toolResult.content.length > this.budgetThreshold`（默认 30000 字符），触发截断
4. **截断算法**：
   - 计算头部保留长度：`Math.floor(this.budgetThreshold * 0.4)`（40%，即 12000 字符）
   - 计算尾部保留长度：`Math.floor(this.budgetThreshold * 0.4)`（40%，即 12000 字符）
   - 截断标记：`'\n...[truncated by budget strategy]...\n'`
   - 组装结果：`head + marker + tail`
5. **替换原内容**：截断后的 `ToolResultContent` 替换原始内容，保留其他字段不变
6. **统计截断数**：每截断一个 tool_result，`truncatedCount++`

### 执行顺序

Budget 必须在 snip 和 micro-compact 之前执行。原因：
- micro-compact 会将旧的 tool_result 替换为占位符
- budget 必须在占位符替换之前执行，才能截断完整内容
- 这与 Claude Code 源码中 `applyToolResultBudget` 排在 `snipCompact` 之前的逻辑一致

参考实现（Claude Code `tool_result_budget`）：
- 阈值：200,000 字符（`toolLimits.ts:49`）
- 超过阈值的结果持久化到 `.task_outputs/tool-results/`
- 上下文中保留 `<persisted-output>` 标记 + 2000 字符预览
- FileRead 特殊处理：设为 `Infinity`，防止无限持久化循环

参考实现（learn-claude-code s08）：
- 阈值：200KB 字符
- 按大小排序，从最大的开始持久化
- 持久化后重新计算总量，直到低于阈值

## 关键参数
- budgetThreshold: number  # 工具结果持久化阈值（字符数），默认 30000
- preserveHead: number  # 截断时保留头部比例 0.4（40%）
- preserveTail: number  # 截断时保留尾部比例 0.4（40%）
- truncationMarker: string  # 截断标记，默认 '\n...[truncated by budget strategy]...\n'
- context.params.budgetThreshold: number  # 运行时可覆盖的阈值

## 失败模式
- budgetThreshold 设置过小 → 大量 tool_result 被截断，丢失关键信息
- budgetThreshold 设置过大 → 截断策略形同虚设，大结果仍占用过多上下文
- 截断恰好切断了关键数据（如 JSON 中间部分）→ LLM 可能误解截断后的内容
- 所有 tool_result 都很短 → budget 策略不生效，`truncatedCount = 0`，不记入 `stats.strategies`
- 截断后总 token 仍超限 → 需要后续策略（snip、micro-compact、auto-compact）继续压缩