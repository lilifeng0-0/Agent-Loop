# 评估拒绝和询问

## 来源
- 源码文件：src/utils/permissions/permissions.ts
- 关键函数：checkRuleBasedPermissions(), getDenyRuleForTool(), getAskRuleForTool(), toolMatchesRule()

## 核心逻辑
基于规则的权限评估在 checkRuleBasedPermissions() 中执行：
1. **工具级匹配**：toolMatchesRule() 检查工具名是否匹配规则
   - 规则无 ruleContent → 匹配整个工具
   - MCP 工具通过 mcp__server__tool 全限定名匹配
   - MCP 服务器级规则：`mcp__server1` 匹配 `mcp__server1__tool1`
   - 通配符：`mcp__server1__*` 匹配服务器1的所有工具

2. **优先级**：deny > ask > allow（在 resolveHookPermissionDecision 中强制执行）

3. **Agent 特定拒绝**：getDenyRuleForAgent() 支持 `Agent(agentType)` 语法

## 关键参数
- context.alwaysDenyRules: Record<PermissionRuleSource, string[]>  # 拒绝规则
- context.alwaysAskRules: Record<PermissionRuleSource, string[]>  # 询问规则
- context.alwaysAllowRules: Record<PermissionRuleSource, string[]>  # 允许规则
- rule.ruleValue.toolName: string  # 规则工具名
- rule.ruleValue.ruleContent: string | undefined  # 规则内容（如命令前缀）

## 失败模式
- MCP 工具名在 skip-prefix 模式下可能与内置工具名冲突 → 使用 getToolNameForPermissionCheck 区分
- Agent 拒绝规则 `Agent(Explore)` 阻止特定子智能体
- 规则内容为 undefined 表示匹配整个工具（最宽泛）
