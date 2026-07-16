# MCP Integration Plane Skill

## ID
mcp-integration-plane

## Version
1

## Description
设计、审查或调试 MCP 集成层，具有多传输连接、认证生命周期处理、工具和资源发现、输出持久化、会话过期恢复和引导支持。将 MCP 视为外部能力总线而非薄 RPC 包装器。它必须管理连接类型、认证、发现、超时、进度、过大输出、会话过期和用户引导，而不破坏主智能体循环。

## Strategy

### 执行流程
1. 首先规范化服务器配置，区分 stdio、SSE、HTTP、WebSocket、IDE 和代理式传输
2. 为每种传输类型构建正确的认证提供者、头部、代理行为和超时策略
3. 将远程认证失败转换为显式的 needs-auth 状态，而非通用连接错误
4. 使用有界 LRU 行为记忆化连接并缓存工具、资源和命令发现
5. 在发现期间清理 Unicode、修剪过大描述并保留工具注释（如只读和破坏性提示）
6. 运行带有进度报告、硬超时、保留 _meta 和大结果持久化的 MCP 工具调用
7. 让钩子或用户解析 URL 引导，仅在引导完成后重试工具调用
8. 使用定向恢复（如缓存清除、重新连接或令牌刷新）处理 401、404 和会话过期路径
9. 在清理中，关闭传输、停止进程监控并注销所有清理处理程序

### 设计规则
- 为每个请求创建新的超时，而非重用一个过时的中止信号
- 不要将正常请求超时应用于长期存在的 SSE 订阅流
- 仅记录经过修订和查询剥离的基础 URL
- 将过大输出转换为持久化引用或截断指导，而非原始提示膨胀
- 区分认证失败、传输关闭和会话过期，因为每种恢复路径不同
- 将 MCP 工具元数据视为权限、UI、上下文折叠和搜索行为的共享输入

### 失败模式
- 一个过期的令牌导致一波 401 然后被缓存为长期不可用
- 连接范围的超时被重用直到每个后续请求立即失败
- 会话过期的 404 响应被视为通用网络故障
- 生成的工具描述淹没上下文窗口因为没有上限
- 大型 MCP 响应在没有持久化或截断的情况下注入到转录中

## Source Anchors
- `src/services/mcp/client.ts`
- `src/services/mcp/config.ts`
- `src/services/mcp/elicitationHandler.ts`

## Output
- 生成覆盖认证、超时和清理行为的传输矩阵
- 生成 needs-auth、会话过期、超时和连接丢失的恢复策略
- 生成定义何时截断、何时持久化和何时保留 _meta 的输出策略

## Sub-Resources
- strategies/normalize-config.md
- strategies/build-auth.md
- strategies/auth-failures.md
- strategies/cache-discovery.md
- strategies/sanitize-discovery.md
- strategies/run-tool-calls.md
- strategies/elicitation.md
- strategies/recovery-paths.md
- strategies/cleanup.md