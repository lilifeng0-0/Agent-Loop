# 聊天交互与会话管理功能 — 技术设计文档

> 功能名称：chat-interaction-features
> 范围：话题分离 / 赞踩反馈 / 撤销功能
> 生成时间：2026-07-12

---

# 一、需求与存量功能关系分析

## 1.1 需求功能与存量功能对比

### 1.1.1 已实现功能

| 需求功能 | 存量功能 | 代码位置 | 匹配度 |
|---------|---------|---------|--------|
| WebSocket 消息收发 | WsClient 单例，支持 `send(type, data)` / `on(event, listener)` 双向通信 | `web/src/services/ws-client.ts:97-311` | 100% |
| 后端 WebSocket 事件分发 | WsServer.handleMessage() 基于 `type` switch 分发到各服务层 | `src/server/websocket.ts:433-708` | 100% |
| 消息运行时校验 | validateMessage() 对 `chat:message`、`evolve:start` 等消息类型做字段校验 | `src/server/websocket.ts:94-178` | 100% |
| 反馈信号类型定义 | FeedbackType 已包含 `'user-positive'` 和 `'user-negative'` | `src/types/feedback.ts:64-78` | 100% |
| 反馈信号结构 | FeedbackSignal 接口已定义 type/source/signal/confidence/relatedSkillIds/context | `src/types/feedback.ts:17-35` | 100% |
| 显式反馈收集 | FeedbackCollector.addExplicit(signal) 已支持显式反馈写入 | `src/evolution/feedback/feedback-collector.ts:102-107` | 100% |
| ChatMessage 类型 | 已定义 id/role/content/timestamp/currentNodeId/isCompressionSummary/compressionBoundary | `web/src/types/index.ts:193-210` | 75% |
| 会话管理 | ChatSession + SessionStore + localStorage 持久化 + 切换/创建/删除/改名/导出 | `web/src/components/ChatPanel.tsx:30-40, 1319-1578` | 75% |
| 消息气泡渲染 | MessageItem 组件区分 user/assistant/compression-summary 三种样式 | `web/src/components/ChatPanel.tsx:237-379` | 75% |
| 全局状态管理 | useFlowStore (Zustand) 管理 messages/agentLoop/sessions 等状态 | `web/src/store/useFlowStore.ts:590-830` | 75% |
| REST Chat 路由 | POST /api/chat 同步发送消息 | `src/server/routes/chat.ts:49-115` | 50% |
| 上下文压缩 | ChatPanel + CompressionStore + 后端 ContextCompactor 协同压缩 | `web/src/store/compressionStore.ts` + `src/engine/context-compactor.ts` | 50% |

### 1.1.2 需要扩展的功能

| 需求功能 | 存量功能 | 差异说明 | 扩展方向 |
|---------|---------|---------|---------|
| 话题分离 — LLM 话题识别 | 后端已有 LLM 调用能力（prompt:optimize 事件、ContextCompactor） | 现有 LLM 调用分散在多处，无统一的话题识别服务；需构造专用 Prompt 并解析结构化 JSON 输出 | 新增 `topic-split-service.ts`，复用 AgentLoopService.getLLMClient() 获取 LLM 客户端，构造话题识别 Prompt |
| 话题分离 — 会话拆分 | ChatSession + SessionStore 已支持创建/切换会话 | 现有会话创建为手动单条创建；话题分离需批量创建多个新会话，每个会话携带 `isTopicSplit` 标识和 `splitFromSessionId` 来源 | 扩展 ChatSession 接口新增 `isTopicSplit`/`splitFromSessionId` 字段；在 ChatPanel 中新增批量创建会话逻辑 |
| 赞踩反馈 — 前端 UI | ChatPanel 输入区域已有发送按钮、优化按钮等图标按钮 | 无赞踩图标按钮；需在 assistant 消息气泡下方新增反馈按钮组 | 新增 `FeedbackButtons.tsx` 子组件，嵌入 MessageItem；新增 `messageFeedbacks` 状态映射 |
| 赞踩反馈 — WebSocket 事件 | WsServer 已支持 `chat:message`/`chat:compact`/`interactive:confirm_response` 等事件 | 无 `chat:feedback` 事件监听；需在 WsServer.handleMessage() 中新增 case 分支 | 在 websocket.ts 的 switch 中新增 `chat:feedback` case，调用 FeedbackCollector.addExplicit() |
| 赞踩反馈 — 便捷方法 | FeedbackCollector.addExplicit(signal) 已支持通用显式反馈 | 需手动构造完整 FeedbackSignal 对象（含 type/source/signal/confidence/relatedSkillIds/context），调用方代码冗余 | 新增 `addUserFeedback()` 便捷方法，封装 FeedbackSignal 构造逻辑 |
| 撤销 — 轮次索引 | ChatMessage 无 roundIndex 字段 | 现有消息无轮次概念，无法定位"第 N 轮" | 扩展 ChatMessage 新增 `roundIndex` 可选字段；新增 `computeRoundIndices()` 工具函数 |
| 撤销 — 链式回退 | useFlowStore 有 addMessage/updateMessage，无批量移除 | 无 undoToRound() action；需批量移除 roundIndex >= N 的消息并回填输入 | 在 useFlowStore 新增 `undoToRound(targetRound)` action |
| 撤销 — 后端上下文同步 | 后端有 `chat:session_delete` 事件处理 | 无 `chat:undo` 事件；撤销后后端会话上下文窗口未更新 | 在 WsServer 新增 `chat:undo` 事件监听，调用 AgentLoopService 更新会话消息列表 |
| ChatMessage 扩展 | ChatMessage 已有 currentNodeId 字段 | 需新增 `roundIndex` 字段用于撤销定位 | 在 `web/src/types/index.ts` 的 ChatMessage 接口新增 `roundIndex?: number` |

### 1.1.3 需要新增的功能或接口

**话题分离模块**：
- `POST /api/chat/topic-split` REST 端点 — 接收消息列表，返回话题分类结果
- `TopicSplitService` 服务类 — 封装 LLM 话题识别逻辑
- `SplitOverlay` 动效组件 — 全屏遮罩 + 进度指示器
- `topic-split-utils.ts` 工具函数 — 话题分离辅助逻辑

**赞踩反馈模块**：
- `FeedbackButtons` 组件 — 赞/踩图标按钮组
- `chat:feedback` WebSocket 事件 — 前端→后端反馈信号传输
- `chat:feedback_ack` WebSocket 事件 — 后端→前端确认
- `addUserFeedback()` 便捷方法 — FeedbackCollector 扩展

