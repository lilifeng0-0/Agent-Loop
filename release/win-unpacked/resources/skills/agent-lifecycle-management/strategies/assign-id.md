# 分配智能体 ID

## 来源
- 源码文件：src/tools/AgentTool/runAgent.ts
- 关键函数：runAgent()（第248行起）

## 核心逻辑
通过 `createAgentId()` 或 `override.agentId` 生成唯一智能体标识。使用 `getAgentModel()` 解析模型，支持智能体定义的 model 字段、调用者传入的 model 别名和父会话主循环模型三级回退。通过 `setAgentTranscriptSubdir()` 将转录路由到分组子目录（如 workflows/<runId>）。在 Perfetto 跟踪中注册智能体层级关系。

## 关键参数
- agentId: string  # 唯一标识，优先使用 override.agentId
- resolvedAgentModel: ModelAlias  # 三级回退：agentDefinition.model > 调用者model > 主循环model
- transcriptSubdir: string  # 转录分组子目录路径

## 失败模式
- 模型解析失败：agentDefinition.model 指定不存在的别名
- 转录目录冲突：多个智能体使用相同 transcriptSubdir
- Perfetto 注册泄漏：智能体结束但未注销跟踪
