# V2 Extensions 总体介绍

> skill-canvas V2 扩展 — MCP / Rules / Hooks / Context / Fork

## 目录

- [概述](#概述)
- [新增功能一览](#新增功能一览)
- [架构概览](#架构概览)
- [与 V1 的关系](#与-v1-的关系)
- [配置方式](#配置方式)
- [快速开始](#快速开始)
- [相关文档](#相关文档)

---

## 概述

V2 Extensions 是 skill-canvas 系统的重大升级，在保持 V1 核心 Agent Loop 架构不变的前提下，新增了五大扩展子系统：

| 子系统 | 核心能力 | 来源灵感 |
|--------|---------|---------|
| **MCP** | 连接外部 MCP 服务器，发现和调用工具/资源/Prompt | Anthropic MCP 协议 |
| **Rules** | 从规则文件加载行为约束，注入到 system prompt | Claude Code `.claude/rules/` |
| **Hooks** | 在 Agent 生命周期关键点触发自定义处理逻辑 | Claude Code Hooks 系统 |
| **Context** | 自动加载 CLAUDE.md / DESIGN.md 上下文文件 | Claude Code CLAUDE.md |
| **Fork / Checkpoint** | Fork Agent 后台写入 Checkpoint，KV Cache 共享 | MiMo Code checkpoint-writer |

**设计原则**：

1. **向后兼容**：V2 功能通过配置开关独立启用/禁用，未启用时按 V1 逻辑运行
2. **不修改现有接口**：V2 扩展通过集成层与现有 6 个策略 Skill 协作，不修改 Skill 接口
3. **优雅降级**：任何 V2 组件初始化失败时，Agent Loop 降级为 V1 模式继续运行

---

## 新增功能一览

### MCP 协议支持

- 支持 stdio 和 SSE 两种传输方式连接 MCP 服务器
- 自动发现 MCP 工具并注册到 ToolRegistry（带 `mcp__` 命名空间前缀）
- 读取 MCP 资源和 Prompt 模板
- 自动重连机制（最多 3 次，间隔 5 秒）
- 不可用时降级为无 MCP 工具模式

### Rules 系统

- 从 `.skill-canvas/rules/` 目录加载 Markdown 格式规则文件
- 4 级优先级目录：Managed → User → Project → Local
- YAML frontmatter 条件匹配（`paths` 字段）
- `@include` 指令引用其他文件（含循环引用检测）
- 每轮迭代重新加载，规则实时生效

### Hooks 系统

- 7 种生命周期事件（PreToolUse / PostToolUse / SessionStart / SessionEnd / UserPromptSubmit / AgentResponseComplete / ErrorOccurred）
- 4 种 Hook 类型（command / prompt / http / agent）
- 3 种执行模式（sync / async / asyncRewake）
- 安全不变式：Hook allow 不能绕过 settings.json 的 deny

### Context 注入

- 从项目目录自动加载 CLAUDE.md（支持子目录向上遍历）
- DESIGN.md 条件加载（用户消息包含 UI 设计关键词时）
- 内容以 `system-reminder` 格式注入到 Agent 上下文
- 单文件大小限制 50KB

### Fork / Checkpoint Writer

- Fork Agent 后台执行 Checkpoint 写入，不阻塞父 Agent
- KV Cache 共享：子 Agent 继承父 Agent 的 KV Cache，降低 token 开销
- 产出物：checkpoint.md（11 个 section）、MEMORY.md（4 个 section）、notes.md
- 可配置触发条件：token 阈值 + 最小间隔时间

---

## 架构概览

```mermaid
graph TB
    subgraph "Web UI"
        Browser["浏览器客户端"]
    end

    subgraph "skill-canvas Server"
        Express["Express HTTP"]
        WS["WebSocket Server"]
    end

    subgraph "V2 Extensions"
        MCP["MCP Client Manager"]
        Rules["Rules Engine"]
        Hooks["Hooks Engine"]
        CtxInj["Context Injector"]
        ForkMgr["Fork Agent Manager"]
    end

    subgraph "现有核心引擎"
        AL["Agent Loop"]
        SPS["System Prompt Skill"]
        PermS["Permission Skill"]
        TES["Tool Execution Skill"]
        TR["Tool Registry"]
    end

    subgraph "外部系统"
        MCPServer["MCP Server(s)"]
        LLM["LLM Provider"]
        FS["文件系统"]
    end

    Browser -->|HTTP/WS| Express
    Browser -->|WS| WS
    WS --> AL

    MCP -->|注册工具| TR
    MCP -->|转发调用| MCPServer
    Rules -->|注入规则| SPS
    Hooks -->|拦截决策| PermS
    Hooks -->|拦截执行| TES
    CtxInj -->|注入上下文| SPS
    ForkMgr -->|spawn 子 Agent| AL

    AL --> SPS
    AL --> PermS
    AL --> TES
    AL -->|LLM 调用| LLM
    AL -->|推送事件| WS
```

### V2 集成层

V2 扩展通过集成层与现有 Skill 连接：

```mermaid
graph LR
    subgraph "V2 集成层"
        SkillMCP["SkillMCPIntegration"]
        SkillRules["SkillRulesIntegration"]
        SkillHooks["SkillHooksIntegration"]
    end

    subgraph "V2 子系统"
        MCP["MCPClientManager"]
        RulesLoader["RulesLoader"]
        HookExecutor["HookExecutor"]
        CtxInj["ContextInjector"]
        ForkMgr["ForkAgentManager"]
    end

    subgraph "现有 Skill"
        SPS["SystemPromptSkill"]
        PermS["PermissionSkill"]
        TES["ToolExecutionSkill"]
        TR["ToolRegistry"]
    end

    SkillMCP -->|注册 MCP 工具| TR
    SkillMCP -->|MCP 工具调用| MCP
    SkillRules -->|注入 rules + CLAUDE.md| SPS
    SkillHooks -->|合并 Hook 决策| PermS
    SkillHooks -->|PreToolUse/PostToolUse| TES
```

---

## 与 V1 的关系

V2 扩展**不修改**现有模块的接口，仅通过以下方式集成：

| 现有模块 | V2 集成方式 | 变更类型 |
|---------|-----------|---------|
| `AgentLoop` | 新增 V2 扩展字段和生命周期钩子调用点 | 扩展（不修改现有接口） |
| `SystemPromptSkill` | 接收 Rules + CLAUDE.md 内容，注入到 prompt sections | 扩展 params |
| `PermissionSkill` | 与 Hooks 决策合并，安全不变式校验 | 扩展 params |
| `ToolExecutionSkill` | PreToolUse/PostToolUse Hook 拦截 | 扩展执行流程 |
| `ToolRegistry` | 注册 MCP 工具（带 `mcp__` 前缀） | 扩展注册来源 |
| `WsServer` | 新增 MCP/Hooks/Checkpoint 事件推送 | 扩展事件类型 |

### Agent Loop V2 迭代流程

V2 在 Agent Loop 的关键位置插入集成调用点：

```
┌─ SessionStart Hook ─────────────────────────────┐
│                                                   │
│  while (running && iterations < maxIterations) {  │
│    ① 加载最新 Skill 配置                          │
│    ② 刷新 MCP 工具 ─────── V2 新增                │
│    ③ 加载 Rules ────────── V2 新增                │
│    ④ 加载 CLAUDE.md ───── V2 新增                 │
│    ⑤ 上下文压缩                                    │
│    ⑥ System Prompt 组装（注入 Rules + CLAUDE.md）  │
│    ⑦ LLM 调用（工具列表含 MCP 工具）               │
│    ⑧ PreToolUse Hook ──── V2 新增                 │
│    ⑨ 权限检查（合并 Hook 决策）                     │
│    ⑩ 工具执行                                      │
│    ⑪ PostToolUse Hook ─── V2 新增                 │
│    ⑫ Checkpoint 触发 ──── V2 新增                 │
│    ⑬ 消息后处理                                    │
│    ⑭ 检查停止条件                                  │
│  }                                                 │
│                                                   │
└─ SessionEnd Hook ──────────────────────────────┘
```

---

## 配置方式

V2 扩展通过 `AgentLoopConfig` 的 V2 字段配置：

```typescript
import { AgentLoop } from 'skill-canvas'
import type { AgentLoopConfig } from 'skill-canvas'

const config: AgentLoopConfig = {
  // ─── V1 基础配置 ───────────────────────
  modelConfig: { model: 'claude-sonnet-4-20250514', maxTokens: 8192 },
  workingDirectory: process.cwd(),
  maxIterations: 20,
  provider: 'anthropic',
  stream: true,

  // ─── V2 扩展字段 ───────────────────────

  // MCP 服务器配置列表
  mcpServers: [
    {
      serverName: 'filesystem',
      transportType: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', '/path/to/dir'],
    },
    {
      serverName: 'github',
      transportType: 'sse',
      endpoint: 'http://localhost:8080/sse',
      headers: { Authorization: 'Bearer xxx' },
    },
  ],

  // Checkpoint 配置
  checkpointConfig: {
    enabled: true,
    tokenThreshold: 50000,
    interval: 300000, // 5 分钟
  },

  // hooks.json 文件路径
  hooksConfigPath: './hooks.json',

  // 是否启用 Rules 系统（默认 true）
  enableRules: true,

  // 是否启用 CLAUDE.md/DESIGN.md（默认 true）
  enableClaudeMd: true,

  // settings.json 中的 deny 规则
  settingsDeny: ['rm', 'rmdir'],
}
```

### V2 配置字段说明

| 字段 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `mcpServers` | `MCPServerConfig[]` | `undefined` | MCP 服务器配置列表，未设置则不启用 MCP |
| `checkpointConfig` | `CheckpointConfig` | `undefined` | Checkpoint 触发配置，未设置则不启用 Checkpoint |
| `hooksConfigPath` | `string` | `undefined` | hooks.json 文件路径，未设置则不启用 Hooks |
| `enableRules` | `boolean` | `true` | 是否启用 Rules 系统 |
| `enableClaudeMd` | `boolean` | `true` | 是否启用 CLAUDE.md/DESIGN.md 上下文注入 |
| `settingsDeny` | `string[]` | `undefined` | settings.json 中的 deny 规则列表 |

---

## 快速开始

### 1. 最小 V2 配置（仅启用 Rules + CLAUDE.md）

```typescript
const loop = new AgentLoop({
  modelConfig: { model: 'claude-sonnet-4-20250514', maxTokens: 8192 },
  workingDirectory: process.cwd(),
  maxIterations: 20,
  // enableRules 和 enableClaudeMd 默认为 true，无需额外配置
})
```

只需在项目目录下创建规则文件和 CLAUDE.md 即可：

```
my-project/
├── .skill-canvas/rules/
│   └── typescript.md          # TypeScript 规则
├── CLAUDE.md                  # 项目上下文
└── src/
    └── ...
```

### 2. 启用 MCP 工具

```typescript
const loop = new AgentLoop({
  modelConfig: { model: 'claude-sonnet-4-20250514', maxTokens: 8192 },
  workingDirectory: process.cwd(),
  maxIterations: 20,
  mcpServers: [
    {
      serverName: 'filesystem',
      transportType: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', '/path/to/dir'],
    },
  ],
})
```

### 3. 启用 Hooks

```typescript
const loop = new AgentLoop({
  modelConfig: { model: 'claude-sonnet-4-20250514', maxTokens: 8192 },
  workingDirectory: process.cwd(),
  maxIterations: 20,
  hooksConfigPath: './hooks.json',
  settingsDeny: ['rm', 'rmdir'],
})
```

`hooks.json` 文件：

```json
{
  "hooks": [
    {
      "event": "PreToolUse",
      "type": "command",
      "matcher": "bash",
      "executionMode": "sync",
      "command": {
        "script": "echo 'Tool: $SKILL_CANVAS_TOOL_NAME' >> /tmp/tool-audit.log"
      }
    }
  ]
}
```

### 4. 启用 Checkpoint Writer

```typescript
const loop = new AgentLoop({
  modelConfig: { model: 'claude-sonnet-4-20250514', maxTokens: 8192 },
  workingDirectory: process.cwd(),
  maxIterations: 20,
  checkpointConfig: {
    enabled: true,
    tokenThreshold: 50000,  // 50K token 触发
    interval: 300000,       // 最小间隔 5 分钟
  },
}, llmClient)
```

### 5. 完整 V2 配置

```typescript
import { AgentLoop, createLLMClient } from 'skill-canvas'

const llmClient = createLLMClient({
  provider: 'anthropic',
  model: 'claude-sonnet-4-20250514',
  apiKey: process.env.ANTHROPIC_API_KEY,
})

const loop = new AgentLoop({
  modelConfig: { model: 'claude-sonnet-4-20250514', maxTokens: 8192 },
  workingDirectory: process.cwd(),
  maxIterations: 20,
  provider: 'anthropic',
  stream: true,

  // MCP
  mcpServers: [
    {
      serverName: 'filesystem',
      transportType: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', '/path/to/dir'],
    },
  ],

  // Checkpoint
  checkpointConfig: {
    enabled: true,
    tokenThreshold: 50000,
    interval: 300000,
  },

  // Hooks
  hooksConfigPath: './hooks.json',
  settingsDeny: ['rm', 'rmdir'],

  // Rules + CLAUDE.md（默认启用）
  enableRules: true,
  enableClaudeMd: true,
}, llmClient)

const result = await loop.run([
  {
    role: 'user',
    content: [{ type: 'text', text: '请帮我分析项目结构' }],
    timestamp: Date.now(),
  },
])
```

---

## 相关文档

| 文档 | 说明 |
|------|------|
| [MCP 使用指南](./mcp-guide.md) | MCP 服务器配置、工具发现、资源访问、Prompt 模板 |
| [Rules 配置指南](./rules-guide.md) | 规则文件格式、优先级目录、条件匹配、@include 指令 |
| [Hooks 配置指南](./hooks-guide.md) | 生命周期事件、Hook 类型、执行模式、安全不变式 |
| [Checkpoint 使用指南](./checkpoint-guide.md) | Fork Agent 架构、KV Cache 共享、产出物说明 |
| [架构文档](./architecture.md) | V1 核心架构、Agent Loop、进化引擎 |
| [API 文档](./api.md) | REST API、WebSocket 事件、核心引擎 API |