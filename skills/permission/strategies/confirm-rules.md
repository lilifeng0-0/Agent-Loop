# 确认规则

## 来源
- 源码文件：src/skills/permission.ts
- 关键函数：PermissionSkill.checkPermission(), PermissionSkill.loadParams()

## 核心逻辑
确认规则定义了需要用户确认才能执行的工具列表。这些工具涉及写操作、命令执行、文件删除和网络请求，具有潜在的破坏性或不可逆性。

confirmList 使用 `Set<string>` 数据结构存储，查找时间复杂度 O(1)。与 allowList 一样，同时包含新版小写名称和旧版兼容名称。

确认规则的判断流程：
1. deny list 未命中 → 危险命令模式检查通过 → allowList 未命中
2. **confirmList 检查**
3. confirmList.has(toolName) 返回 true → 决策为 `confirm`，附带原因"工具 {toolName} 需要用户确认"
4. confirmList 未命中 → 默认拒绝（deny）

**安全参数隔离**：confirmList 的配置只能从 `context.securityParams`（系统框架注入）读取。`context.params` 中的同名参数被忽略并输出警告日志。

confirmList 扩展机制：`securityParams.confirmList` 中的条目被追加（`add`）到内置默认列表。框架层可以增加需要确认的工具，但不能移除内置的写操作工具。

**与 deny list 的关系**：deny list 优先于 confirmList。如果一个工具同时在 deny list 和 confirmList 中，deny list 先检查，结果为直接拒绝，不会到达 confirmList 检查阶段。

**与危险命令模式检查的关系**：即使 Bash 类工具在 confirmList 中（需要确认），如果其命令内容包含危险模式（如 `rm -rf /`），危险命令模式检查会在 confirmList 之前拦截，直接拒绝。这防止了用户确认后执行危险命令的情况。

## 关键参数
- confirmList: Set<string>  # 需要确认的工具列表
- securityParams.confirmList: string[]  # 框架注入的额外确认工具（追加模式）
- SECURITY_PARAM_KEYS: readonly string[]  # 安全敏感参数键名列表

## 内置写操作/破坏性工具列表

| 新版名称 | 旧版兼容名称 | 功能 | 风险等级 |
|---------|------------|------|---------|
| write | write_file, Write | 写入文件 | 中 |
| edit | edit_file, Edit | 编辑文件 | 中 |
| bash | execute_command, Bash | 执行命令 | 高 |
| delete_file | — | 删除文件 | 高 |
| rm | — | 删除文件/目录 | 高 |
| network_request | — | 网络请求 | 中 |
| curl | — | HTTP 请求 | 中 |
| fetch | — | HTTP 请求 | 中 |
| mkdir | — | 创建目录 | 低 |

## 失败模式
- context.params 中包含 confirmList → 输出安全警告，忽略该参数
- 用户反复确认同类操作 → 应使用记忆机制（memory）避免重复确认
- Bash 工具在 confirmList 中但命令内容包含危险模式 → 危险命令模式检查在 confirmList 之前拦截，直接拒绝
- securityParams.confirmList 包含非 string 类型条目 → 跳过该条目，不中断加载流程