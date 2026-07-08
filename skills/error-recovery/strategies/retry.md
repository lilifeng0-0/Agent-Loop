# 重试策略

## 来源
- 源码文件：src/skills/error-recovery.ts
- 关键函数：ErrorRecoverySkill.classifyAndPlan(), ErrorRecoverySkill.attemptRecovery(), ErrorRecoverySkill.classifyError()

## 核心逻辑
重试策略处理瞬态错误（网络故障、速率限制等临时性故障），通过指数退避重试机制自动恢复。重试策略是错误恢复中最常用的策略，适用于错误本身是暂时性的、重试后大概率成功的场景。

### 瞬态错误分类

`classifyError()` 将以下错误码和消息特征归类为 `transient`（瞬态错误）：

**错误码匹配**：
- `timeout` — 超时
- `econnreset` — 连接被重置
- `econnrefused` — 连接被拒绝
- `enotfound` — 域名解析失败
- `etimedout` — 连接超时
- `socket_hang_up` — Socket 挂起
- `network` — 网络错误

**错误消息匹配**：
- `timeout` — 超时
- `connection reset` — 连接重置
- `network error` — 网络错误
- `temporary failure` — 临时故障

### 可重试错误码（SKILL.md 显式声明）

以下错误码在 SKILL.md 中被标记为可重试：
- `ECONNRESET` — 连接被对端重置
- `ETIMEDOUT` — 连接超时
- `ENOTFOUND` — DNS 解析失败
- `rate_limit_exceeded` — API 速率限制
- `server_error` — 服务端内部错误

### 指数退避重试

退避公式：`actualDelay = retryDelay × backoffMultiplier^retryCount`

| 参数 | 默认值 | 说明 |
|------|--------|------|
| retryDelay | 1000ms | 初始重试延迟 |
| backoffMultiplier | 2 | 退避倍数 |
| maxRetries | 3 | 最大重试次数 |

退避延迟计算示例（默认参数）：
- 第 1 次重试：1000 × 2^0 = 1000ms
- 第 2 次重试：1000 × 2^1 = 2000ms
- 第 3 次重试：1000 × 2^2 = 4000ms

### 重试执行流程

1. `classifyAndPlan()` 根据错误类型生成 RecoveryPlan，strategy 为 `retry-with-backoff`
2. `attemptRecovery()` 检查 `plan.automatic` 是否为 true
3. 获取当前重试次数 `retryCount`（从 `context.params.retryCount` 读取，默认 0）
4. 检查是否超过 `maxRetries` → 超过则返回 `{ recovered: false }`
5. 计算实际延迟 `actualDelay = delay × Math.pow(backoff, retryCount)`
6. 如果有 `recoveryCallbacks.onRetryWithBackoff` 回调 → 调用回调，返回 `{ recovered: true }`
7. 如果没有回调 → 返回 `{ recovered: false, needsManualRecovery: true }`

### 特殊重试场景

**速率限制（rate-limit）**：错误码包含 `rate`、`429`、`rate_limit` 或消息包含 `rate limit`、`too many requests` 时，使用 `retry-with-backoff` 策略，参数包含 `initialDelay` 和 `backoffMultiplier`。

**工具执行失败（tool-failed）**：使用 `retry-serially` 策略（非指数退避），禁用并发后重试，`maxRetries` 设为 1（仅重试一次），避免并发导致的工具执行冲突。

## 关键参数
- maxRetries: number  # 最大重试次数（默认 3）
- retryDelay: number  # 初始重试延迟毫秒（默认 1000）
- backoffMultiplier: number  # 退避倍数（默认 2）
- context.params.retryCount: number  # 当前重试次数（默认 0）
- RecoveryCallbacks.onRetryWithBackoff: (delay: number) => Promise<void>  # 退避重试回调
- RecoveryCallbacks.onReduceScope: () => Promise<void>  # 缩小范围回调（retry-serially 使用）

## 失败模式
- 超过 maxRetries 仍未成功 → 返回 `{ recovered: false }`，由上层决定是否上报用户
- 无 recoveryCallback 且策略为 automatic → 返回 `needsManualRecovery: true`，调用方需手动处理
- 退避倍数设置过大（如 10）→ 延迟增长过快，第 3 次重试需等待 100 秒
- 退避倍数设置过小（如 1）→ 无退避效果，可能加剧速率限制问题
- 瞬态错误持续存在（如服务端宕机）→ 重试耗尽后上报，用户需等待 maxRetries × 平均延迟