# Tool Runtime Pipeline Skill

## ID
tool-runtime-pipeline

## Version
1

## Description
设计、审查或调试具有输入验证、钩子集成、权限解析、遥测、结构化结果和失败处理的工具执行运行时。将工具调用建模为完整的运行时链：解析工具、验证输入、运行前置钩子、解析权限、执行工具、映射结果、运行后置钩子和处理失败。没有阶段应该静默弯曲协议。

## Strategy

### 执行流程
1. 解析工具身份并附加 MCP 服务器元数据、安全日志字段和遥测上下文
2. 在执行前验证输入并将模式错误映射为稳定的面向用户和遥测安全的形式
3. 运行 PreToolUse 钩子，使钩子可以添加上下文、修改输入、请求允许或询问或拒绝或停止继续
4. 将钩子输出与基础权限系统合并，但永远不让钩子绕过基于规则的拒绝或询问决策或安全检查
5. 仅在权限通过后执行工具，并记录持续时间、结果和分类的错误详情
6. 将工具输出规范化为转录可消费的块，使内置工具和 MCP 工具共享一个退出形状
7. 运行 PostToolUse 和 PostToolUseFailure 钩子，使治理逻辑与工具实现保持分离
8. 分别分类中止、认证失败、超时、输入错误和工具错误，使重试逻辑保持正确

### 设计规则
- 使权限解析成为显式阶段，而非工具代码内的副作用
- 将钩子视为治理层而非特权执行层
- 小心克隆或回填输入，使修正的输入可以流过而不破坏转录或缓存键
- 使用遥测安全的错误名称而非依赖缩小的构造函数名称
- 仅通过受控字段（如 updatedMCPToolOutput）允许 MCP 输出变异
- 当执行被拒绝时返回结构化错误结果，使模型了解到调用被阻止而非丢失

### 失败模式
- 将钩子允许视为无条件允许并绕过基于设置的拒绝规则
- 为模式错误和运行时错误重用一个通用错误消息
- 让不同工具发出下游代码无法规范化的不兼容结果形状
- 跳过失败钩子并在最关键的时刻失去治理层
- 报告 MCP 认证失败而不更新连接状态，导致重复的损坏调用

## Source Anchors
- `src/services/tools/toolExecution.ts`
- `src/services/tools/toolHooks.ts`

## Output
- 生成覆盖验证、前置钩子、权限、执行、后置钩子和失败处理的阶段图
- 生成包含用户消息、遥测标签和每个类别的重试策略的错误分类法
- 生成确切说明哪些钩子决策可以影响权限和哪些不能的合并规则

## Sub-Resources
- strategies/resolve-tool.md
- strategies/validate-input.md
- strategies/pre-hooks.md
- strategies/resolve-permission.md
- strategies/execute-tool.md
- strategies/normalize-output.md
- strategies/post-hooks.md
- strategies/classify-errors.md