# 聊天交互与会话管理功能 — 实现计划

> 生成时间：2026-07-12
> 项目：EvoForge (skill-canvas)
> 范围：话题分离 / 赞踩反馈 / 撤销功能

---

## 1. 功能概述

### 1.1 话题分离

在对话框右下角新增"分离"图标入口。点击后，调用 LLM 分析当前会话消息，识别出不同话题，将当前会话拆分为 1~N 个独立新会话。每个新会话仅保留与该话题相关的上下文，标题自动重命名并添加"话题分离"专属图标标识。若话题统一，提示"无需分离"。分离过程中需展示与 LLM 处理时间动态匹配的动效。

### 1.2 赞踩反馈

在对话框右下角新增"赞"与"踩"图标入口。用户点击后，将显式反馈信号（`user-positive` / `user-negative`）通过 WebSocket 发送到后端 FeedbackCollector，纳入进化引擎的反馈收集→归因→诊断→Patch 流程，辅助优化 harness、skill 及节点模块。

### 1.3 撤销功能

在每个用户对话气泡左侧，鼠标悬浮时显示"撤销"图标。点击后链式回退至该轮输入前的状态，被撤销的用户输入回填至输入框。撤销操作为链式回退：若在第 3 轮执行撤销，则第 3~6 轮所有内容均被撤回，LLM 上下文严格回溯至第 2 轮输出状态。

---

## 2. 实现策略

### 2.1 话题分离

#### 实现路径

1. **前端**：在 ChatPanel 输入区域右下角（发送按钮旁）新增"分离"图标按钮
2. **话题识别**：调用后端 API `/api/chat/topic-split`，由后端 LLM 分析消息列表并返回话题分类结果
3. **会话拆分**：前端根据返回的话题分类，创建新 ChatSession 对象，将对应消息分配到新会话
4. **动效**：分离过程中展示全屏半透明遮罩 + 居中进度指示器 + 状态文字，动效持续到后端返回结果

#### 涉及文件

| 文件 | 变更类型 | 说明 |
|------|---------|------|
| `web/src/components/ChatPanel.tsx` | 修改 | 新增分离按钮、分离动效组件、分离逻辑 |
| `web/src/types/index.ts` | 修改 | 新增 `TopicSplitResult` 类型 |
| `web/src/services/ws-client.ts` | 修改 | 新增 `topicSplit()` 方法 |
| `src/server/routes/chat.ts` | 修改 | 新增 `POST /api/chat/topic-split` 端点 |
| `src/server/services/topic-split-service.ts` | 新增 | 话题分离服务（调用 LLM 分析话题） |

#### 关键技术点

- **话题识别 Prompt**：构造结构化 prompt，将消息列表格式化为 `{role}: {content}` 序列，要求 LLM 返回 JSON 格式的话题分类
- **消息归属判定**：每条消息归属到唯一话题（按用户消息分组，assistant 回复跟随用户消息的话题）
- **压缩摘要处理**：若会话中存在 `isCompressionSummary` 消息，需将其分配到对应话题或作为共享上下文
- **动效实现**：使用 CSS `@keyframes` + React state 控制遮罩显隐，进度指示器使用 `loading-spin` 类名（项目已有）

### 2.2 赞踩反馈

#### 实现路径

1. **前端**：在 ChatPanel 输入区域右下角新增"赞""踩"图标按钮，点击后高亮当前选择
2. **反馈发送**：通过 WebSocket 发送 `chat:feedback` 事件，携带 `sessionId`、`messageId`、`feedbackType`
3. **后端接收**：WebSocket 服务器监听 `chat:feedback` 事件，调用 `FeedbackCollector.addExplicit()` 写入反馈信号
4. **进化流转**：反馈信号进入 `evolution/feedback/` → `evolution/attribution/` → `evolution/diagnosis/` → `evolution/patch/` 流程

#### 涉及文件

| 文件 | 变更类型 | 说明 |
|------|---------|------|
| `web/src/components/ChatPanel.tsx` | 修改 | 新增赞踩按钮、反馈状态管理 |
| `web/src/types/index.ts` | 修改 | 新增 `FeedbackAction` 类型 |
| `web/src/services/ws-client.ts` | 修改 | 新增 `sendFeedback()` 方法 |
| `web/src/store/useFlowStore.ts` | 修改 | 新增 `messageFeedbacks` 状态 |
| `src/server/websocket.ts` | 修改 | 监听 `chat:feedback` 事件 |
| `src/evolution/feedback/feedback-collector.ts` | 修改 | 新增 `addUserFeedback()` 便捷方法 |

