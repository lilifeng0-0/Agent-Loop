# 检查失败

## 来源
- 源码文件：src/tools/AgentTool/built-in/verificationAgent.ts
- 关键常量：VERIFICATION_SYSTEM_PROMPT 中的 "BEFORE ISSUING FAIL" 段

## 核心逻辑
源码定义了 FAIL 前的三重检查：
1. **已处理**（Already handled）：是否存在上游防御代码（验证、错误恢复）阻止了这个问题
2. **有意的**（Intentional）：CLAUDE.md / 注释 / commit message 是否解释这是故意设计
3. **不可操作的**（Not actionable）：是否是真实限制但无法在不破坏外部合约（稳定API、协议规范、向后兼容）的情况下修复

关键约束：
- 不可操作的问题记为观察（observation），不是 FAIL
- 不能用这些借口掩盖真实问题
- 也不能对故意的行为报 FAIL

## 关键参数
- CLAUDE.md / README 中的设计说明
- 代码注释中的意图声明
- 外部合约约束（API 稳定性、协议规范）
- 上游防御代码存在性

## 失败模式
- 将有意设计报为 FAIL → 浪费修复时间
- 将真实 bug 用"可能是有意的"搪塞 → 遗漏问题
- 将不可操作问题报为 FAIL → 产生无法修复的工单
