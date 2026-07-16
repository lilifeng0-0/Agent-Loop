# 预加载技能

## 来源
- 源码文件：src/tools/AgentTool/runAgent.ts
- 关键函数：runAgent(), initializeAgentMcpServers()

## 核心逻辑
预加载在智能体执行前完成，包含三个子系统：

1. **技能预加载**（agentDefinition.skills）：
   - resolveSkillName() 多策略解析：精确匹配 → 插件前缀匹配 → 后缀匹配
   - 仅加载 prompt 类型的技能（type === 'prompt'）
   - 并发加载所有技能内容（Promise.all）
   - 失败降级：未找到的技能仅警告，不阻止启动

2. **Frontmatter 钩子注册**：
   - registerFrontmatterHooks() 注册智能体作用域的钩子
   - isAgent=true 转换 Stop 钩子为 SubagentStop
   - pluginOnly 策略：仅管理员信任的智能体允许注册

3. **智能体特定 MCP 服务器**（initializeAgentMcpServers）：
   - 字符串引用：复用已有 MCP 配置（共享客户端）
   - 内联定义：创建新连接（独立清理）
   - pluginOnly 策略：用户控制的智能体跳过 frontmatter MCP

## 关键参数
- agentDefinition.skills: string[]  # 预加载技能列表
- agentDefinition.hooks: HookDefinition[]  # frontmatter 钩子
- agentDefinition.mcpServers: McpServerSpec[]  # MCP 服务器规格
- isRestrictedToPluginOnly('mcp'): boolean  # MCP 插件限制
- isSourceAdminTrusted(source): boolean  # 来源是否管理员信任

## 失败模式
- 技能未找到 → 警告并跳过
- 技能非 prompt 类型 → 警告并跳过
- MCP 服务器连接失败 → 警告并跳过
- pluginOnly 限制 → 用户智能体的 frontmatter MCP 被跳过
