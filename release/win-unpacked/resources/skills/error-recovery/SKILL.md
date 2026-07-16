# Error Recovery Skill

## ID
error-recovery

## Version
1

## Description
处理 Agent Loop 执行过程中的各类错误，决定是否重试、回退或报告给用户。

## Strategy

### 错误分类
1. 可恢复错误（工具超时、临时网络故障）→ 自动重试
2. 不可恢复错误（权限拒绝、参数错误）→ 报告用户
3. 部分恢复错误（部分结果可用）→ 降级继续

### 重试策略
- maxRetries: 3            # 最大重试次数
- retryDelay: 1000         # 初始重试延迟（毫秒）
- backoffMultiplier: 2     # 退避倍数
- retryableErrors:         # 可重试的错误码
  - ECONNRESET
  - ETIMEDOUT
  - ENOTFOUND
  - rate_limit_exceeded
  - server_error

### 降级策略
- partialResult: true      # 是否接受部分结果
- fallbackTool: null       # 降级使用的替代工具
- skipOnFailure: false     # 失败时是否跳过继续

### 上报策略
- reportToUser: true       # 是否向用户报告错误
- includeStackTrace: false # 是否包含堆栈信息
- suggestFix: true         # 是否建议修复方案

## Sub-Resources
- strategies/retry.md
- strategies/fallback.md
- strategies/escalation.md