# 解析权限

## 来源
- 源码文件：src/services/tools/toolHooks.ts
- 关键函数：resolveHookPermissionDecision()

## 核心逻辑
权限解析的核心不变量：**钩子 allow 不绕过 settings.json 的 deny/ask 规则**。

决策流程（详见 tool-runtime-pipeline/resolve-permission.md）：
1. **hook allow** → 检查 requiresUserInteraction / requireCanUseTool
   - 若需交互且未提供 updatedInput → 走 canUseTool
   - checkRuleBasedPermissions() 二次检查
   - 规则 null → 钩子 allow 生效
   - 规则 deny → 覆盖钩子 allow
   - 规则 ask → 仍需 canUseTool 对话框

2. **hook deny** → 直接返回拒绝

3. **hook ask 或无决策** → 正常 canUseTool 流程
   - forceDecision 传递钩子的 ask 消息

PermissionDecisionReason 类型记录决策来源：
- type: 'hook' → hookName, hookSource, reason

## 关键参数
- hookPermissionResult: PermissionResult | undefined  # 钩子权限结果
- tool.requiresUserInteraction?.()  # 是否需要用户交互
- toolUseContext.requireCanUseTool  # 是否强制走 canUseTool
- checkRuleBasedPermissions()  # 基于规则的权限检查
- forceDecision: PermissionResult  # ask 行为时的强制决策

## 失败模式
- 钩子 allow 但 deny 规则覆盖 → 返回规则拒绝
- 钩子 allow 但 ask 规则要求提示 → 走 canUseTool
- 交互式工具未满足交互要求 → 仍走 canUseTool
