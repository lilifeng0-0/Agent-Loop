# 沙箱快速路径

## 来源
- 源码文件：src/utils/permissions/permissions.ts
- 关键函数：hasPermissionsToUseTool()

## 核心逻辑
auto 模式中的快速路径优化，避免昂贵的分类器 API 调用：

1. **acceptEdits 快速路径**：
   - 在运行分类器前，检查工具在 acceptEdits 模式下是否允许
   - 跳过 Agent 和 REPL（它们的 checkPermissions 在 acceptEdits 下返回 allow，会绕过分类器）
   - 成功时记录 fastPath: 'acceptEdits'，confidence: 'high'

2. **安全工具白名单**：
   - isAutoModeAllowlistedTool() 检查工具是否在白名单中
   - 白名单工具无需分类器评估
   - 成功时记录 fastPath: 'allowlist'，confidence: 'high'

3. **Bash 分类器预启动**：
   - startSpeculativeClassifierCheck() 在权限检查期间并行运行
   - 仅当权限检查返回 'ask' 时才在 UI 显示分类器状态

## 关键参数
- tool.name !== AGENT_TOOL_NAME  # Agent 跳过快速路径
- tool.name !== REPL_TOOL_NAME  # REPL 跳过快速路径
- isAutoModeAllowlistedTool(tool.name): boolean  # 白名单检查
- acceptEditsResult.behavior === 'allow'  # acceptEdits 检查结果
- startSpeculativeClassifierCheck()  # 并行分类器启动

## 失败模式
- acceptEdits 检查异常 → 回退到分类器路径
- Agent/REPL 走快速路径会绕过分类器 → 显式排除
- 白名单配置错误 → 可能绕过必要的安全检查