#### 关键技术点

- **反馈粒度**：每条 assistant 消息可独立赞/踩，状态存储在 `messageFeedbacks: Record<string, 'positive' | 'negative' | null>`
- **反馈信号构造**：构造 `FeedbackSignal` 对象，`type` 为 `user-positive` 或 `user-negative`，`source` 为 `explicit`，`confidence` 为 1.0（用户显式反馈置信度最高）
- **关联 Skill 归因**：反馈信号需携带 `currentNodeId`（从 ChatMessage 中获取），以便归因分类器将反馈关联到具体拦截点 Skill
- **防重复**：同一条消息只能赞或踩，切换时覆盖之前的选择

### 2.3 撤销功能

#### 实现路径

1. **前端**：在 `MessageItem` 组件中，用户消息气泡左侧添加悬浮"撤销"图标
2. **链式回退**：点击后，计算从该轮到会话末尾的所有消息，移除并回填用户输入
3. **状态同步**：更新 `useFlowStore.messages`、`sessions` 及 localStorage
4. **后端通知**：通过 WebSocket 发送 `chat:undo` 事件，后端更新会话上下文状态

#### 涉及文件

| 文件 | 变更类型 | 说明 |
|------|---------|------|
| `web/src/components/ChatPanel.tsx` | 修改 | MessageItem 新增撤销图标、撤销逻辑 |
| `web/src/types/index.ts` | 修改 | ChatMessage 新增 `roundIndex` 字段 |
| `web/src/store/useFlowStore.ts` | 修改 | 新增 `undoToRound()` action |
| `web/src/services/ws-client.ts` | 修改 | 新增 `sendUndo()` 方法 |
| `src/server/websocket.ts` | 修改 | 监听 `chat:undo` 事件 |
| `src/server/routes/chat.ts` | 修改 | 新增 `POST /api/chat/undo` 端点 |

#### 关键技术点

- **轮次索引**：为每条消息计算 `roundIndex`（用户消息 + 对应 assistant 回复 = 1 轮），用于链式回退定位
- **消息对识别**：用户消息的 `roundIndex` = 其在用户消息序列中的位置（1-based），assistant 消息跟随前一条用户消息的 `roundIndex`
- **链式回退**：撤销第 N 轮时，移除所有 `roundIndex >= N` 的消息，将第 N 轮的用户输入回填到输入框
- **后端上下文同步**：撤销后需通知后端更新会话的上下文窗口，确保后续 LLM 调用不包含被撤销的内容
- **压缩边界处理**：若撤销跨越压缩边界（`compressionBoundary`），需同时移除压缩摘要消息

---

## 3. 数据模型变更

### 3.1 前端类型变更（`web/src/types/index.ts`）

```typescript
// ===== 新增：话题分离结果 =====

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

// ===== 新增：反馈动作 =====

/** 用户反馈类型 */
export type FeedbackAction = 'positive' | 'negative' | null

// ===== ChatMessage 扩展 =====

export interface ChatMessage {
  // ... 现有字段保持不变 ...

  /** 轮次索引（1-based，用户消息 + 对应 assistant 回复 = 1 轮） */
  roundIndex?: number
}
```

### 3.2 ChatSession 扩展（`web/src/components/ChatPanel.tsx`）

```typescript
interface ChatSession {
  id: string
  label: string
  messages: ChatMessage[]
  /** 是否为话题分离产生的会话 */
  isTopicSplit?: boolean
  /** 话题分离来源会话 ID */
  splitFromSessionId?: string
}
```

### 3.3 后端类型变更（`src/types/feedback.ts`）

无需变更。现有 `FeedbackType` 已包含 `'user-positive'` 和 `'user-negative'`，`FeedbackSignal` 结构已满足需求。

### 3.4 后端新增类型

```typescript
// src/types/chat.ts（新增文件）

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
  /** 撤销到的目标轮次（1-based，撤销第 N 轮时传入 N） */
  targetRound: number
  /** 被撤销的消息 ID 列表 */
  removedMessageIds: string[]
}
```

---

## 4. API 设计

### 4.1 话题分离

```
POST /api/chat/topic-split
```