**撤销模块**：
- `UndoButton` 组件 — 用户消息悬浮撤销图标
- `UndoConfirmDialog` 组件 — 撤销确认对话框
- `chat:undo` WebSocket 事件 — 前端→后端撤销通知
- `chat:undo_ack` WebSocket 事件 — 后端→前端确认
- `POST /api/chat/undo` REST 端点 — 非 WebSocket 场景备选
- `computeRoundIndices()` 工具函数 — 消息轮次索引计算
- `src/types/chat.ts` 新增文件 — 后端话题分离/撤销请求类型

## 1.2 存量功能详细分析

### ChatPanel 组件（`web/src/components/ChatPanel.tsx`）

**接口契约**：
- 输入：无 Props（内部管理 sessions 状态）
- 状态：`sessions: ChatSession[]`、`activeSessionId: string`、`input: string`、`isOptimizing: boolean`
- 副作用：localStorage 读写（`evo-forge-sessions`）、useFlowStore 同步、WebSocket 消息发送

**业务规则**：
- 会话管理完全在 ChatPanel 内部，useFlowStore.messages 仅作为运行时缓存
- 消息列表由 `renderMessages()` 函数渲染，系统消息（非 error）被跳过
- 消息自动保存采用 500ms 防抖策略
- 页面关闭时通过 `beforeunload` 事件强制保存

**扩展点**：
- MessageItem 组件可接收扩展 Props（当前仅 `message`）
- 输入区域按钮组可横向扩展（当前有会话管理、优化、发送按钮）
- SessionPickerPanel 可扩展显示话题分离标识

**约束**：
- ChatPanel.tsx 已达 1900+ 行，新增功能必须抽取为独立子组件
- localStorage 容量有限，话题分离后原会话保留需注意存储压力
- Agent Loop 运行中时，部分操作需禁用（发送、分离）

### WsServer（`src/server/websocket.ts`）

**接口契约**：
- 消息格式：`{ type: string, data: unknown }`（WsMessage）
- 事件分发：`handleMessage()` 基于 `type` switch 分发
- 校验：`validateMessage()` 对关键字段做运行时校验

**业务规则**：
- 每个连接分配唯一 sessionId（UUID）
- 速率限制：令牌桶算法，每秒限制消息数
- 心跳机制：定期 ping，超时断开

**扩展点**：
- `handleMessage()` 的 switch 可新增 case 分支
- `validateMessage()` 可扩展新消息类型的校验规则
- 服务层依赖注入（AgentLoopService、EvolutionService 等）

**约束**：
- 新增事件类型需同步更新 `validateMessage()` 校验
- 反馈事件需路由到正确的 FeedbackCollector 实例（与 AgentLoopService 关联）

### FeedbackCollector（`src/evolution/feedback/feedback-collector.ts`）

**接口契约**：
- `addExplicit(signal: FeedbackSignal): void` — 添加显式反馈
- `collectFromLogs(logs: ExecutionEvent[]): FeedbackSignal[]` — 从日志提取隐式反馈
- `getAll(): FeedbackSignal[]` — 获取所有反馈
- `clear(): void` — 任务结束后清除

**业务规则**：
- 显式反馈 source 固定为 `'explicit'`
- 9 个隐式检测器并行运行，单个检测器异常不影响其他
- 任务结束后调用 `clear()` 避免跨任务污染

**扩展点**：
- 可新增便捷方法封装 FeedbackSignal 构造
- 反馈信号进入进化引擎的入口为 `addExplicit()`

**约束**：
- FeedbackCollector 实例由 AgentLoopService 管理，每个会话独立
- 反馈信号的 `relatedSkillIds` 需从 `currentNodeId` 推导（interceptionPointId → mountedSkills）

### useFlowStore（`web/src/store/useFlowStore.ts`）

**接口契约**：
- 状态：`messages: ChatMessage[]`、`agentLoop: AgentLoopState`、`activeSessionId: string` 等
- Actions：`addMessage`、`updateMessage`、`setAgentLoop`、`cancelExecution` 等

**业务规则**：
- messages 不从 Workflow 恢复，由 ChatPanel 从 localStorage 统一管理
- useFlowStore.messages 仅作为运行时缓存
- 消息增删通过 `addMessage()`/`updateMessage()` 操作

**扩展点**：
- 可新增状态字段和 actions
- 可新增批量操作方法

**约束**：
- 新增状态需考虑持久化策略（哪些需要 localStorage，哪些仅运行时）
- Zustand set() 是浅合并，嵌套对象更新需手动展开

---

# 二、增量设计方案

## 2.1 实现模型

### 2.1.1 上下文视图

```plantuml
@startuml
!theme plain
skinparam componentStyle rectangle

package "前端 (React)" {
    component [ChatPanel] as CP
    component [FeedbackButtons] as FB
    component [UndoButton] as UB
    component [UndoConfirmDialog] as UCD
    component [SplitOverlay] as SO
    component [useFlowStore] as FS
    component [WsClient] as WC
}

package "后端 (Node.js)" {
    component [WsServer] as WS
    component [ChatRouter] as CR
    component [TopicSplitService] as TSS
    component [AgentLoopService] as ALS
    component [FeedbackCollector] as FC
    component [EvolutionOrchestrator] as EO
}

cloud "LLM API" as LLM

CP --> FB : 嵌入 assistant 消息
CP --> UB : 嵌入 user 消息
CP --> UCD : 撤销确认弹窗
CP --> SO : 话题分离动效

FB --> FS : setMessageFeedback()
UB --> FS : undoToRound()
SO --> WC : topicSplit()

FB --> WC : sendFeedback()
UB --> WC : sendUndo()

WC --> WS : WebSocket chat:feedback
WC --> WS : WebSocket chat:undo
WC --> CR : POST /api/chat/topic-split

WS --> FC : addUserFeedback()
WS --> ALS : updateSessionMessages()
CR --> TSS : split()

TSS --> LLM : 话题识别 Prompt
FC --> EO : 反馈信号流转

@enduml
```

**通信协议说明**：

| 通道 | 协议 | 调用频率 | 说明 |
|------|------|---------|------|
| 前端 → 后端（反馈/撤销） | WebSocket | 低频（用户触发） | `chat:feedback` / `chat:undo` |
| 前端 → 后端（话题分离） | REST (POST) | 极低频 | `/api/chat/topic-split` |
| 后端 → 前端（确认） | WebSocket | 低频 | `chat:feedback_ack` / `chat:undo_ack` |
| 后端 → LLM | HTTP | 极低频（话题分离时） | 话题识别 Prompt |
| FeedbackCollector → EvolutionOrchestrator | 进程内调用 | 任务结束后 | 反馈→归因→诊断→Patch |

### 2.1.2 服务/组件总体架构

