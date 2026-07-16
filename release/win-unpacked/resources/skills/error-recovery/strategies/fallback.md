# 降级策略

## 来源
- 源码文件：src/skills/error-recovery.ts
- 关键函数：ErrorRecoverySkill.classifyAndPlan(), ErrorRecoverySkill.attemptRecovery(), ErrorRecoverySkill.classifyError()

## 核心逻辑
降级策略处理资源错误和部分恢复错误——当完整执行不可行时，通过降低要求或切换模式来继续任务。降级不是放弃，而是用次优方案保证任务继续推进。

### 降级策略映射

| 错误类型 | 降级策略 | 触发条件 | 恢复动作 |
|---------|---------|---------|---------|
| prompt-too-long | compress-and-retry | 上下文超出模型限制 | 压缩上下文后重试 |
| max-output-tokens | continue-with-more-tokens | 输出达到最大 token 数 | 增加token数继续生成 |
| stream-timeout | fallback-non-streaming | 流式传输超时 | 降级为非流式请求 |
| tool-failed | retry-serially | 工具执行失败 | 禁用并发后重试 |
| 资源错误 | degrade-and-continue | 内存不足/连接池耗尽 | 缩小范围降级处理 |

### 1. prompt-too-long → compress-and-retry

触发条件（任一匹配）：
- 错误码包含 `prompt-too-long` 或 `context_length_exceeded`
- 错误消息包含 `prompt is too long` 或 `context length exceeded`

恢复计划：
- strategy: `compress-and-retry`
- params: `{ compressionLevel: 'auto-compact' }`
- automatic: true
- maxRetries: 继承 this.maxRetries

执行逻辑：
1. 如果有 `recoveryCallbacks.onCompressAndRetry` → 调用回调压缩上下文，返回 `{ recovered: true }`
2. 如果没有回调 → 返回 `{ recovered: false, needsManualRecovery: true }`

### 2. max-output-tokens → continue-with-more-tokens

触发条件（任一匹配）：
- 错误码包含 `max-output-tokens` 或 `max_tokens`
- 错误消息包含 `maximum output` 或 `output length`

恢复计划：
- strategy: `continue-with-more-tokens`
- params: `{ increaseBy: 4096 }`
- automatic: true

执行逻辑：
1. 默认增加 4096 tokens
2. 无特定回调（通常由 AgentLoop 直接增加 maxTokens）
3. 返回 `{ recovered: false, needsManualRecovery: true }`，附带消息说明需要增加的 token 数

### 3. stream-timeout → fallback-non-streaming

触发条件（任一匹配）：
- 错误码包含 `stream-timeout` 或 `stream_error`
- 错误消息包含 `stream timeout` 或 `stream error`

恢复计划：
- strategy: `fallback-non-streaming`
- params: `{ streaming: false }`
- automatic: true

执行逻辑：
1. 如果有 `recoveryCallbacks.onSwitchModel` → 调用回调切换到非流式模式，返回 `{ recovered: true }`
2. 如果没有回调 → 返回 `{ recovered: false, needsManualRecovery: true }`

### 4. tool-failed → retry-serially

触发条件（任一匹配）：
- 错误码包含 `tool-failed` 或 `tool_execution_error`
- 错误消息包含 `tool failed` 或 `tool execution`

恢复计划：
- strategy: `retry-serially`
- params: `{ disableConcurrency: true }`
- automatic: true
- maxRetries: 1（仅重试一次）

执行逻辑：
1. 如果有 `recoveryCallbacks.onReduceScope` → 调用回调缩小范围，返回 `{ recovered: true }`
2. 如果没有回调 → 返回 `{ recovered: false, needsManualRecovery: true }`

### 5. 资源错误 → degrade-and-continue

触发条件（`classifyError` 返回 `resource`）：
- 错误码包含 `enomem`、`resource`、`memory`、`pool`、`capacity`、`limit_exceeded`
- 错误消息包含 `out of memory`、`resource exhausted`、`connection pool`

恢复计划：
- strategy: `degrade-and-continue`
- params: `{ originalError: error.code }`
- automatic: true

执行逻辑：
1. 如果有 `recoveryCallbacks.onReduceScope` → 调用回调缩小范围，返回 `{ recovered: true }`
2. 如果没有回调 → 返回 `{ recovered: false, needsManualRecovery: true }`

### 部分结果接受

降级策略的核心原则是**部分结果优于无结果**。当完整执行不可行时：
- 压缩上下文可能丢失部分历史，但能继续对话
- 非流式响应延迟更高，但能获得完整结果
- 串行执行更慢，但能避免并发冲突
- 缩小范围可能遗漏部分任务，但能完成核心任务

## 关键参数
- maxRetries: number  # 最大重试次数（compress-and-retry 使用）
- RecoveryCallbacks.onCompressAndRetry: () => Promise<void>  # 压缩上下文回调
- RecoveryCallbacks.onSwitchModel: (model: string) => Promise<void>  # 切换模型/模式回调
- RecoveryCallbacks.onReduceScope: () => Promise<void>  # 缩小范围回调
- plan.params.increaseBy: number  # continue-with-more-tokens 的 token 增量（默认 4096）
- plan.params.compressionLevel: string  # compress-and-retry 的压缩级别（默认 'auto-compact'）

## 失败模式
- 压缩后上下文仍超限 → compress-and-retry 只尝试一次（maxRetries 控制），失败后上报
- 非流式请求也超时 → fallback-non-streaming 降级后仍可能失败，需要上报
- 串行重试仍失败 → retry-serially 的 maxRetries=1，仅重试一次
- 无 recoveryCallback → 所有降级策略返回 needsManualRecovery: true，调用方需手动处理
- 降级后结果质量下降 → 部分结果可能不完整或不准确，需要在恢复消息中说明