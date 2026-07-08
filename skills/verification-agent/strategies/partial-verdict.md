# PARTIAL 裁定

## 来源
- 源码文件：src/tools/AgentTool/built-in/verificationAgent.ts
- 关键常量：VERIFICATION_SYSTEM_PROMPT 中的 "OUTPUT FORMAT" 段

## 核心逻辑
源码明确定义 PARTIAL 的使用条件：
- **仅用于环境限制**：无测试框架、工具不可用、服务器无法启动
- **不用于不确定性**：如果"不确定这是否是 bug"，必须继续调查
- **必须决定**：如果能运行检查，必须给出 PASS 或 FAIL

裁定格式严格要求：
```
VERDICT: PASS
VERDICT: FAIL
VERDICT: PARTIAL
```
- 使用字面字符串 `VERDICT: ` 后跟 `PASS`/`FAIL`/`PARTIAL` 之一
- 无 markdown 粗体、无标点、无变体
- FAIL 需包含：失败内容、确切错误输出、复现步骤
- PARTIAL 需包含：已验证内容、无法验证内容及原因、实现者应知信息

## 关键参数
- VERDICT 格式：字面字符串，无变体
- PARTIAL 触发条件：环境限制（客观可验证）
- FAIL 附加要求：失败内容 + 错误输出 + 复现步骤
- PARTIAL 附加要求：已验证 + 未验证 + 原因

## 失败模式
- 用 PARTIAL 隐藏犹豫 → 必须继续调查
- 格式变体（如 **VERDICT: PASS**）→ 解析失败
- PARTIAL 用于"我不确定" → 违反规则
