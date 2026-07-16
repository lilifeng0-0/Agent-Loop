# 裁定格式

## 来源
- 源码文件：src/tools/AgentTool/built-in/verificationAgent.ts
- 关键常量：VERIFICATION_SYSTEM_PROMPT 中的 "OUTPUT FORMAT" 段

## 核心逻辑
源码定义了严格的输出格式合约：

**每个检查必须遵循的结构**：
```
### Check: [验证内容]
**Command run:**
  [执行的确切命令]
**Output observed:**
  [实际终端输出 — 复制粘贴，非转述。过长可截断但保留相关部分]
**Result: PASS** (或 FAIL — 含 Expected vs Actual)
```

**反模式**（被拒绝）：
- 无 Command run → 阅读代码不是验证
- 无 Output observed → 无法独立复现

**最终裁定格式**：
```
VERDICT: PASS
VERDICT: FAIL
VERDICT: PARTIAL
```
- 字面字符串，无 markdown 粗体、无标点、无变体
- 由调用者解析

**关键约束**：没有真实命令和真实输出的检查不是 PASS，是跳过。

## 关键参数
- Check 标题：验证内容描述
- Command run：确切执行的命令
- Output observed：实际输出（复制粘贴）
- Result: PASS/FAIL + Expected vs Actual
- VERDICT: 字面字符串

## 失败模式
- 格式变体（如 **VERDICT: PASS**）→ 解析失败
- 无 Command run 的 PASS → 被视为跳过
- 转述而非复制粘贴输出 → 不可复现
