# 超时控制策略

## 来源
- 源码文件：src/skills/tool-execution.ts
- 关键函数：executeSingleTool(), loadParams()

## 核心逻辑
超时控制为每个工具调用设置执行时间上限，防止工具长时间阻塞 Agent Loop。当前实现中，超时值作为元数据附加到执行结果上，实际的超时中断由 ToolRegistry 和具体工具实现负责。

### 超时配置层级

1. **默认超时**：`defaultTimeout = 30000`（30 秒），适用于所有未单独配置的工具
2. **按工具超时**（SKILL.md 中定义的差异化配置）：
   - `read_file: 10000` — 文件读取通常快速完成，10 秒足够
   - `write_file: 15000` — 文件写入可能涉及较大内容，15 秒
   - `execute_command: 60000` — Shell 命令可能长时间运行（构建、测试等），60 秒
   - `search: 30000` — 搜索操作（grep/glob）可能扫描大量文件，30 秒
3. **运行时覆盖**：通过 `context.params.defaultTimeout` 可在运行时修改默认超时值

### 超时处理流程

1. `loadParams()` 检查 `context.params.defaultTimeout`，若为 number 类型则覆盖 `this.defaultTimeout`
2. `executeSingleTool()` 将 `this.defaultTimeout` 写入 `ToolExecutionResult.timeout` 字段
3. ToolRegistry 执行工具时，根据工具名称查找对应的超时配置
4. 若工具执行超过超时阈值，由 ToolRegistry 层面中断执行并返回超时错误

### 超时与 ToolExecutionContext

`ToolExecutionContext` 中传递 `maxOutputLength`（结果截断阈值），但超时配置未直接传入。超时值通过 `ToolExecutionResult.timeout` 字段记录，供上层（Agent Loop、执行日志）使用。

参考实现（Hermes Agent）：
- MCP 工具调用默认超时 120 秒，可通过 `timeout` 字段按服务器配置
- 终端工具有独立的 `exec_timeout_sec` 配置（默认 600 秒）
- 子 Agent 有 `child_timeout_seconds` 控制

## 关键参数
- defaultTimeout: number  # 默认超时毫秒数，默认 30000
- toolTimeouts: Record<string, number>  # 按工具名称设置的超时映射
- context.params.defaultTimeout: number  # 运行时可覆盖的默认超时
- ToolExecutionResult.timeout: number  # 执行结果中记录的超时阈值

## 失败模式
- 工具执行超时 → 由 ToolRegistry 返回超时错误，`ToolExecutionResult.isError = true`
- defaultTimeout 被设置为极小值 → 大部分工具调用会超时失败
- defaultTimeout 被设置为极大值 → 工具可能长时间阻塞 Agent Loop
- 按工具超时配置缺失 → 回退到 defaultTimeout，可能导致某些慢工具频繁超时
- 运行时覆盖 defaultTimeout → 影响所有未单独配置的工具，需谨慎使用