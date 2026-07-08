# API 文档

> skill-canvas — 画布工作流 + Skill 离线进化系统

## 目录

- [REST API](#rest-api)
- [WebSocket 事件](#websocket-事件)
- [核心引擎 API](#核心引擎-api)
- [Skill 开发 API](#skill-开发-api)
- [工具开发 API](#工具开发-api)

---

## REST API

### 基础信息

| 项目 | 值 |
|------|-----|
| 基础 URL | `http://localhost:3001/api` |
| 内容类型 | `application/json` |
| CORS | 允许 `http://localhost:5173` |

### 健康检查

```
GET /api/health
```

**响应**：

```json
{
  "status": "ok",
  "version": "0.1.0",
  "uptime": 12345.67,
  "websocket": {
    "path": "/ws",
    "connections": 2
  }
}
```

### Skill 列表

```
GET /api/skills
```

**响应**：

```json
[
  {
    "id": "compression",
    "version": 3,
    "description": "压缩上下文窗口，提取关键信息",
    "status": "active"
  },
  {
    "id": "error-recovery",
    "version": 2,
    "description": "错误检测与恢复策略",
    "status": "active"
  }
]
```

### Skill 详情

```
GET /api/skills/:id
```

**路径参数**：

| 参数 | 类型 | 说明 |
|------|------|------|
| `id` | string | Skill ID（compression / error-recovery / tool-execution / system-prompt / permission / message-postprocess） |

**响应**：

```json
{
  "id": "compression",
  "version": 3,
  "description": "压缩上下文窗口，提取关键信息",
  "subResources": [
    "strategies/budget.md",
    "strategies/snip.md"
  ],
  "metrics": {
    "successRate": 0.85,
    "avgDuration": 550,
    "avgTokenCost": 380,
    "sampleSize": 30,
    "lastUpdated": 1719504000000
  },
  "status": "active"
}
```

**错误响应**（404）：

```json
{
  "error": "Skill \"xxx\" 未找到"
}
```

### Skill 版本历史

```
GET /api/skills/:id/versions
```

**响应**：

```json
[
  {
    "version": 1,
    "createdAt": 1718937600000,
    "status": "superseded",
    "metrics": {
      "successRate": 0.6,
      "avgDuration": 800,
      "avgTokenCost": 500,
      "sampleSize": 20,
      "lastUpdated": 1718937600000
    }
  },
  {
    "version": 2,
    "createdAt": 1719244800000,
    "status": "superseded",
    "metrics": {
      "successRate": 0.75,
      "avgDuration": 650,
      "avgTokenCost": 420,
      "sampleSize": 25,
      "lastUpdated": 1719244800000
    },
    "evolutionTrigger": {
      "attributionType": "skill-changing",
      "diagnosisProblem": "压缩率不足，关键信息丢失",
      "patchType": "parameter-update"
    }
  },
  {
    "version": 3,
    "createdAt": 1719504000000,
    "status": "active",
    "metrics": {
      "successRate": 0.85,
      "avgDuration": 550,
      "avgTokenCost": 380,
      "sampleSize": 30,
      "lastUpdated": 1719504000000
    },
    "evolutionTrigger": {
      "attributionType": "skill-changing",
      "diagnosisProblem": "长对话压缩效果差",
      "patchType": "strategy-update"
    }
  }
]
```

### 发送消息（同步模式）

```
POST /api/chat
```

**请求体**：

```json
{
  "content": "请帮我列出所有 TypeScript 文件",
  "sessionId": "session-123"
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `content` | string | 是 | 用户消息内容 |
| `sessionId` | string | 否 | 会话 ID（用于恢复上下文） |

**响应**：

```json
{
  "sessionId": "session-123",
  "content": "收到您的消息：「请帮我列出所有 TypeScript 文件」\n\n处理完成。",
  "iterations": 1,
  "completed": true
}
```

> 💡 流式模式请使用 WebSocket 的 `chat:message` 事件。

### 触发 Skill 进化

```
POST /api/evolve/:skillId
```

**路径参数**：

| 参数 | 类型 | 说明 |
|------|------|------|
| `skillId` | string | 目标 Skill ID |

**响应**：

```json
{
  "message": "进化任务已启动: compression",
  "skillId": "compression",
  "status": {
    "skillId": "compression",
    "stage": "attribution",
    "isRunning": true,
    "progress": 10
  }
}
```

**错误响应**（409 — 已有进化在运行）：

```json
{
  "error": "Skill \"compression\" 已有进化任务在运行",
  "status": { "skillId": "compression", "stage": "diagnosis", "isRunning": true, "progress": 40 }
}
```

### 获取进化状态

```
GET /api/evolve/:skillId/status
```

**响应**：

```json
{
  "skillId": "compression",
  "stage": "validation",
  "isRunning": true,
  "progress": 80
}
```

| stage 值 | 说明 |
|----------|------|
| `idle` | 空闲 |
| `attribution` | 归因分类中 |
| `diagnosis` | 失败诊断中 |
| `patch` | Patch 生成中 |
| `validation` | Patch 验证中 |
| `done` | 完成 |

### 获取 A/B 测试结果

```
GET /api/ab-test/:skillId
```

**响应**：

```json
{
  "testId": "evolution-compression-v2-v3",
  "variantASuccessRate": 0.6,
  "variantBSuccessRate": 0.85,
  "pValue": 0.023,
  "effectSize": 0.72,
  "recommendation": "adopt",
  "confidence": 0.85
}
```

**错误响应**（404 — 暂无测试结果）：

```json
{
  "error": "Skill \"compression\" 暂无 A/B 测试结果",
  "status": { "skillId": "compression", "isRunning": false }
}
```

### 运行 A/B 测试

```
POST /api/ab-test/:skillId/run
```

**请求体**：

```json
{
  "metrics": ["success_rate", "execution_time"]
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `metrics` | string[] | 否 | 评估指标列表，默认全部 |

**响应**：

```json
{
  "message": "A/B 测试已启动: compression",
  "skillId": "compression",
  "status": { "skillId": "compression", "isRunning": true }
}
```

---

## WebSocket 事件

### 连接

```
ws://localhost:3001/ws
```

**连接成功消息**：

```json
{
  "type": "connected",
  "data": { "message": "WebSocket 连接成功" }
}
```

### 统一消息格式

所有 WebSocket 消息遵循统一格式：

```typescript
interface WsMessage<T = unknown> {
  type: string   // 事件类型
  data: T        // 事件数据
}
```

### Chat 事件

#### `chat:message` — 发送消息

**方向**：客户端 → 服务端

```json
{
  "type": "chat:message",
  "data": {
    "content": "请帮我列出所有 TypeScript 文件",
    "sessionId": "session-123"
  }
}
```

#### `chat:stream` — 流式响应

**方向**：服务端 → 客户端

```json
{
  "type": "chat:stream",
  "data": {
    "token": "好的",
    "sessionId": "session-123"
  }
}
```

#### `chat:tool_call` — 工具调用通知

**方向**：服务端 → 客户端

```json
{
  "type": "chat:tool_call",
  "data": {
    "id": "toolu_01ABC",
    "name": "bash",
    "arguments": "{\"command\": \"find . -name '*.ts'\"}",
    "result": "src/index.ts\nsrc/types/skill.ts\n..."
  }
}
```

#### `chat:skill_status` — Skill 执行状态

**方向**：服务端 → 客户端

```json
{
  "type": "chat:skill_status",
  "data": {
    "skillId": "compression",
    "status": "running",
    "description": "正在压缩上下文..."
  }
}
```

| status 值 | 说明 |
|-----------|------|
| `idle` | 空闲 |
| `running` | 执行中 |
| `success` | 执行成功 |
| `error` | 执行出错 |

#### `chat:done` — Agent Loop 完成

**方向**：服务端 → 客户端

```json
{
  "type": "chat:done",
  "data": {
    "sessionId": "session-123",
    "fullContent": "完整的回复内容...",
    "iterations": 3,
    "completed": true
  }
}
```

### Evolution 事件

#### `evolve:start` — 触发进化

**方向**：客户端 → 服务端

```json
{
  "type": "evolve:start",
  "data": {
    "skillId": "compression"
  }
}
```

#### `evolve:attribution` — 归因结果

**方向**：服务端 → 客户端

```json
{
  "type": "evolve:attribution",
  "data": {
    "type": "skill-changing",
    "confidence": 0.85,
    "reasoning": "压缩后丢失关键信息，说明压缩策略参数不当",
    "targetSkillId": "compression",
    "suggestedFix": "调整 autoCompactThreshold 参数"
  }
}
```

#### `evolve:diagnosis` — 诊断结果

**方向**：服务端 → 客户端

```json
{
  "type": "evolve:diagnosis",
  "data": {
    "id": "diag-001",
    "skillId": "compression",
    "problem": "压缩率不足，关键信息丢失",
    "category": "threshold-misconfigured",
    "severity": 3,
    "suggestedFix": "将 autoCompactThreshold 从 0.8 降低到 0.7"
  }
}
```

#### `evolve:patch` — Patch 生成

**方向**：服务端 → 客户端

```json
{
  "type": "evolve:patch",
  "data": {
    "id": "patch-001",
    "skillId": "compression",
    "baseVersion": 3,
    "type": "parameter-update",
    "changes": [
      {
        "path": "参数.autoCompactThreshold",
        "operation": "replace",
        "oldValue": 0.8,
        "newValue": 0.7,
        "description": "降低自动压缩触发阈值"
      }
    ],
    "editMagnitude": 0.15
  }
}
```

#### `evolve:validation` — 验证结果

**方向**：服务端 → 客户端

```json
{
  "type": "evolve:validation",
  "data": {
    "passed": true,
    "score": 0.35,
    "failureReason": null,
    "hasRegression": false
  }
}
```

#### `evolve:done` — 进化完成

**方向**：服务端 → 客户端

```json
{
  "type": "evolve:done",
  "data": {
    "skillId": "compression",
    "evolved": true,
    "newVersion": 4
  }
}
```

### A/B Test 事件

#### `abtest:run` — 运行 A/B 测试

**方向**：客户端 → 服务端

```json
{
  "type": "abtest:run",
  "data": {
    "skillId": "compression",
    "metrics": ["success_rate", "execution_time"]
  }
}
```

#### `abtest:result` — A/B 测试结果

**方向**：服务端 → 客户端

```json
{
  "type": "abtest:result",
  "data": {
    "testId": "evolution-compression-v3-v4",
    "variantASuccessRate": 0.85,
    "variantBSuccessRate": 0.92,
    "pValue": 0.015,
    "effectSize": 0.65,
    "recommendation": "adopt",
    "confidence": 0.88
  }
}
```

---

## 核心引擎 API

### AgentLoop

```typescript
import { AgentLoop } from 'skill-canvas'
import type { AgentLoopConfig, AgentLoopResult } from 'skill-canvas'
```

#### 构造函数

```typescript
new AgentLoop(config: AgentLoopConfig, llmClient?: LLMClient)
```

**AgentLoopConfig**：

| 字段 | 类型 | 必填 | 默认值 | 说明 |
|------|------|------|--------|------|
| `modelConfig` | `ModelConfig` | 是 | — | 模型配置 |
| `workingDirectory` | `string` | 是 | — | 工作目录 |
| `maxIterations` | `number` | 是 | — | 最大迭代次数 |
| `mockLLMConfig` | `Partial<MockLLMConfig>` | 否 | — | MockLLM 配置 |
| `skillsDir` | `string` | 否 | `./skills` | skills/ 目录路径 |
| `provider` | `'anthropic' \| 'openai'` | 否 | — | LLM Provider |
| `apiKey` | `string` | 否 | — | API Key（覆盖环境变量） |
| `baseURL` | `string` | 否 | — | 自定义端点 URL |
| `stream` | `boolean` | 否 | `true` | 是否使用流式输出 |

**ModelConfig**：

| 字段 | 类型 | 说明 |
|------|------|------|
| `model` | `string` | 模型标识 |
| `maxTokens` | `number` | 最大输出 token 数 |
| `temperature` | `number` | 采样温度（可选） |
| `topP` | `number` | Top-P 采样参数（可选） |

#### run()

```typescript
async run(initialMessages?: Message[]): Promise<AgentLoopResult>
```

运行 Agent Loop，执行核心 while(true) 循环。

**参数**：

| 参数 | 类型 | 说明 |
|------|------|------|
| `initialMessages` | `Message[]` | 初始消息列表（可选） |

**返回值 AgentLoopResult**：

| 字段 | 类型 | 说明 |
|------|------|------|
| `messages` | `Message[]` | 最终消息列表 |
| `iterations` | `number` | 总迭代次数 |
| `completed` | `boolean` | 是否正常结束 |
| `stopReason` | `string` | 结束原因 |
| `logger` | `ExecutionLogger` | 执行日志收集器 |
| `totalUsage` | `TokenUsage` | token 使用总计 |

#### stop()

```typescript
stop(): void
```

停止 Agent Loop。

**使用示例**：

```typescript
import { AgentLoop } from 'skill-canvas'

// 使用 MockLLM
const loop = new AgentLoop({
  modelConfig: { model: 'mock-model', maxTokens: 4096 },
  workingDirectory: process.cwd(),
  maxIterations: 10,
})

const result = await loop.run([
  { role: 'user', content: [{ type: 'text', text: '请帮我列出所有 TypeScript 文件' }], timestamp: Date.now() }
])

console.log(`完成: ${result.completed}, 迭代: ${result.iterations}`)

// 使用真实 LLM
import { createLLMClient } from 'skill-canvas'

const llmClient = createLLMClient({
  provider: 'anthropic',
  model: 'claude-sonnet-4-20250514',
  apiKey: process.env.ANTHROPIC_API_KEY,
})

const loop2 = new AgentLoop({
  modelConfig: { model: 'claude-sonnet-4-20250514', maxTokens: 8192 },
  workingDirectory: process.cwd(),
  maxIterations: 20,
  provider: 'anthropic',
  stream: true,
}, llmClient)
```

### EvolutionOrchestrator

```typescript
import { EvolutionOrchestrator } from 'skill-canvas'
import type { EvolutionOrchestratorConfig, EvolutionMode, EvolutionResult } from 'skill-canvas'
```

#### 构造函数

```typescript
new EvolutionOrchestrator(config?: EvolutionOrchestratorConfig)
```

**EvolutionOrchestratorConfig**：

| 字段 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `mode` | `'llm' \| 'rule' \| 'hybrid'` | `'hybrid'` | 进化模式 |
| `llmClient` | `LLMClient` | — | LLM 客户端 |
| `llmProvider` | `'anthropic' \| 'openai'` | — | LLM Provider |
| `llmModel` | `string` | — | LLM 模型名称 |
| `learningRate` | `number` | `0.3` | 文本学习率（0-1） |
| `llmTimeout` | `number` | `60000` | LLM 调用超时（毫秒） |
| `maxEvolutionRounds` | `number` | `3` | 最大连续进化次数 |

#### evolve()

```typescript
async evolve(
  skillId: SkillId,
  feedbackSignals: FeedbackSignal[],
  logs: ExecutionEvent[],
  skillRegistry: SkillRegistry,
): Promise<EvolutionResult>
```

执行完整的进化管线。

**EvolutionResult**：

| 字段 | 类型 | 说明 |
|------|------|------|
| `evolved` | `boolean` | 是否触发了进化 |
| `skillId` | `SkillId` | 目标 Skill ID |
| `attributions` | `AttributionResult[]` | 归因结果列表 |
| `diagnoses` | `Diagnosis[]` | 诊断结果列表 |
| `patches` | `SkillPatch[]` | 生成的 Patch 列表 |
| `validations` | `PatchValidation[]` | 验证结果列表 |
| `versionChanges` | `SkillVersion[]` | 版本变更列表 |
| `errors` | `Array<{ stage: string; error: string }>` | 进化过程中的错误 |

#### 其他方法

```typescript
/** 获取版本管理器 */
getVersionManager(): VersionManager

/** 获取拒绝编辑缓冲区 */
getRejectedBuffer(): RejectedEditBuffer

/** 获取当前进化模式 */
getMode(): EvolutionMode

/** 更新 LLM 配置 */
updateLLMConfig(config: {
  client?: LLMClient
  provider?: 'anthropic' | 'openai'
  model?: string
}): void
```

**使用示例**：

```typescript
import { EvolutionOrchestrator, FeedbackCollector, SkillLoader } from 'skill-canvas'

// 初始化
const skillLoader = new SkillLoader()
await skillLoader.loadAll()

const orchestrator = new EvolutionOrchestrator({
  mode: 'rule',
  learningRate: 0.3,
})

// 收集反馈
const collector = new FeedbackCollector()
collector.addExplicit({
  type: 'excessive-retries',
  source: 'explicit',
  signal: 'excessive-retries',
  confidence: 0.8,
  relatedSkillIds: ['error-recovery'],
  context: {
    sessionId: 'session-1',
    turnIndex: 3,
    evidence: '连续重试超过阈值',
  },
})

// 运行进化
const result = await orchestrator.evolve(
  'error-recovery',
  collector.getAll(),
  [],  // 执行日志
  skillLoader,
)

console.log(`进化: ${result.evolved}, Patch: ${result.patches.length}`)
```

### ABTestRunner

```typescript
import { ABTestRunner, DefaultSkillExecutor } from 'skill-canvas'
import type { ABTestConfig, ABTestResult, SkillExecutor } from 'skill-canvas'
```

#### 构造函数

```typescript
new ABTestRunner(executor: SkillExecutor)
```

#### runTest()

```typescript
async runTest(config: ABTestConfig): Promise<ABTestResult>
```

运行 A/B 测试。

**ABTestConfig**：

| 字段 | 类型 | 说明 |
|------|------|------|
| `testId` | `string` | 测试唯一标识 |
| `skillId` | `SkillId` | 被测试的 Skill ID |
| `variantA` | `SkillVersion` | 对照组（当前版本） |
| `variantB` | `SkillVersion` | 实验组（进化后版本） |
| `taskSet` | `TestTask[]` | 测试任务集 |
| `sampleSize` | `number` | 每组样本数 |
| `metrics` | `MetricType[]` | 评估指标列表 |
| `significanceLevel` | `number` | 显著性水平 |
| `runMode` | `'parallel' \| 'sequential'` | 运行模式 |

**使用示例**：

```typescript
import { ABTestRunner, DefaultSkillExecutor } from 'skill-canvas'

const executor = new DefaultSkillExecutor(allSkills)
const runner = new ABTestRunner(executor)

const result = await runner.runTest({
  testId: 'test-compression-v1-v2',
  skillId: 'compression',
  variantA: { skillId: 'compression', version: 1, /* ... */ },
  variantB: { skillId: 'compression', version: 2, /* ... */ },
  taskSet: [
    {
      taskId: 'task-1',
      description: '压缩短对话',
      input: [{ role: 'user', content: [{ type: 'text', text: 'Hello' }], timestamp: Date.now() }],
      timeout: 30000,
    },
  ],
  sampleSize: 3,
  metrics: ['success_rate', 'execution_time'],
  significanceLevel: 0.05,
  runMode: 'sequential',
})

console.log(`建议: ${result.recommendation}, 置信度: ${result.confidence}`)
```

### EvolutionValidator

```typescript
import { EvolutionValidator, InMemoryHistoryProvider } from 'skill-canvas'
```

#### 构造函数

```typescript
new EvolutionValidator(
  executor: SkillExecutor,
  historyProvider: HistoryProvider,
  config?: Partial<EvolutionValidatorConfig>,
)
```

**EvolutionValidatorConfig**：

| 字段 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `sampleSize` | `number` | `3` | 每组样本数 |
| `significanceLevel` | `number` | `0.05` | 显著性水平 |
| `metrics` | `MetricType[]` | `['success_rate', 'token_efficiency', 'error_rate', 'execution_time']` | 评估指标 |
| `maxHistoryEntries` | `number` | `20` | 最大历史记录条数 |
| `taskTimeout` | `number` | `30000` | 任务超时（毫秒） |
| `runMode` | `'parallel' \| 'sequential'` | `'sequential'` | 运行模式 |
| `minTaskCount` | `number` | `3` | 最少测试任务数 |

#### validateEvolution()

```typescript
async validateEvolution(
  skillId: SkillId,
  oldVersion: SkillVersion,
  newVersion: SkillVersion,
): Promise<ValidationResult>
```

**使用示例**：

```typescript
import { EvolutionValidator, InMemoryHistoryProvider, DefaultSkillExecutor } from 'skill-canvas'

const executor = new DefaultSkillExecutor(allSkills)
const historyProvider = new InMemoryHistoryProvider()

// 添加历史记录
historyProvider.add({
  sessionId: 'session-1',
  skillId: 'compression',
  inputMessages: [{ role: 'user', content: [{ type: 'text', text: 'Hello' }], timestamp: Date.now() }],
  success: true,
  events: [],
  timestamp: Date.now(),
})

const validator = new EvolutionValidator(executor, historyProvider, {
  sampleSize: 3,
  significanceLevel: 0.05,
})

const result = await validator.validateEvolution('compression', oldVersion, newVersion)
console.log(`采纳新版本: ${result.shouldAdopt}`)
```

### ABTestReporter

```typescript
import { ABTestReporter } from 'skill-canvas'
```

#### generateReport()

```typescript
generateReport(result: ABTestResult, format?: 'markdown' | 'json'): string
```

生成 A/B 测试报告。

**使用示例**：

```typescript
import { ABTestReporter } from 'skill-canvas'

const reporter = new ABTestReporter()
const markdown = reporter.generateReport(testResult, 'markdown')
const json = reporter.generateReport(testResult, 'json')
```

### SkillLoader

```typescript
import { SkillLoader } from 'skill-canvas'
```

#### 构造函数

```typescript
new SkillLoader(skillsDir?: string)
```

| 参数 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `skillsDir` | `string` | `./skills` | skills/ 目录路径 |

#### 方法

| 方法 | 签名 | 说明 |
|------|------|------|
| `get` | `get(id: SkillId): StrategySkill` | 获取指定 Skill 的当前版本 |
| `load` | `async load(id: SkillId): Promise<StrategySkill>` | 加载指定 Skill |
| `replace` | `replace(id: SkillId, skill: StrategySkill): void` | 替换 Skill（任务前/后） |
| `list` | `list(): Map<SkillId, StrategySkill>` | 获取所有 Skill 的当前状态 |
| `loadAll` | `async loadAll(): Promise<number>` | 加载所有 Skill |
| `reloadAll` | `async reloadAll(): Promise<void>` | 重新加载所有 Skill |

### ExecutionLogger

```typescript
import { ExecutionLogger } from 'skill-canvas'
```

#### 方法

| 方法 | 签名 | 说明 |
|------|------|------|
| `log` | `log(event: ExecutionEvent): void` | 记录一个执行事件 |
| `getEvents` | `getEvents(): ExecutionEvent[]` | 获取所有已记录的事件 |
| `filterBySkill` | `filterBySkill(skillId: SkillId): ExecutionEvent[]` | 按 Skill ID 过滤 |
| `filterByType` | `filterByType(eventType: string): ExecutionEvent[]` | 按事件类型过滤 |
| `filterByTimeRange` | `filterByTimeRange(start: number, end: number): ExecutionEvent[]` | 按时间范围过滤 |
| `toJSON` | `toJSON(): string` | 导出为 JSON 格式 |
| `clear` | `clear(): void` | 清除所有事件 |

---

## Skill 开发 API

### StrategySkill 接口

所有 Skill 必须实现 `StrategySkill` 接口：

```typescript
interface StrategySkill {
  /** Skill 唯一标识 */
  id: SkillId

  /** 当前版本号 */
  version: number

  /** 人类可读的描述（也供 LLM 理解 Skill 功能） */
  description: string

  /** 子资源路径（Progressive Disclosure：根文件精简，子资源按需加载） */
  subResources: string[]

  /** 核心执行接口 */
  execute(context: SkillContext): SkillResult | Promise<SkillResult>

  /** 进化接口：诊断失败（可选） */
  diagnose?(failure: FailureLog): Diagnosis | null

  /** 进化接口：生成修复 patch（可选） */
  patch?(diagnosis: Diagnosis): SkillPatch

  /** 进化接口：验证 patch（可选） */
  validate?(patch: SkillPatch, heldOutLogs: FailureLog[]): PatchValidation
}
```

### SkillContext

Skill 执行时的上下文，包含 Skill 做决策所需的所有信息：

```typescript
interface SkillContext {
  /** 当前对话的消息历史 */
  messages: Message[]

  /** 当前 token 使用情况 */
  tokenUsage: TokenUsage

  /** 模型配置 */
  modelConfig: ModelConfig

  /** 可用工具列表 */
  tools: ToolDefinition[]

  /** 工作目录 */
  workingDirectory: string

  /** 当前会话 ID */
  sessionId: string

  /** 当前迭代轮次 */
  turnIndex: number

  /** 执行日志收集器 */
  logger: ExecutionLogger

  /** 额外参数（不同 Skill 可能需要不同参数） */
  params: Record<string, unknown>
}
```

### SkillResult

Skill 执行后的输出：

```typescript
interface SkillResult {
  /** Skill ID */
  skillId: SkillId

  /** 执行是否成功 */
  success: boolean

  /** 输出数据（具体内容取决于 Skill 类型） */
  output: unknown

  /** 执行耗时（毫秒） */
  duration: number

  /** token 消耗（如果有 LLM 调用） */
  tokenCost?: TokenUsage

  /** 执行过程中的错误（如果有） */
  error?: SkillError
}
```

### SkillError

```typescript
interface SkillError {
  /** 错误码 */
  code: string
  /** 错误消息 */
  message: string
  /** 是否可恢复（决定是否进入错误恢复流程） */
  recoverable: boolean
  /** 额外详情 */
  details?: unknown
}
```

### 开发自定义 Skill 的完整示例

```typescript
import type { StrategySkill, SkillId } from 'skill-canvas'
import type { SkillContext, SkillResult } from 'skill-canvas'

export class CustomCompressionSkill implements StrategySkill {
  id: SkillId = 'compression'
  version = 2
  description = '自定义压缩策略：基于语义重要性评分选择性保留消息'
  subResources = ['strategies/semantic-scoring.md']

  // 可配置参数
  private importanceThreshold = 0.6
  private maxMessages = 50

  execute(context: SkillContext): SkillResult {
    const startTime = Date.now()

    // 从上下文参数中读取可覆盖的配置
    if (typeof context.params.importanceThreshold === 'number') {
      this.importanceThreshold = context.params.importanceThreshold
    }
    if (typeof context.params.maxMessages === 'number') {
      this.maxMessages = context.params.maxMessages
    }

    const { messages, tokenUsage, modelConfig } = context
    const ratio = tokenUsage.totalTokens / modelConfig.maxTokens

    // 如果 token 使用率低于 50%，不需要压缩
    if (ratio < 0.5) {
      return {
        skillId: this.id,
        success: true,
        output: { messages, stats: { strategy: 'none', ratio } },
        duration: Date.now() - startTime,
      }
    }

    // 执行压缩逻辑
    const compressed = this.compressMessages(messages)

    // 记录执行日志
    context.logger.log({
      timestamp: Date.now(),
      skillId: this.id,
      eventType: 'compression-complete',
      output: { strategy: 'semantic-scoring', removed: messages.length - compressed.length },
    })

    return {
      skillId: this.id,
      success: true,
      output: { messages: compressed, stats: { strategy: 'semantic-scoring', ratio } },
      duration: Date.now() - startTime,
    }
  }

  private compressMessages(messages: unknown[]): unknown[] {
    // 实现自定义压缩逻辑...
    return messages.slice(-this.maxMessages)
  }
}
```

---

## 工具开发 API

### ToolExecutor 接口

所有工具必须实现 `ToolExecutor` 接口：

```typescript
interface ToolExecutor {
  /** 工具名称 */
  name: string

  /** 工具描述 */
  description: string

  /** 输入 Schema */
  inputSchema: Record<string, unknown>

  /** 是否为并发安全工具（只读） */
  concurrentSafe: boolean

  /** 执行工具 */
  execute(input: Record<string, unknown>, context: ToolExecutionContext): Promise<ToolExecutionResult>
}
```

### ToolExecutionResult

```typescript
interface ToolExecutionResult {
  /** 是否成功 */
  success: boolean
  /** 输出内容 */
  output: string
  /** 是否为错误 */
  isError: boolean
  /** 执行耗时（毫秒） */
  duration: number
}
```

### ToolExecutionContext

```typescript
interface ToolExecutionContext {
  /** 工作目录 */
  workingDirectory: string
  /** 会话 ID */
  sessionId: string
  /** 最大输出长度（字符） */
  maxOutputLength: number
}
```

### ToolRegistry

```typescript
import { ToolRegistry } from 'skill-canvas'
```

#### 方法

| 方法 | 签名 | 说明 |
|------|------|------|
| `register` | `register(executor: ToolExecutor): void` | 注册工具 |
| `get` | `get(name: string): ToolExecutor \| undefined` | 获取工具 |
| `getAll` | `getAll(): ToolExecutor[]` | 获取所有已注册的工具 |
| `getToolDefinitions` | `getToolDefinitions(): ToolDefinition[]` | 获取工具定义列表（供 LLM 使用） |
| `execute` | `async execute(name: string, input: Record<string, unknown>, context: ToolExecutionContext): Promise<ToolExecutionResult>` | 执行工具 |
| `isConcurrentSafe` | `isConcurrentSafe(name: string): boolean` | 检查工具是否并发安全 |
| `registerDefaults` | `registerDefaults(): void` | 注册默认工具集 |

### 开发自定义工具的完整示例

```typescript
import type { ToolExecutor, ToolExecutionResult, ToolExecutionContext } from 'skill-canvas'

export class HttpGetTool implements ToolExecutor {
  name = 'http_get'
  description = '发送 HTTP GET 请求并返回响应内容'
  concurrentSafe = true  // 只读操作，并发安全

  inputSchema = {
    type: 'object',
    properties: {
      url: {
        type: 'string',
        description: '请求的 URL',
      },
      headers: {
        type: 'object',
        description: '请求头（可选）',
      },
    },
    required: ['url'],
  }

  async execute(
    input: Record<string, unknown>,
    context: ToolExecutionContext,
  ): Promise<ToolExecutionResult> {
    const startTime = Date.now()
    const url = input.url as string

    try {
      const response = await fetch(url)
      const text = await response.text()

      // 截断过长输出
      const output = text.length > context.maxOutputLength
        ? text.slice(0, context.maxOutputLength) + '\n...[truncated]'
        : text

      return {
        success: response.ok,
        output,
        isError: !response.ok,
        duration: Date.now() - startTime,
      }
    } catch (error) {
      return {
        success: false,
        output: `HTTP 请求失败: ${error instanceof Error ? error.message : String(error)}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }
  }
}
```

**注册自定义工具**：

```typescript
import { ToolRegistry } from 'skill-canvas'
import { HttpGetTool } from './http-get-tool'

const registry = new ToolRegistry()
registry.registerDefaults()  // 注册默认工具（bash, read, write, edit, glob, grep）
registry.register(new HttpGetTool())  // 注册自定义工具
```

---

## 存储层 API

### SkillReader

```typescript
import { SkillReader } from 'skill-canvas'
import type { ParsedSkill, ParsedSubResource } from 'skill-canvas'
```

#### 方法

| 方法 | 签名 | 说明 |
|------|------|------|
| `read` | `async read(skillDir: string): Promise<ParsedSkill>` | 读取并解析 SKILL.md |
| `readSync` | `readSync(skillDir: string): ParsedSkill` | 同步读取 |
| `readSubResource` | `async readSubResource(skillDir: string, resourcePath: string): Promise<ParsedSubResource>` | 读取子资源 |
| `readSubResourceSync` | `readSubResourceSync(skillDir: string, resourcePath: string): ParsedSubResource` | 同步读取子资源 |
| `exists` | `async exists(skillDir: string): Promise<boolean>` | 检查 Skill 目录是否存在 |
| `listSkills` | `async listSkills(): Promise<string[]>` | 列出所有 Skill 目录 |

### SkillWriter

```typescript
import { SkillWriter } from 'skill-canvas'
```

#### 方法

| 方法 | 签名 | 说明 |
|------|------|------|
| `write` | `async write(skillDir: string, skill: ParsedSkill): Promise<void>` | 写入 SKILL.md |
| `writeSync` | `writeSync(skillDir: string, skill: ParsedSkill): void` | 同步写入 |
| `writeSubResource` | `async writeSubResource(skillDir: string, resourcePath: string, content: string): Promise<void>` | 写入子资源 |
| `applyPatch` | `async applyPatch(skillDir: string, patch: SkillPatch): Promise<ParsedSkill>` | 应用 Patch 到 SKILL.md |

### VersionStore

```typescript
import { VersionStore } from 'skill-canvas'
```

#### 构造函数

```typescript
new VersionStore(baseDir: string)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `baseDir` | `string` | 基础目录（通常为项目根目录） |

#### 方法

| 方法 | 签名 | 说明 |
|------|------|------|
| `saveVersion` | `async saveVersion(skillId: SkillId, version: SkillVersion): Promise<void>` | 保存版本信息 |
| `getActiveVersion` | `async getActiveVersion(skillId: SkillId): Promise<number \| undefined>` | 获取当前活跃版本号 |
| `setActiveVersion` | `async setActiveVersion(skillId: SkillId, version: number): Promise<void>` | 设置当前活跃版本号 |
| `getVersions` | `async getVersions(skillId: SkillId): Promise<SkillVersion[]>` | 获取所有版本 |
| `rollback` | `async rollback(skillId: SkillId, version: number): Promise<void>` | 回滚到指定版本 |
| `saveDecisionHistory` | `async saveDecisionHistory(skillId: SkillId, history: DecisionHistory): Promise<void>` | 保存决策历史 |
| `getDecisionHistory` | `async getDecisionHistory(skillId: SkillId): Promise<DecisionHistory>` | 获取决策历史 |

---

## 统计分析 API

### 基础统计函数

```typescript
import { mean, variance, standardDeviation, standardError } from 'skill-canvas'
```

| 函数 | 签名 | 说明 |
|------|------|------|
| `mean` | `mean(values: number[]): number` | 计算样本均值 |
| `variance` | `variance(values: number[]): number` | 计算样本方差（无偏估计） |
| `standardDeviation` | `standardDeviation(values: number[]): number` | 计算样本标准差 |
| `standardError` | `standardError(values: number[]): number` | 计算标准误差 |

### 统计检验

```typescript
import {
  welchTTest,
  cohensD,
  confidenceInterval,
  bonferroniCorrection,
  multiMetricTest,
  makeRecommendation,
  computeConfidence,
} from 'skill-canvas'
```

| 函数 | 签名 | 说明 |
|------|------|------|
| `welchTTest` | `welchTTest(sampleA, sampleB, alpha?): StatisticalResult` | Welch's t-test |
| `cohensD` | `cohensD(sampleA, sampleB): number` | Cohen's d 效应量 |
| `confidenceInterval` | `confidenceInterval(diff, varianceOfDiff, df, alpha?): [number, number]` | 置信区间 |
| `bonferroniCorrection` | `bonferroniCorrection(alpha, numTests): number` | Bonferroni 校正 |
| `multiMetricTest` | `multiMetricTest(resultsA, resultsB, metrics, alpha?): Map<MetricType, StatisticalResult>` | 多指标综合检验 |
| `makeRecommendation` | `makeRecommendation(metricResults, metrics): TestRecommendation` | 综合评估建议 |
| `computeConfidence` | `computeConfidence(metricResults): number` | 计算综合置信度 |

### 隐式反馈检测

```typescript
import {
  detectRepeatQuestion,
  detectRepeatedEdit,
  detectToolRejected,
  detectExcessiveRetries,
  detectContextLost,
  detectUserInterrupted,
  detectDoomLoop,
  detectPositiveSignals,
} from 'skill-canvas'
```

| 函数 | 说明 |
|------|------|
| `detectRepeatQuestion` | 检测用户二次提出同样问题 |
| `detectRepeatedEdit` | 检测用户反复编辑同一文件 |
| `detectToolRejected` | 检测工具调用被权限拒绝 |
| `detectExcessiveRetries` | 检测连续重试超过阈值 |
| `detectContextLost` | 检测压缩后丢失关键信息 |
| `detectUserInterrupted` | 检测用户中断执行 |
| `detectDoomLoop` | 检测连续相同工具调用 |
| `detectPositiveSignals` | 检测正向反馈信号 |