**请求体**：
```json
{
  "sessionId": "session-1",
  "messages": [
    { "id": "msg-1", "role": "user", "content": "..." },
    { "id": "msg-2", "role": "assistant", "content": "..." }
  ]
}
```

**响应体**：
```json
{
  "needsSplit": true,
  "topics": [
    {
      "topicName": "代码重构",
      "messageIds": ["msg-1", "msg-2", "msg-5", "msg-6"],
      "summary": "讨论了代码重构的最佳实践"
    },
    {
      "topicName": "性能优化",
      "messageIds": ["msg-3", "msg-4"],
      "summary": "探讨了性能优化策略"
    }
  ]
}
```

**错误响应**：
```json
{
  "error": "消息列表为空",
  "code": "EMPTY_MESSAGES",
  "statusCode": 400
}
```

### 4.2 反馈提交

```
WebSocket 事件: chat:feedback
```

**发送数据**：
```json
{
  "sessionId": "session-1",
  "messageId": "msg-2",
  "feedbackType": "user-positive",
  "currentNodeId": "ip-output"
}
```

**服务端确认**：
```json
{
  "type": "chat:feedback_ack",
  "messageId": "msg-2",
  "feedbackType": "user-positive",
  "success": true
}
```

### 4.3 撤销

```
WebSocket 事件: chat:undo
```

**发送数据**：
```json
{
  "sessionId": "session-1",
  "targetRound": 3,
  "removedMessageIds": ["msg-5", "msg-6", "msg-7", "msg-8"]
}
```

**服务端确认**：
```json
{
  "type": "chat:undo_ack",
  "sessionId": "session-1",
  "targetRound": 3,
  "success": true
}
```

**REST 备选**（用于非 WebSocket 场景）：
```
POST /api/chat/undo
```

**请求体**：
```json
{
  "sessionId": "session-1",
  "targetRound": 3,
  "removedMessageIds": ["msg-5", "msg-6", "msg-7", "msg-8"]
}
```

---

## 5. 状态管理变更

### 5.1 useFlowStore 新增状态与 actions

```typescript
interface FlowStore {
  // ... 现有字段保持不变 ...

  // ===== 新增：消息反馈 =====

  /** 消息反馈映射（messageId → 'positive' | 'negative' | null） */
  messageFeedbacks: Record<string, FeedbackAction>
  /** 设置消息反馈 */
  setMessageFeedback: (messageId: string, feedback: FeedbackAction) => void

  // ===== 新增：话题分离状态 =====

  /** 话题分离进行中 */
  isTopicSplitting: boolean
  /** 设置话题分离状态 */
  setTopicSplitting: (splitting: boolean) => void

  // ===== 新增：撤销 =====

  /** 撤销到指定轮次（链式回退） */
  undoToRound: (targetRound: number) => void
}
```

### 5.2 ChatPanel 本地状态新增

```typescript
// ChatPanel 组件内新增状态
const [isTopicSplitting, setIsTopicSplitting] = useState(false)
const [topicSplitProgress, setTopicSplitProgress] = useState<string>('')
```

### 5.3 持久化策略

| 数据 | 存储位置 | 说明 |
|------|---------|------|
| `messageFeedbacks` | 不持久化 | 反馈已发送到后端，前端仅维护当前会话的 UI 状态 |
| `ChatSession.isTopicSplit` | localStorage（随 sessions） | 标识话题分离产生的会话 |
| 撤销后消息 | localStorage（随 sessions） | 撤销后直接更新 sessions 并保存 |

---

## 6. 交互流程

### 6.1 话题分离交互时序

