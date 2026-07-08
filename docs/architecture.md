# 架构文档

> skill-canvas — 画布工作流 + Skill 离线进化系统

## 系统总览

skill-canvas 采用**三层架构**设计，将执行、进化和存储解耦：

```mermaid
graph TB
    subgraph 执行层
        AL[Agent Loop] --> SL[Skill Loader]
        AL --> C[Compression Skill]
        AL --> ER[Error Recovery Skill]
        AL --> TE[Tool Execution Skill]
        AL --> SP[System Prompt Skill]
        AL --> PM[Permission Skill]
        AL --> MP[Message Postprocess Skill]
        AL --> LLM[LLM Client]
        TE --> TR[Tool Registry]
    end

    subgraph 进化层
        FC[Feedback Collector] --> AC[Attribution Classifier]
        AC --> FD[Failure Diagnostician]
        FD --> PG[Patch Generator]
        PG --> PV[Patch Validator]
        PV --> VM[Version Manager]
        REB[Rejected Edit Buffer] --> PG
        AB[AB Test Runner] --> EV[Evolution Validator]
    end

    subgraph 存储层
        SR[SkillReader] --> MD[SKILL.md 文件]
        SW[SkillWriter] --> MD
        VS[VersionStore] --> JSON[JSON 版本文件]
    end

    AL -->|执行日志| FC
    FC -->|反馈信号| AC
    PV -->|验证通过| VM
    VM -->|版本持久化| VS
    SL -->|加载 Skill| SR
    PG -->|写入 Patch| SW
```

| 层次 | 职责 | 关键约束 |
|------|------|----------|
| **执行层** | 运行 Agent Loop，协调 6 个策略 Skill 完成 LLM 调用和工具执行 | Skill 只在迭代顶部加载，不在流式中途替换 |
| **进化层** | 收集反馈→归因分类→失败诊断→Patch 生成→验证→版本管理 | 进化是离线的（任务后），不是在线的（运行时） |
| **存储层** | SKILL.md 结构化存储、Progressive Disclosure、版本持久化 | 根文件精简，子资源按需加载 |

---

## 执行层

### Agent Loop 核心循环

Agent Loop 是系统的核心执行引擎，实现经典的 `while(true)` 循环模式：

```mermaid
flowchart TD
    START[开始] --> LOAD[步骤1: 加载最新 Skill 配置]
    LOAD --> COMPRESS[步骤2: 上下文压缩<br/>Compression Skill]
    COMPRESS --> PROMPT[步骤3: System Prompt 组装<br/>System Prompt Skill]
    PROMPT --> LLM[步骤4: LLM 调用<br/>MockLLM / 真实 LLM]
    LLM --> CHECK{步骤5: 有工具调用?}
    CHECK -->|否| POST[步骤6: 消息后处理]
    CHECK -->|是| PERM[5a: 权限检查<br/>Permission Skill]
    PERM --> TOOL[5b: 工具执行<br/>Tool Execution Skill]
    TOOL --> ERR{5c: 有错误?}
    ERR -->|是| RECOVER[错误恢复<br/>Error Recovery Skill]
    ERR -->|否| POST
    RECOVER --> POST
    POST --> STOP{步骤7: 停止条件?}
    STOP -->|end_turn / 无工具调用| DONE[结束]
    STOP -->|继续| LOAD
```

**核心代码路径**：`src/engine/agent-loop.ts`

```typescript
// Agent Loop 的核心循环（简化）
while (this.running && iterations < this.config.maxIterations) {
  iterations++

  // 步骤 1: 获取最新 Skill 配置
  const skills = this.loadCurrentSkills()

  // 步骤 2: 上下文压缩
  const compressionResult = await this.executeSkill(skills.compression, { params: {} })

  // 步骤 3: System Prompt 组装
  const promptResult = await this.executeSkill(skills['system-prompt'], { params: {} })

  // 步骤 4: LLM 调用
  const llmResult = this.llmClient
    ? await this.callRealLLM(systemPrompt)
    : await this.callMockLLM(systemPrompt)

  // 步骤 5: 权限检查 + 工具执行 + 错误恢复
  // ... (详见上方流程图)

  // 步骤 6: 消息后处理
  const postprocessResult = await this.executeSkill(skills['message-postprocess'], { params: {} })

  // 步骤 7: 检查停止条件
  if (stopReason === 'end_turn' || toolCalls.length === 0) break
}
```

