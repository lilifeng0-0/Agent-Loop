# 并发控制策略

## 来源
- 源码文件：src/skills/tool-execution.ts
- 关键函数：classifyToolCalls(), executeTools(), executeSingleTool()

## 核心逻辑
并发控制策略将工具调用分类为并发安全和非安全两类，生成执行计划后分别以并行和串行方式执行。核心数据结构为 `ExecutionPlan`。

### ExecutionPlan 数据结构

```typescript
interface ExecutionPlan {
  concurrent: ToolUseContent[]  // 可并发执行的工具调用
  serial: ToolUseContent[]      // 需串行执行的工具调用
}
```

### 分类流程

1. **验证后的工具调用**传入 `classifyToolCalls()`
2. **遍历每个调用**，调用 `this.registry.isConcurrentSafe(call.name)` 判断安全性
3. **并发安全工具**（返回 true）→ 加入 `concurrent` 数组
4. **非安全工具**（返回 false）→ 加入 `serial` 数组

### 并发安全工具判断

并发安全性由 `ToolRegistry.isConcurrentSafe()` 决定。典型分类：
- **并发安全**（Read/Grep/Glob 等）：只读操作，无副作用，可同时执行
- **非安全**（Write/Edit/Bash 等）：有副作用，可能修改文件系统或状态，需串行执行

参考实现（Claude Code）：
- `isConcurrencySafe(input)` 不仅看工具类型，还看具体输入
- Bash 工具：`isConcurrencySafe` = `isReadOnly`（只读命令可并发，写命令不可）
- TaskCreate：虽然修改状态，但每个写入不同文件，可并发
- 分批算法 `partitionToolCalls()`：按连续块分批，而非简单的两组分类

参考实现（Hermes Agent）：
- 工具通过 `ThreadPoolExecutor` 并发执行
- MCP 工具可通过 `supports_parallel_tool_calls` 配置声明并发安全
- 交互式工具（如 `clarify`）强制串行执行

### 执行流程

1. **构建执行上下文**：从 `context.params` 获取 `TodoStore` 和 `MessageBus` 实例，组装 `ToolExecutionContext`
2. **并发执行安全工具**：
   - 如果 `plan.concurrent.length > 0`，使用 `Promise.all()` 并行执行
   - 每个调用通过 `executeSingleTool()` 执行
   - 并发结果按完成顺序收集，全部完成后一次性推入 `results`
3. **串行执行非安全工具**：
   - 遍历 `plan.serial`，逐个调用 `executeSingleTool()`
   - 使用 `await` 确保前一个完成后再执行下一个
   - 每个结果立即推入 `results`
4. **返回所有结果**：并发和串行结果合并为 `ToolExecutionResult[]`

### 执行顺序保证

- 并发安全工具之间：无顺序保证（`Promise.all` 并行）
- 非安全工具之间：严格按 `serial` 数组顺序执行
- 并发安全工具 vs 非安全工具：所有并发安全工具先执行完毕，再开始串行执行

### 强制失败机制

`context.params.forceFailTools`（string[]）用于测试错误恢复。如果工具名称在列表中，`executeSingleTool()` 直接返回模拟错误结果，不调用 ToolRegistry。

## 关键参数
- ExecutionPlan.concurrent: ToolUseContent[]  # 并发安全工具调用列表
- ExecutionPlan.serial: ToolUseContent[]  # 非安全工具调用列表
- ToolRegistry.isConcurrentSafe(name: string): boolean  # 判断工具是否并发安全
- context.params.todoStore: TodoStore  # 共享的 Todo 状态存储
- context.params.messageBus: MessageBus  # 共享的消息总线
- context.params.forceFailTools: string[]  # 强制失败的工具列表（测试用）

## 失败模式
- 并发安全工具中某个执行失败 → 不影响其他并发工具，失败结果记入 `ToolExecutionResult`
- 串行工具中某个执行失败 → 不影响后续串行工具继续执行
- Promise.all 中某个 reject → 当前实现中 `executeSingleTool()` 内部捕获异常，不会导致 Promise.all 整体 reject
- ToolRegistry.isConcurrentSafe() 误判 → 并发执行了实际不安全的工具，可能导致文件冲突或状态不一致
- 所有工具均为非安全 → 无并发执行，性能退化为全串行
- context.params.todoStore 或 messageBus 缺失 → 传入 undefined，工具执行时可能因缺少依赖而失败