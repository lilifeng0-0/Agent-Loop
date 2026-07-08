# **1. 实现模型**

## **1.1 上下文视图**

skill-canvas V2 Extensions 在现有系统中的位置如下：

```mermaid
graph TB
    subgraph "Web UI"
        Browser["浏览器客户端"]
    end

    subgraph "skill-canvas Server"
        Express["Express HTTP"]
        WS["WebSocket Server"]
        Router["REST API Routes"]
    end

    subgraph "V2 Extensions（本次设计范围）"
        MCP["MCP Client Manager"]
        Rules["Rules Engine"]
        Hooks["Hooks Engine"]
        CtxInj["Context Injector"]
        ForkMgr["Fork Agent Manager"]
        ChkWriter["Checkpoint Writer"]
    end

    subgraph "现有核心引擎"
        AL["Agent Loop"]
        SPS["System Prompt Skill"]
        PermS["Permission Skill"]
        TES["Tool Execution Skill"]
        ERS["Error Recovery Skill"]
        CS["Compression Skill"]
        MPS["Message Postprocess Skill"]
        TR["Tool Registry"]
        EO["Evolution Orchestrator"]
    end

    subgraph "外部系统"
        MCPServer["MCP Server(s)"]
        LLM["LLM Provider"]
        FS["文件系统"]
    end

    Browser -->|HTTP/WS| Express
    Browser -->|WS| WS
    Express --> Router
    WS --> AL

    AL --> SPS
    AL --> PermS
    AL --> TES
    AL --> ERS
    AL --> CS
    AL --> MPS

    MCP -->|注册工具| TR
    MCP -->|转发调用| MCPServer
    Rules -->|注入规则| SPS
    Hooks -->|拦截决策| PermS
    Hooks -->|拦截执行| TES
    CtxInj -->|注入上下文| SPS
    ForkMgr -->|spawn 子 Agent| AL
    ChkWriter -->|写入文件| FS

    AL -->|LLM 调用| LLM
    TES -->|执行工具| TR
    AL -->|推送事件| WS
```

### 1.1.1 与现有模块的集成边界

| 现有模块 | V2 集成方式 | 变更类型 |
|---------|-----------|---------|
| `AgentLoop` | 新增 MCP/Rules/Hooks/Fork 生命周期钩子调用点 | 扩展（不修改现有接口） |
| `SystemPromptSkill` | 接收 Rules + CLAUDE.md 内容，注入到 prompt sections | 扩展 params |
| `PermissionSkill` | 与 Hooks 决策合并，安全不变式校验 | 扩展 params |
| `ToolExecutionSkill` | PreToolUse/PostToolUse Hook 拦截 | 扩展执行流程 |
| `ToolRegistry` | 注册 MCP 工具（带 `mcp__` 前缀） | 扩展注册来源 |
| `WsServer` | 新增 MCP/Hooks/Checkpoint 事件推送 | 扩展事件类型 |
| `server/types.ts` | 新增 V2 WebSocket 事件常量 | 扩展类型 |

## **1.2 服务/组件总体架构**

```mermaid
graph LR
    subgraph "MCP 子系统"
        MCM["MCPClientManager"]
        MC1["MCPConnection (stdio)"]
        MC2["MCPConnection (sse)"]
        MTD["MCPToolDiscovery"]
        MRA["MCPResourceAccess"]
        MPT["MCPPromptTemplate"]
    end

    subgraph "Rules 子系统"
        RL["RulesLoader"]
        RP["RuleParser"]
        RCM["RuleConditionMatcher"]
        RI["IncludeResolver"]
        RM["RuleMerger"]
    end

    subgraph "Hooks 子系统"
        HR["HookRegistry"]
        HE["HookExecutor"]
        HC["CommandHook"]
        HP["PromptHook"]
        HH["HttpHook"]
        HA["AgentHook"]
    end

    subgraph "Context 子系统"
        CL["ClaudeMdLoader"]
        DL["DesignMdLoader"]
        CI2["ContextInjector"]
    end

    subgraph "Fork 子系统"
        FCB["ForkContextBuilder"]
        FAM["ForkAgentManager"]
        CWA["CheckpointWriterAgent"]
        SSI["SubSessionIsolator"]
    end

    MCM --> MC1
    MCM --> MC2
    MCM --> MTD
    MCM --> MRA
    MCM --> MPT

    RL --> RP
    RL --> RCM
    RL --> RI
    RL --> RM

    HR --> HE
    HE --> HC
    HE --> HP
    HE --> HH
    HE --> HA

    CL --> CI2
    DL --> CI2

    FCB --> FAM
    FAM --> CWA
    FAM --> SSI
```

## **1.3 实现设计文档**

### 1.3.1 MCP 协议支持

#### 架构概览

MCP 子系统作为 MCP 协议的客户端层，负责连接外部 MCP 服务器、发现工具/资源/Prompt，并将它们桥接到 skill-canvas 的现有工具和 Skill 体系中。

```mermaid
sequenceDiagram
    participant AL as Agent Loop
    participant MCM as MCPClientManager
    participant MC as MCPConnection
    participant MS as MCP Server
    participant TR as ToolRegistry
    participant SPS as SystemPromptSkill

    AL->>MCM: initialize(config[])
    MCM->>MC: connect(stdio/sse)
    MC->>MS: initialize handshake
    MS-->>MC: capabilities
    MC->>MS: tools/list
    MS-->>MC: Tool[]
    MC-->>MCM: MCPToolDef[]
    MCM->>MCM: 转换为内部 ToolDefinition
    MCM->>TR: register(mcp__{name}__{tool})
    MCM-->>AL: 连接状态 + 工具数量

    Note over AL,SPS: Agent Loop 迭代中

    AL->>TR: getAvailableTools()
    TR-->>AL: 含 MCP 工具的完整列表
    AL->>SPS: 组装 system prompt（含 MCP 工具描述）
```

#### 核心类型定义

```typescript
// src/mcp/types.ts

/** MCP 传输方式 */
type MCPTransportType = 'stdio' | 'sse'

/** MCP 服务器配置 */
interface MCPServerConfig {
  /** 服务器唯一标识，不可包含双下划线 */
  serverName: string
  /** 传输方式 */
  transportType: MCPTransportType
  /** SSE 模式端点 URL */
  endpoint?: string
  /** stdio 模式启动命令 */
  command?: string
  /** stdio 模式命令参数 */
  args?: string[]
  /** 环境变量 */
  env?: Record<string, string>
  /** SSE 模式请求头 */
  headers?: Record<string, string>
}

/** MCP 服务器连接状态 */
type MCPConnectionStatus = 'connecting' | 'connected' | 'disconnected' | 'error'

/** MCP 服务器信息 */
interface MCPServerInfo {
  serverName: string
  status: MCPConnectionStatus
  toolCount: number
  resourceCount: number
  promptCount: number
  lastConnectedAt: number | null
  retryCount: number
}

/** MCP 工具定义（从 MCP Server 发现） */
interface MCPToolDef {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

/** MCP 资源 */
interface MCPResource {
  uri: string
  name: string
  description?: string
  mimeType?: string
}

/** MCP Prompt 模板 */
interface MCPPromptTemplate {
  name: string
  description?: string
  arguments?: Array<{
    name: string
    description?: string
    required?: boolean
  }>
}
```

#### MCPClientManager 设计

```typescript
// src/mcp/client-manager.ts

interface MCPClientManagerConfig {
  /** MCP 服务器配置列表 */
  servers: MCPServerConfig[]
  /** 连接超时（毫秒），默认 5000 */
  connectTimeout?: number
  /** 最大重试次数，默认 3 */
  maxRetries?: number
  /** 重试间隔（毫秒），默认 5000 */
  retryInterval?: number
  /** 工具注册表引用 */
  toolRegistry: ToolRegistry
  /** 事件回调 */
  onStatusChange?: (info: MCPServerInfo) => void
}

class MCPClientManager {
  private connections: Map<string, MCPConnection>
  private config: MCPClientManagerConfig

  /** 初始化所有 MCP 连接 */
  async initialize(): Promise<void>

  /** 连接单个 MCP 服务器 */
  async connect(config: MCPServerConfig): Promise<void>

  /** 断开指定 MCP 服务器 */
  async disconnect(serverName: string): Promise<void>

  /** 获取所有服务器状态 */
  getServerInfos(): MCPServerInfo[]

  /** 调用 MCP 工具 */
  async callTool(serverName: string, toolName: string, args: Record<string, unknown>): Promise<ToolExecutionResult>

  /** 读取 MCP 资源 */
  async readResource(uri: string): Promise<string>

  /** 获取 Prompt 模板列表 */
  async listPrompts(serverName: string): Promise<MCPPromptTemplate[]>

  /** 获取 Prompt 模板内容 */
  async getPrompt(serverName: string, name: string, args?: Record<string, string>): Promise<string>

  /** 关闭所有连接 */
  async close(): Promise<void>
}
```

#### MCPConnection 设计（传输层抽象）