```
用户点击"分离"图标
  │
  ├─ 检查：当前会话消息数 < 2？
  │    └─ 是 → 提示"消息太少，无法分离"
  │
  ├─ 检查：Agent Loop 正在运行？
  │    └─ 是 → 提示"请等待当前任务完成"
  │
  ├─ 显示分离动效（半透明遮罩 + 进度指示器 + "正在分析话题..."）
  │
  ├─ 调用 POST /api/chat/topic-split
  │    │
  │    ├─ 后端构造话题识别 Prompt
  │    ├─ 调用 LLM 分析
  │    ├─ 解析 LLM 返回的 JSON
  │    └─ 返回 TopicSplitResult
  │
  ├─ 收到响应
  │    │
  │    ├─ needsSplit === false？
  │    │    └─ 提示"话题统一，无需分离" + 关闭动效
  │    │
  │    ├─ needsSplit === true && topics.length === 1？
  │    │    └─ 提示"话题统一，无需分离" + 关闭动效
  │    │
  │    └─ needsSplit === true && topics.length >= 2？
  │         ├─ 更新动效文字："正在创建新会话..."
  │         ├─ 遍历 topics，为每个话题创建新 ChatSession
  │         │    ├─ id: `session-split-${Date.now()}-${i}`
  │         │    ├─ label: `🔀 ${topic.topicName}`
  │         │    ├─ messages: 按 messageIds 筛选
  │         │    └─ isTopicSplit: true
  │         ├─ 原会话保留（不删除）
  │         ├─ 切换到第一个新会话
  │         ├─ 保存到 localStorage
  │         └─ 关闭动效
  │
  └─ 异常处理
       ├─ 网络错误 → 提示"分离失败，请检查网络" + 关闭动效
       └─ LLM 返回格式错误 → 提示"分析失败，请稍后重试" + 关闭动效
```

### 6.2 赞踩反馈交互时序

```
用户在 assistant 消息旁看到赞/踩图标
  │
  ├─ 点击"赞"图标
  │    ├─ 高亮"赞"图标（绿色），取消"踩"高亮
  │    ├─ 更新 messageFeedbacks[messageId] = 'positive'
  │    ├─ 构造 FeedbackSignal：
  │    │    ├─ type: 'user-positive'
  │    │    ├─ source: 'explicit'
  │    │    ├─ signal: 'user-approved-response'
  │    │    ├─ confidence: 1.0
  │    │    ├─ relatedSkillIds: [从消息的 currentNodeId 推导]
  │    │    └─ context: { sessionId, turnIndex, evidence }
  │    ├─ 通过 WebSocket 发送 chat:feedback 事件
  │    └─ 收到 chat:feedback_ack 确认
  │
  ├─ 点击"踩"图标
  │    ├─ 高亮"踩"图标（红色），取消"赞"高亮
  │    ├─ 更新 messageFeedbacks[messageId] = 'negative'
  │    ├─ 构造 FeedbackSignal：
  │    │    ├─ type: 'user-negative'
  │    │    ├─ source: 'explicit'
  │    │    ├─ signal: 'user-rejected-response'
  │    │    ├─ confidence: 1.0
  │    │    ├─ relatedSkillIds: [从消息的 currentNodeId 推导]
  │    │    └─ context: { sessionId, turnIndex, evidence }
  │    ├─ 通过 WebSocket 发送 chat:feedback 事件
  │    └─ 收到 chat:feedback_ack 确认
  │
  └─ 再次点击已选中的图标
       ├─ 取消选择（恢复未反馈状态）
       ├─ 更新 messageFeedbacks[messageId] = null
       └─ 发送 chat:feedback 事件（feedbackType: null，表示取消）
```

### 6.3 撤销功能交互时序

```
用户鼠标悬浮在用户消息气泡左侧
  │
  ├─ 显示"撤销"图标（带 tooltip："撤销此轮及后续对话"）
  │
  ├─ 用户点击"撤销"图标
  │    │
  │    ├─ 计算该消息的 roundIndex（假设为 N）
  │    │
  │    ├─ 确认对话框："确定撤销第 N 轮及之后的所有对话？"
  │    │    ├─ 取消 → 关闭对话框
  │    │    └─ 确认 → 继续
  │    │
  │    ├─ 收集所有 roundIndex >= N 的消息 ID
  │    │
  │    ├─ 提取第 N 轮用户消息的 content，回填到输入框
  │    │
  │    ├─ 从 messages 中移除所有 roundIndex >= N 的消息
  │    │
  │    ├─ 更新 useFlowStore.messages
  │    │
  │    ├─ 更新 sessions 和 localStorage
  │    │
  │    ├─ 通过 WebSocket 发送 chat:undo 事件
  │    │    ├─ sessionId
  │    │    ├─ targetRound: N
  │    │    └─ removedMessageIds
  │    │
  │    └─ 收到 chat:undo_ack 确认
  │         └─ 后端更新会话上下文窗口
  │
  └─ 特殊情况
       ├─ 撤销第 1 轮 → 清空所有消息，输入框回填第一条用户输入
       ├─ Agent Loop 运行中 → 禁用撤销按钮
       └─ 撤销跨越压缩边界 → 同时移除压缩摘要消息
```

