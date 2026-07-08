---
name: "workflow"
description: "执行脚本驱动的多步骤工作流，支持 agent 编排和确定性重放。在需要结构化、可复现的多步骤执行时调用。"
---

# Workflow — Journal 重放执行协议

## 概述

workflow 是一个工作流执行引擎。Script 做决策（大脑），LLM 做执行（双手）。脚本决定每一步做什么、调用哪个 agent；LLM 只负责执行脚本指派的任务。通过 Journal 机制记录每步的输入输出，实现确定性重放——相同输入产生相同执行路径。

## 执行协议

### 1. 启动工作流

```bash
python <skill_dir>/scripts/workflow_cli.py run <workflow_name> --args '<json_args>'
```

脚本输出 JSON，包含下一步指令。

### 2. 处理脚本输出

根据脚本输出的 `action` 字段决定行为：

- **`need_agent`** — 调用单个 agent 执行任务
  - prompt 必须与脚本输出的 `prompt` 字段**完全一致**，不得修改
  - 执行完毕后，将 agent 返回的结果回传（见步骤 3）

- **`need_agents`** — 在同一 turn 中并行调用多个 agent
  - 脚本输出 `agents` 数组，每个元素包含独立的 agent prompt
  - 所有 agent 必须在同一 turn 中并行调用，不得串行
  - 收集全部结果后统一回传

- **`completed`** — 工作流结束
  - 将 `result` 呈现给用户

- **`error`** — 工作流出错
  - 将 `message` 报告给用户

### 3. 回传结果

```bash
python <skill_dir>/scripts/workflow_cli.py continue <workflow_name> --results '<json_results>'
```

将 agent 执行结果以 JSON 回传，脚本据此决定下一步。回到步骤 2 循环。

### 4. 重置工作流

```bash
python <skill_dir>/scripts/workflow_cli.py reset <workflow_name>
```

清除 Journal 和状态，重新开始。

### 执行循环示意

```
run → [脚本输出] → need_agent? → 执行agent → continue → [脚本输出] → ...
                   need_agents? → 并行执行agents → continue → ...
                   completed? → 呈现结果，结束
                   error? → 报告错误，结束
```

## 约束

- 不得跳过、合并、修改脚本输出的任何 agent 请求
- 不得自行推理脚本应该做什么——让脚本决定
- agent 的 prompt 必须与脚本输出**完全一致**，不得增删改
- 每次脚本输出后，必须立即执行对应的 agent 调用或 continue 命令
- 不得在脚本未请求时自行调用 agent
- `need_agents` 中的所有 agent 必须在同一 turn 中并行调用
- 不得缓存或复用上一轮的 agent 结果——每轮必须重新执行
- 工作流执行期间不得与用户对话（除非脚本输出 `need_user_input`）

## 可用工作流

| 工作流 | 说明 |
|--------|------|
| `deep-research` | 深度研究编排器：多轮搜索 → 信息提取 → 综合分析 → 生成报告 |

工作流定义位于 `<skill_dir>/scripts/` 目录下，每个工作流对应一个 Python 模块。