```typescript
// src/mcp/connection.ts

interface MCPConnectionConfig {
  serverName: string
  transportType: MCPTransportType
  connectTimeout: number
  maxRetries: number
  retryInterval: number
}

abstract class MCPConnection {
  protected status: MCPConnectionStatus = 'disconnected'
  protected retryCount = 0

  abstract connect(): Promise<void>
  abstract disconnect(): Promise<void>
  abstract listTools(): Promise<MCPToolDef[]>
  abstract callTool(name: string, args: Record<string, unknown>): Promise<unknown>
  abstract listResources(): Promise<MCPResource[]>
  abstract readResource(uri: string): Promise<string>
  abstract listPrompts(): Promise<MCPPromptTemplate[]>
  abstract getPrompt(name: string, args?: Record<string, string>): Promise<string>

  getStatus(): MCPConnectionStatus
}

// src/mcp/stdio-connection.ts
class StdioMCPConnection extends MCPConnection {
  private process: ChildProcess | null = null
  private client: Client | null = null  // @modelcontextprotocol/sdk Client

  async connect(): Promise<void> {
    // 1. 启动子进程
    // 2. 创建 StdioClientTransport
    // 3. 初始化 MCP Client
    // 4. 发送 initialize 请求
    // 5. 发送 initialized 通知
  }
}

// src/mcp/sse-connection.ts
class SSEMCPConnection extends MCPConnection {
  private client: Client | null = null

  async connect(): Promise<void> {
    // 1. 创建 SSEClientTransport
    // 2. 初始化 MCP Client
    // 3. 发送 initialize 请求
  }
}
```

#### MCP 工具注册与命名空间

MCP 工具注册到 `ToolRegistry` 时，使用 `mcp__{serverName}__{toolName}` 格式命名，防止命名冲突：

```typescript
// 伪代码：MCP 工具注册流程
function registerMCPTools(serverName: string, tools: MCPToolDef[], registry: ToolRegistry): void {
  for (const tool of tools) {
    const prefixedName = `mcp__${serverName}__${tool.name}`

    // 创建 MCP 工具执行器适配器
    const executor: ToolExecutor = {
      name: prefixedName,
      description: tool.description,
      inputSchema: tool.inputSchema,
      concurrentSafe: false,  // MCP 工具默认不并发安全
      async execute(input, context) {
        return mcpClientManager.callTool(serverName, tool.name, input)
      },
    }

    registry.register(executor)
  }
}
```

#### MCP 工具发现刷新

在 Agent Loop 每轮迭代开始时，检查 MCP 工具列表是否变更：

```typescript
// 伪代码：MCP 工具刷新
async function refreshMCPTools(manager: MCPClientManager, registry: ToolRegistry): Promise<void> {
  for (const [serverName, connection] of manager.connections) {
    if (connection.getStatus() !== 'connected') continue

    const currentTools = await connection.listTools()
    const existingNames = new Set(
      registry.getAll()
        .filter(t => t.name.startsWith(`mcp__${serverName}__`))
        .map(t => t.name)
    )

    // 注册新工具
    for (const tool of currentTools) {
      const prefixedName = `mcp__${serverName}__${tool.name}`
      if (!existingNames.has(prefixedName)) {
        registerSingleMCPTool(serverName, tool, registry)
      }
    }
  }
}
```

#### 自动重连机制

```typescript
// 伪代码：MCP 自动重连
async function handleDisconnection(connection: MCPConnection, config: MCPConnectionConfig): Promise<void> {
  connection.status = 'disconnected'
  let retries = 0

  while (retries < config.maxRetries) {
    await sleep(config.retryInterval)
    try {
      await connection.connect()
      connection.retryCount = retries + 1
      return  // 重连成功
    } catch {
      retries++
    }
  }

  // 重连失败，降级为无 MCP 模式
  connection.status = 'error'
  // Agent Loop 不阻塞，继续运行
}
```

---

### 1.3.2 Rules 系统

#### 架构概览

Rules 子系统负责从 `.skill-canvas/rules/` 目录加载 Markdown 格式的规则文件，解析条件匹配、处理 @include 指令、按优先级合并，最终将规则文本注入到 System Prompt Skill 中。

```mermaid
sequenceDiagram
    participant AL as Agent Loop
    participant RL as RulesLoader
    participant RP as RuleParser
    participant RCM as RuleConditionMatcher
    participant RI as IncludeResolver
    participant RM as RuleMerger
    participant SPS as SystemPromptSkill

    AL->>RL: loadRules(cwd)
    RL->>RL: scanRuleDirs() — 4 级目录
    RL->>RP: parse(file)
    RP-->>RL: ParsedRule{frontmatter, body}
    RL->>RCM: match(rule.paths, cwd)
    RCM-->>RL: boolean
    RL->>RI: resolveIncludes(rule.body)
    RI->>RI: 检测循环引用
    RI-->>RL: 展开后的 body
    RL->>RM: merge(matchedRules[])
    RM-->>RL: 合并后的规则文本
    RL-->>AL: rulesText
    AL->>SPS: execute({rules: rulesText})
```

#### 核心类型定义

```typescript
// src/rules/types.ts

/** 规则优先级（数值越大优先级越高） */
type RulePriority = 0 | 1 | 2 | 3

const RULE_PRIORITY = {
  MANAGED: 0,  // 全局管理规则
  USER: 1,     // 用户级规则
  PROJECT: 2,  // 项目级规则
  LOCAL: 3,    // 本地/CWD 级规则
} as const

/** 规则文件 YAML frontmatter */
interface RuleFrontmatter {
  /** 条件匹配的 glob 模式 */
  paths?: string | string[]
  /** 规则描述 */
  description?: string
  /** 是否启用 */
  enabled?: boolean
}

/** 解析后的规则 */
interface ParsedRule {
  /** 文件路径 */
  filePath: string
  /** 优先级 */
  priority: RulePriority
  /** YAML frontmatter */
  frontmatter: RuleFrontmatter
  /** 规则正文（已展开 @include） */
  body: string
  /** 文件大小（字节） */
  size: number
}

/** 规则加载结果 */
interface RulesLoadResult {
  /** 合并后的规则文本 */
  mergedText: string
  /** 加载的规则列表（按优先级排序） */
  loadedRules: ParsedRule[]
  /** 跳过的规则及原因 */
  skippedRules: Array<{ rule: ParsedRule; reason: string }>
  /** 加载耗时（毫秒） */
  duration: number
}
```

#### 规则文件格式

```markdown
---
paths: "src/**/*.ts"
description: "TypeScript 代码规范"
enabled: true
---

## TypeScript 规范

- 使用 strict mode
- 禁止使用 any 类型
- 所有公共函数必须有类型注解

@include ./common-rules.md
```

#### RulesLoader 设计

```typescript
// src/rules/loader.ts

interface RulesLoaderConfig {
  /** 工作目录 */
  workingDirectory: string
  /** 规则目录名，默认 .skill-canvas/rules */
  rulesDirName?: string
  /** 单文件大小上限（字节），默认 50KB */
  maxFileSize?: number
  /** 总规则大小上限（字节），默认 100KB */
  maxTotalSize?: number
}

class RulesLoader {
  private parser: RuleParser
  private matcher: RuleConditionMatcher
  private includeResolver: IncludeResolver
  private merger: RuleMerger

  /** 加载并合并规则 */
  async loadRules(cwd: string): Promise<RulesLoadResult>

  /** 扫描 4 级规则目录 */
  private scanRuleDirs(cwd: string): Map<RulePriority, string[]>

  /** 加载单个规则文件 */
  private async loadRuleFile(filePath: string, priority: RulePriority): Promise<ParsedRule | null>
}
```

#### 4 级优先级目录扫描

```typescript
// 伪代码：4 级规则目录扫描
function scanRuleDirs(cwd: string): Map<RulePriority, string[]> {
  const result = new Map<RulePriority, string[]>()

  // Level 0: Managed — 全局安装目录
  const managedDir = path.join(os.homedir(), '.skill-canvas', 'rules')
  result.set(0, scanDir(managedDir))

  // Level 1: User — 用户 home 目录
  const userDir = path.join(os.homedir(), '.skill-canvas', 'rules')
  // 与 Managed 合并或独立（取决于配置）

  // Level 2: Project — 项目根目录（git root 或标记文件所在目录）
  const projectDir = path.join(findProjectRoot(cwd), '.skill-canvas', 'rules')
  result.set(2, scanDir(projectDir))

  // Level 3: Local — 当前工作目录
  const localDir = path.join(cwd, '.skill-canvas', 'rules')
  result.set(3, scanDir(localDir))

  return result
}
```

#### 条件规则匹配引擎

```typescript
// src/rules/condition-matcher.ts

class RuleConditionMatcher {
  /** 检查规则是否匹配当前上下文 */
  match(rule: ParsedRule, cwd: string): boolean {
    // 如果没有 paths 字段，无条件匹配
    if (!rule.frontmatter.paths) return true

    const patterns = Array.isArray(rule.frontmatter.paths)
      ? rule.frontmatter.paths
      : [rule.frontmatter.paths]

    // 使用 minimatch 进行 glob 匹配
    return patterns.some(pattern => minimatch(cwd, pattern))
  }
}
```

