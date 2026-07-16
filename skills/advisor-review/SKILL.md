---
id: advisor-review
version: 1
type: prompt
description: 在线策略审查：在关键决策点由更强模型审查方案合理性
strategiesDir: strategies
sectionOrder:
  - pre-commit-review
  - pre-complete-review
  - error-strategy-review
  - approach-change-review
  - tool-failure-review
  - user-dissatisfaction-review
---

# Advisor Review Skill

在 Agent Loop 的关键决策点，由更强模型审查当前方案的合理性。

## 核心逻辑

1. 检查触发条件是否启用
2. 收集当前上下文（消息、工具结果、错误、token 使用量）
3. 调用审查模型进行策略评估
4. 返回审查建议（proceed/revise/abort/escalate）

## 触发场景

- preCommit: LLM 响应后、工具执行前
- preComplete: Agent 响应完成时
- onError: 错误发生时
- onApproachChange: 方法变更时
- onToolFailure: 工具反复失败时
- onUserDissatisfaction: 用户表达不满时

## 审查结果

| 裁决 | 含义 |
|------|------|
| proceed | 方案合理，继续执行 |
| revise | 方案需要修正，提供修正方案 |
| abort | 方案存在严重问题，应中止当前迭代 |
| escalate | 需要上报用户决策 |

## 风险等级

| 等级 | 含义 |
|------|------|
| low | 低风险，正常执行 |
| medium | 中等风险，需要注意 |
| high | 高风险，建议修正 |
| critical | 严重风险，应中止 |