### 6 个策略 Skill

每个策略节点对应一个 Skill，可在任务间离线进化：

| Skill ID | 职责 | 子资源 | 可进化参数 |
|----------|------|--------|-----------|
| `compression` | 管理上下文窗口，防止超出 token 限制 | budget.md, snip.md, micro-compact.md, auto-compact.md, reactive-compact.md | budgetThreshold, snipKeepHead, autoCompactThreshold 等 |
| `error-recovery` | 处理执行错误，决定重试/回退/上报 | retry.md, fallback.md, escalation.md | maxRetries, retryDelay, backoffMultiplier |
| `tool-execution` | 管理工具调用执行流程 | validation.md, timeout.md, truncation.md, concurrency.md | 超时阈值、并发策略 |
| `system-prompt` | 构建和注入系统提示词 | base-prompt.md, context-injection.md, dynamic-adjustment.md | 提示词模板、注入策略 |
| `permission` | 管理工具调用的权限控制 | allow-rules.md, confirm-rules.md, deny-rules.md, memory.md | 权限规则、确认策略 |
| `message-postprocess` | 管理消息后处理流程 | formatting.md, filtering.md, streaming.md, rendering.md | 格式化规则、过滤策略 |

**关键设计**：Skill 在每轮 Agent Loop 迭代**顶部加载**，不在流式中途替换。这确保了：

1. 执行一致性：同一轮迭代内，Skill 配置不变
2. 流式管道直连：流式输出不经过 Skill 处理
3. 离线进化安全：进化在任务边界执行，不影响正在运行的任务

### 流式管道直连

```mermaid
flowchart LR
    LLM[LLM API] -->|SSE 事件流| PARSE[SSE 解析]
    PARSE -->|text-delta| ACCUM[内容块累积]
    PARSE -->|tool-use-delta| ACCUM
    PARSE -->|thinking-delta| ACCUM
    ACCUM -->|yield| RENDER[渲染]
    RENDER -->|实时显示| UI[Web UI]
```

**为什么不经过工作流？**

流式管道（SSE 解析→内容块累积→yield→渲染）保持直连，不经过工作流节点。原因：

1. **延迟敏感**：流式输出的核心价值是低延迟，每经过一个节点增加延迟
2. **不可中断**：流式传输一旦开始，用户期望实时看到输出，不能被 Skill 拦截
3. **Skill 只影响结果**：Skill 决定"做什么"（策略），不决定"怎么显示"（渲染）

```typescript
// 流式调用核心逻辑（src/engine/agent-loop.ts callRealLLMStream）
const stream = this.llmClient.stream(callConfig)

for await (const event of stream) {
  switch (event.type) {
    case 'text-delta':     textParts.push(event.text); break
    case 'tool-use-start': /* 开始收集工具调用 */ break
    case 'tool-use-delta': currentToolInputDelta += event.toolUse.inputDelta; break
    case 'tool-use-end':   toolCalls.push(/* 完整的工具调用 */); break
    case 'thinking-delta': thinkingParts.push(event.thinking); break
    case 'usage':          finalUsage = /* 累计 token */; break
  }
}
```

### LLM 客户端

支持两种 LLM Provider，通过统一接口 `LLMClient` 接入：

```typescript
interface LLMClient {
  /** 非流式调用 */
  call(config: LLMCallConfig): Promise<LLMCallResult>
  /** 流式调用 */
  stream(config: LLMCallConfig): AsyncGenerator<LLMStreamEvent, void, undefined>
}
```

| Provider | 实现类 | 支持特性 |
|----------|--------|---------|
| Anthropic | `AnthropicClient` | 流式、工具调用、Extended Thinking |
| OpenAI | `OpenAIClient` | 流式、工具调用 |

