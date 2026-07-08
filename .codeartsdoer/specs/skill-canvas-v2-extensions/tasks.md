# Implementation Tasks

> 基于 spec.md 需求规格和 design.md 技术设计，将 skill-canvas V2 Extensions 拆解为可执行的实现任务。
> 依赖关系：组 1 无依赖可并行 → 组 2-5 依赖组 1 → 组 6 依赖组 1+4 → 组 7 依赖组 2-6 → 组 8 依赖组 7 → 组 9 依赖组 8 → 组 10 依赖组 9

---

## 组 1：核心类型定义（无依赖，可并行）

---

### Task: TASK-001 — MCP 类型定义

- **Priority**: high
- **Blocked By**: 无
- **Target Files**: `src/mcp/types.ts`
- **Description**: 定义 MCP 子系统的所有核心 TypeScript 类型，包括传输方式、服务器配置、连接状态、工具定义、资源、Prompt 模板等。这些类型是 MCP 子系统所有模块的基础依赖。
- **Acceptance Criteria**:
  - [ ] 定义 `MCPTransportType`：`'stdio' | 'sse'`
  - [ ] 定义 `MCPServerConfig`：含 serverName、transportType、endpoint、command、args、env、headers
  - [ ] 定义 `MCPConnectionStatus`：`'connecting' | 'connected' | 'disconnected' | 'error'`
  - [ ] 定义 `MCPServerInfo`：含 serverName、status、toolCount、resourceCount、promptCount、lastConnectedAt、retryCount
  - [ ] 定义 `MCPToolDef`：含 name、description、inputSchema
  - [ ] 定义 `MCPResource`：含 uri、name、description、mimeType
  - [ ] 定义 `MCPPromptTemplate`：含 name、description、arguments
  - [ ] 定义 `MCPServerRuntimeState`：含 error 字段
  - [ ] 定义 `MCPToolCallRequest` / `MCPToolCallResponse`
  - [ ] 定义 `MCPResourceReadRequest` / `MCPPromptGetRequest`
  - [ ] 所有类型使用 TypeScript strict mode，无 `any`
  - [ ] serverName 不可包含双下划线 `__` 的约束通过 JSDoc 注释标注
- **Estimated Hours**: 2h

---

### Task: TASK-002 — Rules 类型定义

- **Priority**: high
- **Blocked By**: 无
- **Target Files**: `src/rules/types.ts`
- **Description**: 定义 Rules 子系统的所有核心 TypeScript 类型，包括规则优先级、YAML frontmatter、解析后规则、加载结果等。
- **Acceptance Criteria**:
  - [ ] 定义 `RulePriority`：`0 | 1 | 2 | 3` 及 `RULE_PRIORITY` 常量（MANAGED=0, USER=1, PROJECT=2, LOCAL=3）
  - [ ] 定义 `RuleFrontmatter`：含 paths（string | string[]）、description、enabled
  - [ ] 定义 `ParsedRule`：含 filePath、priority、frontmatter、body、size、includes
  - [ ] 定义 `RulesLoadResult`：含 mergedText、loadedRules、skippedRules、duration、totalSize
  - [ ] 定义 `RuleFileMetadata`：含 filePath、priority、size、lastModified
  - [ ] 所有类型使用 TypeScript strict mode，无 `any`
- **Estimated Hours**: 2h

---

### Task: TASK-003 — Hooks 类型定义

- **Priority**: high
- **Blocked By**: 无
- **Target Files**: `src/hooks/types.ts`
- **Description**: 定义 Hooks 子系统的所有核心 TypeScript 类型，包括生命周期事件、Hook 类型、执行模式、决策、配置、上下文、结果、日志等。
- **Acceptance Criteria**:
  - [ ] 定义 `HookEvent`：7 种事件（PreToolUse, PostToolUse, SessionStart, SessionEnd, UserPromptSubmit, AgentResponseComplete, ErrorOccurred）
  - [ ] 定义 `HookType`：4 种类型（command, prompt, http, agent）
  - [ ] 定义 `HookExecutionMode`：`'sync' | 'async' | 'asyncRewake'`
  - [ ] 定义 `HookDecision`：`'allow' | 'deny' | 'modify' | 'none'`
  - [ ] 定义 `HookConfig`：含 event、type、matcher、executionMode 及 4 种类型配置
  - [ ] 定义 `HookExecutionContext`：含 event、toolName、toolInput、toolResult、userMessage、agentResponse、error、sessionId、workingDirectory
  - [ ] 定义 `HookResult`：含 decision、modifiedContent、duration、timedOut、error
  - [ ] 定义 `HookExecutionLog`：含 hookEvent、hookType、decision、duration、timedOut、error、timestamp
  - [ ] 定义 `HooksConfigFile`：含 hooks 数组
  - [ ] 所有类型使用 TypeScript strict mode，无 `any`
- **Estimated Hours**: 2h

---

### Task: TASK-004 — ForkContext 类型定义

- **Priority**: high
- **Blocked By**: 无
- **Target Files**: `src/fork/types.ts`
- **Description**: 定义 Fork Agent / Checkpoint Writer 子系统的所有核心 TypeScript 类型，包括 ForkContext、权限规则集、模型标识、Cache Breakpoint 配置、Checkpoint 配置、产出物、子 Session 信息等。
- **Acceptance Criteria**:
  - [ ] 定义 `ForkContext`：含 system、tools、parentPermission、inheritedMessages、watermarkMsgID、model、cacheBreakpoints
  - [ ] 定义 `PermissionRuleSet`：含 allow、deny、ask 数组
  - [ ] 定义 `ModelIdentifier`：含 providerID、modelID
  - [ ] 定义 `CacheBreakpointConfig`：含 systemPromptBreakpoint、messageBreakpointCount
  - [ ] 定义 `CheckpointConfig`：含 enabled、tokenThreshold、interval
  - [ ] 定义 `CheckpointArtifacts`：含 checkpointMd、memoryMd、notesMd
  - [ ] 定义 `SubSessionInfo`：含 sessionId、parentId、watermarkMsgID、status、startedAt、completedAt
  - [ ] 所有类型使用 TypeScript strict mode，无 `any`
- **Estimated Hours**: 2h

---

### Task: TASK-005 — CLAUDE.md / DESIGN.md 类型定义

- **Priority**: high
- **Blocked By**: 无
- **Target Files**: `src/context/types.ts`
- **Description**: 定义 Context Injector 子系统的所有核心 TypeScript 类型，包括上下文文件类型、文件内容、注入结果等。
- **Acceptance Criteria**:
  - [ ] 定义 `ContextFileType`：`'CLAUDE.md' | 'DESIGN.md'`
  - [ ] 定义 `ContextFileContent`：含 type、filePath、frontmatter、body、size、truncated
  - [ ] 定义 `ContextInjectionResult`：含 claudeMdFiles、designMd、injectionText、duration
  - [ ] 所有类型使用 TypeScript strict mode，无 `any`
- **Estimated Hours**: 1h

---

## 组 2：MCP 协议支持（依赖组 1）

---

