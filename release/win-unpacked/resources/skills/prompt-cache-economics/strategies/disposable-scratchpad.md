# 一次性草稿本

## 来源
- 源码文件：src/tools/AgentTool/runAgent.ts
- 关键函数：runAgent() 中的消息处理逻辑

## 核心逻辑
保持中间工作空间一次性使用，仅将最终结果持久化回上下文。源码中的实现：1) agentMessages 数组收集子智能体的所有消息，在 extractResultText() 提取结果后立即清空（agentMessages.length = 0）释放内存；2) 分叉技能的 executeForkedSkill() 同样在提取结果文本后释放消息数组；3) clearInvokedSkillsForAgent() 在 finally 中清理技能内容状态；4) isRecordableMessage() 过滤掉 StreamEvent 和 TombstoneMessage，仅记录有意义的消息类型。中间推理过程不持久化到主上下文。

## 关键参数
- extractResultText: Function  # 从消息流提取最终结果文本
- agentMessages.length = 0  # 提取后立即释放内存
- clearInvokedSkillsForAgent: Function  # 清理技能内容状态

## 失败模式
- 消息未释放导致内存泄漏（长时间运行的分叉技能）
- 中间推理意外持久化到主上下文
- 工具使用结果在不需要时保留（preserveToolUseResults 误用）
