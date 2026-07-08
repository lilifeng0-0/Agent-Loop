# Compression Skill

## ID
compression

## Version
1

## Description
管理对话上下文窗口，防止超出 token 限制。执行顺序：便宜先跑，昂贵后跑。

## Strategy

### 决策逻辑
1. token < 50% 限制 → 不压缩
2. token 50-80% 限制 → budget + snip（零 API 调用）
3. token > 80% 限制 → + micro compact（零 API 调用）
4. token 超限 → + auto compact（1 次 LLM 调用）
5. API 返回 prompt-too-long → reactive compact（紧急）

### 参数
- budgetThreshold: 30000  # 工具结果持久化阈值
- snipKeepHead: 3          # 裁剪时保留头部消息数
- snipKeepTail: 47         # 裁剪时保留尾部消息数
- microKeepRecent: 3       # 微压缩保留最近 tool_result 数
- autoCompactThreshold: 0.8  # 自动压缩触发比例
- maxRetries: 3            # reactive compact 最大重试次数

## Sub-Resources
- strategies/budget.md
- strategies/snip.md
- strategies/micro-compact.md
- strategies/auto-compact.md
- strategies/reactive-compact.md