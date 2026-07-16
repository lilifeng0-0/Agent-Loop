# Multi-Agent Orchestration Skill

## ID
multi-agent-orchestration

## Version
1

## Description
设计、审查或操作具有角色专业化工作者、范围权限、分叉上下文、技能预加载、附加 MCP 连接和显式清理的多智能体系统。将多智能体系统视为受约束的生产系统而非松散的助手集合。在任何智能体开始工作之前，定义角色合约、上下文形状、权限、工具、MCP 访问、记录和清理。

## Strategy

### 执行流程
1. 决定哪些工作必须留在主关键路径上，哪些可以委派
2. 为每种智能体类型编写显式合约：目标、允许的工具、默认模型、异步或同步行为和权限策略
3. 为每个智能体选择上下文策略：完整分叉、精简分叉或仅任务提示
4. 范围化权限，使父会话授权不会意外泄漏到子智能体
5. 在执行开始前预加载正确的技能、frontmatter 钩子和智能体特定的 MCP 服务器
6. 记录转录、元数据、父子层次结构和进度消息，使运行保持可审计和可恢复
7. 定义停止条件，如 maxTurns、中止传播和完成回调
8. 在 finally 中，清理 MCP 客户端、会话钩子、提示缓存跟踪、文件状态和孤立 todo 条目

### 设计规则
- 将最终责任保留在主智能体上。委派不委派问责
- 分离同步协作和异步后台工作，因为权限行为不同
- 将智能体特定的 MCP 视为附加的，仅清理为该智能体创建的连接
- 为只读智能体丢弃不相关的继承上下文，如过时的 git 状态或它们不需要的大型策略文件
- 为恢复路径持久化足够的元数据以重建正确的智能体形状
- 将技能预加载视为启动的一部分，而非可选的便利

### 失败模式
- 委派阻塞关键路径的工作并让主智能体闲置
- 让子智能体继承从未打算给它们的允许规则
- 在它们无法完成的交互式权限路径上运行异步智能体
- 未能记录侧链转录然后失去恢复连续性
- 跳过清理并留下活跃的 MCP 连接或泄漏的状态

## Source Anchors
- `src/tools/AgentTool/`
- `src/tools/AgentTool/runAgent.ts`
- `src/tools/AgentTool/built-in/`

## Output
- 生成包含角色、权限、工具、模型和退出条件的智能体矩阵
- 生成说明何时留在本地、何时委派和何时并行化的委派策略
- 生成覆盖生成、进度、恢复、中止和清理的生命周期检查清单

## Sub-Resources
- strategies/decide-delegation.md
- strategies/write-contracts.md
- strategies/choose-context.md
- strategies/scope-permissions.md
- strategies/preload-skills.md
- strategies/record-hierarchy.md
- strategies/stop-conditions.md
- strategies/final-cleanup.md