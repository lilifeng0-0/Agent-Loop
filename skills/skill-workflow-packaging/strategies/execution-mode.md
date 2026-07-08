# 执行模式

## 来源
- 源码文件：src/tools/SkillTool/SkillTool.ts
- 关键函数：SkillTool.call()（第580行起）

## 核心逻辑
根据 context 字段在行内和分叉执行之间选择。源码中的分支逻辑：1) 当 command.context === 'fork' 时，调用 executeForkedSkill() 在隔离子智能体中执行；2) 否则使用行内执行：通过 processPromptSlashCommand() 处理命令，将技能内容展开到当前对话中。行内执行提取 allowedTools 和 model 覆盖，直接在主会话中运行。分叉执行创建独立智能体，有自己的 token 预算和消息收集。两种模式都记录遥测事件（tengu_skill_tool_invocation），区分 execution_context: 'inline' vs 'fork'。

## 关键参数
- command.context: 'fork' | undefined  # 执行模式选择
- allowedTools: string[]  # 行内执行的允许工具列表
- model: ModelAlias  # 模型覆盖
- effort: number  # 工作量级别（分叉执行合并到 agentDefinition）

## 失败模式
- 行内执行技能内容过长挤占主上下文
- 分叉执行结果未正确提取回主会话
- model 覆盖不兼容导致 API 错误
