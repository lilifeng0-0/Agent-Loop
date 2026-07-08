# 记录层次结构

## 来源
- 源码文件：src/tools/AgentTool/runAgent.ts
- 关键函数：runAgent(), recordSidechainTranscript(), writeAgentMetadata()

## 核心逻辑
层次结构记录贯穿智能体整个生命周期：

1. **Perfetto 层次跟踪**：
   - registerPerfettoAgent(agentId, agentType, parentId) 注册
   - parentId = toolUseContext.agentId ?? getSessionId()
   - unregisterPerfettoAgent(agentId) 在 finally 中注销

2. **转录记录**：
   - isRecordableMessage() 过滤可记录的消息类型
   - recordSidechainTranscript() 记录侧链转录（支持恢复连续性）
   - transcriptSubdir 分组相关智能体转录

3. **元数据写入**：
   - writeAgentMetadata() 持久化智能体形状信息
   - 包含：agentType, model, worktreePath, description

4. **进度回调**：
   - onQueryProgress() 在每个 query() yield 时触发
   - 检测长时间单块流（如 thinking）的活跃性

## 关键参数
- agentId: AgentId  # 智能体唯一标识
- parentId: string  # 父智能体/会话 ID
- transcriptSubdir?: string  # 转录分组子目录
- isRecordableMessage(): boolean  # 消息是否可记录
- onQueryProgress?: () => void  # 进度回调

## 失败模式
- 转录写入失败 → 不影响智能体执行
- Perfetto 跟踪未启用 → 跳过注册/注销
- 侧链转录丢失 → 恢复连续性受影响