通过 `createLLMClient` 工厂函数创建：

```typescript
import { createLLMClient } from 'skill-canvas'

const client = createLLMClient({
  provider: 'anthropic',
  model: 'claude-sonnet-4-20250514',
  apiKey: process.env.ANTHROPIC_API_KEY,
})
```

---

## 进化层

### 进化管线总览

进化管线是 skill-canvas 的核心创新，实现了 Skill 的自动改进：

```mermaid
flowchart TD
    LOGS[执行日志] --> FC[反馈收集<br/>FeedbackCollector]
    FC -->|FeedbackSignal[]| AC[归因分类<br/>AttributionClassifier]
    AC -->|skill-changing| FD[失败诊断<br/>FailureDiagnostician]
    AC -->|execution-lapse| SKIP[跳过进化]
    FD -->|Diagnosis| PG[Patch 生成<br/>PatchGenerator]
    REB[拒绝编辑缓冲区<br/>RejectedEditBuffer] -->|避免重复| PG
    PG -->|SkillPatch| PV[Patch 验证<br/>回放 held-out 日志]
    PV -->|通过| VM[版本管理<br/>VersionManager]
    PV -->|未通过| REB2[记录到拒绝缓冲区]
    VM -->|Pareto 剪枝| ACTIVE[新活跃版本]
```

### 反馈收集

从执行日志中提取隐式反馈信号，也接受显式反馈：

| 反馈类型 | 信号 | 含义 |
|----------|------|------|
| `repeat-question` | 隐式 | 用户二次提出同样问题 → 可能是理解错误 |
| `repeated-edit` | 隐式 | 用户反复编辑同一文件 → 可能是输出质量差 |
| `tool-rejected` | 隐式 | 工具调用被权限拒绝 → 可能是权限策略过严 |
| `excessive-retries` | 隐式 | 连续重试超过阈值 → 可能是错误恢复策略不当 |
| `context-lost` | 隐式 | 压缩后丢失关键信息 → 可能是压缩策略不当 |
| `doom-loop` | 隐式 | 连续相同工具调用 → 可能是工具执行策略死循环 |
| `task-completed` | 隐式 | 一次交互完成任务 → 正向反馈 |
| `user-positive` | 显式 | 用户正反馈 → 强化当前 Skill |
| `user-negative` | 显式 | 用户负反馈 → 触发进化 |

```typescript
// 反馈收集器使用
const collector = new FeedbackCollector()

// 从执行日志中提取隐式反馈
const signals = collector.collectFromLogs(logger.getEvents())

// 添加显式反馈
collector.addExplicit({
  type: 'user-negative',
  source: 'explicit',
  signal: 'user-negative',
  confidence: 0.9,
  relatedSkillIds: ['compression'],
  context: { sessionId: 'xxx', turnIndex: 5, evidence: '压缩后丢失关键信息' },
})
```

### 归因分类（最关键步骤）

归因分类是进化管线中**最关键的步骤**。来自 EmbodiSkill 论文的核心洞察：

> 执行失败时，必须区分两种情况：
> - **skill-changing**：Skill 本身有问题，需要进化
> - **execution-lapse**：执行环境/参数有问题，Skill 不需要进化

**为什么归因分类最关键？**

不做这个区分，就会把执行问题误归因为 Skill 问题，导致错误进化。例如：

| 场景 | 错误归因 | 正确归因 |
|------|---------|---------|
| 网络超时导致 LLM 调用失败 | skill-changing → 进化 error-recovery | execution-lapse → 不进化 |
| 压缩策略参数不当导致信息丢失 | execution-lapse → 不进化 | skill-changing → 进化 compression |
| 用户权限拒绝工具调用 | skill-changing → 进化 permission | 需要具体分析 |

```typescript
// 归因分类器使用
const classifier = new AttributionClassifier()
const result = classifier.classify(signal, logs)

if (result.type === 'skill-changing') {
  // 触发进化流程
} else {
  // execution-lapse，不需要进化
}
```

### 失败诊断

对 skill-changing 的归因进行诊断，识别问题类别：

