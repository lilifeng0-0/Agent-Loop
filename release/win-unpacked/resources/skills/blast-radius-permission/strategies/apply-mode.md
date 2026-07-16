# 应用模式行为

## 来源
- 源码文件：src/utils/permissions/permissions.ts, src/utils/permissions/permissionSetup.ts
- 关键函数：hasPermissionsToUseTool(), transitionPermissionMode(), initialPermissionModeFromCLI()

## 核心逻辑
模式行为在 hasPermissionsToUseTool() 中应用，核心流程：
1. **dontAsk 模式**：将 'ask' 决策转换为 'deny'，返回 DONT_ASK_REJECT_MESSAGE
2. **auto 模式**（需 TRANSCRIPT_CLASSIFIER feature）：
   - 安全检查（非 classifierApprovable）→ 不可被 auto 路径绕过
   - requiresUserInteraction 工具 → 保持 'ask'
   - acceptEdits 快速路径：检查工具在 acceptEdits 模式下是否允许（跳过 Agent/REPL）
   - 安全工具白名单：isAutoModeAllowlistedTool() 跳过分类器
   - 运行 classifyYoloAction() 分类器
3. **plan 模式**：auto 模式激活时同 auto 行为

模式转换通过 transitionPermissionMode() 处理，含副作用管理。

## 关键参数
- toolPermissionContext.mode: 'default'|'bypassPermissions'|'acceptEdits'|'plan'|'auto'|'dontAsk'
- shouldAvoidPermissionPrompts: boolean  # 异步智能体不能显示UI
- awaitAutomatedChecksBeforeDialog: boolean  # 后台智能体等待自动检查
- isAutoModeGateEnabled(): boolean  # auto 模式门控
- autoModeCircuitBrokenSync: boolean  # 熔断检查

## 失败模式
- auto 模式门控未启用 → 抛出错误阻止转换
- 分类器不可用 → 系统失败关闭（fail-closed）
- acceptEdits 检查异常 → 回退到分类器路径
- CCR 远程环境不支持 bypassPermissions 等模式 → 忽略设置
