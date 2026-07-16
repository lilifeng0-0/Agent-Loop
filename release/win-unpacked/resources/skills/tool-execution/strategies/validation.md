# 参数验证策略

## 来源
- 源码文件：src/skills/tool-execution.ts
- 关键函数：validateToolCalls(), execute()

## 核心逻辑
参数验证是工具执行的第一道防线，在工具被分发到 ToolRegistry 之前过滤掉无效的工具调用。验证流程在 `execute()` 方法中通过 `validateToolCalls()` 实现：

1. **获取工具调用列表**：从 `context.params.toolCalls` 读取 `ToolUseContent[]` 数组
2. **空值检查**：如果 `toolCalls` 为 `undefined`、非数组或空数组，直接返回空结果（`plan: { concurrent: [], serial: [] }`, `results: []`），不抛出异常
3. **逐项验证**：对数组中每个 `ToolUseContent` 调用 `filter()` 进行过滤：
   - **必需字段检查**：`call.id` 和 `call.name` 必须存在且非空。缺少任一字段的调用被丢弃
   - **input 类型检查**：`call.input` 不能为 `null` 或 `undefined`。input 应为对象（包含工具参数），但验证不强制要求其为 plain object
4. **过滤结果**：返回通过验证的 `ToolUseContent[]`，无效调用被静默丢弃

验证不涉及：
- 参数 schema 校验（如 Zod 验证）—— 由具体工具在执行时自行校验
- 文件路径安全检查—— 由 `src/tools/path-validator.ts` 在工具执行层处理
- 权限检查—— 由 `permission` Skill 在执行前拦截

参考实现（Claude Code 源码 `toolExecution.ts` 的 5 步验证管线）：
1. Zod schema 验证（参数类型/结构检查）
2. 工具级 `validateInput()`（参数值验证，如路径是否在工作目录内）
3. PreToolUse hooks（可返回消息、修改输入或阻止执行）
4. 权限检查（`canUseTool` + `checkPermissions`）
5. 执行 `tool.call()`

本策略对应步骤 1-2 的简化版本，步骤 3-5 由其他 Skill 和模块处理。

## 关键参数
- toolCalls: ToolUseContent[]  # 从 context.params 获取的工具调用列表
- call.id: string  # 工具调用的唯一标识符，必需
- call.name: string  # 工具名称，必需
- call.input: Record<string, unknown>  # 工具输入参数，不能为 null/undefined

## 失败模式
- toolCalls 为空或非数组 → 返回空结果，不抛异常（静默降级）
- 单个调用缺少 id 或 name → 该调用被过滤，其余正常执行
- call.input 为 null 或 undefined → 该调用被过滤
- 所有调用均无效 → 返回空执行计划和空结果列表
- 验证不阻止后续执行——无效调用被静默丢弃而非报错，可能导致 LLM 收不到预期的 tool_result