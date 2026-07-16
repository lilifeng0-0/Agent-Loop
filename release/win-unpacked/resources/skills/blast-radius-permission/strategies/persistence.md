# 权限持久化

## 来源
- 源码文件：src/utils/permissions/permissions.ts, src/utils/permissions/permissionSetup.ts
- 关键函数：applyPermissionUpdate(), applyPermissionUpdates(), persistPermissionUpdates(), removeDangerousPermissions()

## 核心逻辑
权限持久化区分临时和永久授权：
1. **会话授权**（source: 'session'）→ 仅内存，会话结束即失效
2. **磁盘授权**（source: 'userSettings'/'projectSettings'/'localSettings'）→ 持久化到设置文件
3. **CLI 授权**（source: 'cliArg'）→ 进程生命周期

OTel source 映射（ruleSourceToOTelSource）：
- session + allow → user_temporary
- localSettings/userSettings + allow → user_permanent
- 任何 source + deny → user_reject
- 其他 → config

权限更新操作：addRules / removeRules，通过 applyPermissionUpdate() 修改内存，persistPermissionUpdates() 写入磁盘。

## 关键参数
- PermissionUpdate.type: 'addRules' | 'removeRules'  # 更新类型
- PermissionUpdate.destination: PermissionUpdateDestination  # 持久化目标
- PermissionUpdate.behavior: 'allow' | 'deny'  # 规则行为
- isPermissionUpdateDestination(): boolean  # 来源是否可持久化
- strippedDangerousRules: ToolPermissionRulesBySource  # 被剥离的规则暂存

## 失败模式
- 不可持久化的来源（flagSettings, policySettings, command）→ 跳过磁盘写入
- 磁盘写入失败 → 仅内存更新生效，下次启动丢失
- 会话授权被误当持久授权 → isPermissionUpdateDestination() 过滤
