# 跟踪使用

## 来源
- 源码文件：src/tools/SkillTool/SkillTool.ts
- 关键函数：SkillTool.call()、executeForkedSkill() 中的遥测逻辑

## 核心逻辑
跟踪使用、发现来源和执行上下文。源码中的遥测事件 tengu_skill_tool_invocation 记录：1) command_name：内置/捆绑/官方技能用原名，自定义用 'custom'（隐私保护）；2) _PROTO_skill_name：未脱敏的完整技能名（PII 标记，路由到特权 BQ 列）；3) execution_context：'inline' 或 'fork'；4) invocation_trigger：'nested-skill'（queryDepth > 0）或 'claude-proactive'；5) query_depth：嵌套深度；6) was_discovered：是否通过技能搜索发现；7) 插件信息：plugin_name、plugin_repository、marketplace（第三方脱敏为 'third-party'）。recordSkillUsage() 记录使用频率用于排名。

## 关键参数
- command_name: string  # 脱敏技能名
- execution_context: 'inline' | 'fork'  # 执行模式
- invocation_trigger: 'claude-proactive' | 'nested-skill'  # 触发来源
- was_discovered: boolean  # 是否通过搜索发现
- query_depth: number  # 嵌套深度

## 失败模式
- 自定义技能名泄漏到公开遥测（未脱敏）
- 嵌套技能深度未正确追踪
- 插件信息脱敏不完整
