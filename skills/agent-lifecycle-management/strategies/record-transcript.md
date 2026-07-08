# 记录转录

## 来源
- 源码文件：src/tools/AgentTool/runAgent.ts
- 关键函数：isRecordableMessage()、recordSidechainTranscript()、writeAgentMetadata()

## 核心逻辑
在 query() 生成器循环中，isRecordableMessage() 过滤可记录的消息类型（assistant、user、progress、system compact_boundary），排除 StreamEvent 和 TombstoneMessage。可记录消息通过 recordSidechainTranscript() 写入转录。writeAgentMetadata() 持久化智能体元数据（agentType、description、worktreePath 等）以支持恢复流程。progress 消息实时记录。ant-only 环境下记录 API 调用路径用于调试。

## 关键参数
- isRecordableMessage: type guard  # 过滤 assistant/user/progress/compact_boundary
- recordSidechainTranscript: Function  # 转录写入
- writeAgentMetadata: Function  # 元数据持久化
- preserveToolUseResults: boolean  # 保留工具结果用于可查看转录

## 失败模式
- 转录写入失败：磁盘空间不足或权限问题
- 元数据不完整：恢复时缺少 worktreePath 或 description
- 消息过滤遗漏：TombstoneMessage 被错误记录导致转录损坏
