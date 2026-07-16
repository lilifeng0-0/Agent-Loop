# 分叉执行

## 来源
- 源码文件：src/tools/SkillTool/SkillTool.ts
- 关键函数：executeForkedSkill()（第122行起）

## 核心逻辑
分叉技能在隔离子智能体中执行，有完整的生命周期管理。源码中的实现：1) prepareForkedCommandContext() 准备分叉上下文（modifiedGetAppState、baseAgent、promptMessages、skillContent）；2) 合并 command.effort 到 agentDefinition；3) 通过 runAgent() 运行子智能体，收集所有消息到 agentMessages；4) 实时流式传输进度：检测消息中的 tool_use/tool_result 内容，通过 onProgress 回调报告；5) extractResultText() 提取最终结果文本；6) finally 中 clearInvokedSkillsForAgent() 释放技能内容状态。分叉技能有自己的 agentId，独立于主会话运行。

## 关键参数
- agentId: AgentId  # 分叉子智能体独立 ID
- isAsync: false  # 分叉技能同步运行
- querySource: 'agent:custom'  # 查询来源标记
- onProgress: ToolCallProgress  # 进度回调

## 失败模式
- 子智能体执行异常未捕获
- 进度回调丢失导致 UI 无响应
- 技能内容状态未清理导致内存泄漏