### Task: TASK-010 — MCP 连接抽象基类和传输层实现

- **Priority**: high
- **Blocked By**: TASK-001
- **Target Files**: `src/mcp/connection.ts`, `src/mcp/stdio-connection.ts`, `src/mcp/sse-connection.ts`
- **Description**: 实现 MCP 连接的抽象基类 `MCPConnection` 及其两种传输方式实现：`StdioMCPConnection`（stdio）和 `SSEMCPConnection`（SSE）。使用 `@modelcontextprotocol/sdk` 的 Client 和 Transport 类。包含自动重连机制（最多 3 次，间隔 5 秒）和连接超时处理（5 秒）。
- **Acceptance Criteria**:
  - [ ] `MCPConnection` 抽象基类定义 connect、disconnect、listTools、callTool、listResources、readResource、listPrompts、getPrompt 抽象方法
  - [ ] `StdioMCPConnection` 实现通过子进程 + StdioClientTransport 连接 MCP 服务器
  - [ ] `SSEMCPConnection` 实现通过 SSEClientTransport 连接 MCP 服务器
  - [ ] 连接建立时发送 initialize 请求和 initialized 通知
  - [ ] 连接超时 5 秒未响应则标记为不可用
  - [ ] 断开后自动重试 3 次，间隔 5 秒
  - [ ] 3 次重试失败后降级为 error 状态，不阻塞调用方
  - [ ] 连接状态变更时触发 onStatusChange 回调
- **Estimated Hours**: 4h

---

### Task: TASK-011 — MCP 客户端连接管理器

- **Priority**: high
- **Blocked By**: TASK-010
- **Target Files**: `src/mcp/client-manager.ts`
- **Description**: 实现 `MCPClientManager`，管理多个 MCP 服务器连接的生命周期，包括初始化、连接、断开、工具调用、资源读取、Prompt 模板获取等。支持同时连接多个 MCP 服务器，工具名称冲突时添加 `mcp__{serverName}__` 前缀。
- **Acceptance Criteria**:
  - [ ] `initialize()` 方法批量初始化所有配置的 MCP 服务器连接
  - [ ] `connect()` 方法连接单个 MCP 服务器
  - [ ] `disconnect()` 方法断开指定服务器
  - [ ] `callTool()` 方法调用 MCP 工具，转发到对应 MCP Server
  - [ ] `readResource()` 方法读取 MCP 资源
  - [ ] `listPrompts()` / `getPrompt()` 方法获取 Prompt 模板
  - [ ] `getServerInfos()` 方法返回所有服务器状态
  - [ ] `close()` 方法关闭所有连接
  - [ ] MCP 服务器不可用时 Agent Loop 不阻塞，降级为无 MCP 工具模式
  - [ ] 支持同时连接多个 MCP 服务器
  - [ ] 工具名称冲突时添加 `mcp__{serverName}__` 前缀
- **Estimated Hours**: 4h

---

### Task: TASK-012 — MCP 工具发现和注册

- **Priority**: high
- **Blocked By**: TASK-011
- **Target Files**: `src/mcp/tool-discovery.ts`
- **Description**: 实现 MCP 工具发现和注册逻辑。连接成功后自动发现工具列表，将 MCP ToolDefinition 转换为 skill-canvas 内部的 ToolDefinition 格式，注册到 ToolRegistry（带 `mcp__` 前缀），并纳入 Permission Skill 的权限检查范围。支持动态工具刷新。
- **Acceptance Criteria**:
  - [ ] 连接成功后自动调用 `tools/list` 发现工具
  - [ ] MCP ToolDefinition 转换为 skill-canvas 内部 ToolDefinition 格式
  - [ ] 注册到 ToolRegistry 时使用 `mcp__{serverName}__{toolName}` 格式命名
  - [ ] 创建 MCP 工具执行器适配器（ToolExecutor），execute 方法转发到 MCPClientManager.callTool
  - [ ] MCP 工具注册后纳入 Permission Skill 的权限检查范围
  - [ ] MCP 服务器动态新增工具时，下一轮 Agent Loop 迭代自动发现并注册
  - [ ] 工具 Schema 解析失败时跳过该工具，记录警告日志
  - [ ] 工具描述添加 `[MCP:{serverName}]` 前缀
- **Estimated Hours**: 3h

---

### Task: TASK-013 — MCP 资源访问

- **Priority**: medium
- **Blocked By**: TASK-011
- **Target Files**: `src/mcp/resource-access.ts`
- **Description**: 实现 MCP 资源访问功能，支持通过 MCP 协议读取 MCP 服务器提供的资源，以及资源订阅机制。资源读取失败时不阻塞 Agent Loop。
- **Acceptance Criteria**:
  - [ ] 实现 `resources/read` 调用，通过 URI 读取 MCP 资源内容
  - [ ] 资源读取失败时返回错误信息，不阻塞 Agent Loop
  - [ ] 实现 `resources/list` 获取资源列表
  - [ ] 支持 MCP 资源订阅机制，资源内容变更时通知 Agent
  - [ ] 资源访问权限不足时返回权限不足错误
- **Estimated Hours**: 2h

---

### Task: TASK-014 — MCP Prompt 模板

- **Priority**: medium
- **Blocked By**: TASK-011
- **Target Files**: `src/mcp/prompt-template.ts`
- **Description**: 实现 MCP Prompt 模板功能，支持从 MCP 服务器获取 Prompt 模板列表、获取模板内容、参数化填充，并将模板内容注入到当前对话上下文中。
- **Acceptance Criteria**:
  - [ ] 实现 `prompts/list` 获取 Prompt 模板列表
  - [ ] 实现 `prompts/get` 获取模板内容
  - [ ] 支持 Prompt 模板的参数化填充
  - [ ] 必填参数未提供时提示用户填写
  - [ ] 模板内容作为用户消息注入到对话上下文
- **Estimated Hours**: 2h

---

## 组 3：Rules 系统（依赖组 1）

---

### Task: TASK-020 — Rules 文件解析器

- **Priority**: high
- **Blocked By**: TASK-002
- **Target Files**: `src/rules/parser.ts`, `src/context/frontmatter-parser.ts`
- **Description**: 实现规则文件解析器 `RuleParser`，解析 Markdown 格式的规则文件，提取 YAML frontmatter 和正文内容。同时实现通用的 YAML frontmatter 解析器（供 Rules 和 Context 子系统共享）。
- **Acceptance Criteria**:
  - [ ] 实现 `parseFrontmatter()` 通用解析函数，提取 `---` 分隔的 YAML frontmatter 和正文
  - [ ] `RuleParser.parse()` 方法解析规则文件，返回 `ParsedRule`
  - [ ] YAML frontmatter 语法不正确时跳过该规则文件，记录警告日志
  - [ ] 解析 paths 字段（支持 string 和 string[] 两种格式）
  - [ ] 解析 description 和 enabled 字段
  - [ ] 提取 @include 引用的文件路径列表
  - [ ] 单文件超过 50KB 时截断内容，记录警告日志
- **Estimated Hours**: 3h

---