```plantuml
@startuml
!theme plain
skinparam componentStyle rectangle

package "web/src/components/chat/" {
    component [SplitOverlay] as SO {
        -- 展示话题分离动效 --
        +progressText: string
        +isVisible: boolean
    }
    component [FeedbackButtons] as FB {
        -- 赞/踩按钮组 --
        +messageId: string
        +currentNodeId: string
        +feedback: FeedbackAction
        +onFeedbackChange: callback
    }
    component [UndoButton] as UB {
        -- 撤销按钮 --
        +roundIndex: number
        +onUndo: callback
        +isDisabled: boolean
    }
    component [UndoConfirmDialog] as UCD {
        -- 撤销确认对话框 --
        +targetRound: number
        +affectedRounds: number
        +onConfirm: callback
        +onCancel: callback
    }
}

package "web/src/services/" {
    component [WsClient] as WC {
        +sendFeedback(data): void
        +sendUndo(data): void
        +topicSplit(data): Promise<TopicSplitResult>
    }
}

package "web/src/store/" {
    component [useFlowStore] as FS {
        +messageFeedbacks: Record<string, FeedbackAction>
        +isTopicSplitting: boolean
        +setMessageFeedback(id, feedback): void
        +setTopicSplitting(splitting): void
        +undoToRound(targetRound): void
    }
}

package "src/server/services/" {
    component [TopicSplitService] as TSS {
        +split(request): Promise<TopicSplitResult>
        -buildPrompt(messages): string
        -parseResponse(raw): TopicSplitResult
    }
}

package "src/evolution/feedback/" {
    component [FeedbackCollector] as FC {
        +addExplicit(signal): void
        +addUserFeedback(params): void
    }
}

SO ..> WC : topicSplit()
FB ..> FS : setMessageFeedback()
FB ..> WC : sendFeedback()
UB ..> FS : undoToRound()
UB ..> WC : sendUndo()
TSS ..> FC : 不直接依赖

@enduml
```

**模块职责说明**：

| 模块 | 职责 | 依赖 |
|------|------|------|
| SplitOverlay | 话题分离全屏动效遮罩，展示进度文字 | WsClient (topicSplit) |
| FeedbackButtons | assistant 消息赞/踩按钮组，管理反馈状态 | useFlowStore, WsClient |
| UndoButton | user 消息悬浮撤销图标，触发链式回退 | useFlowStore, WsClient |
| UndoConfirmDialog | 撤销确认弹窗，提示影响范围 | 无外部依赖 |
| TopicSplitService | 后端话题识别服务，调用 LLM 分析消息 | LLMClient |
| FeedbackCollector.addUserFeedback() | 便捷方法，封装 FeedbackSignal 构造 | 无新依赖 |

### 2.1.3 实现设计文档

#### 话题分离状态机

```plantuml
@startuml
!theme plain

[*] --> Idle

Idle --> Validating : 点击"分离"按钮
Validating --> Rejected : 消息数 < 2 或 Agent 运行中
Validating --> Analyzing : 校验通过

Rejected --> Idle : 提示原因

Analyzing --> Analyzing : 显示动效"正在分析话题..."
Analyzing --> NoSplitNeeded : needsSplit=false
Analyzing --> CreatingSessions : needsSplit=true && topics>=2

NoSplitNeeded --> Idle : 提示"话题统一，无需分离"

CreatingSessions --> CreatingSessions : 更新动效"正在创建新会话..."
CreatingSessions --> Completed : 会话创建完成

Completed --> Idle : 切换到第一个新会话

Analyzing --> Error : 网络错误 / LLM 错误
CreatingSessions --> Error : localStorage 写入失败
Error --> Idle : 提示错误信息 + 关闭动效

@enduml
```

#### 撤销链式回退流程

```plantuml
@startuml
!theme plain

start
:用户悬浮 user 消息，显示撤销图标;
:用户点击撤销图标;
:计算该消息的 roundIndex (N);

if (N == 1?) then (是)
    :确认对话框："确定清空所有对话？";
else (否)
    :确认对话框："确定撤销第 N 轮及之后的所有对话？\n将丢失 {totalRounds - N + 1} 轮对话";
endif

:用户确认;

:收集所有 roundIndex >= N 的消息 ID;
:提取第 N 轮用户消息的 content;
:回填 content 到输入框;

:从 messages 中移除 roundIndex >= N 的消息;
:检测并移除压缩摘要消息（若在撤销范围内）;

:更新 useFlowStore.messages;
:更新 sessions 和 localStorage;

:通过 WebSocket 发送 chat:undo 事件;
:收到 chat:undo_ack 确认;

stop

@enduml
```

#### 反馈信号流转流程

```plantuml
@startuml
!theme plain

start
:用户点击赞/踩图标;
:更新 messageFeedbacks[messageId];
:构造 FeedbackSignal {
  type: 'user-positive' | 'user-negative',
  source: 'explicit',
  signal: 'user-approved-response' | 'user-rejected-response',
  confidence: 1.0,
  relatedSkillIds: [从 currentNodeId 推导],
  context: { sessionId, turnIndex, evidence }
};
:通过 WebSocket 发送 chat:feedback;
:后端 WsServer 收到事件;
:调用 FeedbackCollector.addUserFeedback(params);
:信号存入 signals 列表;

:任务结束后;
:归因分类器 → 将反馈归因到具体 Skill;
:失败诊断器 → 对负反馈进行根因分析;
:Patch 生成器 → 生成 Skill 修改建议;
:版本管理 → 创建 Skill 新版本;
:质量评估 → 评估 Patch 质量;

stop

@enduml
```

## 2.2 接口设计

### 2.2.1 总体设计

**接口分类**：

| 分类 | 协议 | 数量 | 稳定性 |
|------|------|------|--------|
| 话题分离 REST API | HTTP POST | 1 | 稳定 |
| 反馈 WebSocket 事件 | WebSocket | 2（发送+确认） | 稳定 |
| 撤销 WebSocket 事件 | WebSocket | 2（发送+确认） | 稳定 |
| 撤销 REST 备选 | HTTP POST | 1 | 实验 |
| 前端组件 Props | React Props | 4 | 稳定 |
| 状态管理 Actions | Zustand | 3 | 稳定 |

**接口变更策略**：
- WebSocket 事件采用 `{namespace}:{action}` 命名规范，与现有 `chat:message`、`chat:compact` 一致
- REST API 遵循 `/api/chat/{action}` 路径规范
- 前端组件 Props 变更需保持向后兼容（新增可选字段）

### 2.2.2 接口清单

#### 话题分离 REST API

**`POST /api/chat/topic-split`**

```
接口签名：
POST /api/chat/topic-split
Request: TopicSplitRequest
Response: TopicSplitResult
```

**业务说明**：接收会话消息列表，调用 LLM 分析话题，返回话题分类结果。若话题统一则返回 `needsSplit=false`。

**前置条件**：
- 消息列表非空且至少包含 2 条消息
- 后端 LLM 已配置（否则返回 503）

