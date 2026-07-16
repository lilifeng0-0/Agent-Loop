# 规范化输出

## 来源
- 源码文件：src/services/tools/toolExecution.ts
- 关键函数：addToolResult(), processToolResultBlock(), processPreMappedToolResultBlock()

## 核心逻辑
工具输出规范化在 addToolResult() 内完成：
1. 非MCP工具使用预映射块（preMappedBlock），避免重复映射
2. MCP工具从零映射（hooks可能修改了输出）
3. 通过 tool.mapToolResultToToolResultBlockParam() 将结果转为 API 格式
4. 构建 contentBlocks：tool_result 块 + 可选的 acceptFeedback + 可选的 contentBlocks（如粘贴图片）
5. 为图片生成顺序 imagePasteIds，确保每个图片有独立标签

## 关键参数
- toolUseResult: unknown  # 工具原始输出
- preMappedBlock?: ToolResultBlockParam  # 预映射结果块（非MCP工具）
- tool.maxResultSizeChars  # 结果大小限制
- acceptFeedback: string  # 用户批准时的反馈文本
- contentBlocks: ContentBlockParam[]  # 权限决策附带的额外内容块

## 失败模式
- MCP hooks 修改输出后 updatedMCPToolOutput 仅对 MCP 工具生效
- 非MCP工具跳过 MCP 输出修改路径
- 图片块必须放在顶层（tool_result 的 is_error 模式拒绝非文本内容）
