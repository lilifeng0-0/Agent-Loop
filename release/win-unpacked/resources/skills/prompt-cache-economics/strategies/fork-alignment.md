# 分叉对齐

## 来源
- 源码文件：src/tools/AgentTool/forkSubagent.ts
- 关键函数：buildForkedMessages()、FORK_AGENT 定义

## 核心逻辑
当分叉必须共享缓存时，使工具、模型和思考参数与父请求完全对齐。FORK_AGENT 定义：tools: ['*'] 配合 useExactTools 使分叉子智能体接收父精确工具池；model: 'inherit' 保持父模型以维持上下文长度对等；permissionMode: 'bubble' 将权限提示浮出到父终端。buildForkedMessages() 确保字节一致性：1) 克隆父 assistant 消息保留所有内容块；2) 所有 tool_result 使用相同占位符文本（FORK_PLACEHOLDER_RESULT）；3) 仅最终指令文本块因智能体而异。系统提示通过 toolUseContext.renderedSystemPrompt 传递已渲染字节，而非重新调用 getSystemPrompt()（避免 GrowthBook 冷→暖差异破坏缓存）。

## 关键参数
- FORK_AGENT.tools: ['*']  # 使用父完整工具池
- FORK_AGENT.model: 'inherit'  # 继承父模型
- FORK_AGENT.permissionMode: 'bubble'  # 权限提示浮出到父
- renderedSystemPrompt: bytes  # 传递已渲染字节而非重新生成

## 失败模式
- 重新调用 getSystemPrompt() 导致 GrowthBook 值变化破坏缓存
- 占位符文本不一致导致前缀不匹配
- 递归分叉：fork 子智能体保留 Agent 工具但必须拒绝再次分叉
