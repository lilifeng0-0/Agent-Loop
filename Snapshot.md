# EvoForge 运行时快照

> 本文件记录项目运行时动态状态，静态架构信息请参阅 CLAUDE.md
> ⚠️ AUTO-GENERATED 区域由代码自动生成，请勿手动修改
<!-- AUTO-GENERATED:START -->

## 1. 当前技能清单

### 1.1 skills/ 目录（42 个技能包）

| # | 技能目录 | 实现文件 | 状态 |
|---|---------|---------|------|
| 1 | advisor-review | src\skills\advisor-skill.ts | ✅ 可用 |
| 2 | agent-lifecycle-management | — | ⚠️ 无独立实现文件 |
| 3 | behavior-institutionalization | src\skills\behavior-institution.ts | ✅ 可用 |
| 4 | blast-radius-permission | src\skills\blast-radius-permission.ts | ✅ 可用 |
| 5 | cache-guard | — | ⚠️ 无独立实现文件 |
| 6 | compose-ask | — | ⚠️ 无独立实现文件 |
| 7 | compose-brainstorm | — | ⚠️ 无独立实现文件 |
| 8 | compose-debug | — | ⚠️ 无独立实现文件 |
| 9 | compose-execute | — | ⚠️ 无独立实现文件 |
| 10 | compose-feedback | — | ⚠️ 无独立实现文件 |
| 11 | compose-merge | — | ⚠️ 无独立实现文件 |
| 12 | compose-new-skill | — | ⚠️ 无独立实现文件 |
| 13 | compose-parallel | — | ⚠️ 无独立实现文件 |
| 14 | compose-plan | — | ⚠️ 无独立实现文件 |
| 15 | compose-report | — | ⚠️ 无独立实现文件 |
| 16 | compose-review | — | ⚠️ 无独立实现文件 |
| 17 | compose-subagent | — | ⚠️ 无独立实现文件 |
| 18 | compose-tdd | — | ⚠️ 无独立实现文件 |
| 19 | compose-verify | — | ⚠️ 无独立实现文件 |
| 20 | compose-worktree | — | ⚠️ 无独立实现文件 |
| 21 | compression | src\skills\compression.ts | ✅ 可用 |
| 22 | context-hygiene-system | src\skills\context-hygiene.ts | ✅ 可用 |
| 23 | context-pipeline | — | ⚠️ 无独立实现文件 |
| 24 | dynamic-agent | src\skills\dynamic-agent-manager.ts | ✅ 可用 |
| 25 | error-recovery | src\skills\error-recovery.ts | ✅ 可用 |
| 26 | hermes-agent | — | ⚠️ 无独立实现文件 |
| 27 | hook-governance-layer | src\skills\hook-governance.ts | ✅ 可用 |
| 28 | loop-guard | — | ⚠️ 无独立实现文件 |
| 29 | mcp-integration-plane | src\skills\mcp-skill-adapter.ts | ✅ 可用 |
| 30 | message-postprocess | src\skills\message-postprocess.ts | ✅ 可用 |
| 31 | multi-agent-orchestration | — | ⚠️ 无独立实现文件 |
| 32 | permission | src\skills\permission.ts | ✅ 可用 |
| 33 | permission-guard | src\skills\fine-grained-permission.ts | ✅ 可用 |
| 34 | prompt-assembly-architecture | — | ⚠️ 无独立实现文件 |
| 35 | prompt-cache-economics | — | ⚠️ 无独立实现文件 |
| 36 | prompt-optimize | — | ⚠️ 无独立实现文件 |
| 37 | skill-creator | — | ⚠️ 无独立实现文件 |
| 38 | skill-workflow-packaging | — | ⚠️ 无独立实现文件 |
| 39 | system-prompt | src\skills\system-prompt.ts | ✅ 可用 |
| 40 | tool-execution | src\skills\tool-execution.ts | ✅ 可用 |
| 41 | tool-runtime-pipeline | src\skills\tool-runtime-pipeline-skill.ts | ✅ 可用 |
| 42 | verification-agent | src\skills\verification-agent-skill.ts | ✅ 可用 |

### 1.2 统计

- skills/ 目录：42 个技能包
- 有对应实现的技能：16 个（✅ 可用）
- 仅有 SKILL.md 无独立实现：26 个（⚠️ 依赖 compose/策略文件或待实现）

---

## 2. REST API 路由清单

