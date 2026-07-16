# 剥离危险规则

## 来源
- 源码文件：src/utils/permissions/permissionSetup.ts
- 关键函数：stripDangerousPermissionsForAutoMode(), restoreDangerousPermissions(), isDangerousBashPermission(), isDangerousPowerShellPermission(), isDangerousTaskPermission()

## 核心逻辑
进入 auto 模式前，剥离会绕过分类器的危险允许规则：

1. **Bash 危险规则**（isDangerousBashPermission）：
   - 工具级允许（Bash 无 ruleContent）→ 允许所有命令
   - 通配符 `*` → 匹配一切
   - 解释器前缀：`python:*`, `node:*` 等（DANGEROUS_BASH_PATTERNS）
   - 通配符后缀：`python*`, `node*` 等
   - 带参数的通配符：`python -*`

2. **PowerShell 危险规则**（isDangerousPowerShellPermission）：
   - 同上 + PS 特有模式：iex, invoke-expression, start-process, add-type, new-object 等
   - 大小写不敏感匹配
   - .exe 后缀变体

3. **Agent 危险规则**（isDangerousTaskPermission）：
   - 任何 Agent 允许规则 → 绕过子智能体评估

4. **恢复机制**：restoreDangerousPermissions() 在离开 auto 模式时恢复暂存的规则

## 关键参数
- DANGEROUS_BASH_PATTERNS: string[]  # 危险 Bash 模式列表
- CROSS_PLATFORM_CODE_EXEC: string[]  # 跨平台代码执行模式
- strippedDangerousRules: ToolPermissionRulesBySource  # 暂存的被剥离规则
- isPermissionUpdateDestination(source): boolean  # 来源是否可操作

## 失败模式
- 危险规则剥离后用户配置"丢失" → 通过暂存机制在退出 auto 时恢复
- 不可持久化来源的危险规则 → 无法从磁盘移除，仅内存剥离
- Tmux 工具在 ant 用户环境中 → 视为危险规则