| 诊断分类 | 含义 | 修复策略 |
|----------|------|---------|
| `threshold-misconfigured` | 阈值参数配置不当 | parameter-update |
| `strategy-inappropriate` | 策略选择不合适 | strategy-update |
| `missing-coverage` | 缺少对某种情况的处理 | resource-add |
| `incorrect-logic` | 逻辑错误 | code-update |
| `performance-degradation` | 性能退化 | parameter-update / strategy-update |

### Patch 生成与验证

Patch 生成遵循 SkillOpt 的三个核心机制：

1. **文本学习率**：每次修改幅度有限（默认 0.3），防止过度修改
2. **验证集接受**：只有通过 held-out 日志回放验证才合并
3. **拒绝编辑缓冲区**：记录被拒绝的 Patch，避免重复生成类似修改

```typescript
// Patch 类型（从安全到风险排序）
type PatchType =
  | 'parameter-update'    // 参数更新（最安全）
  | 'strategy-update'     // 策略描述更新
  | 'code-update'         // 代码实现更新（风险最高）
  | 'resource-add'        // 添加子资源
  | 'resource-remove'     // 移除子资源
```

### 版本管理

版本管理器维护 Skill 的版本生命周期：

- **创建版本**：Patch 验证通过后创建新版本
- **Pareto 剪枝**：淘汰被支配的版本（成功率更低且耗时更长）
- **回滚**：支持回滚到任意历史版本
- **决策历史**：记录完整的进化决策链

---

## 存储层

### SKILL.md 结构化存储

Skill 存储为结构化 markdown 文件，采用 Progressive Disclosure 组织：

```
skills/
├── compression/
│   ├── SKILL.md                    # 根文件（精简，只含 ID/版本/描述/参数）
│   └── strategies/                 # 子资源（按需加载）
│       ├── budget.md
│       ├── snip.md
│       ├── micro-compact.md
│       ├── auto-compact.md
│       └── reactive-compact.md
├── error-recovery/
│   ├── SKILL.md
│   └── strategies/
│       ├── retry.md
│       ├── fallback.md
│       └── escalation.md
└── ...
```

**SKILL.md 文件格式**：

```markdown
# Compression Skill

## ID
compression

## Version
1

## Description
管理对话上下文窗口，防止超出 token 限制。执行顺序：便宜先跑，昂贵后跑。

## Strategy

### 决策逻辑
1. token < 50% 限制 → 不压缩
2. token 50-80% 限制 → budget + snip（零 API 调用）
3. token > 80% 限制 → + micro compact（零 API 调用）

### 参数
- budgetThreshold: 30000  # 工具结果持久化阈值
- snipKeepHead: 3          # 裁剪时保留头部消息数
- autoCompactThreshold: 0.8  # 自动压缩触发比例

## Sub-Resources
- strategies/budget.md
- strategies/snip.md
```

### Progressive Disclosure

Progressive Disclosure（渐进式披露）来自 SkillJuror 论文：

- **根文件精简**：只包含 ID、版本、描述和参数，快速加载
- **子资源按需加载**：策略详情、代码实现等在需要时才读取
- **LLM 友好**：根文件内容可以直接注入到 LLM 上下文中

### 版本持久化

版本信息持久化到 `.versions/` 目录：

```
.versions/
├── compression/
│   ├── versions.json      # 版本列表
│   ├── decisions.json     # 决策历史
│   └── active.json        # 当前活跃版本号
├── error-recovery/
│   └── ...
└── ...
```

---

## Web UI

### 三栏布局

```mermaid
graph LR
    subgraph 左侧
        NP[NodePanel<br/>节点工具栏<br/>6 个 Skill 节点]
    end
    subgraph 中间
        FC[FlowCanvas<br/>ReactFlow 画布<br/>消息流动可视化]
    end
    subgraph 右侧
        TAB[标签页切换<br/>对话 | 进化 | A/B]
        CP[ChatPanel<br/>Agent Loop 交互]
        EP[EvolutionPanel<br/>进化可视化]
        AP[ABTestPanel<br/>A/B 测试结果]
    end
```

