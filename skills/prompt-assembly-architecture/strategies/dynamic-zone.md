# 动态区域

## 来源
- 源码文件：src/constants/prompts.ts
- 关键函数：getSystemPrompt() 中的 dynamicSections 数组

## 核心逻辑
动态区域包含边界后的所有每轮可能变化的内容：

```typescript
const dynamicSections = [
  systemPromptSection('session_guidance', ...),  // 会话引导
  systemPromptSection('memory', ...),             // 内存
  systemPromptSection('ant_model_override', ...), // ant 模型覆盖
  // ... 更多动态部分
]
```

动态部分包括：
1. **session_guidance**：会话特定引导（工具使用、技能发现、验证智能体）
2. **memory**：loadMemoryPrompt() 加载的用户记忆
3. **ant_model_override**：ant 用户的模型覆盖配置
4. **language**：语言偏好设置
5. **output_style**：输出风格配置
6. **mcp_instructions**：MCP 服务器指令（或 mcp_instructions_delta）
7. **env_details**：环境详情（工作目录、操作系统等）
8. **scratchpad**：草稿本指令

## 关键参数
- systemPromptSection(id, factory)  # 注册动态部分
- DANGEROUS_uncachedSystemPromptSection()  # 未缓存的部分
- resolveSystemPromptSections()  # 解析所有部分
- isMcpInstructionsDeltaEnabled()  # MCP 指令增量模式

## 失败模式
- 动态部分误放边界前 → 缓存碎片化（2^N 哈希变体）
- 部分依赖顺序错误 → resolveSystemPromptSections 处理
- 条件部分未注册 → systemPromptSection 自动处理 null