#### @include 指令解析器

```typescript
// src/rules/include-resolver.ts

class IncludeResolver {
  private resolving: Set<string> = new Set()  // 循环引用检测

  /** 解析 @include 指令 */
  async resolve(body: string, basePath: string): Promise<string> {
    const includeRegex = /@include\s+(.+)/g
    let result = body
    let match: RegExpExecArray | null

    while ((match = includeRegex.exec(body)) !== null) {
      const includePath = path.resolve(basePath, match[1].trim())

      // 循环引用检测
      if (this.resolving.has(includePath)) {
        // 记录警告日志，跳过
        continue
      }

      // 自引用检测
      if (includePath === basePath) {
        // 记录警告日志，跳过
        continue
      }

      this.resolving.add(includePath)

      // 读取被引用文件
      if (await fileExists(includePath)) {
        const content = await readFile(includePath, 'utf-8')
        const resolved = await this.resolve(content, includePath)
        result = result.replace(match[0], resolved)
      } else {
        // 文件不存在，跳过并记录警告
        result = result.replace(match[0], '')
      }

      this.resolving.delete(includePath)
    }

    return result
  }
}
```

#### 规则合并策略

```typescript
// src/rules/merger.ts

class RuleMerger {
  /** 按优先级合并规则 */
  merge(rules: ParsedRule[]): string {
    // 按优先级排序（低 → 高），高优先级在后，覆盖低优先级
    const sorted = [...rules].sort((a, b) => a.priority - b.priority)

    const sections: string[] = []
    for (const rule of sorted) {
      sections.push(rule.body)
    }

    return sections.join('\n\n')
  }
}
```

---

### 1.3.3 Hooks 系统

#### 架构概览

Hooks 子系统在 Agent 生命周期的特定事件点触发自定义处理逻辑，支持 command/prompt/http/agent 四种 Hook 类型，并确保安全不变式（Hook allow 不能绕过 deny）。

```mermaid
sequenceDiagram
    participant AL as Agent Loop
    participant HE as HookExecutor
    participant HR as HookRegistry
    participant PermS as Permission Skill
    participant TES as Tool Execution Skill

    Note over AL: PreToolUse 事件
    AL->>HE: executeHooks(PreToolUse, context)
    HE->>HR: getHooks(PreToolUse)
    HR-->>HE: Hook[]
    HE->>HE: 执行 Hook（command/prompt/http/agent）
    HE-->>AL: HookDecision{allow/deny/modify}

    AL->>PermS: 权限检查
    PermS-->>AL: PermissionDecision

    AL->>AL: mergeDecisions(hook, permission)
    Note over AL: 安全不变式: deny > allow

    alt 允许执行
        AL->>TES: 执行工具
        TES-->>AL: 工具结果
        AL->>HE: executeHooks(PostToolUse, context)
    else 拒绝执行
        AL-->>AL: 返回拒绝消息
    end
```

#### 核心类型定义

```typescript
// src/hooks/types.ts

/** 生命周期事件 */
type HookEvent =
  | 'PreToolUse'
  | 'PostToolUse'
  | 'SessionStart'
  | 'SessionEnd'
  | 'UserPromptSubmit'
  | 'AgentResponseComplete'
  | 'ErrorOccurred'

/** Hook 类型 */
type HookType = 'command' | 'prompt' | 'http' | 'agent'

/** Hook 执行模式 */
type HookExecutionMode = 'sync' | 'async' | 'asyncRewake'

/** Hook 决策 */
type HookDecision = 'allow' | 'deny' | 'modify' | 'none'

/** Hook 配置 */
interface HookConfig {
  /** 生命周期事件 */
  event: HookEvent
  /** Hook 类型 */
  type: HookType
  /** 匹配的工具名称（可选，用于 PreToolUse/PostToolUse） */
  matcher?: string
  /** 执行模式 */
  executionMode?: HookExecutionMode
  /** command 类型配置 */
  command?: {
    script: string
    timeout?: number  // 默认 30000
  }
  /** prompt 类型配置 */
  prompt?: {
    prompt: string
    timeout?: number  // 默认 60000
  }
  /** http 类型配置 */
  http?: {
    url: string
    headers?: Record<string, string>
    timeout?: number  // 默认 30000
  }
  /** agent 类型配置 */
  agent?: {
    instruction: string
    timeout?: number  // 默认 60000
  }
}

/** Hook 执行上下文 */
interface HookExecutionContext {
  /** 触发事件 */
  event: HookEvent
  /** 工具名称（PreToolUse/PostToolUse） */
  toolName?: string
  /** 工具输入参数 */
  toolInput?: Record<string, unknown>
  /** 工具执行结果（PostToolUse） */
  toolResult?: string
  /** 用户消息（UserPromptSubmit） */
  userMessage?: string
  /** Agent 响应（AgentResponseComplete） */
  agentResponse?: string
  /** 错误信息（ErrorOccurred） */
  error?: string
  /** 会话 ID */
  sessionId: string
  /** 工作目录 */
  workingDirectory: string
}

/** Hook 执行结果 */
interface HookResult {
  /** 决策 */
  decision: HookDecision
  /** 修改后的内容（modify 决策时） */
  modifiedContent?: string
  /** 执行耗时 */
  duration: number
  /** 是否超时 */
  timedOut: boolean
  /** 错误信息 */
  error?: string
}

/** hooks.json 根结构 */
interface HooksConfigFile {
  hooks: HookConfig[]
}
```

#### HookRegistry 设计

```typescript
// src/hooks/registry.ts

class HookRegistry {
  private hooks: Map<HookEvent, HookConfig[]>

  /** 从 hooks.json 加载配置 */
  async loadFromFile(filePath: string): Promise<void>

  /** 注册单个 Hook */
  register(config: HookConfig): void

  /** 获取指定事件的所有 Hook */
  getHooks(event: HookEvent): HookConfig[]

  /** 获取匹配指定工具名称的 Hook */
  getMatchingHooks(event: HookEvent, toolName?: string): HookConfig[]
}
```

#### HookExecutor 设计

```typescript
// src/hooks/executor.ts

interface HookExecutorConfig {
  /** LLM 客户端（prompt/agent 类型需要） */
  llmClient?: LLMClient
  /** 默认超时 */
  defaultCommandTimeout?: number
  defaultPromptTimeout?: number
}

class HookExecutor {
  /** 执行指定事件的所有 Hook */
  async executeHooks(event: HookEvent, context: HookExecutionContext): Promise<HookDecision> {
    const hooks = this.registry.getMatchingHooks(event, context.toolName)
    let finalDecision: HookDecision = 'none'

    for (const hook of hooks) {
      const result = await this.executeSingle(hook, context)

      // 合并决策：deny > allow > modify > none
      finalDecision = this.mergeDecisions(finalDecision, result.decision)

      // 如果已经是 deny，可以提前退出
      if (finalDecision === 'deny') break
    }

    return finalDecision
  }

  /** 执行单个 Hook */
  private async executeSingle(hook: HookConfig, context: HookExecutionContext): Promise<HookResult> {
    const timeout = this.getTimeout(hook)

    switch (hook.type) {
      case 'command':
        return this.executeCommandHook(hook, context, timeout)
      case 'prompt':
        return this.executePromptHook(hook, context, timeout)
      case 'http':
        return this.executeHttpHook(hook, context, timeout)
      case 'agent':
        return this.executeAgentHook(hook, context, timeout)
    }
  }
}
```

#### 4 种 Hook 执行器

```typescript
// src/hooks/executors/command-hook.ts

class CommandHookExecutor {
  async execute(hook: HookConfig, context: HookExecutionContext, timeout: number): Promise<HookResult> {
    // 1. 构建环境变量（注入上下文信息）
    const env = {
      ...process.env,
      SKILL_CANVAS_EVENT: context.event,
      SKILL_CANVAS_TOOL_NAME: context.toolName ?? '',
      SKILL_CANVAS_SESSION_ID: context.sessionId,
    }

    // 2. 执行 shell 命令，带超时
    const result = await execWithTimeout(hook.command!.script, {
      timeout,
      env,
      cwd: context.workingDirectory,
    })

    // 3. 解析输出决策
    return this.parseOutput(result)
  }
}

// src/hooks/executors/prompt-hook.ts

class PromptHookExecutor {
  async execute(hook: HookConfig, context: HookExecutionContext, timeout: number): Promise<HookResult> {
    // 1. 构建评估 prompt
    const evaluationPrompt = hook.prompt!.prompt

    // 2. 调用 LLM 评估
    const llmResult = await this.llmClient.call({
      provider: 'anthropic',
      model: 'claude-sonnet-4-20250514',
      maxTokens: 1024,
      systemPrompt: evaluationPrompt,
      messages: [{ role: 'user', content: [{ type: 'text', text: JSON.stringify(context) }] }],
    })

    // 3. 解析 LLM 输出为决策
    return this.parseLLMDecision(llmResult)
  }
}

// src/hooks/executors/http-hook.ts

class HttpHookExecutor {
  async execute(hook: HookConfig, context: HookExecutionContext, timeout: number): Promise<HookResult> {
    // 1. 发送 HTTP POST 请求
    const response = await fetch(hook.http!.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...hook.http!.headers,
      },
      body: JSON.stringify(context),
      signal: AbortSignal.timeout(timeout),
    })

    // 2. 解析响应为决策
    const data = await response.json()
    return this.parseResponse(data)
  }
}

// src/hooks/executors/agent-hook.ts

class AgentHookExecutor {
  async execute(hook: HookConfig, context: HookExecutionContext, timeout: number): Promise<HookResult> {
    // 1. 启动验证型子 Agent
    // 2. 子 Agent 执行验证指令
    // 3. 收集子 Agent 的决策输出
    // 4. 返回决策结果
  }
}
```

