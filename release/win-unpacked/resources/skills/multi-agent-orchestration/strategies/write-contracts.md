# 编写合约

## 来源
- 源码文件：src/tools/AgentTool/built-in/verificationAgent.ts, src/tools/AgentTool/loadAgentsDir.ts
- 关键类型：BuiltInAgentDefinition, AgentDefinition

## 核心逻辑
智能体合约通过 AgentDefinition 类型定义，包含以下关键字段：

1. **目标定义**：
   - agentType: string  # 智能体类型标识
   - whenToUse: string  # 何时使用的描述
   - getSystemPrompt: () => string  # 系统提示词生成函数

2. **工具白名单**：
   - disallowedTools: string[]  # 禁止使用的工具
   - 例：verification 禁止 Agent, ExitPlanMode, FileEdit, FileWrite, NotebookEdit

3. **模型选择**：
   - model: ModelAlias | 'inherit'  # 模型选择或继承父级

4. **同步/异步行为**：
   - background: boolean  # 是否后台运行
   - color: string  # UI 显示颜色

5. **权限策略**：
   - permissionMode?: PermissionMode  # 智能体特定权限模式
   - source: 'built-in' | string  # 来源标识

6. **关键系统提醒**：
   - criticalSystemReminder_EXPERIMENTAL: string  # 关键约束提醒

## 关键参数
- agentType: string  # 如 'verification', 'Explore', 'Plan'
- disallowedTools: string[]  # 禁止工具列表
- background: boolean  # 后台运行标志
- model: ModelAlias  # 模型选择
- omitClaudeMd: boolean  # 是否省略 CLAUDE.md
- skills: string[]  # 预加载技能列表
- mcpServers: McpServerSpec[]  # MCP 服务器规格
- hooks: HookDefinition[]  # frontmatter 钩子

## 失败模式
- 合约缺少必要字段 → 类型系统保证
- disallowedTools 与 allowedTools 冲突 → disallowedTools 优先
- 智能体来源不可信 → pluginOnly 策略限制
