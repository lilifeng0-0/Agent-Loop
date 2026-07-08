# Permission Skill

## ID
permission

## Version
1

## Description
管理工具调用的权限控制，决定哪些操作需要用户确认。

## Strategy

### 权限分级
1. 允许（Allow）：读取操作、无害查询 → 自动执行
2. 确认（Confirm）：写入操作、网络请求 → 需要用户确认
3. 拒绝（Deny）：危险操作、超出范围 → 直接拒绝

### 允许规则
- read_file: allow         # 读取文件
- search_files: allow      # 搜索文件
- list_directory: allow    # 列出目录
- get_tool_info: allow     # 获取工具信息

### 确认规则
- write_file: confirm      # 写入文件
- execute_command: confirm # 执行命令
- delete_file: confirm     # 删除文件
- network_request: confirm # 网络请求

### 拒绝规则
- rm_rf_root: deny         # 递归删除根目录
- format_disk: deny        # 格式化磁盘
- modify_system: deny      # 修改系统配置

### 记忆机制
- rememberDecisions: true  # 是否记住用户的权限决策
- memoryDuration: 3600000  # 记忆持续时间（毫秒）
- maxMemoryEntries: 100    # 最大记忆条目数

## Sub-Resources
- strategies/allow-rules.md
- strategies/confirm-rules.md
- strategies/deny-rules.md
- strategies/memory.md