---

## 7. 适用场景与优缺点分析

### 7.1 话题分离

| 维度 | 分析 |
|------|------|
| **适用场景** | 1. 长对话中混合了多个不相关话题（如先讨论架构，后讨论部署）<br>2. 用户希望将不同话题的上下文隔离，避免 LLM 上下文污染<br>3. 用户希望对不同话题分别继续深入讨论 |
| **优势** | 1. 减少上下文噪音，提升后续 LLM 回复质量<br>2. 会话管理更清晰，便于回顾特定话题<br>3. 话题分离后的新会话可独立进化反馈 |
| **劣势** | 1. 依赖 LLM 识别话题，可能存在误判（如关联话题被错误拆分）<br>2. 分离后原会话仍保留，可能造成信息冗余<br>3. 跨话题引用的上下文在分离后会丢失<br>4. LLM 调用增加延迟和成本 |
| **缓解措施** | 1. 提供手动调整话题归属的能力（后续迭代）<br>2. 分离前预览话题分组，用户确认后再执行<br>3. 在新会话中添加"源自会话 X"的上下文提示 |

### 7.2 赞踩反馈

| 维度 | 分析 |
|------|------|
| **适用场景** | 1. 用户对 LLM 回复质量有明确判断时，快速提供反馈<br>2. 收集大量用户反馈数据，用于 Skill 进化<br>3. 识别高频负面反馈的 Skill，优先优化 |
| **优势** | 1. 反馈收集成本低（一键操作），用户参与门槛低<br>2. 直接对接现有 FeedbackCollector + 进化引擎，无需额外管道<br>3. 显式反馈置信度高（confidence=1.0），进化引擎优先处理<br>4. 可按 currentNodeId 归因到具体拦截点 Skill |
| **劣势** | 1. 反馈粒度粗（仅正/负），缺乏具体原因<br>2. 用户可能随意点击，引入噪声反馈<br>3. 赞踩比例可能严重失衡（用户更倾向于踩）<br>4. 无法区分"内容错误"和"格式不佳"等不同类型的负面反馈 |
| **缓解措施** | 1. 后续迭代增加可选的反馈原因标签（如"事实错误""格式不佳""不完整"）<br>2. 进化引擎对显式反馈设置最低置信度阈值，过滤噪声<br>3. 统计赞踩比例，对异常比例进行降权处理<br>4. 在归因分类中结合隐式反馈交叉验证 |

**反馈数据流转机制**：

```
用户点击赞/踩
  → WebSocket chat:feedback 事件
  → 后端 WebSocket handler
  → FeedbackCollector.addExplicit(signal)
  → FeedbackSignal 存入 signals 列表
  → 任务结束后：
      → 归因分类器（AttributionClassifier）
        → 将反馈归因到具体 Skill（通过 currentNodeId → interceptionPointId → mountedSkills）
      → 失败诊断器（DiagnosisEngine）
        → 对负反馈进行根因分析
      → Patch 生成器（PatchGenerator）
        → 生成 Skill 修改建议
      → 版本管理（VersionManager）
        → 创建 Skill 新版本
      → 质量评估（QualityEvaluator）
        → 评估 Patch 质量
```

**对 harness/skill/节点模块的优化路径**：

| 模块 | 优化路径 |
|------|---------|
| **Harness** | 负反馈触发进化流程 → 诊断 harness 配置问题 → 生成 Patch 调整参数（如 maxIterations、learningRate） |
| **Skill** | 负反馈归因到具体 Skill → 诊断 Skill prompt/规则/脚本缺陷 → 生成 Patch 修改 Skill 内容 |
| **节点** | 负反馈归因到拦截点 → 诊断节点配置问题 → 调整 mountedSkills 组合或参数 |

### 7.3 撤销功能

