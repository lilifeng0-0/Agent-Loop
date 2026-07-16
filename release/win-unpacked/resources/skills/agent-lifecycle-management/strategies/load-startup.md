# 加载启动资源

## 来源
- 源码文件：src/tools/AgentTool/runAgent.ts
- 关键函数：initializeAgentMcpServers()、技能预加载逻辑、钩子注册逻辑

## 核心逻辑
启动资源按顺序加载：1) executeSubagentStartHooks() 执行 SubagentStart 钩子，收集 additionalContexts 作为用户消息注入；2) registerFrontmatterHooks() 注册智能体 frontmatter 定义的钩子（isAgent=true 将 Stop 转为 SubagentStop），受 pluginOnly 策略约束；3) 预加载技能：从 agentDefinition.skills 解析技能名（支持精确匹配、插件前缀匹配、后缀匹配），并发加载技能内容作为初始消息；4) initializeAgentMcpServers() 初始化智能体特定的 MCP 服务器（字符串引用共享客户端，内联定义新建客户端），合并到父客户端列表。

## 关键参数
- agentDefinition.mcpServers: ScopedMcpServerConfig[]  # 智能体特定 MCP 配置
- agentDefinition.skills: string[]  # 预加载技能名列表
- agentDefinition.hooks: object  # frontmatter 钩子定义
- isNewlyCreated: boolean  # 区分内联定义和引用的 MCP 客户端

## 失败模式
- 技能名解析失败：技能不存在时仅警告不阻塞启动
- MCP 服务器连接失败：单个服务器失败不阻塞其他服务器
- pluginOnly 策略阻止非管理员智能体的 MCP 和钩子加载
