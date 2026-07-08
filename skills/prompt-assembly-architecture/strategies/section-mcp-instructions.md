# MCP Instructions Section

## 来源
- 源码文件：src/constants/prompts.ts
- 源函数：`getMcpInstructionsSection(mcpClients)` + `getMcpInstructions(mcpClients)`
- 缓存区域：动态区（BOUNDARY 之后），且使用 `DANGEROUS_uncachedSystemPromptSection` 标记（MCP 服务器在轮次间可能连接/断开，会破坏提示词缓存）

## 提示词原文

# MCP Server Instructions

The following MCP servers have provided instructions for how to use their tools and resources:

## ${client.name}
${client.instructions}

[... 对每个有 instructions 的已连接 MCP 服务器重复上述格式 ...]

## 变量说明
- `${client.name}`：MCP 服务器名称（来自 `ConnectedMCPServer.name`）
- `${client.instructions}`：MCP 服务器提供的指令文本（来自 `ConnectedMCPServer.instructions`）
- `mcpClients`：MCP 服务器连接列表（类型为 `MCPServerConnection[]`）

## 条件分支
- **无 MCP 客户端**：`getMcpInstructionsSection` 返回 null，Section 不包含在系统提示词中
- **无已连接客户端有 instructions**：`getMcpInstructions` 返回 null，Section 不包含在系统提示词中
- **MCP Delta 启用**（`isMcpInstructionsDeltaEnabled()`）：此 Section 被跳过，改为通过 `mcp_instructions_delta` 附件传递（避免每次重新计算破坏提示词缓存）

## Feature Gate
- `isMcpInstructionsDeltaEnabled()`：启用后此 Section 不再通过系统提示词传递，改用持久化的 delta 附件机制

## 设计意图
- 将 MCP 服务器提供的自定义指令注入系统提示词，使 LLM 了解如何使用各服务器的工具和资源
- 使用 `DANGEROUS_uncachedSystemPromptSection` 标记，因为 MCP 服务器可能在会话中途连接/断开
- 当 MCP Delta 功能启用时，改用附件机制传递指令，避免每次重新计算导致提示词缓存失效
- 每个 MCP 服务器的指令以 Markdown 二级标题分隔，便于 LLM 识别不同服务器的指导