### Task: TASK-021 — 条件规则匹配引擎

- **Priority**: high
- **Blocked By**: TASK-002, TASK-020
- **Target Files**: `src/rules/condition-matcher.ts`
- **Description**: 实现条件规则匹配引擎 `RuleConditionMatcher`，根据规则 YAML frontmatter 中的 `paths` 字段和当前工作目录/操作文件路径进行 glob 匹配，决定是否加载该规则。
- **Acceptance Criteria**:
  - [ ] 无 `paths` 字段的规则无条件匹配（始终加载）
  - [ ] `paths` 为字符串时，使用 minimatch 进行 glob 匹配
  - [ ] `paths` 为字符串数组时，任一模式匹配即加载
  - [ ] 匹配对象为当前工作目录或操作文件路径
  - [ ] `enabled: false` 的规则不加载
- **Estimated Hours**: 2h

---

### Task: TASK-022 — @include 指令解析器

- **Priority**: high
- **Blocked By**: TASK-020
- **Target Files**: `src/rules/include-resolver.ts`
- **Description**: 实现 @include 指令解析器 `IncludeResolver`，处理规则文件中的 `@include` 指令，将引用的文件内容内联到规则正文中。支持循环引用检测和自引用检测。
- **Acceptance Criteria**:
  - [ ] 识别 `@include <path>` 指令并替换为引用文件的内容
  - [ ] 路径相对于当前规则文件解析
  - [ ] 循环引用检测：A @include B，B @include A → 加载 A 和 B 各一次，记录循环引用警告
  - [ ] 自引用检测：@include 引用自身 → 跳过，记录警告
  - [ ] 引用文件不存在时跳过该引用，记录警告
  - [ ] 递归解析嵌套的 @include 指令
  - [ ] 使用 Set 追踪正在解析的文件路径，防止循环
- **Estimated Hours**: 3h

---

### Task: TASK-023 — Rules 加载器和合并器

- **Priority**: high
- **Blocked By**: TASK-020, TASK-021, TASK-022
- **Target Files**: `src/rules/loader.ts`, `src/rules/merger.ts`
- **Description**: 实现 `RulesLoader` 和 `RuleMerger`。RulesLoader 负责扫描 4 级优先级目录（Managed → User → Project → Local），加载规则文件，调用解析器、匹配器、include 解析器。RuleMerger 负责按优先级合并规则文本。
- **Acceptance Criteria**:
  - [ ] `RulesLoader.loadRules()` 方法加载并合并规则，返回 `RulesLoadResult`
  - [ ] 扫描 4 级规则目录：Managed（~/.skill-canvas/rules）、User（同 Managed）、Project（项目根/.skill-canvas/rules）、Local（CWD/.skill-canvas/rules）
  - [ ] 按优先级排序：低优先级在前，高优先级在后（高优先级覆盖低优先级）
  - [ ] 规则文件不存在或目录为空时正常运行，不注入任何规则内容
  - [ ] 加载过程记录加载顺序和合并结果
  - [ ] `RuleMerger.merge()` 按优先级合并规则正文，用 `\n\n` 连接
  - [ ] 总规则大小超过 100KB 时截断，记录警告
  - [ ] 加载耗时不超过 500ms
- **Estimated Hours**: 3h

---

## 组 4：Hooks 系统（依赖组 1）

---

### Task: TASK-030 — Hook 注册表

- **Priority**: high
- **Blocked By**: TASK-003
- **Target Files**: `src/hooks/registry.ts`
- **Description**: 实现 `HookRegistry`，从 `hooks.json` 文件加载 Hook 配置，管理 Hook 的注册和查询。支持按事件类型和工具名称匹配查询。
- **Acceptance Criteria**:
  - [ ] `loadFromFile()` 方法从 hooks.json 加载配置
  - [ ] hooks.json 语法不正确时跳过所有 hook，记录错误日志
  - [ ] `register()` 方法注册单个 Hook
  - [ ] `getHooks()` 方法获取指定事件的所有 Hook
  - [ ] `getMatchingHooks()` 方法获取匹配指定事件和工具名称的 Hook（支持 matcher glob 匹配）
  - [ ] hooks.json 不存在时正常运行，不注册任何 Hook
- **Estimated Hours**: 2h

---

### Task: TASK-031 — Command Hook 执行器

- **Priority**: high
- **Blocked By**: TASK-003
- **Target Files**: `src/hooks/executors/command-hook.ts`
- **Description**: 实现 Command 类型 Hook 执行器，在触发时执行 shell 命令，带超时控制（默认 30 秒）。通过环境变量注入上下文信息，解析命令输出为 Hook 决策。
- **Acceptance Criteria**:
  - [ ] 执行 shell 命令，注入环境变量（SKILL_CANVAS_EVENT、SKILL_CANVAS_TOOL_NAME、SKILL_CANVAS_SESSION_ID）
  - [ ] 超时控制：默认 30 秒，超时后自动跳过
  - [ ] 解析命令输出为 Hook 决策（allow/deny/modify/none）
  - [ ] 命令返回非零退出码时记录错误日志，返回 none 决策
  - [ ] 在 Agent 工作目录下执行命令
- **Estimated Hours**: 3h

---

### Task: TASK-032 — Prompt Hook 执行器

- **Priority**: high
- **Blocked By**: TASK-003
- **Target Files**: `src/hooks/executors/prompt-hook.ts`
- **Description**: 实现 Prompt 类型 Hook 执行器，在触发时调用 LLM 评估，解析 LLM 输出为 Hook 决策。超时控制默认 60 秒。
- **Acceptance Criteria**:
  - [ ] 构建评估 prompt，将 Hook 上下文序列化为 JSON 传入
  - [ ] 调用 LLM（claude-sonnet-4-20250514）进行评估
  - [ ] 解析 LLM 输出为 Hook 决策（allow/deny/modify/none）
  - [ ] 超时控制：默认 60 秒
  - [ ] LLM 调用失败时记录错误日志，返回 none 决策
- **Estimated Hours**: 3h

---

### Task: TASK-033 — HTTP Hook 执行器

- **Priority**: medium
- **Blocked By**: TASK-003
- **Target Files**: `src/hooks/executors/http-hook.ts`
- **Description**: 实现 HTTP 类型 Hook 执行器，在触发时发送 HTTP POST 请求，解析响应为 Hook 决策。超时控制默认 30 秒。
- **Acceptance Criteria**:
  - [ ] 发送 HTTP POST 请求到配置的 URL
  - [ ] 请求体为 JSON 序列化的 Hook 上下文
  - [ ] 支持自定义请求头
  - [ ] 超时控制：默认 30 秒，使用 AbortSignal.timeout
  - [ ] 解析 HTTP 响应为 Hook 决策
  - [ ] 目标不可达时跳过该 hook，记录连接错误日志
- **Estimated Hours**: 2h

---

### Task: TASK-034 — Agent Hook 执行器

