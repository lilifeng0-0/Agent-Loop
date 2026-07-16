# 角色化委托详细规则

## 来源
- 源码文件：hermes-agent/tools/delegate_tool.py
- 关键函数：delegate_task()、_run_single_child()

## 核心逻辑

### leaf vs orchestrator 角色定义

| 属性 | leaf（默认） | orchestrator |
|------|-------------|--------------|
| 定位 | 专注工作者 | 可继续派生的协调者 |
| delegate_task | 禁止调用 | 允许调用 |
| clarify | 禁止调用 | 允许调用 |
| memory | 禁止调用 | 允许调用 |
| send_message | 禁止调用 | 允许调用 |
| execute_code | 禁止调用 | 允许调用 |
| 门控 | 默认角色 | `delegation.orchestrator_enabled`（默认 true） |
| 深度限制 | 不适用 | `delegation.max_spawn_depth`（默认 2） |

### 何时应该委派 vs 自己执行

**应该委派的条件（满足任一）：**
- 任务可以独立完成，不需要父会话的实时交互
- 任务需要隔离的终端会话
- 多个任务可以并行执行（批量委派）
- 任务需要特定的工具集组合

**应该自己执行的条件（满足任一）：**
- 任务需要与用户实时交互
- 任务依赖当前对话上下文的完整理解
- 任务简单到委派开销超过收益
- 需要保持严格的消息角色交替

### 子 Agent 上下文策略

| 策略 | 适用场景 | 说明 |
|------|----------|------|
| 完整分叉 | 需要完整上下文 | 子 Agent 继承父会话的完整消息历史 |
| 精简分叉 | 只需任务描述 | 子 Agent 仅接收 goal + context 参数 |
| 仅任务提示 | 最小化上下文 | 子 Agent 仅接收 goal，无额外上下文 |

- **DO**：根据任务复杂度选择合适的上下文策略
- **DO**：在精简分叉中提供足够的 context 参数
- **DON'T**：不将不必要的上下文传递给子 Agent（浪费 token）

### 权限范围化

- **DO**：使用 `allowedTools` 替换会话允许规则（防止父级授权泄漏）
- **DO**：使用 `disallowedTools` 显式排除危险工具
- **DO**：子 Agent 的工具池由父 Agent 预计算（`availableTools`）
- **DO**：使用 `useExactTools` 在 fork 路径中使用精确工具
- **DON'T**：不让父级允许规则泄漏到子 Agent
- **DON'T**：不在 acceptEdits 快速路径中绕过分类器

### 停止条件

| 条件 | 默认值 | 说明 |
|------|--------|------|
| maxTurns | 继承父级 | 子 Agent 最大工具调用轮次 |
| child_timeout_seconds | 300（5 分钟） | 子 Agent 超时保护 |
| max_spawn_depth | 2 | 最大派生深度 |
| max_concurrent_children | 3 | 并发子 Agent 上限 |
| max_iterations | 90（共享） | 工具调用迭代预算 |

- **DO**：设置子 Agent 超时保护，防止无限循环
- **DO**：限制派生深度，防止无限递归
- **DO**：限制并发子 Agent 数量
- **DO**：迭代预算在父子间共享
- **DON'T**：不创建无超时保护的子 Agent
- **DON'T**：不创建无深度限制的派生链

### 中止传播

- **DO**：父 Agent 中断时，传播到所有子 Agent
- **DO**：子 Agent 超时时，如实报告超时
- **DO**：子 Agent 失败时，不谎报成功
- **DON'T**：不忽略子 Agent 的中止信号

### 清理规则

- **DO**：子 Agent 完成后清理 MCP 客户端连接
- **DO**：子 Agent 完成后清理会话钩子
- **DO**：子 Agent 完成后清理文件状态
- **DO**：保存和恢复 `_last_resolved_tool_names` 全局状态
- **DON'T**：不让子 Agent 的全局状态泄漏回父会话

### 后台委派

- **DO**：使用 `background=true` 异步执行长时间任务
- **DO**：后台委派返回 delegation id 供后续引用
- **DO**：结果通过异步委派完成队列重新进入对话
- **DON'T**：不依赖后台委派在进程重启后存活（使用 `cronjob` 替代）

## 关键参数
- role: 'leaf' | 'orchestrator'  # 子 Agent 角色
- goal: str  # 委派目标
- context: str  # 附加上下文
- toolsets: list  # 子 Agent 可用工具集
- background: bool  # 是否异步执行
- tasks: list  # 批量并行任务
- delegation.max_concurrent_children: int  # 并发上限
- delegation.max_spawn_depth: int  # 派生深度上限
- delegation.child_timeout_seconds: int  # 超时秒数

## 失败模式
- leaf 角色调用 delegate_task 导致无限递归
- 父级允许规则泄漏到子 Agent，子 Agent 获得超出预期的权限
- 子 Agent 无超时保护，无限循环消耗资源
- 派生深度无限制，导致递归爆炸
- 子 Agent 全局状态（`_last_resolved_tool_names`）泄漏回父会话
- 后台委派在进程重启后丢失，用户以为任务仍在运行