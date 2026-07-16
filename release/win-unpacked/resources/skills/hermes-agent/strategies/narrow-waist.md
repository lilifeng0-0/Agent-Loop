# 窄腰哲学详细规则

## 来源
- 源码文件：hermes-agent/AGENTS.md（"The Footprint Ladder"章节）
- 关键函数：_HERMES_CORE_TOOLS、toolsets.py、registry.register()

## 核心逻辑

### Footprint Ladder 6 级优先级

每个新能力必须从最高（最小足迹）层级开始选择实现方式。只有当高层级无法正确解决问题时，才降级到下一层级：

| 优先级 | 层级 | 足迹 | 说明 |
|--------|------|------|------|
| 1 | 扩展现有代码 | 零新表面 | 能力是已有功能的变体 |
| 2 | CLI 命令 + Skill | 零模型工具足迹 | 通过 `hermes <subcommand>` 执行，Agent 由 Skill 引导 |
| 3 | Service-gated tool（`check_fn`） | 条件性足迹 | 仅在前提条件满足时出现 |
| 4 | Plugin | 核心外 | 第三方/小众/用户特定能力 |
| 5 | MCP Server（目录中） | 零核心 schema 足迹 | 需要 结构化 I/O 但非核心 |
| 6 | 新核心工具 | 最大足迹 | 仅当能力是基础的、广泛有用的、终端+文件无法替代的 |

### 核心工具选择标准

一个能力必须**同时满足**以下所有条件才能成为核心工具：

1. **基础性**：几乎所有用户都需要
2. **广泛有用**：跨多个场景反复使用
3. **不可替代**：无法通过终端 + 文件组合实现
4. **结构化 I/O**：需要 Agent 以结构化方式调用

当前正确的核心工具示例：`terminal`、`read_file`、`web_search`、`browser_navigate`

### 何时应该添加新核心工具

- **DO**：当能力是基础性的（如文件读取、终端执行、网页搜索）
- **DO**：当能力被几乎所有用户在几乎所有会话中使用
- **DO**：当终端 + 文件组合确实无法实现该能力
- **DON'T**：不因为"方便"就添加核心工具
- **DON'T**：不因为"远程后端文件不可见"就添加核心工具——修复挂载，而非工具集
- **DON'T**：不添加可以用 Skill 替代的核心工具

### 何时使用 MCP/Plugin

- **DO**：当能力需要结构化 I/O 但不是基础性的
- **DO**：当能力是第三方/小众/用户特定的
- **DO**：当能力只在特定前提条件下需要
- **DO**：当能力可以通过 CLI 命令 + Skill 表达
- **DON'T**：不让 Plugin 修改核心文件（`run_agent.py`、`cli.py` 等）
- **DON'T**：不为已有 Plugin 机制支持的能力添加新的核心工具

### 工具集（Toolset）分组策略

- **DO**：将工具按功能域分组到 toolset 中
- **DO**：使用 `_HERMES_CORE_TOOLS` 作为默认工具集
- **DO**：平台适配器选择基础 toolset（如 Telegram 使用 `messaging`）
- **DO**：通过 `enabled_toolsets`/`disabled_toolsets` 按平台控制
- **DO**：当 3+ 个 PR 集成同一类别时，设计 ABC + 编排器
- **DON'T**：不让工具集在对话中途变化（破坏缓存）
- **DON'T**：不在工具 schema 描述中硬编码跨工具引用

### 工具 Schema 设计规则

- **DO**：工具 Schema 描述必须独立自足
- **DO**：使用 `display_hermes_home()` 使路径感知 Profile
- **DO**：跨工具引用通过 `get_tool_definitions()` 动态添加
- **DON'T**：不在 Schema 描述中提及其他 toolset 的工具名
- **DON'T**：不给必须完整阅读的工具添加 offset/limit 分页
- **DON'T**：不让模型只读第一页就跳过剩余内容

## 关键参数
- _HERMES_CORE_TOOLS: list  # 默认核心工具列表
- TOOLSETS: dict  # 所有工具集定义
- check_fn: callable  # 服务门控函数
- enabled_toolsets / disabled_toolsets: list  # 平台级工具集控制

## 失败模式
- 添加本应是 Skill/Plugin 的核心工具，永久增加每次 API 调用的足迹
- 工具 Schema 描述引用其他 toolset 的工具，导致模型幻觉调用不存在的工具
- 给阅读类工具添加分页，模型只读第一页就跳过
- Plugin 修改核心文件，破坏升级兼容性
- 工具集在对话中途变化，破坏缓存前缀
- 3+ 个同类 PR 逐个合并而非设计统一 ABC