| 路径前缀 | 路由模块 | 说明 |
|---------|---------|------|
| — | src\server\routes\ab-test.ts | src\server\routes\ab-test |
| — | src\server\routes\advisor.ts | src\server\routes\advisor |
| — | src\server\routes\agents.ts | src\server\routes\agents |
| — | src\server\routes\chat.ts | src\server\routes\chat |
| — | src\server\routes\checkpoint.ts | src\server\routes\checkpoint |
| — | src\server\routes\cli.ts | src\server\routes\cli |
| — | src\server\routes\context.ts | src\server\routes\context |
| — | src\server\routes\dream.ts | src\server\routes\dream |
| — | src\server\routes\evolve.ts | src\server\routes\evolve |
| — | src\server\routes\files.ts | src\server\routes\files |
| — | src\server\routes\hooks.ts | src\server\routes\hooks |
| — | src\server\routes\index.ts | src\server\routes\index |
| — | src\server\routes\llm.ts | src\server\routes\llm |
| — | src\server\routes\mcp.ts | src\server\routes\mcp |
| — | src\server\routes\models.ts | src\server\routes\models |
| — | src\server\routes\pipeline.ts | src\server\routes\pipeline |
| — | src\server\routes\project-profile.ts | src\server\routes\project-profile |
| — | src\server\routes\rules.ts | src\server\routes\rules |
| — | src\server\routes\sandbox.ts | src\server\routes\sandbox |
| — | src\server\routes\sessions.ts | src\server\routes\sessions |
| — | src\server\routes\settings.ts | src\server\routes\settings |
| — | src\server\routes\skill-params.ts | src\server\routes\skill-params |
| — | src\server\routes\skills.ts | src\server\routes\skills |
| — | src\server\routes\templates.ts | src\server\routes\templates |
| — | src\server\routes\workflow.ts | src\server\routes\workflow |

**共计 25 个路由模块**

---

## 3. 前端组件 / Store 清单

### 3.1 组件（web/src/components/）

| 组件 | 说明 |
|------|------|

**子目录组件**：