**后置条件**：
- 无副作用（不修改任何数据，仅返回分析结果）
- 前端根据结果自行创建新会话

**异常映射**：

| 错误码 | HTTP 状态码 | 说明 |
|--------|-----------|------|
| `EMPTY_MESSAGES` | 400 | 消息列表为空 |
| `INVALID_MESSAGE_FORMAT` | 400 | 消息格式不正确（缺少 id/role/content） |
| `LLM_NOT_CONFIGURED` | 503 | LLM 未配置，无法执行话题识别 |
| `LLM_CALL_FAILED` | 500 | LLM 调用失败 |
| `LLM_RESPONSE_PARSE_ERROR` | 500 | LLM 返回格式无法解析 |

**调用示例**：

```typescript
const result = await fetch('/api/chat/topic-split', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    sessionId: 'session-1',
    messages: [
      { id: 'msg-1', role: 'user', content: '如何重构这段代码？' },
      { id: 'msg-2', role: 'assistant', content: '建议使用策略模式...' },
      { id: 'msg-3', role: 'user', content: '如何优化查询性能？' },
      { id: 'msg-4', role: 'assistant', content: '可以添加索引...' },
    ],
  }),
})
const data: TopicSplitResult = await result.json()
```

#### 反馈 WebSocket 事件

**`chat:feedback`（前端 → 后端）**

```
接口签名：
WebSocket Event: chat:feedback
Send: FeedbackEventData
Ack: chat:feedback_ack
```

**业务说明**：用户对 assistant 消息发送赞/踩反馈，后端将反馈信号写入 FeedbackCollector。

**前置条件**：
- WebSocket 连接已建立
- messageId 对应的消息存在
- feedbackType 为 `'user-positive'` | `'user-negative'` | `null`（取消反馈）

**后置条件**：
- FeedbackCollector 收到新的 FeedbackSignal
- 前端收到 `chat:feedback_ack` 确认

**异常映射**：

| 错误码 | 说明 |
|--------|------|
| `INVALID_FEEDBACK_TYPE` | feedbackType 不在允许值范围内 |
| `MESSAGE_NOT_FOUND` | messageId 对应的消息不存在 |

**调用示例**：

```typescript
wsClient.send('chat:feedback', {
  sessionId: 'session-1',
  messageId: 'msg-2',
  feedbackType: 'user-positive',
  currentNodeId: 'ip-output',
})
```

**`chat:feedback_ack`（后端 → 前端）**

```typescript
// 确认格式
{
  type: 'chat:feedback_ack',
  data: {
    messageId: 'msg-2',
    feedbackType: 'user-positive',
    success: true,
  }
}
```

#### 撤销 WebSocket 事件

**`chat:undo`（前端 → 后端）**

```
接口签名：
WebSocket Event: chat:undo
Send: UndoEventData
Ack: chat:undo_ack
```

**业务说明**：前端撤销指定轮次及之后的所有消息，通知后端更新会话上下文窗口。

**前置条件**：
- WebSocket 连接已建立
- targetRound >= 1
- removedMessageIds 非空

**后置条件**：
- 后端更新会话消息列表（移除被撤销的消息）
- 后续 LLM 调用不包含被撤销的内容
- 前端收到 `chat:undo_ack` 确认

**异常映射**：

| 错误码 | 说明 |
|--------|------|
| `INVALID_TARGET_ROUND` | targetRound < 1 或超出当前轮次范围 |
| `SESSION_NOT_FOUND` | sessionId 对应的会话不存在 |

**调用示例**：

```typescript
wsClient.send('chat:undo', {
  sessionId: 'session-1',
  targetRound: 3,
  removedMessageIds: ['msg-5', 'msg-6', 'msg-7', 'msg-8'],
})
```

**`chat:undo_ack`（后端 → 前端）**

```typescript
// 确认格式
{
  type: 'chat:undo_ack',
  data: {
    sessionId: 'session-1',
    targetRound: 3,
    success: true,
  }
}
```

#### 撤销 REST 备选 API

**`POST /api/chat/undo`**

```
接口签名：
POST /api/chat/undo
Request: UndoRequest
Response: { success: boolean, sessionId: string, targetRound: number }
```

**业务说明**：非 WebSocket 场景下的撤销备选方案。与 WebSocket 事件功能一致，但通过 REST 调用。

**前置条件**：同 `chat:undo` WebSocket 事件

**后置条件**：同 `chat:undo` WebSocket 事件

**异常映射**：同 `chat:undo` WebSocket 事件

#### 前端组件 Props 接口

**SplitOverlay Props**

```typescript
interface SplitOverlayProps {
  /** 是否显示遮罩 */
  isVisible: boolean
  /** 进度文字（如"正在分析话题..."、"正在创建新会话..."） */
  progressText: string
  /** 关闭回调 */
  onClose: () => void
}
```

**FeedbackButtons Props**

```typescript
interface FeedbackButtonsProps {
  /** 消息 ID */
  messageId: string
  /** 当前节点 ID（用于归因） */
  currentNodeId?: string
  /** 当前反馈状态 */
  feedback: FeedbackAction
  /** 反馈变更回调 */
  onFeedbackChange: (messageId: string, feedback: FeedbackAction) => void
}
```

**UndoButton Props**

```typescript
interface UndoButtonProps {
  /** 轮次索引 */
  roundIndex: number
  /** 是否禁用（Agent 运行中时禁用） */
  isDisabled: boolean
  /** 撤销回调 */
  onUndo: (roundIndex: number) => void
}
```

**UndoConfirmDialog Props**

```typescript
interface UndoConfirmDialogProps {
  /** 目标轮次 */
  targetRound: number
  /** 受影响的轮次数 */
  affectedRounds: number
  /** 确认回调 */
  onConfirm: () => void
  /** 取消回调 */
  onCancel: () => void
}
```

## 2.3 数据模型

### 2.3.1 设计目标

1. **支持话题分离**：ChatSession 需标识话题分离来源，TopicSplitResult 需携带话题分组信息
2. **支持赞踩反馈**：需维护消息级别的反馈状态映射，FeedbackSignal 需关联具体拦截点 Skill
3. **支持撤销**：ChatMessage 需携带轮次索引，支持链式回退定位
4. **兼容存量数据**：新增字段均为可选，不影响现有 localStorage 数据的加载

### 2.3.2 模型实现

