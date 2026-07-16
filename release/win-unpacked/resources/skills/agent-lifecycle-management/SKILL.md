# Agent Lifecycle Management Skill

## ID
agent-lifecycle-management

## Version
1

## Description
管理智能体运行时生命周期，从生成到上下文分叉、权限塑造、转录记录、进度流式传输和确定性清理。将智能体生命周期设计为完整的运行时协议：创建、选择模型、塑造上下文、组装工具、启动钩子、流式传输进度、记录转录和确定性清理。没有所有这些阶段，子智能体会变成泄漏源而非力量倍增器。

## Strategy

### 执行流程
1. 分配稳定的智能体 ID，解析模型、工作目录和转录子目录
2. 谨慎分叉上下文，在重用前移除不完整的父工具调用
3. 按智能体类型修剪继承的上下文，使只读智能体不携带大量无关状态
4. 为权限模式、允许的工具、提示行为和工作量级别构建智能体特定的应用状态
5. 加载启动资源：SubagentStart 钩子、frontmatter 钩子、预加载技能和智能体特定的 MCP 服务器
6. 创建子智能体上下文，决定哪些回调和中止控制器是共享的或隔离的
7. 在整个执行过程中记录转录消息、元数据、进度和 API 指标，以便恢复和可观测性工作
8. 在 finally 中，拆除 MCP 客户端、钩子、提示缓存跟踪、读取文件缓存、转录映射和残留的 todo

### 设计规则
- 区分编排和生命周期：一个决定生成谁，另一个决定生成的智能体如何生存和退出
- 默认为异步智能体提供独立的中止控制器，为同步智能体提供共享控制，除非有理由不这样做
- 为嵌套的异步智能体维护根状态写入路径，以便它们可以安全地更新共享状态
- 为转录稍后将被检查的智能体保留工具使用结果
- 为恢复流程持久化足够的元数据以重建正确的智能体形状
- 将所有清理放在 finally 中，而不是信任正常完成路径

### 失败模式
- 重用带有不完整工具调用的父消息并立即触发 API 错误
- 使用仍期望交互式对话框的权限策略运行异步智能体
- 跳过元数据写入，然后无法恢复正确的智能体类型
- 创建智能体特定的 MCP 连接但从不清理它们
- 在许多完成的子智能体之间保留读取文件缓存和 todo 映射

## Source Anchors
- `src/tools/AgentTool/runAgent.ts`

## Output
- 生成覆盖初始化、运行、中止、恢复和清理的生命周期状态图
- 生成定义什么可以继承和什么必须修剪的上下文塑造策略
- 生成为每个运行时资源分配所有者的清理检查清单

## Sub-Resources
- strategies/assign-id.md
- strategies/fork-context.md
- strategies/trim-context.md
- strategies/construct-state.md
- strategies/load-startup.md
- strategies/create-context.md
- strategies/record-transcript.md
- strategies/cleanup.md