- **Priority**: medium
- **Blocked By**: TASK-003, TASK-004
- **Target Files**: `src/hooks/executors/agent-hook.ts`
- **Description**: 实现 Agent 类型 Hook 执行器，在触发时启动验证型子 Agent 执行验证指令，收集子 Agent 的决策输出。超时控制默认 60 秒。
- **Acceptance Criteria**:
  - [ ] 启动验证型子 Agent，执行配置的验证指令
  - [ ] 子 Agent 在独立上下文中运行
  - [ ] 收集子 Agent 的决策输出并转换为 Hook 决策
  - [ ] 超时控制：默认 60 秒
  - [ ] 子 Agent 执行失败时记录错误日志，返回 none 决策
- **Estimated Hours**: 3h

---

### Task: TASK-035 — Hook 执行引擎

- **Priority**: high
- **Blocked By**: TASK-030, TASK-031, TASK-032, TASK-033, TASK-034
- **Target Files**: `src/hooks/executor.ts`
- **Description**: 实现 `HookExecutor`，协调 Hook 的执行流程。按事件类型获取匹配的 Hook 列表，依次执行，合并决策结果（deny > allow > modify > none）。支持 async 和 asyncRewake 后台执行模式。实现安全不变式：Hook allow 不能绕过 settings.json 的 deny 规则。
- **Acceptance Criteria**:
  - [ ] `executeHooks()` 方法执行指定事件的所有匹配 Hook
  - [ ] 按 matcher 过滤匹配当前工具名称的 Hook
  - [ ] 依次执行 Hook，合并决策：deny > allow > modify > none
  - [ ] 如果已经是 deny，可以提前退出
  - [ ] async 模式 Hook 在后台执行，不阻塞 Agent Loop
  - [ ] asyncRewake 模式 Hook 在后台执行，完成后触发 Agent Loop 重新唤醒
  - [ ] Hook 执行超时后跳过，记录超时日志，Agent Loop 继续
  - [ ] Hook 执行失败（非超时）记录错误日志，Agent Loop 继续
  - [ ] 所有 Hook 执行结果记录到执行日志（HookExecutionLog）
  - [ ] 安全不变式：mergeDecisions() 方法确保 Hook allow 不能绕过 settings.json deny
- **Estimated Hours**: 4h

---

## 组 5：CLAUDE.md / DESIGN.md 支持（依赖组 1）

---

### Task: TASK-040 — CLAUDE.md 加载器

- **Priority**: high
- **Blocked By**: TASK-005, TASK-020
- **Target Files**: `src/context/claude-md-loader.ts`
- **Description**: 实现 `ClaudeMdLoader`，从项目目录加载 CLAUDE.md 文件。支持从 CWD 向上遍历查找 CLAUDE.md，支持子目录 CLAUDE.md（操作该子目录时生效），解析 YAML frontmatter，检查文件大小限制（50KB）。
- **Acceptance Criteria**:
  - [ ] 从 CWD 向上遍历到项目根目录，查找所有 CLAUDE.md
  - [ ] 解析 YAML frontmatter
  - [ ] 文件大小超过 50KB 时截断内容，标记 truncated=true，记录警告日志
  - [ ] CLAUDE.md 不存在时返回空数组，不阻塞
  - [ ] 子目录 CLAUDE.md 仅在操作该子目录下的文件时生效
  - [ ] 加载时间不超过 200ms
- **Estimated Hours**: 3h

---

### Task: TASK-041 — DESIGN.md 条件加载器

- **Priority**: high
- **Blocked By**: TASK-005, TASK-020
- **Target Files**: `src/context/design-md-loader.ts`
- **Description**: 实现 `DesignMdLoader`，仅在用户消息包含 UI 设计关键词时加载 DESIGN.md 文件。关键词列表：设计、UI、界面、页面、组件、layout、component、frontend。采用保守策略（宁可多加载）。
- **Acceptance Criteria**:
  - [ ] `shouldLoad()` 方法检查用户消息是否包含 UI 设计关键词（不区分大小写）
  - [ ] 关键词列表：设计、UI、界面、页面、组件、layout、component、frontend
  - [ ] 仅在 shouldLoad() 返回 true 时加载 DESIGN.md
  - [ ] DESIGN.md 不存在时返回 null，不阻塞
  - [ ] 文件大小超过 50KB 时截断，记录警告
  - [ ] 保守策略：包含"设计"但非 UI 设计任务时也加载（宁可多加载）
- **Estimated Hours**: 2h

---

### Task: TASK-042 — 上下文注入器

- **Priority**: high
- **Blocked By**: TASK-040, TASK-041
- **Target Files**: `src/context/injector.ts`
- **Description**: 实现 `ContextInjector`，协调 CLAUDE.md 和 DESIGN.md 的加载，将内容格式化为 `system-reminder` 格式注入到 Agent 上下文中。
- **Acceptance Criteria**:
  - [ ] `loadContext()` 方法加载 CLAUDE.md 和条件加载 DESIGN.md
  - [ ] 将内容格式化为 `<system-reminder>[source]\ncontent\n</system-reminder>` 格式
  - [ ] 多个 CLAUDE.md 文件的内容按顺序拼接
  - [ ] DESIGN.md 内容追加在 CLAUDE.md 之后
  - [ ] 返回 `ContextInjectionResult`，包含加载耗时
  - [ ] 加载时间不超过 200ms
- **Estimated Hours**: 2h

---

## 组 6：Fork Agent / Checkpoint Writer（依赖组 1 + 组 4）

---

### Task: TASK-050 — ForkContext 构建器

- **Priority**: high
- **Blocked By**: TASK-004
- **Target Files**: `src/fork/context-builder.ts`
- **Description**: 实现 `ForkContextBuilder`，在 Fork Agent spawn 时构建完整的 ForkContext。包含快照 system prompt、tool schema、权限规则集、消息列表，生成 watermarkMsgID，验证工具不变量，配置 cache breakpoint。
- **Acceptance Criteria**:
  - [ ] `build()` 方法构建 ForkContext，包含所有必需字段
  - [ ] 快照 system prompt（字符串数组）
  - [ ] 快照 tool schema（Map<string, ToolDefinition>）
  - [ ] 快照权限规则集（PermissionRuleSet：allow/deny/ask）
  - [ ] 深拷贝消息列表（structuredClone）
  - [ ] 生成 watermarkMsgID（`wm-{timestamp}-{uuid}` 格式）
  - [ ] 验证工具不变量：子 Agent 的 tool schema 与父 Agent 完全一致
  - [ ] 工具不变量验证失败时中止 Fork，记录错误日志
  - [ ] 配置 cache breakpoint：system prompt 末尾 + 最后 2 条消息
  - [ ] 构建时间不超过 1 秒
  - [ ] 使用构建开始时刻的快照，确保一致性
- **Estimated Hours**: 3h

---

### Task: TASK-051 — 子 Session 隔离器