```plantuml
@startuml
!theme plain

class ChatMessage {
  id: string
  role: MessageRole
  content: string
  timestamp: number
  currentNodeId?: string
  toolCalls?: ToolCallInfo[]
  isStreaming?: boolean
  isCompressionSummary?: boolean
  compressionBoundary?: CompressionBoundary
  --
  roundIndex?: number
}

class ChatSession {
  id: string
  label: string
  messages: ChatMessage[]
  --
  isTopicSplit?: boolean
  splitFromSessionId?: string
}

class TopicGroup {
  topicName: string
  messageIds: string[]
  summary: string
}

class TopicSplitResult {
  needsSplit: boolean
  topics: TopicGroup[]
  reason?: string
}

class FeedbackAction {
  value: 'positive' | 'negative' | null
}

class TopicSplitRequest {
  sessionId: string
  messages: Array<{id: string, role: string, content: string}>
}

class UndoRequest {
  sessionId: string
  targetRound: number
  removedMessageIds: string[]
}

ChatSession "1" *-- "0..*" ChatMessage : contains
TopicSplitResult "1" *-- "1..*" TopicGroup : contains

@enduml
```

**新增/修改的 TypeScript 接口详细定义**：

```typescript
// ===== web/src/types/index.ts 新增 =====

/** 用户反馈动作类型 */
export type FeedbackAction = 'positive' | 'negative' | null

/** 单个话题的消息分组 */
export interface TopicGroup {
  /** 话题名称（由 LLM 生成） */
  topicName: string
  /** 归属该话题的消息 ID 列表 */
  messageIds: string[]
  /** 话题摘要（由 LLM 生成，用于会话命名） */
  summary: string
}

/** 话题分离 API 响应 */
export interface TopicSplitResult {
  /** 是否需要分离（话题统一时为 false） */
  needsSplit: boolean
  /** 话题分组列表 */
  topics: TopicGroup[]
  /** 原因说明（如"话题统一，无需分离"） */
  reason?: string
}

// ===== web/src/types/index.ts ChatMessage 扩展 =====

export interface ChatMessage {
  // ... 现有字段保持不变 ...
  /** 轮次索引（1-based，用户消息 + 对应 assistant 回复 = 1 轮） */
  roundIndex?: number
}

// ===== web/src/components/ChatPanel.tsx ChatSession 扩展 =====

interface ChatSession {
  id: string
  label: string
  messages: ChatMessage[]
  /** 是否为话题分离产生的会话 */
  isTopicSplit?: boolean
  /** 话题分离来源会话 ID */
  splitFromSessionId?: string
}

// ===== src/types/chat.ts（新增文件） =====

/** 话题分离请求 */
export interface TopicSplitRequest {
  /** 会话 ID */
  sessionId: string
  /** 消息列表（前端发送，避免后端查询） */
  messages: Array<{ id: string; role: string; content: string }>
}

/** 撤销请求 */
export interface UndoRequest {
  /** 会话 ID */
  sessionId: string
  /** 撤销到的目标轮次（1-based） */
  targetRound: number
  /** 被撤销的消息 ID 列表 */
  removedMessageIds: string[]
}

// ===== WebSocket 事件数据类型 =====

/** chat:feedback 事件数据 */
export interface FeedbackEventData {
  /** 会话 ID */
  sessionId: string
  /** 消息 ID */
  messageId: string
  /** 反馈类型：'user-positive' | 'user-negative' | null（取消） */
  feedbackType: 'user-positive' | 'user-negative' | null
  /** 当前节点 ID（用于归因） */
  currentNodeId?: string
}

/** chat:feedback_ack 事件数据 */
export interface FeedbackAckData {
  /** 消息 ID */
  messageId: string
  /** 反馈类型 */
  feedbackType: 'user-positive' | 'user-negative' | null
  /** 是否成功 */
  success: boolean
  /** 错误信息（失败时） */
  error?: string
}

/** chat:undo 事件数据 */
export interface UndoEventData {
  /** 会话 ID */
  sessionId: string
  /** 撤销到的目标轮次 */
  targetRound: number
  /** 被撤销的消息 ID 列表 */
  removedMessageIds: string[]
}

/** chat:undo_ack 事件数据 */
export interface UndoAckData {
  /** 会话 ID */
  sessionId: string
  /** 目标轮次 */
  targetRound: number
  /** 是否成功 */
  success: boolean
  /** 错误信息（失败时） */
  error?: string
}
```

**对象创建和销毁策略**：
- `TopicSplitResult`：由 TopicSplitService 创建，前端消费后释放
- `FeedbackSignal`：由 FeedbackCollector.addUserFeedback() 创建，任务结束后 clear() 销毁
- `ChatSession`（话题分离产生）：由 ChatPanel 创建，存入 localStorage，用户删除时销毁

**持久化策略**：
- `messageFeedbacks`：不持久化（运行时 UI 状态，刷新后重置）
- `ChatSession.isTopicSplit` / `splitFromSessionId`：随 sessions 持久化到 localStorage
- 撤销后消息：直接更新 sessions 并保存到 localStorage
- `roundIndex`：不持久化（每次加载消息时动态计算）

## 2.4 状态管理详细设计

### useFlowStore 新增状态与 Actions

```typescript
interface FlowStore {
  // ... 现有字段保持不变 ...

  // ===== 新增：消息反馈 =====

  /** 消息反馈映射（messageId → 'positive' | 'negative' | null） */
  messageFeedbacks: Record<string, FeedbackAction>

  /** 设置消息反馈
   * 逻辑：
   * 1. 更新 messageFeedbacks 映射
   * 2. 若 feedback 与当前值相同（再次点击已选中），设为 null（取消反馈）
   * 3. 否则设置为新值
   */
  setMessageFeedback: (messageId: string, feedback: FeedbackAction) => void

  // ===== 新增：话题分离状态 =====

  /** 话题分离进行中 */
  isTopicSplitting: boolean

  /** 设置话题分离状态
   * 逻辑：直接设置 isTopicSplitting 布尔值
   */
  setTopicSplitting: (splitting: boolean) => void

  // ===== 新增：撤销 =====

  /** 撤销到指定轮次（链式回退）
   * 逻辑：
   * 1. 过滤出所有 roundIndex < targetRound 的消息
   * 2. 更新 messages 数组
   * 3. 返回被移除的第 targetRound 轮用户消息内容（用于回填输入框）
   */
  undoToRound: (targetRound: number) => string | null
}
```

**实现逻辑详细说明**：

**`setMessageFeedback(messageId, feedback)`**：

```
1. 获取当前 messageFeedbacks[messageId] 的值 currentFeedback
2. 若 currentFeedback === feedback（再次点击已选中），设置 feedback = null（取消）
3. 更新 messageFeedbacks: { ...state.messageFeedbacks, [messageId]: feedback }
4. 通过 WebSocket 发送 chat:feedback 事件：
   - sessionId: useFlowStore.activeSessionId
   - messageId: messageId
   - feedbackType: feedback === 'positive' ? 'user-positive' : feedback === 'negative' ? 'user-negative' : null
   - currentNodeId: 从 messages 中找到 messageId 对应的消息的 currentNodeId
5. 监听 chat:feedback_ack 确认
```

**`undoToRound(targetRound)`**：

