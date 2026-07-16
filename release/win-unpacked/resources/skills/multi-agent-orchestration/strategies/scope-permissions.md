# 范围化权限

## 来源
- 源码文件：src/tools/AgentTool/runAgent.ts
- 关键函数：runAgent() 中的 agentGetAppState()

## 核心逻辑
权限范围化通过 agentGetAppState() 闭包实现，确保子智能体权限隔离：

1. **权限模式覆盖**：
   - 智能体定义的 permissionMode 覆盖父级模式
   - 例外：bypassPermissions、acceptEdits、auto 模式不被覆盖
   - 异步智能体设置 shouldAvoidPermissionPrompts: true

2. **Bubble 模式**：
   - 异步但共享终端的智能体可显示权限提示
   - canShowPermissionPrompts 显式控制
   - 默认：bubble 模式显示提示，其他异步模式不显示

3. **工具权限范围化**（allowedTools）：
   - 替换所有会话允许规则（防止父级授权泄漏）
   - 保留 cliArg 规则（SDK --allowedTools 显式授权）
   - session 规则替换为 allowedTools 列表

4. **后台智能体优化**：
   - awaitAutomatedChecksBeforeDialog: true
   - 等待分类器和权限钩子完成后再显示对话框

## 关键参数
- agentDefinition.permissionMode?: PermissionMode  # 智能体权限模式
- allowedTools?: string[]  # 替换会话允许规则
- isAsync: boolean  # 是否异步执行
- canShowPermissionPrompts?: boolean  # 是否可显示权限提示
- shouldAvoidPermissionPrompts: boolean  # 是否避免权限提示
- awaitAutomatedChecksBeforeDialog: boolean  # 等待自动检查

## 失败模式
- 父级会话授权泄漏 → allowedTools 替换 session 规则
- 异步智能体无法显示 UI → shouldAvoidPermissionPrompts 自动拒绝
- bypassPermissions 模式被智能体覆盖 → 显式保护