- **Priority**: high
- **Blocked By**: TASK-004
- **Target Files**: `src/fork/sub-session-isolator.ts`
- **Description**: 实现 `SubSessionIsolator`，为每个 Fork Agent 创建独立的子 session，与父 session 隔离。管理子 session 的生命周期，支持正常清理和强制清理（超时/异常）。
- **Acceptance Criteria**:
  - [ ] `createSubSession()` 方法创建子 session，生成唯一 sessionId
  - [ ] 子 session 与父 session 隔离，不影响父 session 状态
  - [ ] 父 Agent 的消息流不受子 Agent 影响
  - [ ] 通过 watermarkMsgID 标记消息边界
  - [ ] `cleanupSubSession()` 方法正常清理子 session 资源
  - [ ] `forceCleanup()` 方法强制清理超时或异常的子 session
  - [ ] Fork Agent 完成时自动清理子 session 资源
- **Estimated Hours**: 2h

---

### Task: TASK-052 — Checkpoint Writer Agent

- **Priority**: high
- **Blocked By**: TASK-050, TASK-051
- **Target Files**: `src/fork/checkpoint-writer.ts`
- **Description**: 实现 `CheckpointWriterAgent`，以 Fork Agent 方式运行的后台 Agent，负责在对话过程中生成 checkpoint.md（11 个 section）、MEMORY.md（4 个 section）、notes.md 文件。使用 ForkContext 构建 LLM 请求，利用 KV Cache 共享降低 token 开销。支持原子写入和超时控制（2 分钟）。
- **Acceptance Criteria**:
  - [ ] `execute()` 方法执行 Checkpoint 写入，返回 `CheckpointArtifacts`
  - [ ] 使用 ForkContext 构建 LLM 调用配置（继承 system prompt、tools、messages）
  - [ ] 构建 Checkpoint 系统提示词，指导 LLM 生成 3 个文件
  - [ ] checkpoint.md 包含 11 个 section（Session Info, Current Task, Progress Summary, Key Decisions, Files Modified, Errors Encountered, Pending Items, Context Window State, Tool Usage Summary, User Preferences, Next Steps）
  - [ ] MEMORY.md 包含 4 个 section（Project Context, Technical Decisions, User Preferences, Important Patterns）
  - [ ] notes.md 为临时笔记
  - [ ] 原子写入：先写 .tmp 临时文件，再 rename
  - [ ] 写入失败时保留上次成功的 checkpoint 文件
  - [ ] 超时控制：2 分钟
  - [ ] 不设置 toolAllowlist，保证与父 Agent 的 tool schema 一致
  - [ ] 写入一次完整 checkpoint 不超过 2 分钟
- **Estimated Hours**: 4h

---

### Task: TASK-053 — Fork Agent 管理器

- **Priority**: high
- **Blocked By**: TASK-050, TASK-051, TASK-052
- **Target Files**: `src/fork/agent-manager.ts`
- **Description**: 实现 `ForkAgentManager`，管理 Fork Agent 的生命周期。在 token 超阈值时触发 Checkpoint Writer，后台启动不阻塞父 Agent。通过 WebSocket 推送写入进度和完成/错误事件。支持最小间隔控制和孤儿 Session 清理。
- **Acceptance Criteria**:
  - [ ] `triggerCheckpoint()` 方法检查启用状态、token 阈值、最小间隔后触发
  - [ ] 构建 ForkContext，创建子 Session，后台启动 Checkpoint Writer
  - [ ] 不 await Checkpoint Writer，不阻塞父 Agent
  - [ ] Checkpoint Writer 完成后推送 `checkpoint:complete` WebSocket 事件
  - [ ] Checkpoint Writer 失败后推送 `checkpoint:error` WebSocket 事件
  - [ ] Checkpoint Writer 完成后清理子 session 资源
  - [ ] Checkpoint Writer 异常退出时父 Agent 不受影响，记录错误日志
  - [ ] `cleanupOrphanSessions()` 方法定时扫描并清理超时的孤儿 session（5 分钟超时）
  - [ ] 默认 token 阈值 50000，最小间隔 300000ms（5 分钟）
- **Estimated Hours**: 3h

---

## 组 7：Skill 系统增强（依赖组 2-6）

---

### Task: TASK-060 — Skill 与 Rules 集成

- **Priority**: high
- **Blocked By**: TASK-023, TASK-042
- **Target Files**: `src/integration/skill-rules.ts`
- **Description**: 实现 `SkillRulesIntegration`，将 Rules 加载的合并结果和 CLAUDE.md 内容传递给 System Prompt Skill，作为 system prompt 组装的一部分。扩展 PromptSections 新增 rules、claudeMd、designMd 三个 section。
- **Acceptance Criteria**:
  - [ ] `injectRulesToPrompt()` 方法将 Rules 合并文本注入到 SystemPromptSkill 的参数中
  - [ ] Rules 内容注入到 system prompt 的用户上下文部分（不覆盖基础模板）
  - [ ] CLAUDE.md 内容传递给 SystemPromptSkill
  - [ ] 扩展 PromptSections 接口新增 rules、claudeMd、designMd 字段
  - [ ] Rules 内容与 system prompt 基础模板矛盾时，Rules 追加到用户上下文部分
  - [ ] 传递 rulesMetadata（加载规则数、跳过数、耗时）
- **Estimated Hours**: 3h

---

### Task: TASK-061 — Skill 与 Hooks 集成

- **Priority**: high
- **Blocked By**: TASK-035
- **Target Files**: `src/integration/skill-hooks.ts`
- **Description**: 实现 `SkillHooksIntegration`，在 Agent Loop 的关键生命周期点集成 Hooks 执行：SessionStart（首次迭代前）、PreToolUse（工具执行前）、PostToolUse（工具执行后）、SessionEnd（Loop 结束后）。实现 Hook 决策与 Permission Skill 决策的合并逻辑（安全不变式）。
- **Acceptance Criteria**:
  - [ ] SessionStart Hook 在 Agent Loop 首次迭代前执行
  - [ ] PreToolUse Hook 在 Tool Execution Skill 执行工具前触发
  - [ ] PostToolUse Hook 在 Tool Execution Skill 完成工具执行后触发
  - [ ] SessionEnd Hook 在 Agent Loop 正常结束后触发
  - [ ] `mergeDecisions()` 方法实现安全不变式：settings.json deny > Permission deny > Hook deny > Hook allow + Permission allow = allow
  - [ ] Hook allow 但 settings.json deny → 最终 deny
  - [ ] Permission deny 但 Hook allow → 最终 deny
  - [ ] Hook deny 但 Permission allow → 最终 deny
  - [ ] 双方都 allow → 最终 allow
  - [ ] 任一方 confirm/modify → 最终 confirm
- **Estimated Hours**: 4h

---

### Task: TASK-062 — Skill 与 MCP 集成