#### 安全不变式实现

```typescript
// 伪代码：安全不变式 — Hook allow 不能绕过 deny
function mergeDecisions(
  hookDecision: HookDecision,
  permissionDecision: PermissionDecision,
  settingsDeny: Set<string>,
  toolName: string,
): 'allow' | 'deny' | 'confirm' {
  // 1. settings.json 的 deny 是最高优先级
  if (settingsDeny.has(toolName)) {
    return 'deny'
  }

  // 2. Permission Skill 的 deny 优先于 Hook 的 allow
  if (permissionDecision === 'deny') {
    return 'deny'
  }

  // 3. Hook 的 deny 优先于 Permission 的 allow
  if (hookDecision === 'deny') {
    return 'deny'
  }

  // 4. 双方都 allow 才最终 allow
  if (hookDecision === 'allow' && permissionDecision === 'allow') {
    return 'allow'
  }

  // 5. 任一方 confirm 则 confirm
  if (permissionDecision === 'confirm' || hookDecision === 'modify') {
    return 'confirm'
  }

  return 'deny'  // 默认拒绝
}
```

---

### 1.3.4 CLAUDE.md / DESIGN.md 支持

#### 架构概览

Context Injector 子系统负责从项目目录加载 CLAUDE.md 和 DESIGN.md 文件，解析 YAML frontmatter，检查大小限制，并将内容以 `system-reminder` 格式注入到 Agent 上下文中。

```mermaid
sequenceDiagram
    participant AL as Agent Loop
    participant CI as ContextInjector
    participant CL as ClaudeMdLoader
    participant DL as DesignMdLoader
    participant FS as 文件系统

    AL->>CI: loadContext(cwd, userMessage)
    CI->>CL: load(cwd)
    CL->>FS: 从 CWD 向上遍历查找 CLAUDE.md
    FS-->>CL: CLAUDE.md 内容
    CL->>CL: 解析 YAML frontmatter
    CL->>CL: 检查文件大小（≤50KB）
    CL-->>CI: claudeMdContent[]

    AL->>CI: 检查是否需要 DESIGN.md
    CI->>CI: matchDesignKeywords(userMessage)
    alt 用户消息涉及 UI 设计
        CI->>DL: load(cwd)
        DL->>FS: 读取 DESIGN.md
        FS-->>DL: DESIGN.md 内容
        DL-->>CI: designMdContent
    end

    CI->>CI: 格式化为 system-reminder
    CI-->>AL: contextPayload
```

#### 核心类型定义

```typescript
// src/context/types.ts

/** 上下文文件类型 */
type ContextFileType = 'CLAUDE.md' | 'DESIGN.md'

/** 上下文文件内容 */
interface ContextFileContent {
  /** 文件类型 */
  type: ContextFileType
  /** 文件路径 */
  filePath: string
  /** YAML frontmatter */
  frontmatter?: Record<string, unknown>
  /** 正文内容 */
  body: string
  /** 文件大小（字节） */
  size: number
  /** 是否被截断 */
  truncated: boolean
}

/** 上下文注入结果 */
interface ContextInjectionResult {
  /** CLAUDE.md 内容列表 */
  claudeMdFiles: ContextFileContent[]
  /** DESIGN.md 内容（可选） */
  designMd?: ContextFileContent
  /** 格式化后的注入文本 */
  injectionText: string
  /** 加载耗时（毫秒） */
  duration: number
}
```

#### ClaudeMdLoader 设计

```typescript
// src/context/claude-md-loader.ts

class ClaudeMdLoader {
  private maxFileSize = 50 * 1024  // 50KB

  /** 从 CWD 向上遍历加载 CLAUDE.md */
  async load(cwd: string): Promise<ContextFileContent[]> {
    const results: ContextFileContent[] = []
    const directories = this.traverseUp(cwd)

    for (const dir of directories) {
      const filePath = path.join(dir, 'CLAUDE.md')
      if (await fileExists(filePath)) {
        const content = await this.loadFile(filePath)
        if (content) results.push(content)
      }

      // 检查子目录 CLAUDE.md（仅当操作该子目录时）
      // 通过 frontmatter 中的 paths 字段条件加载
    }

    return results
  }

  /** 从 CWD 向上遍历到项目根目录 */
  private traverseUp(cwd: string): string[] {
    const dirs: string[] = []
    let current = cwd
    const root = path.parse(cwd).root

    while (current !== root) {
      dirs.push(current)
      current = path.dirname(current)
    }

    return dirs
  }

  /** 加载单个文件 */
  private async loadFile(filePath: string): Promise<ContextFileContent | null> {
    const stat = await fs.stat(filePath)
    let body = await fs.readFile(filePath, 'utf-8')
    let truncated = false

    // 大小限制检查
    if (stat.size > this.maxFileSize) {
      body = body.slice(0, this.maxFileSize)
      truncated = true
    }

    // 解析 YAML frontmatter
    const { frontmatter, content } = parseFrontmatter(body)

    return {
      type: 'CLAUDE.md',
      filePath,
      frontmatter,
      body: content,
      size: stat.size,
      truncated,
    }
  }
}
```

#### DESIGN.md 条件加载

```typescript
// src/context/design-md-loader.ts

class DesignMdLoader {
  /** UI 设计关键词 */
  private designKeywords = [
    '设计', 'UI', '界面', '页面', '组件',
    'layout', 'component', 'frontend',
  ]

  /** 检查用户消息是否涉及 UI 设计 */
  shouldLoad(userMessage: string): boolean {
    const lowerMessage = userMessage.toLowerCase()
    return this.designKeywords.some(kw => lowerMessage.includes(kw.toLowerCase()))
  }

  /** 加载 DESIGN.md */
  async load(cwd: string): Promise<ContextFileContent | null> {
    const filePath = path.join(cwd, 'DESIGN.md')
    if (!await fileExists(filePath)) return null

    // 同 ClaudeMdLoader 的加载逻辑
  }
}
```

#### system-reminder 格式注入

```typescript
// src/context/injector.ts

class ContextInjector {
  /** 格式化注入文本 */
  formatInjection(result: ContextInjectionResult): string {
    const parts: string[] = []

    // CLAUDE.md 内容
    for (const file of result.claudeMdFiles) {
      parts.push(this.formatSystemReminder(file.body, 'CLAUDE.md'))
    }

    // DESIGN.md 内容
    if (result.designMd) {
      parts.push(this.formatSystemReminder(result.designMd.body, 'DESIGN.md'))
    }

    return parts.join('\n\n')
  }

  /** 格式化为 system-reminder */
  private formatSystemReminder(content: string, source: string): string {
    return `<system-reminder>\n[${source}]\n${content}\n</system-reminder>`
  }
}
```

---

### 1.3.5 Fork Agent / Checkpoint Writer

#### 架构概览

Fork 子系统实现 Agent 的 Fork 机制，在 token 超阈值时 spawn Checkpoint Writer 作为子 Agent 后台执行，利用 KV Cache 共享降低 token 开销。

```mermaid
sequenceDiagram
    participant AL as Agent Loop（父）
    participant FAM as ForkAgentManager
    participant FCB as ForkContextBuilder
    participant CWA as CheckpointWriter
    participant SSI as SubSessionIsolator
    participant FS as 文件系统
    participant WS as WebSocket

    Note over AL: 检测 token > threshold
    AL->>FAM: triggerCheckpoint()
    FAM->>FCB: build(parentState)
    FCB->>FCB: 快照 system prompt
    FCB->>FCB: 快照 tool schema
    FCB->>FCB: 快照 permission rules
    FCB->>FCB: 快照 messages
    FCB->>FCB: 生成 watermarkMsgID
    FCB->>FCB: 放置 cache breakpoint
    FCB-->>FAM: ForkContext

    FAM->>SSI: createSubSession()
    SSI-->>FAM: subSessionId

    FAM->>CWA: spawn(ForkContext, background: true)
    Note over CWA: 后台执行，不阻塞父 Agent

    CWA->>CWA: 继承 KV Cache
    CWA->>CWA: 生成 checkpoint.md
    CWA->>CWA: 生成 MEMORY.md
    CWA->>CWA: 生成 notes.md
    CWA->>FS: 写入产出文件
    CWA->>WS: 推送进度事件

    CWA-->>FAM: 完成/错误
    FAM->>SSI: cleanup(subSessionId)
    FAM->>WS: 推送完成事件
    FAM-->>AL: Checkpoint 已更新
```

