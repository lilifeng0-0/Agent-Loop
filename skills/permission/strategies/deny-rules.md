# 拒绝规则

## 来源
- 源码文件：src/skills/permission.ts
- 关键函数：PermissionSkill.checkPermission(), PermissionSkill.checkDangerousCommandPattern(), PermissionSkill.arbitratePermissions()

## 核心逻辑
拒绝规则是权限检查管线中优先级最高的检查。deny list 在 allowList 和 confirmList 之前检查，确保危险操作无论是否在其他列表中都会被拒绝。

### 一、deny list（工具级拒绝）

denyList 使用 `Set<string>` 数据结构存储，包含绝对禁止的工具名称。这些工具代表系统级危险操作，任何情况下都不应执行。

**P1-2 修复：空数组语义区分**：
- `securityParams.denyList` 未提供 → 保留内置默认值
- `securityParams.denyList = []`（空数组）→ 视为显式清空拒绝列表（`this.denyList.clear()`）
- `securityParams.denyList = ['xxx']` → 追加到内置拒绝列表

内置拒绝工具：
- `rm_rf_root` — 递归强制删除根目录
- `format_disk` — 格式化磁盘
- `modify_system` — 修改系统配置
- `shutdown` — 关机

### 二、危险命令模式检查（内容级拒绝）

即使工具不在 denyList 中（如在 allowList 或 confirmList 中），如果 Bash 类命令执行工具的命令内容包含危险模式，也会被直接拒绝。这是内容级深度检查，防止通过白名单工具执行危险命令。

检查流程：
1. 判断工具是否属于 `COMMAND_EXECUTION_TOOLS`（bash, Bash, execute_command, shell, exec, run）
2. 从工具调用参数中提取命令字符串（依次检查 `input.command`、`input.cmd`、`input.script`）
3. 遍历 `DANGEROUS_COMMAND_PATTERNS`，对命令字符串进行正则匹配
4. 命中任一模式 → 直接拒绝，附带原因"命令包含危险模式「{description}」，禁止执行"

**P1-6 修复：正则 lastIndex 重置**：带 `g` 标志的正则在 `test()` 后不重置 `lastIndex`，导致第二次调用返回错误结果。每次 `test()` 前手动重置 `pattern.lastIndex = 0`。

### 三、默认拒绝

如果一个工具不在 denyList、allowList、confirmList 中的任何一个列表中，默认决策为 `deny`，原因"工具 {toolName} 不在任何权限列表中，默认拒绝"。安全优先原则：未知工具默认拒绝。

### 四、双权限系统仲裁规则

当 PermissionSkill 和 BlastRadiusPermissionSkill 同时存在时，使用 `arbitratePermissions()` 统一仲裁：

1. **deny 优先于 allow** — 任一系统拒绝则最终拒绝
2. **BlastRadius 结果优先于 Permission 结果** — 更智能的评估优先
3. 仅有一个系统提供决策时，使用该决策
4. 两个系统都未提供决策时，默认 deny（安全优先）

## 关键参数
- denyList: Set<string>  # 工具级拒绝列表
- securityParams.denyList: string[]  # 框架注入的拒绝工具（支持空数组清空语义）
- _denyListExplicitlySet: boolean  # P1-2 修复：标记 denyList 是否被显式设置
- DANGEROUS_COMMAND_PATTERNS: ReadonlyArray<readonly [RegExp, string]>  # 危险命令正则模式列表
- COMMAND_EXECUTION_TOOLS: ReadonlySet<string>  # 需要命令内容深度检查的工具名称集合

## 危险命令模式列表

| 正则模式 | 描述 |
|---------|------|
| `rm\s+-rf\s+\/` | 递归强制删除根目录 |
| `rm\s+-r\s+\/` | 递归删除根目录 |
| `rm\s+-rf\s+~\/` | 递归强制删除用户主目录 |
| `del\s+\/s\s+\/q` | Windows 递归静默删除 |
| `format\s+[a-zA-Z]:` | 格式化磁盘 |
| `mkfs` | 创建文件系统（格式化） |
| `dd\s+if=` | dd 磁盘写入 |
| `\:\s*\{\s*\:\s*\|\s*\:\s*&\s*\}\s*\;` | Fork 炸弹 |
| `>\s*\/dev\/sd` | 直接写入磁盘设备 |
| `chmod\s+-R\s+777\s+\/` | 递归修改根目录权限为 777 |
| `chown\s+-R\s+.*\s+\/` | 递归修改根目录所有者 |
| `shutdown` | 关机命令 |
| `reboot` | 重启命令 |
| `systemctl\s+(stop\|disable)\s+(ssh\|firewall\|iptables)` | 停止关键系统服务 |
| `pip\s+install\s+--user` | pip 用户级安装可能覆盖系统包 |
| `curl\s+.*\|\s*sh` | 管道执行远程脚本 |
| `wget\s+.*\|\s*sh` | 管道执行远程脚本 |

## 失败模式
- 带 `g` 标志正则未重置 lastIndex → 第二次匹配返回错误结果（P1-6 已修复）
- securityParams.denyList 空数组被误认为"未设置" → 清空拒绝列表（P1-2 已通过 _denyListExplicitlySet 修复）
- 命令参数字段名不一致（command/cmd/script）→ 依次检查三种字段名
- 危险命令通过 shell 变量展开绕过（如 `CMD="rm -rf /"; $CMD`）→ 当前正则无法检测，需要更深层的安全沙箱
- 双权限系统都未提供决策 → 默认 deny，可能导致合法操作被拒绝