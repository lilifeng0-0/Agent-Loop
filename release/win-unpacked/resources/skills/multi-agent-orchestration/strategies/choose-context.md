# 选择上下文策略

## 来源
- 源码文件：src/tools/AgentTool/runAgent.ts
- 关键函数：runAgent()

## 核心逻辑
上下文策略在 runAgent() 中根据智能体类型动态选择：

1. **完整分叉**（forkContextMessages 提供）：
   - cloneFileStateCache() 克隆文件状态缓存
   - filterIncompleteToolCalls() 过滤不完整的工具调用
   - 初始消息 = contextMessages + promptMessages

2. **精简分叉**（只读智能体优化）：
   - Explore/Plan 智能体：丢弃 gitStatus（~40KB 过时数据）
   - omitClaudeMd 智能体：丢弃 claudeMd（节省 5-15 Gtok/周）
   - 受 tengu_slim_subagent_claudemd feature flag 控制

3. **仅任务提示**：无 forkContextMessages 时仅使用 promptMessages

## 关键参数
- forkContextMessages?: Message[]  # 父上下文消息
- agentDefinition.omitClaudeMd: boolean  # 是否省略 CLAUDE.md
- agentDefinition.agentType: string  # 智能体类型
- READ_FILE_STATE_CACHE_SIZE  # 文件状态缓存大小
- tengu_slim_subagent_claudemd: boolean  # 精简子智能体 feature flag

## 失败模式
- 不完整工具调用混入上下文 → filterIncompleteToolCalls 过滤
- gitStatus 在 Explore/Plan 中浪费 token → 自动丢弃
- claudeMd 在只读智能体中无用 → omitClaudeMd 标记省略