#### 核心类型定义

```typescript
// src/fork/types.ts

/** ForkContext — Fork Agent 的完整启动上下文 */
interface ForkContext {
  /** 父 Agent 的 system prompt 快照 */
  system: string[]
  /** 父 Agent 的 tool schema */
  tools: Map<string, ToolDefinition>
  /** 父 Agent 的权限规则集 */
  parentPermission: PermissionRuleSet
  /** 继承的消息快照 */
  inheritedMessages: Message[]
  /** spawn 时刻的消息边界标记 */
  watermarkMsgID: string
  /** 模型标识 */
  model: ModelIdentifier
  /** Cache breakpoint 配置 */
  cacheBreakpoints: CacheBreakpointConfig
}

/** 模型标识 */
interface ModelIdentifier {
  providerID: string
  modelID: string
}

/** 权限规则集 */
interface PermissionRuleSet {
  allow: string[]
  deny: string[]
  ask: string[]
}

/** Cache Breakpoint 配置 */
interface CacheBreakpointConfig {
  /** system prompt 末尾是否放置 breakpoint */
  systemPromptBreakpoint: boolean
  /** 最后 N 条消息放置 breakpoint */
  messageBreakpointCount: number
}

/** Checkpoint 触发配置 */
interface CheckpointConfig {
  /** 是否启用 */
  enabled: boolean
  /** token 阈值 */
  tokenThreshold: number
  /** 最小间隔（毫秒） */
  interval: number
}

/** Checkpoint 产出物 */
interface CheckpointArtifacts {
  checkpointMd: string
  memoryMd: string
  notesMd: string
}

/** 子 Session 信息 */
interface SubSessionInfo {
  sessionId: string
  parentId: string
  watermarkMsgID: string
  status: 'running' | 'completed' | 'error' | 'timeout'
  startedAt: number
  completedAt: number | null
}
```

#### ForkContextBuilder 设计

```typescript
// src/fork/context-builder.ts

class ForkContextBuilder {
  /** 构建 ForkContext */
  build(parentState: AgentLoopState): ForkContext {
    // 1. 快照 system prompt
    const system = [parentState.systemPrompt]

    // 2. 快照 tool schema
    const tools = new Map<string, ToolDefinition>()
    for (const tool of parentState.availableTools) {
      tools.set(tool.name, tool)
    }

    // 3. 快照权限规则集
    const parentPermission = this.extractPermissionRules(parentState)

    // 4. 快照消息列表（深拷贝）
    const inheritedMessages = structuredClone(parentState.messages)

    // 5. 生成 watermarkMsgID
    const watermarkMsgID = `wm-${Date.now()}-${randomUUID()}`

    // 6. 验证工具不变量
    this.validateToolsInvariant(tools, parentState)

    // 7. 配置 cache breakpoint
    const cacheBreakpoints: CacheBreakpointConfig = {
      systemPromptBreakpoint: true,
      messageBreakpointCount: 2,
    }

    return {
      system,
      tools,
      parentPermission,
      inheritedMessages,
      watermarkMsgID,
      model: {
        providerID: parentState.modelConfig.provider,
        modelID: parentState.modelConfig.model,
      },
      cacheBreakpoints,
    }
  }

  /** 验证工具不变量 */
  private validateToolsInvariant(tools: Map<string, ToolDefinition>, parentState: AgentLoopState): void {
    const parentToolNames = new Set(parentState.availableTools.map(t => t.name))
    for (const [name] of tools) {
      if (!parentToolNames.has(name)) {
        throw new Error(`工具不变量验证失败：${name} 不在父 Agent 工具列表中`)
      }
    }
  }

  /** 提取权限规则 */
  private extractPermissionRules(state: AgentLoopState): PermissionRuleSet {
    return {
      allow: [...state.permissionSkill.allowList],
      deny: [...state.permissionSkill.denyList],
      ask: [...state.permissionSkill.confirmList],
    }
  }
}
```

#### Cache Breakpoint 放置策略

```typescript
// 伪代码：Cache Breakpoint 放置
function placeCacheBreakpoints(forkContext: ForkContext): LLMCallConfig {
  const messages = [...forkContext.inheritedMessages]

  // 1. system prompt 末尾放置 breakpoint
  // 在 Anthropic API 中，使用 cache_control 标记
  const systemWithBreakpoint = forkContext.system.map((s, i, arr) => {
    if (i === arr.length - 1) {
      return { type: 'text', text: s, cache_control: { type: 'ephemeral' } }
    }
    return { type: 'text', text: s }
  })

  // 2. 最后 2 条消息放置 breakpoint
  const messagesWithBreakpoint = messages.map((msg, i) => {
    if (i >= messages.length - 2) {
      return addCacheControl(msg, { type: 'ephemeral' })
    }
    return msg
  })

  return {
    systemPrompt: systemWithBreakpoint,
    messages: messagesWithBreakpoint,
    // ... 其他配置
  }
}
```

#### CheckpointWriterAgent 设计

```typescript
// src/fork/checkpoint-writer.ts

class CheckpointWriterAgent {
  private forkContext: ForkContext
  private llmClient: LLMClient
  private workingDirectory: string
  private maxDuration = 120_000  // 2 分钟超时

  /** 执行 Checkpoint 写入 */
  async execute(): Promise<CheckpointArtifacts> {
    const startTime = Date.now()

    try {
      // 1. 构建 LLM 请求（使用 ForkContext）
      const callConfig = this.buildCallConfig()

      // 2. 调用 LLM 生成 checkpoint 内容
      const result = await this.callLLMWithTimeout(callConfig)

      // 3. 解析产出物
      const artifacts = this.parseArtifacts(result)

      // 4. 写入文件
      await this.writeArtifacts(artifacts)

      return artifacts
    } catch (error) {
      // 写入失败，保留上次 checkpoint
      throw error
    }
  }

  /** 构建 LLM 调用配置 */
  private buildCallConfig(): LLMCallConfig {
    const systemPrompt = this.buildCheckpointSystemPrompt()
    const messages = this.forkContext.inheritedMessages

    return {
      provider: this.forkContext.model.providerID as LLMProvider,
      model: this.forkContext.model.modelID,
      maxTokens: 8192,
      systemPrompt,
      messages,
      tools: Array.from(this.forkContext.tools.values()),
      stream: false,
    }
  }

  /** 构建 Checkpoint 系统提示词 */
  private buildCheckpointSystemPrompt(): string {
    return `You are a Checkpoint Writer Agent. Your task is to analyze the conversation and produce:

1. **checkpoint.md** — with the following 11 sections:
   - Session Info
   - Current Task
   - Progress Summary
   - Key Decisions
   - Files Modified
   - Errors Encountered
   - Pending Items
   - Context Window State
   - Tool Usage Summary
   - User Preferences
   - Next Steps

2. **MEMORY.md** — with the following 4 sections:
   - Project Context
   - Technical Decisions
   - User Preferences
   - Important Patterns

3. **notes.md** — temporary notes in any format

Output each file's content wrapped in markdown code blocks with the filename as the header.`
  }

  /** 写入产出文件 */
  private async writeArtifacts(artifacts: CheckpointArtifacts): Promise<void> {
    const dir = this.workingDirectory

    // 原子写入：先写临时文件，再 rename
    await this.atomicWrite(path.join(dir, 'checkpoint.md'), artifacts.checkpointMd)
    await this.atomicWrite(path.join(dir, 'MEMORY.md'), artifacts.memoryMd)
    await this.atomicWrite(path.join(dir, 'notes.md'), artifacts.notesMd)
  }

  /** 原子写入文件 */
  private async atomicWrite(filePath: string, content: string): Promise<void> {
    const tmpPath = filePath + '.tmp'
    await fs.writeFile(tmpPath, content, 'utf-8')
    await fs.rename(tmpPath, filePath)
  }
}
```

#### ForkAgentManager 设计

```typescript
// src/fork/agent-manager.ts

class ForkAgentManager {
  private activeSubSessions: Map<string, SubSessionInfo>
  private contextBuilder: ForkContextBuilder
  private isolator: SubSessionIsolator
  private lastCheckpointTime = 0