- **Priority**: high
- **Blocked By**: TASK-012, TASK-013, TASK-014
- **Target Files**: `src/integration/skill-mcp.ts`
- **Description**: 实现 `SkillMCPIntegration`，将 MCP 工具注册到 ToolRegistry，使 Tool Execution Skill 能够执行 MCP 工具。将 MCP 工具纳入 Permission Skill 的权限检查范围，MCP 服务器连接状态通过 WebSocket 推送。
- **Acceptance Criteria**:
  - [ ] `initialize()` 方法连接所有 MCP 服务器并注册工具
  - [ ] MCP 工具注册到 ToolRegistry，Tool Execution Skill 可调用
  - [ ] MCP 工具的 ToolDefinition 传递给 Agent Loop 的 getAvailableTools
  - [ ] MCP 工具被调用时通过 MCP Client 转发到对应 MCP Server
  - [ ] MCP 工具纳入 Permission Skill 的权限检查范围
  - [ ] MCP 服务器连接状态变更时通过 WebSocket 推送 `mcp:status` 事件
  - [ ] MCP 工具列表更新时推送 `mcp:tools_updated` 事件
  - [ ] MCP Server 在工具调用时断开，返回工具调用失败结果，触发 Error Recovery Skill
- **Estimated Hours**: 3h

---

## 组 8：Agent Loop 集成改造（依赖组 7）

---

### Task: TASK-070 — Agent Loop V2 扩展入口

- **Priority**: high
- **Blocked By**: TASK-060, TASK-061, TASK-062, TASK-053
- **Target Files**: `src/integration/agent-loop-v2.ts`, `src/engine/agent-loop.ts`
- **Description**: 在现有 AgentLoop 中插入 V2 扩展的调用点。改造原则：不修改现有接口，通过扩展 `AgentLoopConfig` 和新增生命周期钩子实现。在关键位置集成 MCP 工具刷新、Rules 加载、CLAUDE.md/DESIGN.md 加载、Hook 执行、Checkpoint 触发。
- **Acceptance Criteria**:
  - [ ] 扩展 `AgentLoopConfig` 新增 mcpServers、checkpointConfig、hooksConfigPath、enableRules、enableClaudeMd 字段
  - [ ] Agent Loop 首次迭代前执行 SessionStart Hook
  - [ ] 每轮迭代开始时刷新 MCP 工具列表
  - [ ] 每轮迭代开始时加载 Rules（支持运行期间修改规则文件后下一轮生效）
  - [ ] 每轮迭代开始时加载 CLAUDE.md / DESIGN.md
  - [ ] System Prompt 组装时注入 Rules + CLAUDE.md 内容
  - [ ] 工具执行前触发 PreToolUse Hook，合并 Hook 决策与 Permission 决策
  - [ ] 工具执行后触发 PostToolUse Hook
  - [ ] 每轮迭代结束时检查 Checkpoint 触发条件
  - [ ] Agent Loop 正常结束后触发 SessionEnd Hook
  - [ ] 现有 6 个策略 Skill 的接口不变
  - [ ] V2 功能可通过配置开关独立启用/禁用
- **Estimated Hours**: 4h

---

### Task: TASK-071 — WebSocket 事件扩展

- **Priority**: high
- **Blocked By**: TASK-070
- **Target Files**: `src/server/types.ts`, `src/server/websocket.ts`
- **Description**: 扩展 WebSocket 事件类型，新增 MCP 状态、Hook 执行结果、上下文加载、Checkpoint 进度等推送事件。确保向后兼容，新增事件不影响旧版客户端。
- **Acceptance Criteria**:
  - [ ] 新增 `mcp:status` 事件（MCPServerInfo）
  - [ ] 新增 `mcp:tools_updated` 事件（{ serverName, tools }）
  - [ ] 新增 `hook:executed` 事件（{ event, decision, duration }）
  - [ ] 新增 `context:loaded` 事件（{ claudeMdCount, designMdLoaded }）
  - [ ] 新增 `checkpoint:progress` 事件（{ sessionId, progress }）
  - [ ] 新增 `checkpoint:complete` 事件（{ sessionId, artifacts }）
  - [ ] 新增 `checkpoint:error` 事件（{ sessionId, error }）
  - [ ] 现有 WebSocket 事件协议向后兼容
  - [ ] 在 `server/types.ts` 中新增事件常量
- **Estimated Hours**: 2h

---

## 组 9：Web UI 和后端 API 更新（依赖组 8）

---

### Task: TASK-080 — 后端 API 新增 MCP/Rules/Hooks/Checkpoint 端点

- **Priority**: high
- **Blocked By**: TASK-070, TASK-071
- **Target Files**: `src/server/routes/index.ts`, `src/server/routes/mcp.ts`, `src/server/routes/hooks.ts`, `src/server/routes/rules.ts`, `src/server/routes/checkpoint.ts`
- **Description**: 新增 REST API 端点，支持 MCP 服务器管理、Hook 配置查看、Rules 列表查看、Checkpoint 状态查询和手动触发。
- **Acceptance Criteria**:
  - [ ] `GET /api/mcp/servers` — 获取 MCP 服务器列表及状态
  - [ ] `POST /api/mcp/servers` — 添加 MCP 服务器配置
  - [ ] `DELETE /api/mcp/servers/:name` — 断开并移除 MCP 服务器
  - [ ] `GET /api/mcp/servers/:name/tools` — 获取指定服务器的工具列表
  - [ ] `GET /api/mcp/servers/:name/resources` — 获取指定服务器的资源列表
  - [ ] `GET /api/mcp/servers/:name/prompts` — 获取指定服务器的 Prompt 模板列表
  - [ ] `GET /api/hooks` — 获取当前 Hook 配置
  - [ ] `GET /api/rules` — 获取当前加载的规则列表
  - [ ] `GET /api/checkpoint/status` — 获取 Checkpoint 状态
  - [ ] `POST /api/checkpoint/trigger` — 手动触发 Checkpoint
  - [ ] 所有端点使用统一的错误处理模式（AppError + handleError）
- **Estimated Hours**: 4h

---

### Task: TASK-081 — Web UI 新增 MCP 服务器管理面板

- **Priority**: medium
- **Blocked By**: TASK-080
- **Target Files**: `web/src/components/MCPServerPanel.tsx`, `web/src/components/MCPServerCard.tsx`
- **Description**: 在 Web UI 新增 MCP 服务器管理面板，显示已连接的 MCP 服务器列表、连接状态、工具数量，支持添加/移除 MCP 服务器配置。
- **Acceptance Criteria**:
  - [ ] 显示已连接的 MCP 服务器列表（名称、状态、工具数量）
  - [ ] 连接状态实时更新（通过 WebSocket `mcp:status` 事件）
  - [ ] 支持添加 MCP 服务器配置（stdio/SSE 两种传输方式）
  - [ ] 支持移除 MCP 服务器
  - [ ] 点击服务器卡片展开工具列表
  - [ ] 使用 Tailwind CSS utility classes 样式
  - [ ] 使用骨架屏加载模式
- **Estimated Hours**: 4h

---

### Task: TASK-082 — Web UI 新增 Rules 编辑器

- **Priority**: medium
- **Blocked By**: TASK-080
- **Target Files**: `web/src/components/RulesPanel.tsx`, `web/src/components/RuleCard.tsx`
- **Description**: 在 Web UI 新增 Rules 面板，显示当前加载的规则列表、优先级、条件匹配状态，支持查看规则内容。
- **Acceptance Criteria**:
  - [ ] 显示当前加载的规则列表（文件路径、优先级、描述）
  - [ ] 显示条件匹配状态（paths glob 模式是否匹配当前 CWD）
  - [ ] 点击规则卡片展开查看完整内容
  - [ ] 显示跳过的规则及原因
  - [ ] 使用 Tailwind CSS utility classes 样式