```
1. 获取当前 messages 数组
2. 找到 roundIndex === targetRound 的用户消息，提取其 content（用于回填）
3. 过滤 messages，仅保留 roundIndex < targetRound 或 roundIndex 为 undefined 的消息
4. 同时移除在撤销范围内的压缩摘要消息（isCompressionSummary=true 且在撤销范围内）
5. 更新 messages 数组
6. 通过 WebSocket 发送 chat:undo 事件：
   - sessionId: useFlowStore.activeSessionId
   - targetRound: targetRound
   - removedMessageIds: 被移除的消息 ID 列表
7. 返回被回填的用户消息 content（或 null）
```

### ChatPanel 本地状态新增

```typescript
// ChatPanel 组件内新增状态
const [isTopicSplitting, setIsTopicSplitting] = useState(false)
const [topicSplitProgress, setTopicSplitProgress] = useState<string>('')
const [undoConfirmState, setUndoConfirmState] = useState<{
  targetRound: number
  affectedRounds: number
  undoContent: string
} | null>(null)
```

## 2.5 关键算法设计

### 2.5.1 话题分离算法

#### LLM Prompt 模板

```
你是一个话题分析专家。请分析以下对话消息，识别出不同的讨论话题。

## 输入消息

{messages}

## 输出要求

请以 JSON 格式返回分析结果，格式如下：
{
  "needsSplit": boolean,
  "topics": [
    {
      "topicName": "话题名称（简洁描述，5字以内）",
      "messageIds": ["消息ID列表"],
      "summary": "话题摘要（一句话概括）"
    }
  ],
  "reason": "不需要分离时的原因说明"
}

## 规则

1. 每条消息必须且只能归属到一个话题
2. 用户消息和紧随其后的 assistant 回复属于同一话题
3. 若所有消息讨论同一主题，设置 needsSplit=false
4. 话题名称应简洁明了，如"代码重构"、"性能优化"、"部署配置"
5. 若存在压缩摘要消息，将其归属到第一个话题
6. 至少识别出 2 个话题才设置 needsSplit=true
```

#### 话题识别算法

```
输入：messages: ChatMessage[]
输出：TopicSplitResult

1. 前端构造消息列表：将 messages 格式化为 `{role}: {content}` 序列
2. 调用 POST /api/chat/topic-split，传入 sessionId 和格式化后的消息列表
3. 后端 TopicSplitService.split()：
   a. 校验消息列表非空
   b. 获取 LLM 客户端（从 AgentLoopService）
   c. 构造话题识别 Prompt（填充消息内容）
   d. 调用 LLM，设置 response_format 为 JSON mode
   e. 解析 LLM 返回的 JSON：
      - 若 JSON 解析失败，返回 { needsSplit: false, topics: [], reason: '分析失败' }
      - 若 needsSplit=true 但 topics.length < 2，修正为 needsSplit=false
   f. 校验 messageIds 完整性：确保每条消息都被分配到某个话题
   g. 返回 TopicSplitResult
```

#### 消息归属算法

```
输入：TopicSplitResult.topics, messages: ChatMessage[]
输出：Map<topicIndex, ChatMessage[]>

1. 构建 messageId → message 的映射
2. 遍历 topics：
   a. 对每个 topic.messageIds，从映射中查找对应消息
   b. 将消息添加到该 topic 的消息列表
3. 处理未归属消息（理论上不应存在）：
   a. 若有消息未被任何 topic 包含，将其添加到第一个 topic
4. 返回话题 → 消息列表的映射
```

### 2.5.2 撤销算法

#### 轮次索引计算算法

```
输入：messages: ChatMessage[]
输出：messages with roundIndex computed

1. 初始化 roundCounter = 0
2. 遍历 messages：
   a. 若 message.role === 'user'：
      - roundCounter++
      - message.roundIndex = roundCounter
   b. 若 message.role === 'assistant'：
      - message.roundIndex = roundCounter（跟随前一条用户消息）
   c. 若 message.role === 'system'：
      - message.roundIndex = roundCounter（跟随前一条用户消息）
   d. 若 message.isCompressionSummary === true：
      - message.roundIndex = 0（压缩摘要不属于任何轮次，特殊标记）
3. 返回带 roundIndex 的消息列表
```

**注意**：roundIndex 不持久化，每次消息列表变化时重新计算。

#### 链式回退算法

```
输入：targetRound: number, messages: ChatMessage[]
输出：{ remainingMessages: ChatMessage[], removedMessageIds: string[], undoContent: string | null }

1. 计算所有消息的 roundIndex
2. 找到 roundIndex === targetRound 的用户消息，提取 content 为 undoContent
3. 过滤消息：
   a. 保留 roundIndex < targetRound 的消息
   b. 保留 roundIndex === 0 的压缩摘要消息（仅当其在 targetRound 之前）
   c. 移除 roundIndex >= targetRound 的所有消息
   d. 移除 roundIndex === 0 但位于 targetRound 范围内的压缩摘要
4. 收集被移除消息的 ID 列表
5. 返回结果
```

#### 压缩边界处理

```
输入：targetRound: number, messages: ChatMessage[]
输出：adjustedMessages: ChatMessage[]

1. 找到所有 isCompressionSummary=true 的消息
2. 对每个压缩摘要消息：
   a. 检查其 compressionBoundary 信息
   b. 若压缩摘要位于 targetRound 之后（roundIndex >= targetRound），移除
   c. 若压缩摘要位于 targetRound 之前，保留
3. 特殊情况：若压缩摘要的 roundIndex 为 0（在所有轮次之前），始终保留
```

### 2.5.3 反馈算法

#### 反馈信号构造算法

```
输入：messageId: string, feedbackType: 'positive' | 'negative', currentNodeId?: string
输出：FeedbackSignal

1. 确定 type：
   - 'positive' → 'user-positive'
   - 'negative' → 'user-negative'
2. 确定 signal：
   - 'positive' → 'user-approved-response'
   - 'negative' → 'user-rejected-response'
3. 确定 relatedSkillIds：
   - 若 currentNodeId 存在，从 interceptionPointId 推导 mountedSkills
   - 若 currentNodeId 不存在，设为空数组
4. 构造 FeedbackSignal：
   {
     type: type,
     source: 'explicit',
     signal: signal,
     confidence: 1.0,
     relatedSkillIds: relatedSkillIds,
     context: {
       sessionId: activeSessionId,
       turnIndex: 从消息列表推算,
       evidence: `用户对消息 ${messageId} 给予${feedbackType === 'positive' ? '正面' : '负面'}反馈`
     }
   }
```

#### 归因映射算法

