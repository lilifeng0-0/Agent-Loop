# 晚期数据

## 来源
- 源码文件：src/constants/prompts.ts、src/utils/api.ts
- 关键函数：getSystemPrompt() 中的 MCP 指令增量逻辑、splitSysPromptPrefix()

## 核心逻辑
将晚期变化的数据移入未缓存的尾部或增量附件。源码中的实现：1) MCP 指令：当 isMcpInstructionsDeltaEnabled() 时，不将 MCP 指令放入系统提示（会因 MCP 连接/断开而变化），而是通过 persisted mcp_instructions_delta attachments 按需注入；2) splitSysPromptPrefix() 将系统提示分为静态前缀（cacheScope='global'）和动态尾部（cacheScope=null），MCP 存在时降级为 org 级缓存；3) getSessionSpecificGuidanceSection() 包含运行时条件（hasAgentTool、isForkSubagentEnabled 等），必须放在边界后避免碎片化缓存；4) DANGEROUS_uncachedSystemPromptSection('mcp_instructions') 标记 MCP 指令为不缓存，因为 MCP 服务器在轮次间连接/断开。

## 关键参数
- isMcpInstructionsDeltaEnabled: boolean  # MCP 指令增量模式开关
- cacheScope: 'global' | 'org' | null  # 缓存范围
- DANGEROUS_uncachedSystemPromptSection: Function  # 标记不缓存段

## 失败模式
- MCP 服务器在轮次间连接/断开导致系统提示变化破坏缓存
- 运行时条件放在静态前缀中导致 2^N 哈希变体
- 增量附件未正确持久化导致恢复时丢失 MCP 指令