| 维度 | 分析 |
|------|------|
| **适用场景** | 1. 用户输入了错误的问题，希望重新提问<br>2. LLM 回复偏离预期，用户希望从某个节点重新开始<br>3. 用户希望调整提问方式，获得不同的回复 |
| **优势** | 1. 提供安全的回退机制，降低用户试错成本<br>2. 链式回退保证上下文一致性，避免部分撤销导致的状态混乱<br>3. 输入回填功能减少用户重新输入的工作量<br>4. 后端上下文同步确保后续 LLM 调用不受撤销内容影响 |
| **劣势** | 1. 链式回退可能丢失大量有效对话（如撤销第 2 轮会丢失 2~6 轮所有内容）<br>2. 撤销操作不可逆（除非用户手动重新输入）<br>3. 跨压缩边界的撤销逻辑复杂<br>4. 后端上下文同步可能存在延迟，导致短暂的上下文不一致 |
| **缓解措施** | 1. 撤销前显示确认对话框，明确提示将丢失的轮次数<br>2. 考虑后续迭代增加"撤销的撤销"（redo）功能<br>3. 被撤销的消息可暂存到 IndexedDB，支持恢复<br>4. 后端收到 undo 事件后立即更新上下文，同步返回确认 |

---

## 8. 验收标准

### 8.1 话题分离

| 编号 | 验收条件 | 验证方式 |
|------|---------|---------|
| TS-01 | 对话框右下角显示"分离"图标按钮（Scissors 或 ArrowsSplit 图标） | 视觉检查 |
| TS-02 | 点击分离按钮后，显示全屏半透明遮罩 + 进度指示器 + "正在分析话题..."文字 | 视觉检查 |
| TS-03 | 分离动效在 LLM 返回结果后立即关闭 | 计时验证 |
| TS-04 | 多话题会话分离后，生成 2+ 个新会话，每个会话标题格式为 `🔀 {话题名}` | 功能测试 |
| TS-05 | 新会话仅包含对应话题的消息，原会话不受影响 | 数据验证 |
| TS-06 | 话题统一的会话，点击分离后提示"话题统一，无需分离" | 功能测试 |
| TS-07 | 消息数 < 2 时，分离按钮禁用或提示 | 功能测试 |
| TS-08 | Agent Loop 运行中时，分离按钮禁用 | 功能测试 |
| TS-09 | 分离失败时（网络错误/LLM 错误），显示错误提示并关闭动效 | 异常测试 |
| TS-10 | 新会话在 SessionPickerPanel 中显示"🔀"图标标识 | 视觉检查 |
| TS-11 | 分离后自动切换到第一个新会话 | 功能测试 |
| TS-12 | 分离动效期间，按钮变为禁用状态，防止重复操作 | 功能测试 |

### 8.2 赞踩反馈

| 编号 | 验收条件 | 验证方式 |
|------|---------|---------|
| FB-01 | 对话框右下角显示"赞"（ThumbsUp）和"踩"（ThumbsDown）图标按钮 | 视觉检查 |
| FB-02 | 点击"赞"后，图标高亮为绿色，"踩"图标取消高亮 | 视觉检查 |
| FB-03 | 点击"踩"后，图标高亮为红色，"赞"图标取消高亮 | 视觉检查 |
| FB-04 | 再次点击已选中的图标，取消反馈状态 | 功能测试 |
| FB-05 | 反馈发送后，后端 FeedbackCollector 收到 `user-positive` 或 `user-negative` 信号 | 后端日志验证 |
| FB-06 | 反馈信号包含正确的 sessionId、messageId、currentNodeId | 数据验证 |
| FB-07 | 反馈信号 confidence 为 1.0，source 为 'explicit' | 数据验证 |
| FB-08 | WebSocket 收到 `chat:feedback_ack` 确认 | 网络面板验证 |
| FB-09 | Agent Loop 运行中时，赞踩按钮仍可用（反馈针对已完成的消息） | 功能测试 |
| FB-10 | 反馈状态不持久化（刷新页面后重置） | 功能测试 |

### 8.3 撤销功能

| 编号 | 验收条件 | 验证方式 |
|------|---------|---------|
| UN-01 | 用户消息气泡左侧，鼠标悬浮时显示"撤销"图标 | 视觉检查 |
| UN-02 | 非悬浮状态下，撤销图标不显示 | 视觉检查 |
| UN-03 | 点击撤销后，显示确认对话框，提示将丢失的轮次数 | 功能测试 |
| UN-04 | 确认撤销后，第 N 轮及之后的所有消息被移除 | 数据验证 |
| UN-05 | 被撤销的用户输入内容回填到输入框 | 功能测试 |
| UN-06 | 撤销后 useFlowStore.messages 正确更新 | 状态验证 |
| UN-07 | 撤销后 sessions 和 localStorage 正确更新 | 持久化验证 |
| UN-08 | WebSocket 发送 `chat:undo` 事件，后端收到并确认 | 网络面板验证 |
| UN-09 | 撤销第 1 轮时，所有消息清空，第一条用户输入回填 | 边界测试 |
| UN-10 | Agent Loop 运行中时，撤销图标不显示 | 功能测试 |
| UN-11 | assistant 消息气泡不显示撤销图标 | 视觉检查 |
| UN-12 | 撤销后后续 LLM 调用不包含被撤销的内容 | 集成测试 |
| UN-13 | 压缩摘要消息在撤销范围内时被正确移除 | 边界测试 |

