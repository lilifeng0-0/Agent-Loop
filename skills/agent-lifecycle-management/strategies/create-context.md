# 创建智能体上下文

## 来源
- 源码文件：src/tools/AgentTool/runAgent.ts
- 关键函数：runAgent() 中上下文构建逻辑

## 核心逻辑
通过 createSubagentContext() 创建子智能体上下文。中止控制器策略：override 优先，异步智能体创建独立 AbortController，同步智能体共享父控制器。rootSetAppState 提供根级状态写入路径（解决嵌套异步→异步时 setAppState 为 no-op 的问题）。agentOptions 包含：isNonInteractiveSession（异步默认 true）、tools（合并 MCP 工具后去重）、thinkingConfig（分叉子智能体继承父配置，常规子智能体禁用）、mcpClients（父+智能体特定合并）。

## 关键参数
- agentAbortController: AbortController  # 异步=独立，同步=共享父
- rootSetAppState: Function  # 根级状态写入，绕过嵌套 no-op
- isNonInteractiveSession: boolean  # useExactTools 时继承父值
- thinkingConfig: { type: 'disabled' }  # 常规子智能体禁用思考

## 失败模式
- 中止信号未传播：异步智能体独立控制器，父中止不终止子智能体
- 嵌套异步状态丢失：setAppState 为 no-op 导致钩子/shell 写入失败
- 思考配置不一致：fork 子智能体未继承父配置导致缓存未命中
