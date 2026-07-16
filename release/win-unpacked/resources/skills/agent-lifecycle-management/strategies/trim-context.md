# 修剪上下文

## 来源
- 源码文件：src/tools/AgentTool/runAgent.ts
- 关键函数：runAgent() 中上下文修剪逻辑（第389-410行）

## 核心逻辑
按智能体类型修剪继承的上下文以减少 token 消耗。1) omitClaudeMd：只读智能体（Explore/Plan）丢弃 CLAUDE.md 内容，节省约 5-15 Gtok/周，受 tengu_slim_subagent_claudemd 特性开关控制，但保留显式 override.userContext；2) omitGitStatus：Explore 和 Plan 智能体丢弃父会话的 gitStatus（高达 40KB 的过期数据），如需 git 信息可自行运行 git status 获取最新数据。文件状态缓存：分叉上下文时克隆父缓存，否则创建新的有大小限制的缓存。

## 关键参数
- shouldOmitClaudeMd: boolean  # agentDefinition.omitClaudeMd && 特性开关
- omitGitStatus: boolean  # agentType === 'Explore' || 'Plan'
- READ_FILE_STATE_CACHE_SIZE: number  # 文件状态缓存大小限制
- cloneFileStateCache: Function  # 分叉时克隆父缓存

## 失败模式
- 过度修剪：移除了任务关键信息导致智能体无法完成工作
- 特性开关冷启动：GrowthBook 值未加载时默认行为可能不一致
- 缓存不一致：克隆的文件状态缓存与父状态不同步
