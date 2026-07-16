# 构建应用状态

## 来源
- 源码文件：src/tools/AgentTool/runAgent.ts
- 关键函数：agentGetAppState()（第416行起，闭包函数）

## 核心逻辑
构建智能体特定的应用状态闭包。权限模式处理：若智能体定义了 permissionMode，则覆盖父模式（bypassPermissions/acceptEdits/auto 除外）。异步智能体设置 shouldAvoidPermissionPrompts=true，bubble 模式始终显示提示。allowedTools 提供时替换所有 session 级规则，但保留 cliArg 规则（SDK --allowedTools）。effort 值优先使用智能体定义，回退到父状态。异步智能体默认禁用思考以控制 token 成本。

## 关键参数
- permissionMode: string  # 智能体权限模式覆盖
- shouldAvoidPermissionPrompts: boolean  # 异步智能体自动拒绝提示
- awaitAutomatedChecksBeforeDialog: boolean  # 后台智能体等待自动检查
- alwaysAllowRules: { cliArg, session }  # 会话级规则替换
- effortValue: number  # 工作量级别

## 失败模式
- 权限模式泄漏：父会话的 bypassPermissions 未被正确保留
- allowedTools 空数组导致智能体无工具可用
- 思考配置不一致导致缓存未命中