```
输入：currentNodeId: string
输出：relatedSkillIds: SkillId[]

1. 从 currentNodeId 提取 interceptionPointId：
   - 'ip-output' → 'output'
   - 'ip-preprocess' → 'preprocess'
   - 等等（去掉 'ip-' 前缀）
2. 从 useSkillRegistryStore 查找该 interceptionPoint 的 mountedSkills
3. 返回 mountedSkills 列表
```

## 2.6 动效设计

### 话题分离动效

**CSS 关键帧定义**（添加到全局样式或组件内）：

```css
/* 话题分离遮罩淡入 */
@keyframes splitOverlayFadeIn {
  from { opacity: 0; }
  to { opacity: 1; }
}

/* 话题分离遮罩淡出 */
@keyframes splitOverlayFadeOut {
  from { opacity: 1; }
  to { opacity: 0; }
}

/* 进度指示器脉冲 */
@keyframes splitPulse {
  0%, 100% { transform: scale(1); opacity: 0.8; }
  50% { transform: scale(1.1); opacity: 1; }
}

/* 进度文字渐变 */
@keyframes splitTextShimmer {
  0% { background-position: -200% center; }
  100% { background-position: 200% center; }
}
```

**状态转换**：

| 状态 | 动效 | 持续时间 |
|------|------|---------|
| 遮罩显示 | fadeIn | 200ms |
| 分析中 | 脉冲 + 文字 shimmer | 持续到 LLM 返回 |
| 创建会话中 | 脉冲（加速）+ 文字更新 | 持续到创建完成 |
| 遮罩关闭 | fadeOut | 200ms |

**SplitOverlay 组件样式**（inline style 对象）：

```typescript
const overlayStyle: React.CSSProperties = {
  position: 'absolute',
  inset: 0,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  background: 'rgba(0, 0, 0, 0.6)',
  zIndex: 300,
  animation: 'splitOverlayFadeIn 200ms ease-out',
}

const progressIndicatorStyle: React.CSSProperties = {
  width: 48,
  height: 48,
  borderRadius: '50%',
  border: '3px solid var(--color-accent)',
  borderTopColor: 'transparent',
  animation: 'splitPulse 1.5s ease-in-out infinite',
}

const progressTextStyle: React.CSSProperties = {
  marginTop: 'var(--space-3)',
  fontSize: 'var(--text-base)',
  color: 'var(--color-text-on-accent)',
  fontWeight: 500,
}
```

### 撤销按钮动效

**CSS 关键帧**：

```css
/* 撤销图标淡入 */
@keyframes undoIconFadeIn {
  from { opacity: 0; transform: translateX(-4px); }
  to { opacity: 1; transform: translateX(0); }
}
```

**状态转换**：

| 状态 | 动效 | 持续时间 |
|------|------|---------|
| 鼠标悬浮 | 图标淡入（从左滑入） | 150ms |
| 鼠标离开 | 图标淡出 | 100ms |
| 点击 | 图标缩放反馈 | 100ms |

## 2.7 错误处理设计

### 话题分离错误处理

| 异常场景 | 错误类型 | 处理策略 | 用户提示 |
|---------|---------|---------|---------|
| 消息数 < 2 | 前端校验 | 阻止请求，直接提示 | "消息太少，无法分离" |
| Agent Loop 运行中 | 前端校验 | 禁用分离按钮 | — |
| LLM 未配置 | 后端 503 | 关闭动效 + 提示 | "请先配置模型" |
| LLM 调用超时 | 后端 500 | 关闭动效 + 提示 | "分析超时，请稍后重试" |
| LLM 返回格式错误 | 后端 500 | 降级处理，返回 needsSplit=false | "分析失败，请稍后重试" |
| 网络错误 | 前端 catch | 关闭动效 + 提示 | "分离失败，请检查网络" |
| localStorage 写入失败 | 前端 catch | 裁剪非活跃会话后重试 | "存储空间不足，请清理会话" |

### 赞踩反馈错误处理

| 异常场景 | 错误类型 | 处理策略 | 用户提示 |
|---------|---------|---------|---------|
| WebSocket 未连接 | 前端检测 | 反馈状态仅本地更新，不发送 | — |
| feedback_ack 未收到 | 超时 | 3s 后静默忽略（反馈已本地记录） | — |
| 后端 FeedbackCollector 不可用 | 后端错误 | 记录日志，不影响前端 UI | — |
| 重复反馈 | 前端逻辑 | 覆盖之前的反馈 | — |

### 撤销错误处理

| 异常场景 | 错误类型 | 处理策略 | 用户提示 |
|---------|---------|---------|---------|
| Agent Loop 运行中 | 前端校验 | 隐藏撤销图标 | — |
| 撤销第 1 轮 | 边界条件 | 清空所有消息，回填第一条输入 | 确认对话框提示"将清空所有对话" |
| undo_ack 未收到 | 超时 | 5s 后重试一次，仍失败则提示 | "撤销同步失败，请刷新页面" |
| 后端会话不存在 | 后端错误 | 忽略（前端已本地完成撤销） | — |
| 压缩摘要在撤销范围内 | 边界条件 | 一并移除压缩摘要消息 | — |
| localStorage 写入失败 | 前端 catch | 裁剪非活跃会话后重试 | "存储空间不足" |

## 2.8 与现有模块的集成点

### 与 FeedbackCollector 的集成

**集成接口**：`FeedbackCollector.addUserFeedback(params)`

```typescript
// 新增便捷方法（在 feedback-collector.ts 中）
interface AddUserFeedbackParams {
  /** 反馈类型 */
  feedbackType: 'user-positive' | 'user-negative'
  /** 会话 ID */
  sessionId: string
  /** 消息 ID */
  messageId: string
  /** 当前节点 ID（用于归因） */
  currentNodeId?: string
  /** 关联的 Skill ID 列表 */
  relatedSkillIds?: SkillId[]
  /** 证据描述 */
  evidence?: string
}

// FeedbackCollector 新增方法
addUserFeedback(params: AddUserFeedbackParams): void {
  const signal: FeedbackSignal = {
    type: params.feedbackType,
    source: 'explicit',
    signal: params.feedbackType === 'user-positive'
      ? 'user-approved-response'
      : 'user-rejected-response',
    confidence: 1.0,
    relatedSkillIds: params.relatedSkillIds ?? [],
    context: {
      sessionId: params.sessionId,
      turnIndex: 0, // 由收集器从日志中推断
      evidence: params.evidence ?? `用户对消息 ${params.messageId} 给予${params.feedbackType === 'user-positive' ? '正面' : '负面'}反馈`,
    },
  }
  this.addExplicit(signal)
}
```

**调用时机**：WsServer 收到 `chat:feedback` 事件时调用。

**数据流向**：
```
前端 chat:feedback → WsServer.handleMessage() → AgentLoopService.getFeedbackCollector(sessionId) → FeedbackCollector.addUserFeedback(params)
```