  /** 触发 Checkpoint */
  async triggerCheckpoint(
    parentState: AgentLoopState,
    config: CheckpointConfig,
    wsCallback?: (event: WsMessage) => void,
  ): Promise<void> {
    // 1. 检查是否启用
    if (!config.enabled) return

    // 2. 检查 token 阈值
    if (parentState.tokenUsage.totalTokens < config.tokenThreshold) return

    // 3. 检查最小间隔
    if (Date.now() - this.lastCheckpointTime < config.interval) return

    // 4. 构建 ForkContext
    const forkContext = this.contextBuilder.build(parentState)

    // 5. 创建子 Session
    const subSession = this.isolator.createSubSession(parentState.sessionId, forkContext.watermarkMsgID)

    // 6. 后台启动 Checkpoint Writer
    const writer = new CheckpointWriterAgent(forkContext, parentState.llmClient, parentState.workingDirectory)

    // 不 await，后台执行
    writer.execute()
      .then((artifacts) => {
        subSession.status = 'completed'
        subSession.completedAt = Date.now()
        this.lastCheckpointTime = Date.now()

        // 推送完成事件
        wsCallback?.({
          type: 'checkpoint:complete',
          data: { sessionId: subSession.sessionId, artifacts },
        })
      })
      .catch((error) => {
        subSession.status = 'error'
        subSession.completedAt = Date.now()

        // 推送错误事件
        wsCallback?.({
          type: 'checkpoint:error',
          data: { sessionId: subSession.sessionId, error: String(error) },
        })
      })
      .finally(() => {
        // 清理子 Session
        this.isolator.cleanupSubSession(subSession.sessionId)
      })

    this.lastCheckpointTime = Date.now()
  }

  /** 清理孤儿 Session */
  cleanupOrphanSessions(): void {
    const now = Date.now()
    const timeout = 300_000  // 5 分钟

    for (const [id, session] of this.activeSubSessions) {
      if (session.status === 'running' && now - session.startedAt > timeout) {
        this.isolator.forceCleanup(id)
      }
    }
  }
}
```

#### SubSessionIsolator 设计

```typescript
// src/fork/sub-session-isolator.ts

class SubSessionIsolator {
  private sessions: Map<string, SubSessionInfo>

  /** 创建子 Session */
  createSubSession(parentId: string, watermarkMsgID: string): SubSessionInfo {
    const sessionId = `sub-${Date.now()}-${randomUUID()}`
    const info: SubSessionInfo = {
      sessionId,
      parentId,
      watermarkMsgID,
      status: 'running',
      startedAt: Date.now(),
      completedAt: null,
    }
    this.sessions.set(sessionId, info)
    return info
  }

  /** 清理子 Session */
  cleanupSubSession(sessionId: string): void {
    this.sessions.delete(sessionId)
  }

  /** 强制清理（超时或异常） */
  forceCleanup(sessionId: string): void {
    const info = this.sessions.get(sessionId)
    if (info) {
      info.status = 'timeout'
      info.completedAt = Date.now()
      this.sessions.delete(sessionId)
    }
  }
}
```

---

### 1.3.6 Skill 系统增强

#### 架构概览

Skill 系统增强通过集成接口将 MCP、Rules、Hooks 三个子系统与现有 6 个策略 Skill 连接，不修改现有 Skill 接口，仅通过扩展 `SkillContext.params` 和新增集成层实现。

```mermaid
graph TB
    subgraph "V2 集成层"
        SI["SkillIntegration"]
    end

    subgraph "现有 Skill"
        SPS["SystemPromptSkill"]
        PermS["PermissionSkill"]
        TES["ToolExecutionSkill"]
        ERS["ErrorRecoverySkill"]
        CS["CompressionSkill"]
        MPS["MessagePostprocessSkill"]
    end

    subgraph "V2 子系统"
        MCP["MCPClientManager"]
        Rules["RulesLoader"]
        Hooks["HookExecutor"]
        CtxInj["ContextInjector"]
        ForkMgr["ForkAgentManager"]
    end

    SI -->|注入 rules + CLAUDE.md| SPS
    SI -->|合并 Hook 决策| PermS
    SI -->|PreToolUse/PostToolUse| TES
    SI -->|注册 MCP 工具| TR["ToolRegistry"]
    SI -->|MCP 工具调用| MCP
    SI -->|SessionStart/End| Hooks
    SI -->|Checkpoint 触发| ForkMgr
```

#### Skill 与 Rules 的集成

```typescript
// src/integration/skill-rules.ts

class SkillRulesIntegration {
  /** 将 Rules 注入到 SystemPromptSkill 的参数中 */
  injectRulesToPrompt(
    rulesResult: RulesLoadResult,
    contextParams: Record<string, unknown>,
  ): Record<string, unknown> {
    return {
      ...contextParams,
      rules: rulesResult.mergedText,
      rulesMetadata: {
        loadedCount: rulesResult.loadedRules.length,
        skippedCount: rulesResult.skippedRules.length,
        duration: rulesResult.duration,
      },
    }
  }
}
```

SystemPromptSkill 扩展（不修改现有代码，通过 params 传递）：

```typescript
// 伪代码：SystemPromptSkill 扩展后的 prompt sections
interface PromptSections {
  identity: string
  tools: string
  workspace: string
  skills: string
  memories: string
  rules: string       // V2 新增：Rules 内容
  claudeMd: string    // V2 新增：CLAUDE.md 内容
  designMd: string    // V2 新增：DESIGN.md 内容（条件加载）
  dynamic: string
}
```

#### Skill 与 Hooks 的集成

```typescript
// src/integration/skill-hooks.ts

class SkillHooksIntegration {
  private hookExecutor: HookExecutor

  /** 在 Agent Loop 中集成 Hooks */
  async integrateWithAgentLoop(al: AgentLoop): Promise<void> {
    // SessionStart Hook — 首次迭代前
    al.on('beforeFirstIteration', async (context) => {
      await this.hookExecutor.executeHooks('SessionStart', {
        event: 'SessionStart',
        sessionId: context.sessionId,
        workingDirectory: context.workingDirectory,
      })
    })

    // PreToolUse Hook — 工具执行前
    al.on('beforeToolExecution', async (context) => {
      const hookDecision = await this.hookExecutor.executeHooks('PreToolUse', {
        event: 'PreToolUse',
        toolName: context.toolName,
        toolInput: context.toolInput,
        sessionId: context.sessionId,
        workingDirectory: context.workingDirectory,
      })
      return hookDecision
    })

    // PostToolUse Hook — 工具执行后
    al.on('afterToolExecution', async (context) => {
      await this.hookExecutor.executeHooks('PostToolUse', {
        event: 'PostToolUse',
        toolName: context.toolName,
        toolInput: context.toolInput,
        toolResult: context.toolResult,
        sessionId: context.sessionId,
        workingDirectory: context.workingDirectory,
      })
    })

    // SessionEnd Hook — Agent Loop 结束后
    al.on('afterLoopComplete', async (context) => {
      await this.hookExecutor.executeHooks('SessionEnd', {
        event: 'SessionEnd',
        sessionId: context.sessionId,
        workingDirectory: context.workingDirectory,
      })
    })
  }

  /** 合并 Hook 决策与 Permission Skill 决策 */
  mergeDecisions(
    hookDecision: HookDecision,
    permissionDecision: PermissionDecision,
    settingsDeny: Set<string>,
    toolName: string,
  ): 'allow' | 'deny' | 'confirm' {
    // 安全不变式：settings.json deny > hook allow
    if (settingsDeny.has(toolName)) return 'deny'
    if (permissionDecision === 'deny') return 'deny'
    if (hookDecision === 'deny') return 'deny'
    if (hookDecision === 'allow' && permissionDecision === 'allow') return 'allow'
    if (permissionDecision === 'confirm') return 'confirm'
    return 'deny'
  }
}
```

#### Skill 与 MCP 的集成

```typescript
// src/integration/skill-mcp.ts

class SkillMCPIntegration {
  private mcpManager: MCPClientManager
  private toolRegistry: ToolRegistry

  /** 初始化 MCP 集成 */
  async initialize(servers: MCPServerConfig[]): Promise<void> {
    // 1. 连接所有 MCP 服务器
    await this.mcpManager.initialize()

    // 2. 注册 MCP 工具到 ToolRegistry
    for (const serverInfo of this.mcpManager.getServerInfos()) {
      if (serverInfo.status === 'connected') {
        const tools = await this.mcpManager.listTools(serverInfo.serverName)
        this.registerMCPTools(serverInfo.serverName, tools)
      }
    }
  }

  /** 注册 MCP 工具到 ToolRegistry */
  private registerMCPTools(serverName: string, tools: MCPToolDef[]): void {
    for (const tool of tools) {
      const prefixedName = `mcp__${serverName}__${tool.name}`

      const executor: ToolExecutor = {
        name: prefixedName,
        description: `[MCP:${serverName}] ${tool.description}`,
        inputSchema: tool.inputSchema,
        concurrentSafe: false,
        async execute(input, context) {
          return this.mcpManager.callTool(serverName, tool.name, input)
        },
      }

      this.toolRegistry.register(executor)
    }
  }

