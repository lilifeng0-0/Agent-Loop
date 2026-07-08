# 压缩顺序

## 来源
- 源码文件：src/services/compact/ (compact.ts, microCompact.ts, autoCompact.ts, sessionMemoryCompact.ts)
- 关键函数：compact(), microCompact(), autoCompact()

## 核心逻辑
压缩系统按成本递增的顺序分层执行：
1. **snip**：移除冗余历史（最便宜）
2. **microcompact**：局部缩小工具结果（apiMicrocompact.ts 提供API驱动的微压缩）
3. **context collapse**：投射更轻的上下文视图（classifyMcpToolForCollapse 分类MCP工具结果）
4. **autocompact**：全局摘要（最昂贵，调用模型生成摘要）

压缩提示词（prompt.ts）包含三种模式：
- BASE_COMPACT_PROMPT：完整对话摘要
- PARTIAL_COMPACT_PROMPT：仅摘要最近消息
- PARTIAL_COMPACT_UP_TO_PROMPT：摘要到某点的对话

## 关键参数
- NO_TOOLS_PREAMBLE：禁止工具调用的前导指令
- DETAILED_ANALYSIS_INSTRUCTION：分析阶段的指令
- formatCompactSummary()：剥离 <analysis> 标签，格式化 <summary>
- getCompactUserSummaryMessage()：生成恢复消息
- customInstructions：自定义压缩指令

## 失败模式
- 压缩顺序错误 → 可能丢失本可保留的细节
- 模型在压缩时调用工具 → NO_TOOLS_PREAMBLE 阻止（maxTurns:1 时拒绝工具调用浪费轮次）
- 摘要丢失关键代码片段 → 提示词要求包含完整代码片段
