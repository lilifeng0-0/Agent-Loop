# 决定委派

## 来源
- 源码文件：src/tools/AgentTool/runAgent.ts, src/tools/AgentTool/AgentTool.tsx
- 关键函数：runAgent(), resolveAgentTools()

## 核心逻辑
委派决策通过 AgentDefinition 合约和工具解析实现：

1. **智能体合约定义委派范围**：
   - disallowedTools: 禁止使用的工具列表（如 verification 禁止 FileEdit/FileWrite）
   - availableTools: 预计算的工具池（由 AgentTool.tsx 计算）
   - allowedTools: 替换所有会话允许规则（防止父级授权泄漏）

2. **工具解析**（resolveAgentTools）：
   - 根据 agentDefinition 过滤可用工具
   - useExactTools 时直接使用 availableTools（fork 子智能体路径）
   - 否则通过 resolveAgentTools() 按智能体定义过滤

3. **模型选择**：getAgentModel() 解析智能体模型（可继承父级或指定）

## 关键参数
- agentDefinition.disallowedTools: string[]  # 禁止工具列表
- availableTools: Tools  # 预计算工具池
- allowedTools?: string[]  # 替换会话允许规则
- useExactTools?: boolean  # 使用精确工具（fork 路径）
- agentDefinition.model: ModelAlias  # 智能体模型
- maxTurns?: number  # 最大轮次

## 失败模式
- 父级允许规则泄漏到子智能体 → allowedTools 替换会话规则
- Agent/REPL 在 acceptEdits 快速路径中绕过分类器 → 显式排除
- 工具循环依赖 → availableTools 由调用方预计算