  /** 获取 MCP 工具定义列表（供 Agent Loop 使用） */
  getMCPToolDefinitions(): ToolDefinition[] {
    return this.toolRegistry.getToolDefinitions()
      .filter(t => t.name.startsWith('mcp__'))
  }
}
```

---

### 1.3.7 Agent Loop 集成改造

现有 `AgentLoop` 需要在关键位置插入 V2 扩展的调用点。改造原则：**不修改现有接口，通过扩展 `AgentLoopConfig` 和新增生命周期钩子实现**。

```typescript
// 伪代码：Agent Loop V2 扩展后的迭代流程
async run(initialMessages?: Message[]): Promise<AgentLoopResult> {
  // ─── V2: SessionStart Hook ─────────────────────
  await this.hooksIntegration.executeHooks('SessionStart', context)

  while (this.running && iterations < this.config.maxIterations) {
    iterations++

    // 步骤 1: 获取最新 Skill 配置
    const skills = this.loadCurrentSkills()

    // ─── V2: 刷新 MCP 工具 ───────────────────────
    await this.mcpIntegration.refreshTools()

    // ─── V2: 加载 Rules ──────────────────────────
    const rulesResult = await this.rulesLoader.loadRules(this.config.workingDirectory)

    // ─── V2: 加载 CLAUDE.md / DESIGN.md ──────────
    const contextResult = await this.contextInjector.loadContext(
      this.config.workingDirectory,
      this.getLastUserMessage(),
    )

    // 步骤 2: 上下文压缩
    // ...（不变）

    // 步骤 3: System Prompt 组装（V2: 注入 Rules + CLAUDE.md）
    const promptResult = await this.executeSkill(
      skills['system-prompt'],
      {
        params: {
          loadedSkills: this.getSkillDescriptions(skills),
          rules: rulesResult.mergedText,                    // V2
          claudeMd: contextResult.injectionText,            // V2
        },
      },
    )

    // 步骤 4: LLM 调用
    // ...（不变，但 getAvailableTools 包含 MCP 工具）

    // 步骤 5: 检查是否有工具调用
    if (toolCalls.length > 0) {
      // ─── V2: PreToolUse Hook ───────────────────
      const hookDecision = await this.hooksIntegration.executeHooks('PreToolUse', {
        event: 'PreToolUse',
        toolName: toolCalls[0].name,
        toolInput: toolCalls[0].input,
        sessionId: this.sessionId,
        workingDirectory: this.config.workingDirectory,
      })

      // 5a: 权限检查（V2: 合并 Hook 决策）
      const permissionResult = await this.executeSkill(skills.permission, { params: { toolCalls } })
      const mergedDecision = this.mergeDecisions(hookDecision, permissionResult, toolCalls)

      // 5b: 工具执行（V2: MCP 工具通过 ToolRegistry 执行）
      if (mergedDecision === 'allow') {
        const toolResult = await this.executeSkill(skills['tool-execution'], { params: { toolCalls: allowedCalls } })

        // ─── V2: PostToolUse Hook ───────────────
        await this.hooksIntegration.executeHooks('PostToolUse', {
          event: 'PostToolUse',
          toolName: toolCalls[0].name,
          toolResult: toolResult.output,
          sessionId: this.sessionId,
          workingDirectory: this.config.workingDirectory,
        })
      }
    }

    // ─── V2: Checkpoint 触发检查 ──────────────────
    await this.forkManager.triggerCheckpoint(
      this.getCurrentState(),
      this.config.checkpointConfig,
      this.wsCallback,
    )

    // 步骤 6-7: 消息后处理 + 停止条件检查
    // ...（不变）
  }

  // ─── V2: SessionEnd Hook ───────────────────────
  await this.hooksIntegration.executeHooks('SessionEnd', context)

  return result
}
```

---

# **2. 接口设计**

## **2.1 总体设计**

V2 Extensions 的接口分为三层：

1. **内部接口**：V2 子系统之间的调用接口
2. **集成接口**：V2 子系统与现有 Skill/Engine 的集成接口
3. **外部接口**：WebSocket 事件推送和 REST API 扩展

## **2.2 接口清单**

### 2.2.1 MCP 子系统接口

| 接口 | 方法签名 | 说明 |
|-----|---------|------|
| MCPClientManager.initialize | `async initialize(): Promise<void>` | 初始化所有 MCP 连接 |
| MCPClientManager.connect | `async connect(config: MCPServerConfig): Promise<void>` | 连接单个 MCP 服务器 |
| MCPClientManager.disconnect | `async disconnect(serverName: string): Promise<void>` | 断开 MCP 服务器 |
| MCPClientManager.callTool | `async callTool(serverName: string, toolName: string, args: Record<string, unknown>): Promise<ToolExecutionResult>` | 调用 MCP 工具 |
| MCPClientManager.readResource | `async readResource(uri: string): Promise<string>` | 读取 MCP 资源 |
| MCPClientManager.listPrompts | `async listPrompts(serverName: string): Promise<MCPPromptTemplate[]>` | 列出 Prompt 模板 |
| MCPClientManager.getPrompt | `async getPrompt(serverName: string, name: string, args?: Record<string, string>): Promise<string>` | 获取 Prompt 模板内容 |
| MCPClientManager.getServerInfos | `getServerInfos(): MCPServerInfo[]` | 获取所有服务器状态 |

### 2.2.2 Rules 子系统接口

| 接口 | 方法签名 | 说明 |
|-----|---------|------|
| RulesLoader.loadRules | `async loadRules(cwd: string): Promise<RulesLoadResult>` | 加载并合并规则 |
| RuleParser.parse | `parse(content: string): ParsedRule` | 解析规则文件 |
| RuleConditionMatcher.match | `match(rule: ParsedRule, cwd: string): boolean` | 条件匹配检查 |
| IncludeResolver.resolve | `async resolve(body: string, basePath: string): Promise<string>` | 解析 @include 指令 |
| RuleMerger.merge | `merge(rules: ParsedRule[]): string` | 按优先级合并规则 |

### 2.2.3 Hooks 子系统接口

| 接口 | 方法签名 | 说明 |
|-----|---------|------|
| HookRegistry.loadFromFile | `async loadFromFile(filePath: string): Promise<void>` | 从 hooks.json 加载 |
| HookRegistry.getHooks | `getHooks(event: HookEvent): HookConfig[]` | 获取指定事件的 Hook |
| HookExecutor.executeHooks | `async executeHooks(event: HookEvent, context: HookExecutionContext): Promise<HookDecision>` | 执行指定事件的 Hook |

### 2.2.4 Context Injector 接口

| 接口 | 方法签名 | 说明 |
|-----|---------|------|
| ContextInjector.loadContext | `async loadContext(cwd: string, userMessage?: string): Promise<ContextInjectionResult>` | 加载上下文文件 |
| ClaudeMdLoader.load | `async load(cwd: string): Promise<ContextFileContent[]>` | 加载 CLAUDE.md |
| DesignMdLoader.shouldLoad | `shouldLoad(userMessage: string): boolean` | 检查是否需要加载 DESIGN.md |
| DesignMdLoader.load | `async load(cwd: string): Promise<ContextFileContent \| null>` | 加载 DESIGN.md |

### 2.2.5 Fork 子系统接口

| 接口 | 方法签名 | 说明 |
|-----|---------|------|
| ForkContextBuilder.build | `build(parentState: AgentLoopState): ForkContext` | 构建 ForkContext |
| ForkAgentManager.triggerCheckpoint | `async triggerCheckpoint(state: AgentLoopState, config: CheckpointConfig, wsCallback?: Function): Promise<void>` | 触发 Checkpoint |
| CheckpointWriterAgent.execute | `async execute(): Promise<CheckpointArtifacts>` | 执行 Checkpoint 写入 |
| SubSessionIsolator.createSubSession | `createSubSession(parentId: string, watermarkMsgID: string): SubSessionInfo` | 创建子 Session |
| SubSessionIsolator.cleanupSubSession | `cleanupSubSession(sessionId: string): void` | 清理子 Session |

### 2.2.6 WebSocket 事件扩展

| 事件类型 | 数据类型 | 说明 |
|---------|---------|------|
| `mcp:status` | `MCPServerInfo` | MCP 服务器连接状态变更 |
| `mcp:tools_updated` | `{ serverName: string; tools: MCPToolDef[] }` | MCP 工具列表更新 |
| `hook:executed` | `{ event: HookEvent; decision: HookDecision; duration: number }` | Hook 执行结果 |
| `context:loaded` | `{ claudeMdCount: number; designMdLoaded: boolean }` | 上下文文件加载完成 |
| `checkpoint:progress` | `{ sessionId: string; progress: number }` | Checkpoint 写入进度 |
| `checkpoint:complete` | `{ sessionId: string; artifacts: CheckpointArtifacts }` | Checkpoint 写入完成 |
| `checkpoint:error` | `{ sessionId: string; error: string }` | Checkpoint 写入失败 |

### 2.2.7 REST API 扩展

| 路由 | 方法 | 说明 |
|-----|------|------|
| `/api/mcp/servers` | GET | 获取 MCP 服务器列表及状态 |
| `/api/mcp/servers` | POST | 添加 MCP 服务器配置 |
| `/api/mcp/servers/:name` | DELETE | 断开并移除 MCP 服务器 |
| `/api/mcp/servers/:name/tools` | GET | 获取指定服务器的工具列表 |
| `/api/mcp/servers/:name/resources` | GET | 获取指定服务器的资源列表 |
| `/api/mcp/servers/:name/prompts` | GET | 获取指定服务器的 Prompt 模板列表 |
| `/api/hooks` | GET | 获取当前 Hook 配置 |
| `/api/rules` | GET | 获取当前加载的规则列表 |
| `/api/checkpoint/status` | GET | 获取 Checkpoint 状态 |
| `/api/checkpoint/trigger` | POST | 手动触发 Checkpoint |

---

# **4. 数据模型**

## **4.1 设计目标**

1. **类型安全**：所有数据模型使用 TypeScript strict mode 定义，避免 `any` 类型
2. **不可变快照**：ForkContext 等关键数据使用深拷贝，确保父子 Agent 隔离
3. **序列化友好**：所有模型可安全地 JSON 序列化/反序列化
4. **向后兼容**：V2 数据模型不修改现有类型定义，通过扩展字段实现

## **4.2 模型实现**

### 4.2.1 MCP 数据模型

```typescript
// src/mcp/types.ts

