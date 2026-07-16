# 硬预算

## 来源
- 源码文件：src/tools/SkillTool/prompt.ts
- 关键函数：formatCommandsWithinBudget()、getCharBudget()

## 核心逻辑
对技能列表设置硬预算，使发现文本不消耗主要任务预算。预算计算：contextWindowTokens × CHARS_PER_TOKEN(4) × SKILL_BUDGET_CONTEXT_PERCENT(0.01)，默认 8000 字符。截断策略：1) 先尝试完整描述；2) 超预算时分区：bundled 技能永远不截断，非 bundled 技能按剩余预算均分描述长度；3) maxDescLen < MIN_DESC_LENGTH(20) 时非 bundled 仅显示名称；4) 每个条目硬上限 MAX_LISTING_DESC_CHARS(250) 字符。环境变量 SLASH_COMMAND_TOOL_CHAR_BUDGET 可覆盖预算。

## 关键参数
- SKILL_BUDGET_CONTEXT_PERCENT: 0.01  # 上下文窗口的 1%
- DEFAULT_CHAR_BUDGET: 8000  # 默认字符预算
- MAX_LISTING_DESC_CHARS: 250  # 单条目描述上限
- MIN_DESC_LENGTH: 20  # 低于此值仅显示名称

## 失败模式
- 技能数量过多导致描述被截断为仅名称
- bundled 技能占用过多预算挤压非 bundled 技能
- 预算计算未考虑换行符开销
