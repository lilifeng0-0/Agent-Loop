# 列表预算

## 来源
- 源码文件：src/tools/SkillTool/prompt.ts
- 关键函数：formatCommandsWithinBudget()、getCharBudget()

## 核心逻辑
对列表文本设置硬限制，使技能发现保持足够便宜。预算计算：contextWindowTokens × 4(chars/token) × 0.01(1%)，默认 8000 字符。截断策略分三级：1) 完整描述：计算所有条目总字符数，若在预算内直接返回；2) 分区截断：bundled 技能（source === 'bundled'）永远保留完整描述，非 bundled 技能按剩余预算均分 maxDescLen；3) 极端情况：maxDescLen < 20 时非 bundled 仅显示名称。环境变量 SLASH_COMMAND_TOOL_CHAR_BUDGET 可覆盖。遥测记录截断模式（names_only / description_trimmed）。

## 关键参数
- SKILL_BUDGET_CONTEXT_PERCENT: 0.01  # 上下文窗口的 1%
- DEFAULT_CHAR_BUDGET: 8000  # 默认字符预算
- MAX_LISTING_DESC_CHARS: 250  # 单条目描述上限
- MIN_DESC_LENGTH: 20  # 低于此值仅显示名称
- SLASH_COMMAND_TOOL_CHAR_BUDGET: env  # 环境变量覆盖

## 失败模式
- 技能过多导致非 bundled 仅显示名称，匹配质量下降
- bundled 技能描述过长挤压非 bundled 预算
- 预算计算未考虑换行符和前缀开销