- **Estimated Hours**: 3h

---

### Task: TASK-083 — Web UI 新增 Hooks 配置面板

- **Priority**: medium
- **Blocked By**: TASK-080
- **Target Files**: `web/src/components/HooksPanel.tsx`, `web/src/components/HookCard.tsx`
- **Description**: 在 Web UI 新增 Hooks 配置面板，显示当前 Hook 配置列表、执行结果日志，支持查看 Hook 详情。
- **Acceptance Criteria**:
  - [ ] 显示当前 Hook 配置列表（事件、类型、matcher、执行模式）
  - [ ] 显示 Hook 执行结果日志（通过 WebSocket `hook:executed` 事件实时更新）
  - [ ] 点击 Hook 卡片展开查看详细配置
  - [ ] 显示执行耗时、是否超时、决策结果
  - [ ] 使用 Tailwind CSS utility classes 样式
- **Estimated Hours**: 3h

---

### Task: TASK-084 — Web UI 新增 Checkpoint 可视化

- **Priority**: medium
- **Blocked By**: TASK-080
- **Target Files**: `web/src/components/CheckpointPanel.tsx`, `web/src/components/CheckpointTimeline.tsx`
- **Description**: 在 Web UI 新增 Checkpoint 可视化面板，显示 Checkpoint 写入进度、历史记录，支持查看 checkpoint.md、MEMORY.md、notes.md 内容。
- **Acceptance Criteria**:
  - [ ] 显示 Checkpoint 写入进度（通过 WebSocket `checkpoint:progress` 事件）
  - [ ] 显示 Checkpoint 完成通知（`checkpoint:complete` 事件）
  - [ ] 显示 Checkpoint 错误提示（`checkpoint:error` 事件）
  - [ ] 显示历史 Checkpoint 时间线
  - [ ] 点击 Checkpoint 条目展开查看 checkpoint.md、MEMORY.md、notes.md 内容
  - [ ] 支持手动触发 Checkpoint（调用 `POST /api/checkpoint/trigger`）
  - [ ] 使用 Tailwind CSS utility classes 样式
  - [ ] 使用骨架屏加载模式
- **Estimated Hours**: 4h

---

## 组 10：测试和文档（依赖组 9）

---

### Task: TASK-090 — MCP 子系统单元测试

- **Priority**: high
- **Blocked By**: TASK-011, TASK-012, TASK-013, TASK-014
- **Target Files**: `tests/mcp/client-manager.test.ts`, `tests/mcp/stdio-connection.test.ts`, `tests/mcp/sse-connection.test.ts`, `tests/mcp/tool-discovery.test.ts`, `tests/mcp/resource-access.test.ts`, `tests/mcp/prompt-template.test.ts`
- **Description**: 为 MCP 子系统的所有模块编写单元测试，使用 Node.js 原生测试运行器（`node --import tsx --test`）。覆盖连接管理、工具发现注册、资源访问、Prompt 模板等核心功能。
- **Acceptance Criteria**:
  - [ ] MCPClientManager 单元测试：初始化、连接、断开、工具调用、资源读取、Prompt 获取
  - [ ] StdioMCPConnection 单元测试：连接建立、重连机制、超时处理
  - [ ] SSEMCPConnection 单元测试：连接建立、重连机制
  - [ ] MCP 工具发现注册测试：工具列表获取、格式转换、命名空间前缀、动态刷新
  - [ ] MCP 资源访问测试：资源读取、订阅、错误处理
  - [ ] MCP Prompt 模板测试：列表获取、内容获取、参数化填充
  - [ ] 使用 Mock MCP Server 进行测试
  - [ ] 测试覆盖率 ≥ 80%
- **Estimated Hours**: 4h

---

### Task: TASK-091 — Rules 子系统单元测试

- **Priority**: high
- **Blocked By**: TASK-023
- **Target Files**: `tests/rules/loader.test.ts`, `tests/rules/parser.test.ts`, `tests/rules/condition-matcher.test.ts`, `tests/rules/include-resolver.test.ts`, `tests/rules/merger.test.ts`
- **Description**: 为 Rules 子系统的所有模块编写单元测试。覆盖规则解析、条件匹配、@include 解析、优先级合并、4 级目录扫描等核心功能。
- **Acceptance Criteria**:
  - [ ] RuleParser 单元测试：frontmatter 解析、正文提取、格式错误处理
  - [ ] RuleConditionMatcher 单元测试：paths glob 匹配、无条件匹配、enabled=false
  - [ ] IncludeResolver 单元测试：@include 解析、循环引用检测、自引用检测、文件不存在
  - [ ] RuleMerger 单元测试：优先级排序、合并文本
  - [ ] RulesLoader 单元测试：4 级目录扫描、完整加载流程、空目录处理
  - [ ] 使用临时目录创建测试规则文件
  - [ ] 测试覆盖率 ≥ 80%
- **Estimated Hours**: 3h

---

### Task: TASK-092 — Hooks 子系统单元测试

- **Priority**: high
- **Blocked By**: TASK-035
- **Target Files**: `tests/hooks/registry.test.ts`, `tests/hooks/executor.test.ts`, `tests/hooks/command-hook.test.ts`, `tests/hooks/prompt-hook.test.ts`, `tests/hooks/http-hook.test.ts`, `tests/hooks/agent-hook.test.ts`
- **Description**: 为 Hooks 子系统的所有模块编写单元测试。覆盖 Hook 注册、执行、4 种执行器、安全不变式、超时处理等核心功能。
- **Acceptance Criteria**:
  - [ ] HookRegistry 单元测试：从 hooks.json 加载、注册、查询、matcher 匹配
  - [ ] HookExecutor 单元测试：决策合并、提前退出、async 模式、超时处理
  - [ ] CommandHook 单元测试：命令执行、环境变量注入、超时、非零退出码
  - [ ] PromptHook 单元测试：LLM 评估、决策解析、超时
  - [ ] HttpHook 单元测试：HTTP POST、响应解析、目标不可达、超时
  - [ ] AgentHook 单元测试：子 Agent 启动、决策收集、超时
  - [ ] 安全不变式测试：Hook allow 不能绕过 settings.json deny
  - [ ] 测试覆盖率 ≥ 80%
- **Estimated Hours**: 4h

---

### Task: TASK-093 — Context / Fork 子系统单元测试

