# 绕过免疫检查

## 来源
- 源码文件：src/utils/permissions/permissions.ts
- 关键函数：hasPermissionsToUseTool()

## 核心逻辑
在 auto 模式分支中，安全检查（safetyCheck）被设计为绕过免疫的：
1. **非 classifierApprovable 的安全检查** → 在所有 auto-approve 路径中保持免疫：
   - acceptEdits 快速路径不触发（工具自身 checkPermissions 仍返回 'ask'）
   - 安全工具白名单不触发
   - 分类器不触发
2. **classifierApprovable 的安全检查**（如敏感文件路径）→ 允许通过分类器
3. **shouldAvoidPermissionPrompts 为 true 时**（异步智能体）→ 安全检查直接拒绝

## 关键参数
- result.decisionReason.type === 'safetyCheck'  # 安全检查类型决策
- result.decisionReason.classifierApprovable: boolean  # 是否可分类
- shouldAvoidPermissionPrompts: boolean  # 是否避免权限提示
- tool.requiresUserInteraction?.()  # 工具是否需要用户交互

## 失败模式
- 安全检查在异步上下文中且不可分类 → 自动拒绝
- 安全检查可分类但分类器不可用 → 回退到交互式提示
- PowerShell 在 auto 模式下（非 POWERSHELL_AUTO_MODE）→ 需显式用户权限
