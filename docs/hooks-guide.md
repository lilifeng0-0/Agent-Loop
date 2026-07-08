# Hooks 系统配置指南

> skill-canvas V2 — Hooks 生命周期钩子系统

## 目录

- [Hooks 系统简介](#hooks-系统简介)
- [7 种生命周期事件](#7-种生命周期事件)
- [4 种 Hook 类型](#4-种-hook-类型)
- [执行模式](#执行模式)
- [安全不变式详解](#安全不变式详解)
- [hooks.json 配置格式](#hooksjson-配置格式)
- [Hook 配置示例](#hook-配置示例)
- [与 PermissionSkill 的决策合并](#与-permissionskill-的决策合并)

---

## Hooks 系统简介

Hooks 系统允许在 Agent 生命周期的特定事件点触发自定义处理逻辑，支持 command（shell 命令）、prompt（LLM 评估）、http（HTTP POST）和 agent（验证型子 Agent）四种 Hook 类型。

### 核心特性

- **7 种生命周期事件**：覆盖 Agent 运行的关键节点
- **4 种 Hook 类型**：灵活选择执行机制
- **3 种执行模式**：同步/异步/异步重唤醒
- **安全不变式**：Hook allow 不能绕过 settings.json 的 deny

### 架构概览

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

### 配置入口

Hooks 系统通过 `AgentLoopConfig.hooksConfigPath` 字段配置：

```typescript
import { AgentLoop } from 'skill-canvas'

const loop = new AgentLoop({
  modelConfig: { model: 'claude-sonnet-4-20250514', maxTokens: 8192 },
  workingDirectory: process.cwd(),
  maxIterations: 20,

  // hooks.json 文件路径
  hooksConfigPath: './hooks.json',

  // settings.json 中的 deny 规则（安全不变式）
  settingsDeny: ['rm', 'rmdir', 'del'],
})
```

---

## 7 种生命周期事件

| 事件 | 触发时机 | 上下文信息 |
|------|---------|-----------|
| `PreToolUse` | 工具调用前 | toolName, toolInput |
| `PostToolUse` | 工具调用后 | toolName, toolInput, toolResult |
| `SessionStart` | 会话开始（Agent Loop 首次迭代前） | sessionId, workingDirectory |
| `SessionEnd` | 会话结束（Agent Loop 正常结束后） | sessionId, workingDirectory |
| `UserPromptSubmit` | 用户提交消息 | userMessage |
| `AgentResponseComplete` | Agent 响应完成 | agentResponse |
| `ErrorOccurred` | 错误发生 | error |

### 事件触发流程

```
┌─ SessionStart Hook ─────────────────────┐
│                                          │
│  while (running) {                       │
│    UserPromptSubmit Hook ─── 用户消息     │
│    ... Agent 处理 ...                     │
│    PreToolUse Hook ──────── 工具调用前    │
│    [工具执行]                             │
│    PostToolUse Hook ─────── 工具调用后    │
│    ...                                   │
│    AgentResponseComplete Hook ─ 响应完成  │
│    ErrorOccurred Hook ────── 错误发生     │
│  }                                       │
│                                          │
└─ SessionEnd Hook ──────────────────────┘
```

### Hook 执行上下文

每个 Hook 触发时，系统传递 `HookExecutionContext`，包含当前事件的上下文信息：

```typescript
interface HookExecutionContext {
  /** 触发事件 */
  event: HookEvent
  /** 工具名称（PreToolUse/PostToolUse 事件） */
  toolName?: string
  /** 工具输入参数（PreToolUse/PostToolUse 事件） */
  toolInput?: Record<string, unknown>
  /** 工具执行结果（PostToolUse 事件） */
  toolResult?: string
  /** 用户消息（UserPromptSubmit 事件） */
  userMessage?: string
  /** Agent 响应（AgentResponseComplete 事件） */
  agentResponse?: string
  /** 错误信息（ErrorOccurred 事件） */
  error?: string
  /** 会话 ID */
  sessionId: string
  /** 工作目录 */
  workingDirectory: string
}
```

---

## 4 种 Hook 类型

### command — Shell 命令

执行 shell 命令，适用于本地脚本集成。

```typescript
interface HookCommandConfig {
  /** 要执行的 shell 命令脚本 */
  script: string
  /** 超时时间（毫秒），默认 30000 */
  timeout?: number
}
```

**执行流程**：
1. 构建环境变量（注入上下文信息）
2. 执行 shell 命令，带超时
3. 解析输出决策

**环境变量**：

| 变量 | 说明 |
|------|------|
| `SKILL_CANVAS_EVENT` | 触发的事件名称 |
| `SKILL_CANVAS_TOOL_NAME` | 工具名称 |
| `SKILL_CANVAS_SESSION_ID` | 会话 ID |

### prompt — LLM 评估

调用 LLM 评估当前操作，适用于智能决策。

```typescript
interface HookPromptConfig {
  /** LLM 评估提示词 */
  prompt: string
  /** 超时时间（毫秒），默认 60000 */
  timeout?: number
}
```

**执行流程**：
1. 构建评估 prompt
2. 调用 LLM 评估
3. 解析 LLM 输出为决策

### http — HTTP POST

发送 HTTP POST 请求到指定端点，适用于远程服务集成。

```typescript
interface HookHttpConfig {
  /** HTTP POST 目标 URL */
  url: string
  /** 自定义请求头 */
  headers?: Record<string, string>
  /** 超时时间（毫秒），默认 30000 */
  timeout?: number
}
```

**执行流程**：
1. 发送 HTTP POST 请求（请求体为 HookExecutionContext 的 JSON）
2. 解析响应为决策

### agent — 验证型子 Agent

启动验证型子 Agent 执行验证指令，适用于复杂验证场景。

```typescript
interface HookAgentConfig {
  /** 验证型子 Agent 的执行指令 */
  instruction: string
  /** 超时时间（毫秒），默认 60000 */
  timeout?: number
}
```

**执行流程**：
1. 启动验证型子 Agent
2. 子 Agent 执行验证指令
3. 收集子 Agent 的决策输出

---

## 执行模式

| 模式 | 说明 | 阻塞 Agent Loop |
|------|------|----------------|
| `sync` | 同步执行，等待 Hook 完成后再继续 | 是 |
| `async` | 异步执行，不等待 Hook 完成 | 否 |
| `asyncRewake` | 异步执行，完成后触发 Agent Loop 重新唤醒 | 否（但会重新触发） |

### sync 模式

最常用的模式，Hook 执行完成后 Agent Loop 才继续。适用于需要根据 Hook 决策控制流程的场景（如 PreToolUse 拦截）。

```json
{
  "event": "PreToolUse",
  "type": "command",
  "executionMode": "sync",
  "command": {
    "script": "check-permission.sh"
  }
}
```

### async 模式

Hook 在后台执行，不阻塞 Agent Loop。适用于不需要即时决策的场景（如日志记录、通知）。

```json
{
  "event": "PostToolUse",
  "type": "http",
  "executionMode": "async",
  "http": {
    "url": "http://monitoring.example.com/notify"
  }
}
```

### asyncRewake 模式

Hook 在后台执行，完成后触发 Agent Loop 重新唤醒。适用于需要异步处理但最终影响 Agent 行为的场景。

```json
{
  "event": "PostToolUse",
  "type": "command",
  "executionMode": "asyncRewake",
  "command": {
    "script": "analyze-result.sh && echo 'rewake'"
  }
}
```

---

## 安全不变式详解

安全不变式是 Hooks 系统的核心安全机制，确保 Hook 的 allow 决策不能绕过 settings.json 中的 deny 规则。

### 决策类型

| Hook 决策 | 说明 |
|----------|------|
| `allow` | 允许操作 |
| `deny` | 拒绝操作 |
| `modify` | 修改操作内容 |
| `none` | 无决策（不干预） |

| Permission 决策 | 说明 |
|----------------|------|
| `allow` | 允许操作 |
| `deny` | 拒绝操作 |
| `confirm` | 需要用户确认 |

### 合并优先级

安全不变式遵循以下优先级（从高到低）：

```
1. settings.json deny  — 最高优先级，不可绕过
2. Permission deny     — 优先于 Hook allow
3. Hook deny           — 优先于 Permission allow
4. Hook allow + Permission allow → 最终 allow
5. 任一方 confirm/modify → 最终 confirm
6. 默认拒绝
```

### 合并决策表

| settings.json deny | Permission 决策 | Hook 决策 | 最终决策 |
|:------------------:|:---------------:|:---------:|:--------:|
| ✅ | 任意 | 任意 | **deny** |
| ❌ | deny | 任意 | **deny** |
| ❌ | allow | deny | **deny** |
| ❌ | allow | allow | **allow** |
| ❌ | confirm | 任意 | **confirm** |
| ❌ | 任意 | modify | **confirm** |
| ❌ | allow | none | **allow** |
| ❌ | none | none | **deny** |

### 合并实现

```typescript
function mergeDecisions(
  hookDecision: HookDecision,
  permissionDecision: PermissionDecision,
  settingsDeny: Set<string>,
  toolName: string,
): 'allow' | 'deny' | 'confirm' {
  // 1. settings.json deny 是最高优先级，不可绕过
  if (settingsDeny.has(toolName)) {
    return 'deny'
  }

  // 2. Permission deny 优先于 Hook allow
  if (permissionDecision === 'deny') {
    return 'deny'
  }

  // 3. Hook deny 优先于 Permission allow
  if (hookDecision === 'deny') {
    return 'deny'
  }

  // 4. 双方都 allow 才最终 allow
  if (hookDecision === 'allow' && permissionDecision === 'allow') {
    return 'allow'
  }

  // 5. 任一方 confirm/modify 则最终 confirm
  if (permissionDecision === 'confirm' || hookDecision === 'modify') {
    return 'confirm'
  }

  // 6. 默认拒绝
  return 'deny'
}
```

### 安全场景示例

| 场景 | settings.json | Permission | Hook | 最终 |
|------|:------------:|:----------:|:----:|:----:|
| Hook 允许删除文件，但 settings.json 禁止 | deny | allow | allow | **deny** |
| Hook 拒绝操作，Permission 允许 | — | allow | deny | **deny** |
| Permission 拒绝操作，Hook 允许 | — | deny | allow | **deny** |
| 双方都允许 | — | allow | allow | **allow** |
| Permission 需确认 | — | confirm | allow | **confirm** |

---

## hooks.json 配置格式

Hooks 配置从项目根目录的 `hooks.json` 文件加载。

### 文件格式

```typescript
interface HooksConfigFile {
  /** Hook 配置列表 */
  hooks: HookConfig[]
}

interface HookConfig {
  /** 生命周期事件 */
  event: HookEvent
  /** Hook 类型 */
  type: HookType
  /** 匹配的工具名称（可选，用于 PreToolUse/PostToolUse 事件过滤） */
  matcher?: string
  /** 执行模式，默认 'sync' */
  executionMode?: HookExecutionMode
  /** command 类型配置（type 为 'command' 时必填） */
  command?: HookCommandConfig
  /** prompt 类型配置（type 为 'prompt' 时必填） */
  prompt?: HookPromptConfig
  /** http 类型配置（type 为 'http' 时必填） */
  http?: HookHttpConfig
  /** agent 类型配置（type 为 'agent' 时必填） */
  agent?: HookAgentConfig
}
```

### matcher 字段

`matcher` 字段用于 `PreToolUse` 和 `PostToolUse` 事件，过滤只匹配指定工具名称的 Hook：

```json
{
  "event": "PreToolUse",
  "type": "command",
  "matcher": "bash",
  "command": {
    "script": "audit-bash.sh"
  }
}
```

- 未设置 `matcher`：匹配所有工具
- 设置 `matcher`：仅匹配指定工具名称

---

## Hook 配置示例

### 示例 1：审计工具调用

在每次 bash 工具调用前记录审计日志：

```json
{
  "hooks": [
    {
      "event": "PreToolUse",
      "type": "command",
      "matcher": "bash",
      "executionMode": "sync",
      "command": {
        "script": "echo \"[$(date)] Tool: $SKILL_CANVAS_TOOL_NAME Session: $SKILL_CANVAS_SESSION_ID\" >> /tmp/tool-audit.log"
      }
    }
  ]
}
```

### 示例 2：安全拦截

阻止删除文件的 bash 命令：

```json
{
  "hooks": [
    {
      "event": "PreToolUse",
      "type": "command",
      "matcher": "bash",
      "executionMode": "sync",
      "command": {
        "script": "if echo \"$SKILL_CANVAS_TOOL_INPUT\" | grep -qE 'rm |rmdir |del '; then echo 'deny'; else echo 'allow'; fi",
        "timeout": 5000
      }
    }
  ]
}
```

### 示例 3：LLM 评估

使用 LLM 评估工具调用的安全性：

```json
{
  "hooks": [
    {
      "event": "PreToolUse",
      "type": "prompt",
      "matcher": "bash",
      "executionMode": "sync",
      "prompt": {
        "prompt": "评估以下 bash 命令是否安全执行。如果命令可能造成数据丢失或系统损坏，返回 deny；否则返回 allow。只返回 allow 或 deny。",
        "timeout": 30000
      }
    }
  ]
}
```

### 示例 4：HTTP 通知

工具执行后发送通知到监控系统：

```json
{
  "hooks": [
    {
      "event": "PostToolUse",
      "type": "http",
      "executionMode": "async",
      "http": {
        "url": "http://monitoring.example.com/api/tool-events",
        "headers": {
          "Authorization": "Bearer monitoring-token",
          "Content-Type": "application/json"
        },
        "timeout": 10000
      }
    }
  ]
}
```

### 示例 5：验证型子 Agent

在文件写入后启动验证型子 Agent 检查代码质量：

```json
{
  "hooks": [
    {
      "event": "PostToolUse",
      "type": "agent",
      "matcher": "write",
      "executionMode": "async",
      "agent": {
        "instruction": "检查刚写入的文件是否存在语法错误和常见问题。如果发现问题，返回 deny 并说明原因；否则返回 allow。",
        "timeout": 60000
      }
    }
  ]
}
```

### 示例 6：会话生命周期

在会话开始和结束时执行操作：

```json
{
  "hooks": [
    {
      "event": "SessionStart",
      "type": "command",
      "executionMode": "sync",
      "command": {
        "script": "echo \"Session started at $(date)\" >> /tmp/session-log.txt"
      }
    },
    {
      "event": "SessionEnd",
      "type": "http",
      "executionMode": "async",
      "http": {
        "url": "http://analytics.example.com/session-end",
        "timeout": 5000
      }
    }
  ]
}
```

### 示例 7：完整配置

```json
{
  "hooks": [
    {
      "event": "SessionStart",
      "type": "command",
      "executionMode": "sync",
      "command": {
        "script": "echo \"[$(date)] Session $SKILL_CANVAS_SESSION_ID started in $SKILL_CANVAS_WORKING_DIR\" >> /tmp/skill-canvas.log"
      }
    },
    {
      "event": "PreToolUse",
      "type": "command",
      "matcher": "bash",
      "executionMode": "sync",
      "command": {
        "script": "if echo \"$SKILL_CANVAS_TOOL_INPUT\" | grep -qE 'rm -rf /|format |del /s'; then echo 'deny'; else echo 'allow'; fi",
        "timeout": 5000
      }
    },
    {
      "event": "PreToolUse",
      "type": "prompt",
      "matcher": "bash",
      "executionMode": "sync",
      "prompt": {
        "prompt": "评估 bash 命令安全性。只返回 allow 或 deny。",
        "timeout": 30000
      }
    },
    {
      "event": "PostToolUse",
      "type": "http",
      "executionMode": "async",
      "http": {
        "url": "http://monitoring.example.com/api/tool-events",
        "headers": {
          "Authorization": "Bearer token123"
        },
        "timeout": 10000
      }
    },
    {
      "event": "ErrorOccurred",
      "type": "http",
      "executionMode": "async",
      "http": {
        "url": "http://alerting.example.com/api/errors",
        "timeout": 5000
      }
    },
    {
      "event": "SessionEnd",
      "type": "command",
      "executionMode": "sync",
      "command": {
        "script": "echo \"[$(date)] Session $SKILL_CANVAS_SESSION_ID ended\" >> /tmp/skill-canvas.log"
      }
    }
  ]
}
```

---

## 与 PermissionSkill 的决策合并

Hook 执行结果与 Permission Skill 的决策通过安全不变式合并，确保安全性。

### 合并流程

```mermaid
flowchart TD
    A[工具调用] --> B{PreToolUse Hook}
    B --> C{Hook 决策}
    C -->|deny| D[拒绝工具调用]
    C -->|allow| E{Permission Skill}
    C -->|modify| E
    C -->|none| E

    E --> F{Permission 决策}
    F -->|deny| D
    F -->|allow| G{settings.json deny?}
    F -->|confirm| H[需要用户确认]

    G -->|是| D
    G -->|否| I[允许工具调用]

    I --> J[执行工具]
    J --> K{PostToolUse Hook}
    K --> L[记录结果]
```

### 执行日志

所有 Hook 执行结果记录到执行日志，用于审计和调试：

```typescript
interface HookExecutionLog {
  /** 触发的生命周期事件 */
  hookEvent: HookEvent
  /** Hook 类型 */
  hookType: HookType
  /** 执行决策 */
  decision: HookDecision
  /** 执行耗时（毫秒） */
  duration: number
  /** 是否超时 */
  timedOut: boolean
  /** 错误信息 */
  error?: string
  /** 执行时间戳 */
  timestamp: number
}
```

### 超时处理

| Hook 类型 | 默认超时 | 超时行为 |
|----------|---------|---------|
| command | 30 秒 | 跳过该 Hook，记录超时日志 |
| prompt | 60 秒 | 跳过该 Hook，记录超时日志 |
| http | 30 秒 | 跳过该 Hook，记录超时日志 |
| agent | 60 秒 | 跳过该 Hook，记录超时日志 |

超时后 Agent Loop 继续运行，不会被阻塞。

### 错误处理

Hook 执行失败（非超时）时：
1. 记录错误日志
2. Agent Loop 继续运行
3. 该 Hook 的决策视为 `none`（不干预）

### hooks.json 不存在

如果项目根目录下没有 `hooks.json` 文件，Agent Loop 正常运行，不执行任何 Hook。