/** MCP 服务器配置（持久化） */
interface MCPServerConfig {
  serverName: string
  transportType: 'stdio' | 'sse'
  endpoint?: string
  command?: string
  args?: string[]
  env?: Record<string, string>
  headers?: Record<string, string>
}

/** MCP 服务器运行时状态 */
interface MCPServerRuntimeState {
  serverName: string
  status: 'connecting' | 'connected' | 'disconnected' | 'error'
  toolCount: number
  resourceCount: number
  promptCount: number
  lastConnectedAt: number | null
  retryCount: number
  error?: string
}

/** MCP 工具调用请求 */
interface MCPToolCallRequest {
  serverName: string
  toolName: string
  arguments: Record<string, unknown>
}

/** MCP 工具调用响应 */
interface MCPToolCallResponse {
  success: boolean
  output: string
  isError: boolean
  duration: number
}

/** MCP 资源读取请求 */
interface MCPResourceReadRequest {
  serverName: string
  uri: string
}

/** MCP Prompt 获取请求 */
interface MCPPromptGetRequest {
  serverName: string
  name: string
  arguments?: Record<string, string>
}
```

### 4.2.2 Rules 数据模型

```typescript
// src/rules/types.ts

/** 规则文件元数据 */
interface RuleFileMetadata {
  filePath: string
  priority: RulePriority
  size: number
  lastModified: number
}

/** 规则 YAML frontmatter */
interface RuleFrontmatter {
  paths?: string | string[]
  description?: string
  enabled?: boolean
}

/** 解析后的规则 */
interface ParsedRule {
  filePath: string
  priority: RulePriority
  frontmatter: RuleFrontmatter
  body: string
  size: number
  includes: string[]  // @include 引用的文件路径列表
}

/** 规则加载结果 */
interface RulesLoadResult {
  mergedText: string
  loadedRules: ParsedRule[]
  skippedRules: Array<{ rule: ParsedRule; reason: string }>
  duration: number
  totalSize: number
}
```

### 4.2.3 Hooks 数据模型

```typescript
// src/hooks/types.ts

/** Hook 配置（来自 hooks.json） */
interface HookConfig {
  event: HookEvent
  type: HookType
  matcher?: string
  executionMode?: 'sync' | 'async' | 'asyncRewake'
  command?: { script: string; timeout?: number }
  prompt?: { prompt: string; timeout?: number }
  http?: { url: string; headers?: Record<string, string>; timeout?: number }
  agent?: { instruction: string; timeout?: number }
}

/** Hook 执行上下文 */
interface HookExecutionContext {
  event: HookEvent
  toolName?: string
  toolInput?: Record<string, unknown>
  toolResult?: string
  userMessage?: string
  agentResponse?: string
  error?: string
  sessionId: string
  workingDirectory: string
}

/** Hook 执行结果 */
interface HookResult {
  decision: 'allow' | 'deny' | 'modify' | 'none'
  modifiedContent?: string
  duration: number
  timedOut: boolean
  error?: string
}

/** Hook 执行日志 */
interface HookExecutionLog {
  hookEvent: HookEvent
  hookType: HookType
  decision: HookResult['decision']
  duration: number
  timedOut: boolean
  error?: string
  timestamp: number
}
```

### 4.2.4 Context 数据模型

```typescript
// src/context/types.ts

/** 上下文文件内容 */
interface ContextFileContent {
  type: 'CLAUDE.md' | 'DESIGN.md'
  filePath: string
  frontmatter?: Record<string, unknown>
  body: string
  size: number
  truncated: boolean
}

/** 上下文注入结果 */
interface ContextInjectionResult {
  claudeMdFiles: ContextFileContent[]
  designMd?: ContextFileContent
  injectionText: string
  duration: number
}
```

### 4.2.5 Fork 数据模型

```typescript
// src/fork/types.ts

/** ForkContext */
interface ForkContext {
  system: string[]
  tools: Map<string, ToolDefinition>
  parentPermission: PermissionRuleSet
  inheritedMessages: Message[]
  watermarkMsgID: string
  model: ModelIdentifier
  cacheBreakpoints: CacheBreakpointConfig
}

/** 权限规则集 */
interface PermissionRuleSet {
  allow: string[]
  deny: string[]
  ask: string[]
}

/** 模型标识 */
interface ModelIdentifier {
  providerID: string
  modelID: string
}

/** Cache Breakpoint 配置 */
interface CacheBreakpointConfig {
  systemPromptBreakpoint: boolean
  messageBreakpointCount: number
}

/** Checkpoint 配置 */
interface CheckpointConfig {
  enabled: boolean
  tokenThreshold: number
  interval: number
}

/** Checkpoint 产出物 */
interface CheckpointArtifacts {
  checkpointMd: string
  memoryMd: string
  notesMd: string
}

/** 子 Session 信息 */
interface SubSessionInfo {
  sessionId: string
  parentId: string
  watermarkMsgID: string
  status: 'running' | 'completed' | 'error' | 'timeout'
  startedAt: number
  completedAt: number | null
}
```

### 4.2.6 AgentLoopConfig 扩展

```typescript
// src/engine/agent-loop.ts — 扩展配置

interface AgentLoopConfig {
  // ... 现有字段不变 ...

  /** V2: MCP 服务器配置列表 */
  mcpServers?: MCPServerConfig[]
  /** V2: Checkpoint 配置 */
  checkpointConfig?: CheckpointConfig
  /** V2: Hooks 配置文件路径 */
  hooksConfigPath?: string
  /** V2: 是否启用 Rules 加载 */
  enableRules?: boolean
  /** V2: 是否启用 CLAUDE.md 加载 */
  enableClaudeMd?: boolean
}
```

### 4.2.7 目录结构

```
src/
├── mcp/                          # MCP 子系统
│   ├── types.ts                  # MCP 类型定义
│   ├── client-manager.ts         # MCP 客户端管理器
│   ├── connection.ts             # MCP 连接抽象基类
│   ├── stdio-connection.ts       # stdio 传输连接
│   ├── sse-connection.ts         # SSE 传输连接
│   ├── tool-discovery.ts         # MCP 工具发现
│   ├── resource-access.ts        # MCP 资源访问
│   └── prompt-template.ts        # MCP Prompt 模板
├── rules/                        # Rules 子系统
│   ├── types.ts                  # Rules 类型定义
│   ├── loader.ts                 # 规则加载器
│   ├── parser.ts                 # 规则文件解析器
│   ├── condition-matcher.ts      # 条件规则匹配引擎
│   ├── include-resolver.ts       # @include 指令解析器
│   └── merger.ts                 # 规则合并器
├── hooks/                        # Hooks 子系统
│   ├── types.ts                  # Hooks 类型定义
│   ├── registry.ts               # Hook 注册表
│   ├── executor.ts               # Hook 执行器
│   └── executors/
│       ├── command-hook.ts       # Command Hook 执行器
│       ├── prompt-hook.ts        # Prompt Hook 执行器
│       ├── http-hook.ts          # HTTP Hook 执行器
│       └── agent-hook.ts         # Agent Hook 执行器
├── context/                      # Context Injector 子系统
│   ├── types.ts                  # Context 类型定义
│   ├── injector.ts               # 上下文注入器
│   ├── claude-md-loader.ts       # CLAUDE.md 加载器
│   ├── design-md-loader.ts       # DESIGN.md 加载器
│   └── frontmatter-parser.ts     # YAML frontmatter 解析器
├── fork/                         # Fork Agent 子系统
│   ├── types.ts                  # Fork 类型定义
│   ├── context-builder.ts        # ForkContext 构建器
│   ├── agent-manager.ts          # Fork Agent 管理器
│   ├── checkpoint-writer.ts      # Checkpoint Writer Agent
│   └── sub-session-isolator.ts   # 子 Session 隔离器
└── integration/                  # V2 集成层
    ├── skill-rules.ts            # Skill ↔ Rules 集成
    ├── skill-hooks.ts            # Skill ↔ Hooks 集成
    ├── skill-mcp.ts              # Skill ↔ MCP 集成
    └── agent-loop-v2.ts          # Agent Loop V2 扩展入口
```