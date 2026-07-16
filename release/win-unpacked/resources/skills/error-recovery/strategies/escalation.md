# 上报策略

## 来源
- 源码文件：src/skills/error-recovery.ts
- 关键函数：ErrorRecoverySkill.classifyAndPlan(), ErrorRecoverySkill.attemptRecovery(), ErrorRecoverySkill.classifyError()

## 核心逻辑
上报策略处理无法自动恢复的错误——权限错误、不可恢复错误和未知错误。当自动恢复不可行或不安全时，将错误上报给用户，由用户决定后续操作。

### 上报策略映射

| 错误类型 | 上报策略 | 触发条件 | 上报行为 |
|---------|---------|---------|---------|
| 权限错误 | escalate-to-user | 权限拒绝/禁止访问 | 需要用户确认 |
| 不可恢复错误 | abort | 系统级致命错误 | 中止执行 |
| 未知错误（不可恢复） | abort | error.recoverable = false | 中止执行 |
| 未知错误（可恢复） | escalate-to-user | error.recoverable = true | 上报用户处理 |

### 1. 权限错误 → escalate-to-user

触发条件（任一匹配）：
- 错误码包含 `permission_denied`、`forbidden`、`unauthorized`、`access_denied`、`auth`
- 错误消息包含 `permission`、`forbidden`、`unauthorized`
- `classifyError()` 返回 `permission`

恢复计划：
- strategy: `escalate-to-user`
- params: `{ reason: error.message }`
- automatic: **false**（不可自动执行，必须用户介入）

执行逻辑：
1. `attemptRecovery()` 检查 `plan.automatic === false` → 直接返回 `{ recovered: false }`
2. 调用方收到结果后，根据 `recoveryPlan.strategy === 'escalate-to-user'` 判断需要向用户展示错误信息
3. 用户确认后，由调用方决定是否重试或放弃

### 2. 不可恢复错误 → abort

触发条件（`classifyError()` 返回 `system`）：
- 错误码包含 `fatal`、`critical`、`internal`、`panic`
- 错误消息包含 `fatal`、`critical`、`internal error`

恢复计划：
- strategy: `abort`
- params: `{ reason: error.message }`
- automatic: **false**（不可自动执行，中止需要用户知晓）

执行逻辑：
1. `attemptRecovery()` 检查 `plan.automatic === false` → 直接返回 `{ recovered: false }`
2. 调用方收到结果后，根据 `recoveryPlan.strategy === 'abort'` 判断需要中止当前任务
3. 中止时应向用户展示完整的错误信息和原因

### 3. 未知错误 → 根据可恢复性选择

当 `classifyError()` 返回 `unknown` 时，根据 `error.recoverable` 字段决定策略：

**不可恢复（error.recoverable = false）→ abort**：
- 恢复计划：strategy: `abort`, params: `{ reason: error.message }`, automatic: false
- 描述："不可恢复的错误，中止执行"

**可恢复（error.recoverable = true）→ escalate-to-user**：
- 恢复计划：strategy: `escalate-to-user`, params: `{ reason: error.message }`, automatic: false
- 描述："未知错误类型，上报用户处理"

### RecoveryCallbacks 回调机制

RecoveryCallbacks 是调用方注入的回调集合，允许执行实际的恢复操作：

```typescript
interface RecoveryCallbacks {
  onCompressAndRetry?: () => Promise<void>       // 压缩上下文后重试
  onRetryWithBackoff?: (delay: number) => Promise<void>  // 带退避的重试
  onSwitchModel?: (model: string) => Promise<void>       // 切换模型
  onReduceScope?: () => Promise<void>                     // 缩小任务范围
}
```

回调机制的设计原则：
- **可选性**：所有回调都是可选的（`?`），没有回调时降级为返回消息
- **异步性**：所有回调返回 `Promise<void>`，支持异步操作
- **最小接口**：每个回调只做一件事，组合使用实现复杂恢复流程

### needsManualRecovery 标记

当自动恢复策略（`plan.automatic === true`）没有对应的回调时，返回 `needsManualRecovery: true`：

| 策略 | 缺失的回调 | needsManualRecovery |
|------|-----------|-------------------|
| compress-and-retry | onCompressAndRetry | true |
| retry-with-backoff | onRetryWithBackoff | true |
| retry-serially | onReduceScope | true |
| fallback-non-streaming | onSwitchModel | true |
| degrade-and-continue | onReduceScope | true |
| continue-with-more-tokens | （无特定回调） | true |

`needsManualRecovery` 的含义：
- 错误恢复策略已确定，但无法自动执行
- 调用方需要根据 `recoveryPlan` 中的信息手动执行恢复操作
- 恢复消息中包含具体的操作指引（如"需要手动压缩上下文并重试"）

### 上报消息格式

所有上报策略都会在 `recoveryMessages` 中包含结构化消息：

```typescript
{
  type: 'system',
  content: `错误恢复：{plan.description}，{具体操作指引}`
}
```

## 关键参数
- error.recoverable: boolean  # 错误是否可恢复（决定未知错误的策略选择）
- RecoveryCallbacks: object  # 恢复回调集合
- recoveryPlan.automatic: boolean  # 策略是否可自动执行（false 时直接返回）
- needsManualRecovery: boolean  # 是否需要手动恢复（无回调时为 true）
- context.params.retryCount: number  # 当前重试次数

## 失败模式
- 权限错误反复上报 → 用户每次都需要确认，应检查权限配置是否正确
- 不可恢复错误被误判为可恢复 → 导致无效重试，浪费资源
- 可恢复错误被误判为不可恢复 → 过早中止，丢失可能恢复的机会
- 无 RecoveryCallback → 所有自动策略降级为 needsManualRecovery，调用方需处理所有恢复逻辑
- needsManualRecovery 被调用方忽略 → 错误被静默吞掉，用户不知道发生了什么
- abort 后未向用户展示错误信息 → 用户不知道任务为何中止