# 压缩触发例外策略

## 来源
- 源码文件：skills/cache-guard/enforce.py
- 关键函数：enforce()
- 外部参考：hermes-agent/AGENTS.md（缓存经济学规则："the one exception is context compression"）、learn-claude-code/s08_context_compact（压缩管线机制）

## 核心逻辑
压缩触发是系统提示词前缀变更的唯一合法触发器。当上下文压缩发生时，系统提示词可能需要更新（如注入压缩摘要、调整 token 预算等），这种变更是被允许的，且需要同步更新缓存以避免后续轮次误判。

### 压缩触发检测

压缩触发的检测有两个来源，按优先级依次检查：

**1. 显式参数触发（triggeredByCompaction）**：
- 从 `params.triggeredByCompaction` 读取布尔值
- 由上游管道（如 context-pipeline）在检测到压缩时显式注入
- 值为 `true` 时直接判定为压缩触发

**2. 管道状态注入检测**：
- 当 `triggeredByCompaction` 为 `false` 时，进一步检查管道状态
- 从 `params.pipelineState["context-pipeline"]` 读取管道状态
- 条件：`context-pipeline.decision === "modify"` 且 `params.compactionActions` 中存在 `type === "autocompact"` 的条目
- 满足条件时，将 `triggeredByCompaction` 置为 `true`

### 压缩触发后的处理

当确认是压缩触发时：

1. 更新缓存数据：
   - `prompt_hash`：更新为当前系统提示词的哈希
   - `created_at`：更新为当前日期
   - `turn_count`：更新为当前轮次索引
   - `cached_prompt_prefix`：更新为当前提示词前 1000 字符
   - `cached_prompt`：更新为当前完整系统提示词
2. 写入缓存文件
3. 返回 `decision: 'pass'`，附带原因说明："压缩触发系统提示词变更，已更新缓存"

### 设计依据

Hermes Agent 的缓存经济学规则明确指出：

> "Per-conversation prompt caching is sacred. A long-lived conversation reuses a cached prefix every turn. Anything that mutates past context, swaps toolsets, or rebuilds the system prompt mid-conversation invalidates that cache and multiplies the user's cost. We do not do it (the one exception is context compression)."

压缩是唯一例外的原因：
- 压缩是系统主动触发的上下文管理行为，不是意外的缓存破坏
- 压缩后系统提示词必须更新（如注入压缩摘要、调整 token 预算指示等）
- 不更新缓存会导致后续轮次将合法的压缩后提示词误判为非法变更

### 与压缩管线的协作

压缩触发检测与 context-pipeline 的协作模式：
- `context-pipeline` 在 preprocess 阶段执行压缩决策
- 压缩决策通过 `pipelineState` 传递给后续阶段的 Skill
- `cache-guard` 在 `orderInPhase: -1`（最早执行）的 preprocess 阶段运行，可能先于压缩决策
- 因此需要同时支持显式参数和管道状态注入两种检测方式

## 关键参数
- triggeredByCompaction: bool  # 显式压缩触发标志，由上游管道注入
- pipelineState: dict  # 管道状态字典，包含各管道组件的决策结果
- context-pipeline.decision: str  # context-pipeline 的决策结果，"modify" 表示触发了压缩
- compactionActions: list[dict]  # 压缩动作列表，每项包含 type 字段
- compactionActions[].type: str  # 压缩动作类型，"autocompact" 表示自动压缩
- strictMode: bool  # 严格模式开关（压缩触发在严格模式下同样允许）

## 失败模式
- 压缩触发时未更新缓存，导致后续轮次误判为非法变更 → 压缩触发后必须同步更新缓存
- 管道状态注入的压缩触发检测条件过严，漏判合法压缩 → 同时检查 decision 和 compactionActions
- compactionActions 为空列表但实际发生了压缩 → 依赖 triggeredByCompaction 显式参数兜底
- 压缩触发后缓存写入失败 → 后续轮次走缓存丢失路径，丧失压缩后的校验基准
- 非压缩场景误设置 triggeredByCompaction=true → 绕过缓存保护，需确保参数来源可信
- cache-guard 执行顺序早于 context-pipeline，管道状态尚未注入 → 依赖显式参数 triggeredByCompaction