# Checkpoint Writer 配置和使用指南

> skill-canvas V2 — Fork Agent / Checkpoint Writer

## 目录

- [Checkpoint Writer 简介](#checkpoint-writer-简介)
- [Fork Agent 架构](#fork-agent-架构)
- [KV Cache 共享原理](#kv-cache-共享原理)
- [Checkpoint 配置](#checkpoint-配置)
- [产出物说明](#产出物说明)
- [WebSocket 事件](#websocket-事件)
- [REST API 参考](#rest-api-参考)

---

## Checkpoint Writer 简介

Checkpoint Writer 是 skill-canvas V2 的后台 Agent，负责在对话过程中定期写入检查点文件。它以 Fork Agent 方式运行，继承父 Agent 的 KV Cache，在独立子 Session 中后台执行，不阻塞父 Agent。

### 核心特性

- **后台执行**：Checkpoint Writer 在子 Session 中后台运行，不阻塞父 Agent
- **KV Cache 共享**：子 Agent 继承父 Agent 的 KV Cache，降低 token 开销
- **自动触发**：根据 token 阈值和最小间隔时间自动触发
- **原子写入**：产出文件使用原子写入（先写临时文件，再 rename），确保一致性
- **故障安全**：写入失败时保留上次成功的 checkpoint 文件

### 架构概览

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

### 配置入口

Checkpoint Writer 通过 `AgentLoopConfig.checkpointConfig` 字段配置：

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

  // Checkpoint 配置
  checkpointConfig: {
    enabled: true,
    tokenThreshold: 50000,   // 50K token 触发
    interval: 300000,         // 最小间隔 5 分钟
  },
}, llmClient)
```

> ⚠️ Checkpoint Writer 需要真实 LLM 客户端，不支持 MockLLM。

---

## Fork Agent 架构

Fork Agent 是 Checkpoint Writer 的运行载体。它从父 Agent 冻结完整的 LLM 请求前缀快照（ForkContext），在独立子 Session 中执行。

### ForkContext

ForkContext 是 Fork Agent 的完整启动上下文，在 spawn 时刻从父 Agent 冻结：

```typescript
interface ForkContext {
  /** 父 Agent 的 system prompt 快照 */
  system: string[]
  /** 父 Agent 的 tool schema */
  tools: Map<string, ToolDefinition>
  /** 父 Agent 的权限规则集 */
  parentPermission: PermissionRuleSet
  /** 继承的消息快照（深拷贝） */
  inheritedMessages: Message[]
  /** spawn 时刻的消息边界标记（格式：wm-{timestamp}-{uuid}） */
  watermarkMsgID: string
  /** 模型标识 */
  model: ModelIdentifier
  /** Cache breakpoint 配置 */
  cacheBreakpoints: CacheBreakpointConfig
}
```

### ForkContext 构建流程

```mermaid
flowchart TD
    A[触发 Fork] --> B[快照 system prompt]
    B --> C[快照 tool schema]
    C --> D[快照权限规则集]
    D --> E[快照消息列表（深拷贝）]
    E --> F[生成 watermarkMsgID]
    F --> G[验证工具不变量]
    G --> H[配置 cache breakpoint]
    H --> I[ForkContext 就绪]
```

### 工具不变量验证

ForkContext 构建时验证工具不变量：子 Agent 的 tool schema 与父 Agent 完全一致。如果验证失败，中止 Fork 并记录错误日志。

```typescript
// 伪代码：工具不变量验证
function validateToolsInvariant(
  tools: Map<string, ToolDefinition>,
  parentState: AgentLoopState,
): void {
  const parentToolNames = new Set(parentState.availableTools.map(t => t.name))
  for (const [name] of tools) {
    if (!parentToolNames.has(name)) {
      throw new Error(`工具不变量验证失败：${name} 不在父 Agent 工具列表中`)
    }
  }
}
```

### 权限继承

子 Agent 继承父 Agent 的权限规则集，不能越权执行：

```typescript
interface PermissionRuleSet {
  /** 允许的工具名称列表 */
  allow: string[]
  /** 拒绝的工具名称列表 */
  deny: string[]
  /** 需要确认的工具名称列表 */
  ask: string[]
}
```

- 父 Agent 拒绝的工具，子 Agent 也无法使用
- 子 Agent 不设置 toolAllowlist，保证与父 Agent 的 tool schema 一致以支持 KV Cache 共享

### 子 Session 隔离

每个 Fork Agent 在独立子 Session 中运行，与父 Session 隔离：

```typescript
interface SubSessionInfo {
  /** 子 Session 唯一标识 */
  sessionId: string
  /** 父 Session 标识 */
  parentId: string
  /** spawn 时刻的消息边界标记 */
  watermarkMsgID: string
  /** 运行状态 */
  status: 'running' | 'completed' | 'error' | 'timeout'
  /** 启动时间戳 */
  startedAt: number
  /** 完成时间戳 */
  completedAt: number | null
}
```

**隔离保证**：
- Fork Agent 写入文件不影响父 Agent 的消息列表
- Fork Agent 异常退出不影响父 Agent
- 子 Session 完成后自动清理资源

**孤儿 Session 清理**：
- 定时扫描运行超过 5 分钟的子 Session
- 强制清理超时的孤儿 Session

---

## KV Cache 共享原理

KV Cache 共享是 Fork Agent 的核心优化机制，子 Agent 继承父 Agent 的 KV Cache，避免重新计算已有上下文，降低 token 开销。

### Cache Breakpoint

Cache Breakpoint 是在 LLM 请求中放置的缓存标记，指示 Provider 在该位置缓存计算结果以供复用。

```typescript
interface CacheBreakpointConfig {
  /** system prompt 末尾是否放置 breakpoint */
  systemPromptBreakpoint: boolean
  /** 最后 N 条消息放置 breakpoint */
  messageBreakpointCount: number
}
```

### 放置策略

```
┌─────────────────────────────────────┐
│ System Prompt                       │
│ ...                                 │
│ [cache breakpoint] ← 末尾放置       │
├─────────────────────────────────────┤
│ Message 1                           │
│ Message 2                           │
│ ...                                 │
│ Message N-2                         │
│ Message N-1  [cache breakpoint]     │ ← 最后 2 条
│ Message N    [cache breakpoint]     │ ← 放置 breakpoint
└─────────────────────────────────────┘
```

### 前缀对齐

ForkContext 中的 system + tools + inheritedMessages 三部分与父 Agent 的 LLM 请求前缀完全一致，确保 KV Cache 可以被复用：

```
父 Agent LLM 请求：
  [system prompt] + [tools] + [messages 1..N] + [新消息]

子 Agent LLM 请求：
  [system prompt] + [tools] + [messages 1..N] + [checkpoint 指令]
  ↑ 完全一致，可复用 KV Cache ↑
```

### API 实现

在 Anthropic API 中，使用 `cache_control` 标记放置 breakpoint：

```typescript
// 伪代码：Cache Breakpoint 放置
function placeCacheBreakpoints(forkContext: ForkContext): LLMCallConfig {
  // 1. system prompt 末尾放置 breakpoint
  const systemWithBreakpoint = forkContext.system.map((s, i, arr) => {
    if (i === arr.length - 1) {
      return { type: 'text', text: s, cache_control: { type: 'ephemeral' } }
    }
    return { type: 'text', text: s }
  })

  // 2. 最后 2 条消息放置 breakpoint
  const messages = forkContext.inheritedMessages
  const messagesWithBreakpoint = messages.map((msg, i) => {
    if (i >= messages.length - 2) {
      return addCacheControl(msg, { type: 'ephemeral' })
    }
    return msg
  })

  return { systemPrompt: systemWithBreakpoint, messages: messagesWithBreakpoint }
}
```

---

## Checkpoint 配置

### CheckpointConfig

```typescript
interface CheckpointConfig {
  /** 是否启用 Checkpoint */
  enabled: boolean
  /** token 阈值，超过后触发 Checkpoint */
  tokenThreshold: number
  /** 最小间隔时间（毫秒），防止频繁触发 */
  interval: number
}
```

### 配置字段说明

| 字段 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `enabled` | `boolean` | — | 是否启用 Checkpoint Writer |
| `tokenThreshold` | `number` | `50000` | 触发 Checkpoint Writer 的 token 数阈值 |
| `interval` | `number` | `300000` | 两次 Checkpoint 之间的最小间隔（毫秒，5 分钟） |

### 触发条件

Checkpoint Writer 在满足以下所有条件时触发：

1. `enabled` 为 `true`
2. 当前对话 token 数量超过 `tokenThreshold`
3. 距离上次 Checkpoint 的时间超过 `interval`

### 配置示例

#### 基本配置

```typescript
checkpointConfig: {
  enabled: true,
  tokenThreshold: 50000,
  interval: 300000,
}
```

#### 高频 Checkpoint

适用于长对话场景，更频繁地保存进度：

```typescript
checkpointConfig: {
  enabled: true,
  tokenThreshold: 30000,   // 30K token 触发
  interval: 120000,         // 最小间隔 2 分钟
}
```

#### 低频 Checkpoint

适用于短对话场景，减少不必要的开销：

```typescript
checkpointConfig: {
  enabled: true,
  tokenThreshold: 100000,  // 100K token 触发
  interval: 600000,         // 最小间隔 10 分钟
}
```

---

## 产出物说明

Checkpoint Writer 生成三个文件，写入父 Session 的工作目录：

### checkpoint.md — 完整检查点

包含 11 个 section，记录对话的完整状态：

| Section | 说明 |
|---------|------|
| Session Info | 会话基本信息（ID、开始时间、模型等） |
| Current Task | 当前正在执行的任务 |
| Progress Summary | 进度摘要 |
| Key Decisions | 关键决策记录 |
| Files Modified | 已修改的文件列表 |
| Errors Encountered | 遇到的错误 |
| Pending Items | 待处理事项 |
| Context Window State | 上下文窗口状态 |
| Tool Usage Summary | 工具使用统计 |
| User Preferences | 用户偏好 |
| Next Steps | 下一步计划 |

### MEMORY.md — 持久记忆

包含 4 个 section，记录跨会话持久化的信息：

| Section | 说明 |
|---------|------|
| Project Context | 项目上下文信息 |
| Technical Decisions | 技术决策记录 |
| User Preferences | 用户偏好 |
| Important Patterns | 重要模式和约定 |

### notes.md — 临时笔记

临时笔记文件，格式不限，用于记录 Checkpoint Writer 的中间思考过程。

### 文件写入

产出文件使用原子写入，确保一致性：

```typescript
// 伪代码：原子写入
async function atomicWrite(filePath: string, content: string): Promise<void> {
  const tmpPath = filePath + '.tmp'
  await fs.writeFile(tmpPath, content, 'utf-8')
  await fs.rename(tmpPath, filePath)
}
```

**故障安全**：如果 Checkpoint Writer 写入失败，保留上次成功的 checkpoint 文件。

---

## WebSocket 事件

Checkpoint 相关的 WebSocket 事件用于实时推送 Checkpoint 写入进度。

### `checkpoint:progress` — Checkpoint 写入进度

**方向**：服务端 → 客户端

```json
{
  "type": "checkpoint:progress",
  "data": {
    "sessionId": "sub-1719504000000-abc123",
    "progress": 50
  }
}
```

### `checkpoint:complete` — Checkpoint 写入完成

**方向**：服务端 → 客户端

```json
{
  "type": "checkpoint:complete",
  "data": {
    "sessionId": "sub-1719504000000-abc123",
    "artifacts": {
      "checkpointMd": "# Checkpoint\n\n## Session Info\n...",
      "memoryMd": "# MEMORY\n\n## Project Context\n...",
      "notesMd": "临时笔记内容..."
    }
  }
}
```

### `checkpoint:error` — Checkpoint 写入失败

**方向**：服务端 → 客户端

```json
{
  "type": "checkpoint:error",
  "data": {
    "sessionId": "sub-1719504000000-abc123",
    "error": "写入文件失败：权限不足"
  }
}
```

---

## REST API 参考

### 获取 Checkpoint 状态

```
GET /api/checkpoint/status
```

**响应**：

```json
{
  "enabled": true,
  "lastCheckpointTime": 1719504000000,
  "activeSubSessions": 1,
  "config": {
    "tokenThreshold": 50000,
    "interval": 300000
  }
}
```

### 获取 Checkpoint 内容

```
GET /api/checkpoint/content
```

**响应**：

```json
{
  "checkpointMd": "# Checkpoint\n\n## Session Info\n...",
  "memoryMd": "# MEMORY\n\n## Project Context\n...",
  "notesMd": "临时笔记内容...",
  "lastUpdated": 1719504000000
}
```

### 手动触发 Checkpoint

```
POST /api/checkpoint/trigger
```

**响应**：

```json
{
  "message": "Checkpoint 已触发",
  "sessionId": "sub-1719504000000-abc123"
}
```

### 获取子 Session 列表

```
GET /api/checkpoint/subsessions
```

**响应**：

```json
[
  {
    "sessionId": "sub-1719504000000-abc123",
    "parentId": "session-1719503000000",
    "watermarkMsgID": "wm-1719504000000-uuid-123",
    "status": "completed",
    "startedAt": 1719504000000,
    "completedAt": 1719504030000
  }
]
```

**status 取值**：

| 值 | 说明 |
|----|------|
| `running` | 正在运行 |
| `completed` | 已完成 |
| `error` | 执行出错 |
| `timeout` | 执行超时 |

---

## 性能约束

| 指标 | 约束 | 说明 |
|------|------|------|
| ForkContext 构建时间 | ≤ 1 秒 | 快照 system prompt、tools、messages |
| Checkpoint 写入时间 | ≤ 2 分钟 | 包含 LLM 调用生成内容 |
| 子 Session 超时 | 5 分钟 | 超时后强制清理 |
| 最小触发间隔 | 可配置（默认 5 分钟） | 防止频繁触发 |

## 故障排除

### Checkpoint Writer 未触发

**可能原因**：
1. `checkpointConfig.enabled` 为 `false`
2. 当前 token 数未达到 `tokenThreshold`
3. 距离上次 Checkpoint 的时间未超过 `interval`
4. 未提供 LLM 客户端（MockLLM 不支持）

**解决方案**：
1. 检查配置是否正确
2. 降低 `tokenThreshold` 阈值
3. 确保 `llmClient` 已传入

### Checkpoint 写入失败

**可能原因**：
1. 工作目录无写入权限
2. LLM 调用超时或出错
3. 磁盘空间不足

**系统行为**：
1. 记录错误日志
2. 保留上次成功的 checkpoint 文件
3. 父 Agent 不受影响，继续运行

### 子 Session 资源泄漏

**可能原因**：Fork Agent 异常退出，子 Session 未被清理。

**系统行为**：定时扫描并清理运行超过 5 分钟的孤儿 Session。

### 工具不变量验证失败

**可能原因**：ForkContext 中的工具定义与父 Agent 不一致（如 MCP 工具列表在构建过程中变更）。

**系统行为**：中止 Fork，记录错误日志，Checkpoint 未写入。