| 区域 | 组件 | 功能 |
|------|------|------|
| 左侧 | `NodePanel` | 6 个 Skill 节点，可拖拽到画布 |
| 中间 | `FlowCanvas` | ReactFlow 画布，展示消息流动 |
| 右侧 | `ChatPanel` | 对话框，发送消息、查看流式响应 |
| 右侧 | `EvolutionPanel` | 进化可视化，查看归因→诊断→Patch 流程 |
| 右侧 | `ABTestPanel` | A/B 测试结果，查看统计分析和建议 |

### 画布-对话框联动

画布上的节点与对话框中的消息流联动：

1. 用户在对话框中发送消息
2. Agent Loop 执行，6 个 Skill 依次执行
3. 每个 Skill 的执行状态实时反映在画布节点上
4. 消息流动路径在画布上可视化

### 技术栈

| 技术 | 用途 |
|------|------|
| React + TypeScript | 前端框架 |
| @xyflow/react | 画布可视化 |
| Zustand | 状态管理 |
| Tailwind CSS | 样式 |
| WebSocket | 实时通信 |

---

## 后端 API

### Express + WebSocket

后端采用 Express + WebSocket 双协议架构：

```mermaid
graph TB
    subgraph 客户端
        WEB[Web UI]
    end
    subgraph 服务端
        EXPRESS[Express REST API]
        WS[WebSocket Server]
        ALS[AgentLoopService]
        ES[EvolutionService]
        ABS[ABTestService]
    end
    WEB -->|REST| EXPRESS
    WEB -->|WebSocket| WS
    EXPRESS --> ALS
    EXPRESS --> ES
    EXPRESS --> ABS
    WS --> ALS
    WS --> ES
    WS --> ABS
```

### REST 端点

| 方法 | 路径 | 功能 |
|------|------|------|
| GET | `/api/health` | 健康检查 |
| GET | `/api/skills` | 列出所有 Skill |
| GET | `/api/skills/:id` | 获取 Skill 详情 |
| GET | `/api/skills/:id/versions` | 获取版本历史 |
| POST | `/api/chat` | 发送消息（同步模式） |
| POST | `/api/evolve/:skillId` | 触发 Skill 进化 |
| GET | `/api/evolve/:skillId/status` | 获取进化状态 |
| GET | `/api/ab-test/:skillId` | 获取 A/B 测试结果 |
| POST | `/api/ab-test/:skillId/run` | 运行 A/B 测试 |

### WebSocket 事件

| 事件类型 | 方向 | 数据格式 |
|----------|------|---------|
| `chat:message` | 客户端→服务端 | `{ content, sessionId }` |
| `chat:stream` | 服务端→客户端 | `{ token, sessionId }` |
| `chat:tool_call` | 服务端→客户端 | `{ id, name, arguments, result }` |
| `chat:skill_status` | 服务端→客户端 | `{ skillId, status, description }` |
| `chat:done` | 服务端→客户端 | `{ sessionId, fullContent, iterations, completed }` |
| `evolve:start` | 客户端→服务端 | `{ skillId }` |
| `evolve:attribution` | 服务端→客户端 | `{ type, confidence, reasoning }` |
| `evolve:diagnosis` | 服务端→客户端 | `{ id, skillId, problem, category, severity }` |
| `evolve:patch` | 服务端→客户端 | `{ id, skillId, type, changes, editMagnitude }` |
| `evolve:validation` | 服务端→客户端 | `{ passed, score, hasRegression }` |
| `evolve:done` | 服务端→客户端 | `{ skillId, evolved, newVersion }` |
| `abtest:run` | 客户端→服务端 | `{ skillId, metrics }` |
| `abtest:result` | 服务端→客户端 | A/B 测试结果 |

---

## 数据流图

### 消息从用户输入到最终输出的完整路径