- **components/**：ABTestPanel.tsx, AdvisorPanel.tsx, AlignmentGuides.tsx, ArchiveViewerModal.tsx, FeedbackButtons.tsx, SplitOverlay.tsx, UndoButton.tsx, UndoConfirmDialog.tsx, ChatPanel.tsx, CheckpointPanel.tsx, CheckpointTimeline.tsx, CodeBlockRenderer.tsx, CodeEditor.tsx, DiffModal.tsx, EdgeContextMenu.tsx, DataFlowEdge.tsx, MessageEdge.tsx, shared-edge-animations.tsx, EvolutionPanel.tsx, FileTree.tsx, FlowCanvas.tsx, HookCard.tsx, HooksPanel.tsx, InlineCodeRenderer.tsx, InterceptionPointConfigPanel.tsx, InterceptionPointLogPanel.tsx, LinkRenderer.tsx, MarkdownRenderer.tsx, MCPServerCard.tsx, MCPServerPanel.tsx, MultiAgentPanel.tsx, NodeContextMenu.tsx, NodePanel.tsx, CLINode.tsx, EntryNode.tsx, ExitNode.tsx, FunctionNode.tsx, InterceptionPointNode.tsx, shared-icon-map.tsx, SkillNode.tsx, NodeTooltip.tsx, PaneContextMenu.tsx, PerformancePanel.tsx, RuleCard.tsx, RulesPanel.tsx, AgentSection.tsx, AnimationSection.tsx, CacheModeSection.tsx, CompressionSection.tsx, HooksSection.tsx, McpSection.tsx, ModelSection.tsx, RulesSection.tsx, SandboxStatusIndicator.tsx, SkillSection.tsx, TemplateSection.tsx, Toggle.tsx, SettingsPanel.tsx, SkillConfigPanel.tsx, SkillContentEditor.tsx, SkillParamEditor.tsx, SkillSelectorModal.tsx, SkillUploadDialog.tsx, SmartTemplateDialog.tsx, TerminalPanel.tsx, WorkflowTemplates.tsx

### 3.2 Store（web/src/store/）

| Store | 说明 |
|-------|------|
| agentLoopStore.ts | Agent Loop 状态 |
| canvasStore.ts | 画布状态 |
| chatStore.ts | 聊天状态 |
| compressionStore.ts | 压缩状态 |
| templateStore.ts | 模板状态 |
| useABTestStore.ts | A/B 测试状态 |
| useAdvisorStore.ts | Advisor 审查状态 |
| useEvolutionStore.ts | 进化状态 |
| useFlowStore.ts | 画布工作流状态 |
| useSkillRegistryStore.ts | Skill 注册表状态 |
| useV2Store.ts | V2 功能状态 |

---

## 4. 引擎模块清单

### 4.1 tools/（36 个文件）

| 模块 | 说明 |
|------|------|
| actor-inbox.ts | Actor 收件箱 |
| actor-outcome.ts | Actor 结果 |
| actor-registry.ts | Actor 注册表 |
| agent-definition.ts | Agent 定义 |
| agent-directory-loader.ts | Agent 目录加载器 |
| agent-resume.ts | Agent 恢复 |
| agent-tool.ts | Agent 工具 |
| bash.ts | Bash 工具 |
| built-in-agents.ts | 内置 Agent |
| cron-scheduler.ts | Cron 调度器 |
| cron-types.ts | Cron 类型 |
| duckduckgo-search-backend.ts | DuckDuckGo 搜索后端 |
| edit.ts | 编辑工具 |
| glob.ts | Glob 工具 |
| grep.ts | Grep 工具 |
| history-query.ts | 历史查询 |
| index.ts | 模块导出 |
| lsp-query.ts | lsp-query |
| parallel-search-backend.ts | parallel-search-backend |
| path-validator.ts | 路径验证器 |
| plan-mode.ts | 计划模式 |
| read.ts | 读取工具 |
| registry.ts | 工具注册表 |
| session-search-tool.ts | 会话搜索工具 |
| skill-install.ts | Skill 安装工具 |
| skill-tool.ts | Skill 工具 |
| sub-agent-runner.ts | 子 Agent 运行器 |
| task-output.ts | 任务输出 |
| team-registry.ts | Team 注册表 |
| team-types.ts | Team 类型 |
| todo-store.ts | Todo 存储 |
| todo.ts | Todo 工具 |
| types.ts | 类型定义 |
| web-fetch.ts | 网络获取工具 |
| web-search.ts | 网络搜索工具 |
| write.ts | 写入工具 |

### 4.2 fork/（6 个文件）

| 模块 | 说明 |
|------|------|
| agent-manager.ts | Fork Agent 管理 |
| checkpoint-writer.ts | 检查点写入 |
| context-builder.ts | Fork 上下文构建 |
| index.ts | 模块导出 |
| sub-session-isolator.ts | 子会话隔离 |
| types.ts | 类型定义 |

### 4.3 mcp/（12 个文件）

| 模块 | 说明 |
|------|------|
| client-manager.ts | MCP 客户端管理 |
| config-loader.ts | MCP 配置加载 |
| connection.ts | MCP 连接 |
| elicitation-handler.ts | Elicitation 处理 |
| index.ts | 模块导出 |
| oauth-provider.ts | OAuth 支持 |
| prompt-template.ts | 提示模板 |
| resource-access.ts | 资源访问 |
| sse-connection.ts | SSE 连接 |
| stdio-connection.ts | Stdio 连接 |
| tool-discovery.ts | 工具发现 |
| types.ts | 类型定义 |

### 4.4 engine/（27 个文件）

| 模块 | 说明 |
|------|------|
| agent-loop.ts | Agent Loop 主循环 |
| cache-diagnostics.ts | cache-diagnostics |
| confirm-manager.ts | 确认管理器 |
| context-compactor.ts | 上下文压缩 |
| context-pruner.ts | 上下文裁剪 |
| conversation-round-counter.ts | 对话轮次计数器 |
| execution-log-mapper.ts | 执行日志映射 |
| execution-logger.ts | 执行日志 |
| index.ts | 模块导出 |
| llm-caller.ts | LLM 调用器 |
| message-bus.ts | 消息总线 |
| message-normalizer.ts | message-normalizer |
| prompt-composer.ts | prompt-composer |
| prompt-sanitizer.ts | Prompt 清理 |
| session-resume.ts | Session 恢复 |
| skill-compose.ts | Skill Compose 协议 |
| skill-loader.ts | Skill 加载器 |
| skill-pipeline.ts | Skill 管道 |
| token-counter.ts | Token 计数 |
| tool-executor.ts | 工具执行器 |

**llm/**：anthropic-client.ts, circuit-breaker.ts, client-factory.ts, index.ts, openai-client.ts, types.ts
**utils/**：message-utils.ts

### 4.5 evolution/（35 个文件）

| 模块 | 说明 |
|------|------|
| evolution-orchestrator.ts | 进化编排器 |
| execution-log-store.ts | 执行日志存储 |

**attribution/**：classifier.ts, index.ts, llm-classifier.ts
**diagnosis/**：diagnostician.ts, index.ts, llm-diagnostician.ts
**distill/**：distill-agent.ts, index.ts
**dream/**：dream-agent.ts, index.ts
**evaluation/**：cost-tracker.ts, diagnostics.ts, index.ts, output-evaluator.ts, point-manager.ts, update-assessor.ts, view-evaluator.ts
**feedback/**：feedback-collector.ts, implicit-collector.ts, index.ts
**mining/**：failure-clusterer.ts, index.ts
**patch/**：ab-test-bridge.ts, config-patcher.ts, generator.ts, index.ts, llm-generator.ts, parameter-tuner.ts, rejected-buffer.ts, replay-validator.ts
**utils/**：tokenizer.ts
**version/**：index.ts, manager.ts

---

## 5. 运行时配置摘要

> 以下仅列出非默认或关键配置值，完整配置参阅 config.json

| 配置项 | 当前值 | 说明 |
|--------|--------|------|
| server.port | `3000` | 服务端口 |
| server.corsOrigin | `http://localhost:5173,http://127.0.0.1:5173` | CORS 允许源 |
| server.nodeEnv | `development` | nodeEnv |
| server.wsMaxConnections | `100` | wsMaxConnections |
| server.rateLimit | `60` | 速率限制（次/分钟） |
| server.portWaitTimeout | `5000` | portWaitTimeout |
| server.portPollInterval | `500` | portPollInterval |
| server.rateLimitWindowMs | `60000` | rateLimitWindowMs |
| server.rateLimitCleanupIntervalMs | `300000` | rateLimitCleanupIntervalMs |
| server.bodyLimit | `1mb` | bodyLimit |
| server.trustProxy | `false` | trustProxy |
| llm.provider | `openai` | LLM 提供商 |
| llm.baseURL | — | baseURL |
| llm.maxTokens | `8192` | 最大 Token 数 |
| llm.compactionMaxTokens | `4096` | compactionMaxTokens |
| llm.compactionProvider | — | compactionProvider |
| llm.generatorMaxTokens | `4096` | generatorMaxTokens |
| llm.generatorTimeout | `60000` | generatorTimeout |
| llm.classifierMaxTokens | `2048` | classifierMaxTokens |
| llm.classifierTimeout | `30000` | classifierTimeout |
| llm.diagnosticianMaxTokens | `4096` | diagnosticianMaxTokens |
| llm.diagnosticianTimeout | `60000` | diagnosticianTimeout |
| llm.hookPromptMaxTokens | `1024` | hookPromptMaxTokens |
| llm.hookAgentMaxTokens | `2048` | hookAgentMaxTokens |
| llm.evaluatorMaxTokens | `1024` | evaluatorMaxTokens |
| llm.evaluatorTimeout | `30000` | evaluatorTimeout |
| llm.requestTimeout | `120000` | 请求超时（ms） |
| llm.maxRetries | `3` | maxRetries |
| llm.retryDelay | `1000` | retryDelay |
| llm.confirmTimeout | `60000` | confirmTimeout |
| llm.generalTemperature | `0` | 通用温度 |
| llm.compactionTemperature | `0` | compactionTemperature |
| llm.generatorTemperature | `0.4` | 生成器温度 |
| llm.classifierTemperature | `0.3` | 分类器温度 |
| llm.diagnosticianTemperature | `0.3` | diagnosticianTemperature |
| llm.evaluatorTemperature | `0` | evaluatorTemperature |
| evolution.mode | `rule` | 进化模式 |
| evolution.learningRate | `0.3` | 学习率 |
| evolution.validation | `0.6` | validation |
| evolution.splitRatio | `0.8` | splitRatio |
| evolution.minSamples | `2` | minSamples |
| evolution.rootCause | `0.7` | rootCause |
| evolution.similarity | `0.8` | similarity |
| evolution.rejectedSimilarity | `0.7` | rejectedSimilarity |
| evolution.editMagnitude | `0.3` | editMagnitude |
| evolution.maxEvolutionRounds | `3` | 最大进化轮次 |
| evolution.replayExecutionTimeout | `30000` | replayExecutionTimeout |
| evolution.replayMaxConcurrency | `3` | replayMaxConcurrency |
| evolution.rejectedBufferSize | `100` | 拒绝缓冲区大小 |
| evolution.executionLogMaxCacheSize | `100000` | executionLogMaxCacheSize |
| evolution.executionLogMaxAge | `7776000000` | executionLogMaxAge |
| evolution.defaultSeverity | `3` | defaultSeverity |
| evolution.clusterMinSize | `2` | clusterMinSize |
| evolution.clusterSimilarity | `0.4` | clusterSimilarity |
| evolution.clusterMax | `10` | clusterMax |
| evolution.minUnclusteredDiagnoses | `2` | minUnclusteredDiagnoses |
| agentLoop.maxIterations | `50` | 最大迭代次数 |
| agentLoop.maxTotalTokens | `100000` | 最大总 Token 数 |
| agentLoop.maxTotalCost | `10` | 最大总成本（USD） |
| agentLoop.maxCostPerCall | `2` | maxCostPerCall |
| mcp.oauthRedirectUri | `http://127.0.0.1:19876/mcp/oauth/callback` | oauthRedirectUri |
| mcp.maxReconnectAttempts | `10` | MCP 最大重连次数 |
| mcp.maxReconnectInterval | `60000` | maxReconnectInterval |
| mcp.oauthCallbackPort | `19876` | oauthCallbackPort |
| mcp.oauthCallbackPath | `/mcp/oauth/callback` | oauthCallbackPath |
| mcp.oauthClientUri | `https://evo-forge.dev` | oauthClientUri |
| mcp.tokenExpiryBufferSeconds | `60` | tokenExpiryBufferSeconds |
| mcp.oauthCallbackTimeoutMs | `300000` | oauthCallbackTimeoutMs |
| mcp.connectTimeout | `30000` | MCP 连接超时（ms） |
| mcp.maxRetries | `3` | maxRetries |
| mcp.retryInterval | `5000` | retryInterval |
| mcp.toolDescriptionMaxLength | `2000` | toolDescriptionMaxLength |
| mcp.elicitationTimeout | `60000` | elicitationTimeout |
| fork.maxConcurrentForks | `5` | 最大并发 Fork 数 |
| fork.maxSpawnDepth | `2` | 最大嵌套深度 |
| fork.childTimeoutMs | `300000` | 子会话超时（ms） |
| fork.checkpointMaxDuration | `120000` | checkpointMaxDuration |
| fork.checkpointMaxTokens | `8192` | checkpointMaxTokens |
| fork.subSessionTimeoutMs | `300000` | subSessionTimeoutMs |
| storage.busyTimeout | `5000` | SQLite busy 超时（ms） |
| websocket.heartbeatInterval | `30000` | 心跳间隔（ms） |
| websocket.heartbeatTimeout | `60000` | 心跳超时（ms） |
| websocket.maxFrameSize | `1048576` | 最大帧大小 |
| websocket.maxMessageSize | `1048576` | 最大消息大小 |
| websocket.rateLimitPerSecond | `10` | rateLimitPerSecond |
| pruning.maxToolOutput | `5000` | 工具输出最大长度 |
| pruning.softHead | `2000` | softHead |
| pruning.softTail | `1000` | softTail |
| pruning.recentTurns | `2` | recentTurns |

<!-- AUTO-GENERATED:END -->

## 6. 已知问题与状态

<!-- 在此维护已知问题与状态 -->

## 7. 最近变更

<!-- 在此维护最近变更记录 -->





























































































































































































































































































































































































































































































































































































































































































































































































































































































































































































































































































































































































































































































































































































































































































































































































































































































































































































































































### 2026-07-16 观测
- 无新信息






### 2026-07-16 观测
- 无新信息






### 2026-07-16 观测
- 无新信息






### 2026-07-16 观测
- 无新信息






















































### 2026-07-16 观测
- 项目具备内置 Skill 机制
- 项目包含 advisor-review 技能，用于在关键决策点进行方案合理性审查
- 项目包含 agent-lifecycle-management 技能，用于管理 Agent 生命周期
- 项目包含 behavior-institutionalization 技能，用于行为制度化
- 项目包含 blast-radius-permission 技能，提供爆炸半径感知的权限系统及风险评估
- 项目包含 cache-guard 技能，支持系统提示词动态区域变化
- 项目包含 compose-ask 技能，支持通过 question 工具与用户交互以获取决策和澄清
- 项目包含 compose-brainstorm 技能，强制在实现前完成需求探索和设计审批
- 项目包含 compose-debug 技能，提供四阶段调试流程（根因调查、模式分析、假设验证、修复实施）
- 项目包含 compose-execute 技能，支持任务分解及工具逐一执行




























































































































