- **Priority**: high
- **Blocked By**: TASK-042, TASK-053
- **Target Files**: `tests/context/claude-md-loader.test.ts`, `tests/context/design-md-loader.test.ts`, `tests/context/injector.test.ts`, `tests/fork/context-builder.test.ts`, `tests/fork/checkpoint-writer.test.ts`, `tests/fork/agent-manager.test.ts`, `tests/fork/sub-session-isolator.test.ts`
- **Description**: 为 Context Injector 和 Fork 子系统的所有模块编写单元测试。覆盖 CLAUDE.md 加载、DESIGN.md 条件加载、上下文注入、ForkContext 构建、Checkpoint Writer、子 Session 隔离等核心功能。
- **Acceptance Criteria**:
  - [ ] ClaudeMdLoader 单元测试：向上遍历查找、frontmatter 解析、大小限制、子目录加载
  - [ ] DesignMdLoader 单元测试：关键词匹配、条件加载、文件不存在
  - [ ] ContextInjector 单元测试：system-reminder 格式化、多文件拼接
  - [ ] ForkContextBuilder 单元测试：快照构建、工具不变量验证、watermarkMsgID 生成
  - [ ] CheckpointWriterAgent 单元测试：LLM 调用配置、产出物解析、原子写入、超时
  - [ ] ForkAgentManager 单元测试：触发条件检查、后台执行、WebSocket 推送、孤儿清理
  - [ ] SubSessionIsolator 单元测试：创建、清理、强制清理
  - [ ] 测试覆盖率 ≥ 80%
- **Estimated Hours**: 4h

---

### Task: TASK-094 — 集成层和 Agent Loop 集成测试

- **Priority**: high
- **Blocked By**: TASK-070, TASK-060, TASK-061, TASK-062
- **Target Files**: `tests/integration/skill-rules.test.ts`, `tests/integration/skill-hooks.test.ts`, `tests/integration/skill-mcp.test.ts`, `tests/integration/agent-loop-v2.test.ts`
- **Description**: 编写集成测试，验证 V2 扩展与现有 Skill/Engine 的集成是否正确。覆盖 Rules 注入 SystemPromptSkill、Hooks 与 PermissionSkill 决策合并、MCP 工具注册和调用、Agent Loop V2 完整迭代流程等。
- **Acceptance Criteria**:
  - [ ] SkillRulesIntegration 集成测试：Rules 注入到 SystemPromptSkill、PromptSections 扩展
  - [ ] SkillHooksIntegration 集成测试：PreToolUse/PostToolUse Hook 执行、决策合并安全不变式
  - [ ] SkillMCPIntegration 集成测试：MCP 工具注册到 ToolRegistry、工具调用转发
  - [ ] Agent Loop V2 集成测试：完整迭代流程（MCP 刷新 + Rules 加载 + Context 注入 + Hook 执行 + Checkpoint 触发）
  - [ ] 降级测试：MCP 不可用时 Agent Loop 正常运行
  - [ ] 降级测试：Rules/Hooks 配置不存在时 Agent Loop 正常运行
  - [ ] 使用 Mock LLM 和 Mock MCP Server 进行端到端测试
- **Estimated Hours**: 4h

---

### Task: TASK-095 — REST API 端到端测试

- **Priority**: medium
- **Blocked By**: TASK-080
- **Target Files**: `tests/api/mcp.test.ts`, `tests/api/hooks.test.ts`, `tests/api/rules.test.ts`, `tests/api/checkpoint.test.ts`
- **Description**: 为新增的 REST API 端点编写端到端测试，验证 HTTP 请求/响应的正确性。
- **Acceptance Criteria**:
  - [ ] MCP API 测试：GET/POST/DELETE /api/mcp/servers、GET tools/resources/prompts
  - [ ] Hooks API 测试：GET /api/hooks
  - [ ] Rules API 测试：GET /api/rules
  - [ ] Checkpoint API 测试：GET /api/checkpoint/status、POST /api/checkpoint/trigger
  - [ ] 错误响应格式验证（AppError + handleError 统一格式）
  - [ ] 使用 supertest 或类似库发送 HTTP 请求
- **Estimated Hours**: 3h

---

### Task: TASK-096 — 文档更新

- **Priority**: low
- **Blocked By**: TASK-094
- **Target Files**: `docs/v2-extensions.md`, `docs/mcp-guide.md`, `docs/rules-guide.md`, `docs/hooks-guide.md`, `docs/checkpoint-guide.md`
- **Description**: 更新项目文档，新增 V2 Extensions 的使用指南和配置说明。
- **Acceptance Criteria**:
  - [ ] V2 Extensions 总体介绍文档
  - [ ] MCP 服务器配置和使用指南（stdio/SSE 两种方式）
  - [ ] Rules 系统配置指南（4 级优先级、条件匹配、@include 指令）
  - [ ] Hooks 系统配置指南（4 种类型、7 种事件、安全不变式）
  - [ ] Checkpoint Writer 配置和使用指南
  - [ ] CLAUDE.md / DESIGN.md 使用说明
  - [ ] API 参考文档
- **Estimated Hours**: 3h

---

## 任务依赖关系总览

```
组 1（类型定义，可并行）
  TASK-001 (MCP Types) ──┐
  TASK-002 (Rules Types) ──┤
  TASK-003 (Hooks Types) ──┤
  TASK-004 (Fork Types) ──┤
  TASK-005 (Context Types) ─┘
                          │
组 2（MCP 协议支持）      │
  TASK-010 ← TASK-001 ───┤
  TASK-011 ← TASK-010    │
  TASK-012 ← TASK-011    │
  TASK-013 ← TASK-011    │
  TASK-014 ← TASK-011    │
                          │
组 3（Rules 系统）        │
  TASK-020 ← TASK-002 ───┤
  TASK-021 ← TASK-020    │
  TASK-022 ← TASK-020    │
  TASK-023 ← TASK-020,021,022
                          │
组 4（Hooks 系统）        │
  TASK-030 ← TASK-003 ───┤
  TASK-031 ← TASK-003    │
  TASK-032 ← TASK-003    │
  TASK-033 ← TASK-003    │
  TASK-034 ← TASK-003,004 │
  TASK-035 ← TASK-030~034 │
                          │
组 5（Context 支持）      │
  TASK-040 ← TASK-005,020 ┤
  TASK-041 ← TASK-005,020 │
  TASK-042 ← TASK-040,041 │
                          │
组 6（Fork/Checkpoint）   │
  TASK-050 ← TASK-004 ───┤
  TASK-051 ← TASK-004    │
  TASK-052 ← TASK-050,051 │
  TASK-053 ← TASK-050~052 │
                          │
组 7（Skill 集成）        │
  TASK-060 ← TASK-023,042 │
  TASK-061 ← TASK-035    │
  TASK-062 ← TASK-012~014 │
                          │
组 8（Agent Loop 改造）   │
  TASK-070 ← TASK-060~062,053
  TASK-071 ← TASK-070    │
                          │
组 9（Web UI + API）      │
  TASK-080 ← TASK-070,071 │
  TASK-081 ← TASK-080    │
  TASK-082 ← TASK-080    │
  TASK-083 ← TASK-080    │
  TASK-084 ← TASK-080    │
                          │
组 10（测试 + 文档）      │
  TASK-090 ← TASK-011~014 │
  TASK-091 ← TASK-023    │
  TASK-092 ← TASK-035    │
  TASK-093 ← TASK-042,053 │
  TASK-094 ← TASK-070    │
  TASK-095 ← TASK-080    │
  TASK-096 ← TASK-094    │
```