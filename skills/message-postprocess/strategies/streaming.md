# 流式管道控制策略

## 来源
- 源码文件：src/skills/message-postprocess.ts, src/engine/agent-loop.ts
- 关键函数：execute(), trimMessages(), loadParams()

## 核心逻辑

流式管道控制管理消息从 LLM 响应到用户呈现的完整流转过程。在 skill-canvas 中，流式管道保持直连通道，绕过工作流节点，确保低延迟的实时输出体验。

### 流式管道架构

```
SSE 解析 → 内容块累积 → yield 控制 → 前端渲染
```

管道是直连通道，不经过工作流节点处理。这意味着：
- 流式输出不受 Skill Compose 步骤的影响
- 内容块一旦 yield 就直接推送到前端
- 后处理（格式化、过滤、折叠）在 yield 之前完成

### SSE 解析

服务端推送事件（Server-Sent Events）解析阶段：
- 接收 LLM API 的流式响应
- 解析 SSE 事件格式（`data: {...}\n\n`）
- 提取内容块（text/thinking/tool_use/tool_result）
- 处理流结束标记（`data: [DONE]`）

### 内容块累积

将流式内容块累积为完整内容：
- text 块：累积文本片段，直到收到完整文本
- thinking 块：累积思考过程文本
- tool_use 块：累积工具调用参数（可能是分片传输的 JSON）
- tool_result 块：累积工具执行结果

### Yield 控制逻辑

按内容块类型决定何时 yield：

| 内容块类型 | Yield 时机 | 说明 |
|-----------|-----------|------|
| text | 累积到完整段落或达到缓冲阈值 | 避免逐字符 yield 导致渲染抖动 |
| thinking | 累积到完整思考段落 | 思考过程通常较长，分批 yield |
| tool_use | 完整工具调用构建完成 | 必须等参数完整才能 yield |
| tool_result | 完整结果接收完成 | 必须等结果完整才能 yield |

### 缓冲区管理

SKILL.md 定义的流式控制参数：

| 参数 | 默认值 | 说明 |
|------|--------|------|
| sseBufferSize | 4096 | SSE 缓冲区大小（字节） |
| yieldOnCompleteBlock | true | 完整内容块时 yield |
| yieldInterval | 50 | yield 间隔（毫秒） |
| maxBufferBeforeYield | 1024 | yield 前最大缓冲（字节） |

缓冲区管理策略：
1. 内容块累积到 `maxBufferBeforeYield` 字节时强制 yield
2. 完整内容块接收完成且 `yieldOnCompleteBlock = true` 时 yield
3. 距离上次 yield 超过 `yieldInterval` 毫秒时 yield
4. SSE 缓冲区超过 `sseBufferSize` 时清理已处理数据

### 消息裁剪

当消息总数超过 `maxMessages`（默认 200）时，执行裁剪：

1. 分离 `system` 消息和对话消息
2. 始终保留 `system` 消息
3. 保留最近的对话消息（`keepCount = maxMessages - systemMessages.length`）
4. 添加裁剪标记：`[N 条早期消息已被裁剪]`（以 system 角色插入）
5. 最终顺序：`[system 消息] + [裁剪标记] + [最近的对话消息]`

### 后处理在流式管道中的位置

后处理步骤在 yield 之前执行：
1. 分组 tool_use + tool_result → 关联配对
2. 折叠连续操作 → 合并连续相同工具调用
3. 过滤敏感信息 → 替换 API key/密码等
4. 裁剪超限消息 → 保留最近消息

## 关键参数
- sseBufferSize: number  # SSE 缓冲区大小（默认 4096）
- yieldOnCompleteBlock: boolean  # 完整内容块时 yield（默认 true）
- yieldInterval: number  # yield 间隔毫秒（默认 50）
- maxBufferBeforeYield: number  # yield 前最大缓冲字节（默认 1024）
- maxMessages: number  # 最大消息条数（默认 200）

## 失败模式
- SSE 连接中断 → 累积的内容块可能不完整，需要处理部分内容
- 缓冲区溢出 → 强制 yield 当前累积内容，可能导致渲染不完整
- 消息裁剪丢失关键上下文 → 始终保留 system 消息，裁剪标记提示用户
- yield 间隔过短 → 前端渲染压力过大，可能导致界面卡顿
- yield 间隔过长 → 用户感知延迟，体验不佳