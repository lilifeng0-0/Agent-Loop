# 自动允许规则

## 来源
- 源码文件：src/skills/permission.ts
- 关键函数：PermissionSkill.checkPermission(), PermissionSkill.loadParams()

## 核心逻辑
自动允许规则定义了无需用户确认即可自动执行的工具列表。这些工具均为只读操作，不会对文件系统、网络或系统状态产生副作用。

allowList 使用 `Set<string>` 数据结构存储，查找时间复杂度 O(1)。工具名称同时包含新版小写名称和旧版兼容名称，确保不同命名约定的工具调用都能正确匹配。

自动允许的判断流程：
1. 记忆检查通过后，进入 deny list 检查
2. deny list 未命中 → 危险命令模式检查
3. 危险命令模式检查通过 → **allowList 检查**
4. allowList.has(toolName) 返回 true → 决策为 `allow`，附带原因"工具 {toolName} 在自动允许列表中"
5. allowList 未命中 → 进入 confirm-required 检查

**安全参数隔离**：allowList 的配置只能从 `context.securityParams`（系统框架注入）读取。如果 `context.params` 中出现 `allowList` 参数，系统输出警告日志但不使用，防止用户层参数绕过安全策略。

allowList 扩展机制：`securityParams.allowList` 中的条目会被追加（`add`）到内置默认列表，而非替换。这意味着框架层只能增加允许的工具，不能移除内置的只读工具。

## 关键参数
- allowList: Set<string>  # 自动允许列表，默认包含只读工具
- securityParams.allowList: string[]  # 框架注入的额外允许工具（追加模式）
- SECURITY_PARAM_KEYS: readonly string[]  # 安全敏感参数键名列表，用于检测 params 中的越权设置

## 内置只读工具列表

| 新版名称 | 旧版兼容名称 | 功能 |
|---------|------------|------|
| read | read_file, Read | 读取文件内容 |
| glob | list_directory, Glob | 列出目录/文件匹配 |
| grep | search_files, Grep | 搜索文件内容 |
| head | — | 读取文件头部 |
| cat | — | 读取文件全部内容 |
| get_tool_info | — | 获取工具信息 |
| list_tools | — | 列出可用工具 |

## 失败模式
- context.params 中包含 allowList → 输出安全警告，忽略该参数，仅使用 securityParams 中的值
- 旧版工具名称未在 allowList 中注册 → 工具被误判为需要确认或拒绝（已通过双名称注册解决）
- securityParams.allowList 包含非 string 类型条目 → 跳过该条目，不中断加载流程