### 与 EvolutionOrchestrator 的集成

**集成方式**：间接集成，通过 FeedbackCollector 的信号流转。

**数据流向**：
```
FeedbackCollector.addUserFeedback()
  → signals 列表
  → 任务结束后：
    → EvolutionOrchestrator.evolve()
      → AttributionClassifier.classify(signals) — 将反馈归因到具体 Skill
      → DiagnosisEngine.diagnose(negativeSignals) — 对负反馈进行根因分析
      → PatchGenerator.generate(diagnosis) — 生成 Skill 修改建议
      → VersionManager.createVersion(patch) — 创建 Skill 新版本
      → QualityEvaluator.evaluate(patch) — 评估 Patch 质量
```

**归因映射**：
- `currentNodeId` → `interceptionPointId`（去掉 `ip-` 前缀）
- `interceptionPointId` → `mountedSkills`（从 SkillRegistryStore 查找）
- 反馈信号关联到具体的 Skill ID，归因分类器据此将反馈归因到正确的 Skill

### 与 AgentLoopService 的集成

**集成接口**：

1. **话题分离**：`AgentLoopService.getLLMClient()` — 获取 LLM 客户端用于话题识别
2. **撤销**：`AgentLoopService.updateSessionMessages(sessionId, messages)` — 更新会话消息列表
3. **反馈**：`AgentLoopService.getFeedbackCollector(sessionId)` — 获取会话关联的 FeedbackCollector

**调用时机**：

| 功能 | 调用接口 | 调用时机 |
|------|---------|---------|
| 话题分离 | `getLLMClient()` | 前端请求 `/api/chat/topic-split` 时 |
| 撤销 | `updateSessionMessages()` | 收到 `chat:undo` 事件时 |
| 反馈 | `getFeedbackCollector()` | 收到 `chat:feedback` 事件时 |

**约束**：
- `updateSessionMessages()` 需确保后续 LLM 调用不包含被撤销的消息
- `getFeedbackCollector()` 返回的实例与当前会话绑定，任务结束后 clear()
- `getLLMClient()` 可能返回 null（LLM 未配置），需在前端校验

### 与 WsServer 的集成

**新增事件处理**：

在 `WsServer.handleMessage()` 的 switch 中新增两个 case：

```typescript
case 'chat:feedback': {
  // 1. 校验字段
  const sessionId = obj.sessionId as string
  const messageId = obj.messageId as string
  const feedbackType = obj.feedbackType as 'user-positive' | 'user-negative' | null
  const currentNodeId = obj.currentNodeId as string | undefined

  // 2. 获取 FeedbackCollector
  const collector = this.agentLoopService.getFeedbackCollector(sessionId)

  // 3. 调用 addUserFeedback
  if (collector && feedbackType !== null) {
    collector.addUserFeedback({
      feedbackType,
      sessionId,
      messageId,
      currentNodeId,
    })
  }

  // 4. 发送确认
  this.send(ws, {
    type: 'chat:feedback_ack',
    data: { messageId, feedbackType, success: true },
  })
  break
}

case 'chat:undo': {
  // 1. 校验字段
  const sessionId = obj.sessionId as string
  const targetRound = obj.targetRound as number
  const removedMessageIds = obj.removedMessageIds as string[]

  // 2. 更新后端会话消息
  const currentMessages = this.agentLoopService.getSessionMessages(sessionId)
  if (currentMessages) {
    const remainingMessages = currentMessages.filter(
      (m: { id: string }) => !removedMessageIds.includes(m.id)
    )
    this.agentLoopService.updateSessionMessages(sessionId, remainingMessages)
  }

  // 3. 发送确认
  this.send(ws, {
    type: 'chat:undo_ack',
    data: { sessionId, targetRound, success: true },
  })
  break
}
```

**validateMessage() 扩展**：

```typescript
case 'chat:feedback': {
  if (typeof obj.messageId !== 'string' || obj.messageId.trim().length === 0) {
    return { valid: false, error: 'chat:feedback 消息需要非空 messageId 字段' }
  }
  if (obj.feedbackType !== null && obj.feedbackType !== 'user-positive' && obj.feedbackType !== 'user-negative') {
    return { valid: false, error: 'chat:feedback 消息的 feedbackType 必须是 user-positive、user-negative 或 null' }
  }
  break
}

case 'chat:undo': {
  if (typeof obj.targetRound !== 'number' || obj.targetRound < 1) {
    return { valid: false, error: 'chat:undo 消息需要 targetRound >= 1' }
  }
  if (!Array.isArray(obj.removedMessageIds) || obj.removedMessageIds.length === 0) {
    return { valid: false, error: 'chat:undo 消息需要非空的 removedMessageIds 数组' }
  }
  break
}
```

### 与 ChatRouter 的集成

**新增路由**：`POST /api/chat/topic-split`

```typescript
// 在 createChatRouter() 中新增
router.post('/topic-split', async (req, res) => {
  const { sessionId, messages } = req.body as TopicSplitRequest

  // 校验
  if (!messages || !Array.isArray(messages) || messages.length === 0) {
    res.status(400).json({ error: '消息列表为空', code: 'EMPTY_MESSAGES', statusCode: 400 })
    return
  }

  // 获取 LLM 客户端
  const wsServer = req.app.get('wsServer') as WsServer | undefined
  if (!wsServer) {
    res.status(503).json({ error: '服务不可用', code: 'LLM_NOT_CONFIGURED', statusCode: 503 })
    return
  }

  const llmClient = wsServer.getAgentLoopService().getLLMClient()
  if (!llmClient) {
    res.status(503).json({ error: 'LLM 未配置', code: 'LLM_NOT_CONFIGURED', statusCode: 503 })
    return
  }

  // 调用话题分离服务
  try {
    const topicSplitService = new TopicSplitService(llmClient, wsServer.getAgentLoopService().getLLMStatus().model)
    const result = await topicSplitService.split({ sessionId, messages })
    res.json(result)
  } catch (error) {
    logger.error('话题分离失败:', error)
    const message = error instanceof Error ? error.message : String(error)
    res.status(500).json({ error: message, code: 'LLM_CALL_FAILED', statusCode: 500 })
  }
})
```

### 与 WsClient 的集成

**新增方法**：

```typescript
// ws-client.ts 新增

/** 发送赞/踩反馈 */
sendFeedback(data: FeedbackEventData): void {
  this.send('chat:feedback', data)
}

/** 发送撤销通知 */
sendUndo(data: UndoEventData): void {
  this.send('chat:undo', data)
}

/** 话题分离（REST API） */
async topicSplit(data: TopicSplitRequest): Promise<TopicSplitResult> {
  const res = await fetch('/api/chat/topic-split', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  })
  return safeJsonParse<TopicSplitResult>(res, '/api/chat/topic-split')
}
```