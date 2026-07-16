# Hook Governance Layer Skill

## ID
hook-governance-layer

## Version
1

## Description
设计、审查或扩展基于钩子的工具运行时治理层，具有前置和后置钩子、权限中介、继续控制、附加上下文注入和非致命钩子错误。将钩子设计为治理层而非执行层本身。钩子应注入策略、添加上下文、修改 MCP 输出或停止继续，而不损坏底层工具协议。

## Strategy

### 执行流程
1. 首先定义生命周期事件：PreToolUse、PostToolUse 和 PostToolUseFailure
2. 为每个事件定义允许的结果字段，如 updatedInput、permissionBehavior、additionalContexts、blockingError、preventContinuation 和 updatedMCPToolOutput
3. 通过基础权限系统解析前置钩子权限结果，使钩子允许不会绕过基于规则的拒绝或询问决策
4. 将后置钩子副作用规范化为单独的通道：消息、阻塞、添加的上下文、继续控制和 MCP 输出更改
5. 将钩子取消和钩子错误视为可见但非致命的事件，除非产品策略明确要求失败关闭行为
6. 测量挂钟钩子时间，使"系统感觉卡住"可以被准确诊断

### 设计规则
- 保持钩子合约强类型，而非在自由文本中编码控制语义
- 去重阻塞输出，使一个策略决策不会在 UI 中渲染两次
- 仅对 MCP 工具允许 updatedMCPToolOutput
- 让钩子添加上下文，但不要让它们静默重定义基础执行协议
- 使用专用信号建模继续控制，而非重载拒绝行为
- 使钩子错误可观察，而不将治理层变成单点故障

### 失败模式
- 将钩子允许视为最终允许并绕过核心权限规则
- 为同一事件同时发出 blockingError 和 hook_blocking_error
- 让钩子异常杀死整个工具管道
- 给非 MCP 工具通过 MCP 特定路径重写输出的能力
- 将继续行为保持隐式并迫使调用者从文本中猜测

## Source Anchors
- `src/services/tools/toolHooks.ts`
- `src/services/tools/toolExecution.ts`

## Output
- 生成每个生命周期事件的钩子合约矩阵
- 生成定义钩子如何与权限系统交互的治理合并规则
- 生成说明哪些钩子失败阻塞、哪些仅通知的非致命错误策略

## Sub-Resources
- strategies/define-events.md
- strategies/define-result-fields.md
- strategies/resolve-permission.md
- strategies/normalize-effects.md
- strategies/non-fatal-errors.md
- strategies/measure-time.md