```mermaid
sequenceDiagram
    participant User as 用户
    participant UI as Web UI
    participant WS as WebSocket
    participant AL as Agent Loop
    participant SK as 6 个 Skill
    participant LLM as LLM API
    participant Tool as Tool Registry

    User->>UI: 输入消息
    UI->>WS: chat:message
    WS->>AL: 启动 Agent Loop

    loop 每轮迭代
        AL->>SK: 加载最新 Skill 配置
        AL->>SK: Compression Skill
        AL->>SK: System Prompt Skill
        AL->>LLM: 调用 LLM（流式）

        loop 流式响应
            LLM-->>WS: text-delta
            WS-->>UI: chat:stream
        end

        alt 有工具调用
            AL->>SK: Permission Skill
            AL->>SK: Tool Execution Skill
            SK->>Tool: 执行工具
            Tool-->>SK: 工具结果
            AL->>SK: Error Recovery Skill（如有错误）
        end

        AL->>SK: Message Postprocess Skill
    end

    AL-->>WS: 执行完成
    WS-->>UI: chat:done
    UI-->>User: 显示完整结果
```

### 进化数据流

```mermaid
sequenceDiagram
    participant AL as Agent Loop
    participant FC as Feedback Collector
    participant AC as Attribution Classifier
    participant FD as Failure Diagnostician
    participant PG as Patch Generator
    participant PV as Patch Validator
    participant VM as Version Manager
    participant SR as Skill Registry
    participant SW as Skill Writer

    AL->>FC: 传递执行日志
    FC->>FC: 提取隐式反馈
    FC->>AC: FeedbackSignal[]

    alt skill-changing
        AC->>FD: 归因结果
        FD->>PG: Diagnosis
        PG->>PG: 检查拒绝缓冲区
        PG->>PV: SkillPatch
        PV->>PV: 回放 held-out 日志

        alt 验证通过
            PV->>VM: PatchValidation (passed)
            VM->>SR: 更新 Skill
            VM->>SW: 写入 SKILL.md
        else 验证未通过
            PV->>PV: 记录到拒绝缓冲区
        end
    else execution-lapse
        AC->>AC: 跳过进化
    end
```

---

## 关键设计决策

### 为什么不热拔插？

**决策**：Skill 在每轮 Agent Loop 迭代顶部加载，不在流式中途替换。

**原因**：

1. **执行一致性**：同一轮迭代内，如果中途替换 Skill，可能导致前后行为不一致
2. **流式管道直连**：流式输出不经过 Skill 处理，替换 Skill 不影响正在进行的流式传输
3. **简化并发控制**：不需要处理 Skill 替换时的竞态条件
4. **进化安全**：离线进化在任务边界执行，不会影响正在运行的任务

### 为什么流式管道直连？

**决策**：流式管道（SSE 解析→内容块累积→yield→渲染）保持直连，不经过工作流。

**原因**：

1. **延迟敏感**：用户期望实时看到 LLM 输出，每经过一个节点增加延迟
2. **不可中断**：流式传输一旦开始，不能被 Skill 拦截或修改
3. **Skill 只影响策略**：Skill 决定"做什么"（如压缩、权限检查），不决定"怎么显示"
4. **简化实现**：流式管道不需要处理 Skill 的异步执行和错误恢复

### 为什么归因分类最关键？

**决策**：在进化管线中，归因分类（区分 skill-changing 和 execution-lapse）是最关键的步骤。

**原因**：

1. **防止错误进化**：把执行问题误归因为 Skill 问题，会导致错误进化
2. **减少无效进化**：execution-lapse 不需要进化，正确分类可以避免浪费资源
3. **保护 Skill 质量**：错误的进化可能让 Skill 变差，归因分类是第一道防线
4. **论文支撑**：EmbodiSkill 论文的核心洞察就是 skill-changing vs execution-lapse 的区分

### 为什么选择离线进化？

**决策**：Skill 进化在任务后离线执行，不在运行时在线进化。

**原因**：

1. **稳定性**：在线进化可能导致正在运行的任务行为不可预测
2. **可验证**：离线进化后可以通过 A/B 测试验证效果，在线进化无法做到
3. **可回滚**：离线进化如果效果不好，可以回滚到之前的版本
4. **资源控制**：离线进化可以控制资源消耗，在线进化可能影响正在运行的任务性能