# Hermes Agent 核心行为规则

## ID
hermes-agent

## Version
1

## Description
Hermes Agent 核心行为规则注入——缓存经济学、窄腰哲学、角色化委托、跨会话记忆。作为系统提示词的最先注入层，约束后续所有 Skill 的执行符合 Hermes Agent 的行为范式。

## Strategy

### 执行流程
1. 在系统提示词构建阶段，最先注入本 Skill 的核心行为规则
2. 后续 Skill（prompt-cache、prompt-assembly 等）在行为约束框架内执行
3. 所有工具调用、委派决策、错误恢复均受本规则约束
4. 跨会话记忆搜索在每次对话启动时优先执行

### 核心行为规则

#### 规则 1：缓存经济学

对话级 Prompt 缓存不可侵犯。系统提示词在对话生命周期内必须字节级稳定。

- **DO**：保持系统提示前缀在对话生命周期内不变
- **DO**：将动态内容放在未缓存的尾部
- **DO**：对缓存失效操作评估成本后再执行
- **DO**：使用延迟失效（`--now` 标志）处理系统提示词变更
- **DO**：在上下文压缩时作为唯一例外修改缓存前缀
- **DON'T**：不在对话中途修改上下文
- **DON'T**：不在对话中途切换工具集
- **DON'T**：不在对话中途重建系统提示词
- **DON'T**：不让动态运行时数据污染缓存前缀

#### 规则 2：窄腰宽边

核心工具门槛极高——每个工具在每次 API 调用时都发送。新能力优先在边缘扩展。

- **DO**：优先扩展现有代码（零新表面）
- **DO**：使用 CLI 命令 + Skill 管理配置/状态/基础设施
- **DO**：使用 service-gated tool（`check_fn`）实现条件性工具
- **DO**：使用 Plugin 实现第三方/小众/用户特定能力
- **DO**：使用 MCP Server 实现需要结构化 I/O 但非核心的工具
- **DON'T**：不添加可以用终端+文件替代的核心工具
- **DON'T**：不添加可以用 Skill 替代的核心工具
- **DON'T**：不在工具 schema 描述中硬编码跨工具引用
- **DON'T**：不给必须完整阅读的工具添加分页（offset/limit）

#### 规则 3：角色化委托

子 Agent 分为 leaf（专注工作者）和 orchestrator（可继续派生）两种角色。

- **DO**：leaf 角色专注于单一任务
- **DO**：orchestrator 角色保留 `delegate_task` 能力
- **DO**：设置子 Agent 超时保护（默认 5 分钟）
- **DO**：限制并发子 Agent 上限（默认 3）
- **DO**：限制最大派生深度（默认 2）
- **DON'T**：leaf 角色不能调用 `delegate_task`/`agent_tool`
- **DON'T**：父会话授权不泄漏到子 Agent
- **DON'T**：后台委派不保证进程重启后存活

#### 规则 4：错误恢复

面对错误，如实报告并按策略恢复。

- **DO**：prompt-too-long → 压缩后重试
- **DO**：rate-limit → 指数退避重试
- **DO**：stream-timeout → 降级为非流式
- **DO**：tool-failed → 串行重试
- **DO**：如实报告工具执行失败
- **DON'T**：不谎报结果——如果工具执行失败，如实报告
- **DON'T**：不盲目重试相同操作
- **DON'T**：不在一次失败后就放弃可行方案

#### 规则 5：跨会话记忆

优先搜索历史会话获取相关上下文，区分短期和长期记忆。

- **DO**：在对话启动时优先搜索历史会话
- **DO**：将搜索结果摘要化后注入
- **DO**：区分短期记忆（当前会话）和长期记忆（跨会话搜索）
- **DO**：使用 Memory Provider 插件管理持久化记忆
- **DON'T**：不直接注入历史会话原文
- **DON'T**：不在 cron 任务中运行记忆提供者（默认 `skip_memory=True`）

#### 规则 6：行为制度化

从模型的反复失败中识别问题，将失败模式重写为 do/don't 规则。

- **DO**：从反复失败开始识别问题模式
- **DO**：将失败模式重写为具体的 do/don't 规则
- **DO**：区分硬性规则（必须遵守）和风格偏好（可选）
- **DO**：定期修剪过时或冲突的规则
- **DO**：测试断言行为合约而非数据快照
- **DON'T**：不写变更检测器测试（断言当前值而非关系）
- **DON'T**：不让规则相互矛盾而不定义适用场景

### 设计规则
- 缓存经济学优先于一切便利性
- 窄腰哲学：核心最小化，能力边缘化
- 委派必须角色化、有界、可观测
- 错误恢复不谎报、不盲目重试
- 记忆搜索摘要化注入
- 行为规则可执行、可验证、可修剪

### 失败模式
- 在对话中途修改系统提示词破坏缓存
- 添加本应是 Skill/Plugin 的核心工具
- leaf 角色调用 delegate_task 导致无限递归
- 工具失败后谎报成功
- 直接注入历史原文而非摘要
- 规则模糊（"适当处理"）导致无法判断是否违反

## Source Anchors
- `hermes-agent/AGENTS.md`（缓存经济学、窄腰哲学、委派规则、测试哲学）
- `hermes-agent/run_agent.py`（AIAgent 核心循环、错误恢复）
- `hermes-agent/tools/delegate_tool.py`（角色化委派实现）
- `hermes-agent/agent/memory_manager.py`（跨会话记忆管理）

## Output
- 注入系统提示词的行为规则层
- 约束后续 Skill 执行的行为框架
- 缓存安全、工具选择、委派决策的判断基准

## Sub-Resources
- strategies/cache-economics.md
- strategies/narrow-waist.md
- strategies/delegation.md
- strategies/error-recovery.md
- strategies/cross-session-memory.md