---

## 9. 实现步骤与依赖关系

### Phase 1：基础设施（3 项功能共享）

1. **扩展 ChatMessage 类型**：新增 `roundIndex` 字段
2. **扩展 ChatSession 类型**：新增 `isTopicSplit`、`splitFromSessionId` 字段
3. **新增前端类型**：`TopicSplitResult`、`TopicGroup`、`FeedbackAction`
4. **新增后端类型**：`TopicSplitRequest`、`UndoRequest`（`src/types/chat.ts`）

### Phase 2：赞踩反馈（最简单，先行实现）

5. **useFlowStore 新增**：`messageFeedbacks` 状态 + `setMessageFeedback` action
6. **ChatPanel 新增**：赞踩按钮组件 + 反馈逻辑
7. **ws-client 新增**：`sendFeedback()` 方法
8. **后端 WebSocket**：监听 `chat:feedback` 事件 + 调用 `FeedbackCollector.addExplicit()`
9. **FeedbackCollector 扩展**：新增 `addUserFeedback()` 便捷方法

### Phase 3：撤销功能

10. **消息轮次计算**：在 ChatPanel 中实现 `computeRoundIndices()` 工具函数
11. **MessageItem 扩展**：新增悬浮撤销图标 + 确认对话框
12. **useFlowStore 新增**：`undoToRound()` action
13. **ws-client 新增**：`sendUndo()` 方法
14. **后端 WebSocket**：监听 `chat:undo` 事件 + 更新会话上下文

### Phase 4：话题分离（最复杂，最后实现）

15. **后端新增**：`topic-split-service.ts`（LLM 话题识别服务）
16. **后端路由新增**：`POST /api/chat/topic-split`
17. **ChatPanel 新增**：分离按钮 + 分离动效组件（SplitOverlay）
18. **会话拆分逻辑**：根据 TopicSplitResult 创建新 ChatSession
19. **SessionPickerPanel 扩展**：显示话题分离图标标识

### 依赖关系

```
Phase 1（基础设施）→ Phase 2（赞踩）→ Phase 3（撤销）→ Phase 4（话题分离）
```

Phase 2/3/4 之间无强依赖，但建议按复杂度递增顺序实现，确保基础设施稳定。

---

## 10. 风险评估

| 风险 | 等级 | 缓解措施 |
|------|------|---------|
| 话题分离 LLM 返回格式不稳定 | 🟡 中 | 使用结构化输出（JSON mode）+ 严格校验 + 降级提示 |
| 撤销后后端上下文不同步 | 🟡 中 | WebSocket 同步 + 确认机制 + 超时重试 |
| 赞踩反馈噪声影响进化质量 | 🟢 低 | 进化引擎设置置信度阈值 + 交叉验证 |
| ChatPanel.tsx 代码量膨胀（已 1894 行） | 🟡 中 | 将新功能抽取为独立子组件（SplitOverlay、FeedbackButtons、UndoButton） |
| localStorage 容量限制 | 🟢 低 | 话题分离后原会话保留，但可后续清理；撤销直接修改 sessions |
| 跨压缩边界撤销逻辑复杂 | 🟡 中 | 撤销时检测 compressionBoundary，确保摘要消息一并移除 |

---

## 11. 代码组织建议

为避免 ChatPanel.tsx 进一步膨胀，建议将新增功能抽取为以下独立组件：

```
web/src/components/chat/
├── SplitOverlay.tsx          # 话题分离动效遮罩
├── FeedbackButtons.tsx       # 赞踩反馈按钮组
├── UndoButton.tsx            # 撤销按钮（嵌入 MessageItem）
├── UndoConfirmDialog.tsx     # 撤销确认对话框
└── topic-split-utils.ts      # 话题分离工具函数
```

同时将 ChatPanel.tsx 中的 `ChatSession`、`SessionStore` 类型移至 `web/src/types/index.ts` 统一管理。