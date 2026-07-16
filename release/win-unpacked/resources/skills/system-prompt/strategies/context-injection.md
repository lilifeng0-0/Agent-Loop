# 上下文注入策略

## 来源
- 源码文件：src/skills/system-prompt.ts, src/context/injector.ts, src/context/memory-reader.ts
- 关键函数：buildSections(), buildToolsSection(), buildSkillsSection(), buildAvailableSkillsSection(), buildMemoriesSection()

## 核心逻辑

上下文注入在静态区之后、动态生成之前执行，负责将运行时上下文信息组装进系统提示词。注入内容分为**动态区策略文件驱动**和**动态生成**两部分。

### 动态区组装（BOUNDARY 之后，不可缓存）

动态区由 5 个策略文件驱动，内容随会话状态变化：

1. **Session Guidance**（`section-session-guidance.md`）— 会话级指导，包含当前会话的任务目标和约束
2. **Env Info**（`section-env-info.md`）— 环境信息，包含操作系统、工作目录、运行平台等
3. **MCP Instructions**（`section-mcp-instructions.md`）— MCP 服务器指令，包含已连接 MCP 服务器的使用说明
4. **Scratchpad**（`section-scratchpad.md`）— Scratchpad 目录，定义临时工作区的使用规则
5. **Proactive**（`section-proactive.md`）— 自主运行模式，定义 Agent 主动行为的边界和规则

### 工具描述注入

`buildToolsSection()` 动态生成工具描述部分：

```
## Available Tools

### tool_name
tool_description
Parameters:
  - param_name (type): description
```

- 仅在 `includeToolDescriptions = true` 且 `tools.length > 0` 时注入
- 每个工具列出名称、描述和参数 schema
- 参数 schema 从 `tool.inputSchema.properties` 中提取

### Skill 描述注入

系统提示词支持两种 Skill 描述注入方式：

**1. 已加载 Skill 描述（`buildSkillsSection()`）**

```
## Active Skills

### skill-id Strategy
skill description
```

- 仅在 `includeSkillDescriptions = true` 时注入
- 从 `context.params.loadedSkills` 获取已加载的 Skill 列表
- 格式：`### {SkillId} Strategy` + 描述

**2. 可用技能列表（`buildAvailableSkillsSection()`）**

S1 增强版支持预算感知的技能列表注入：

```
## 可用技能

以下技能可以通过 `skill` 工具按需加载：
当技能匹配用户请求时，先调用 Skill 工具再生成其他响应。

| 技能名 | 说明 | 触发条件 |
|--------|------|----------|
| skill-name | description | whenToUse |

调用方式：skill(name="技能名")
```

- 优先使用新格式 `context.params.skillListEntries`（含 name/description/whenToUse/source）
- 向后兼容旧格式 `context.params.availableSkills`（含 id/description）
- 表格形式展示，便于 LLM 快速扫描

### 记忆信息注入

`buildMemoriesSection()` 动态生成记忆信息部分：

```
## Memories

- key1: value1
- key2: value2
```

- 从 `context.params.memories` 获取记忆条目
- 每条记忆以 `key: value` 格式列出
- 无记忆时不注入空 section

### 环境信息控制

- `includeEnvironmentInfo = false` 时，清空 `envInfo` section
- 环境信息包括操作系统类型、工作目录路径、Node.js 版本等

### 去重机制

P2-11 修复：对动态生成部分（skills/availableSkills/memories）进行去重，避免多个 Skill 注入重复的 system prompt 片段。

去重规则：
1. 按行拆分 section 内容
2. 对每行去除首尾空白后作为去重 key
3. 空行保留（不参与去重，但最多保留连续 2 个空行）
4. 标题行（以 `#` 开头）不参与去重（标题可能重复但语义不同）
5. 表格分隔行（`|---|---|` 格式）不参与去重

## 关键参数
- includeToolDescriptions: boolean  # 是否包含工具描述（默认 true）
- includeSkillDescriptions: boolean  # 是否包含 Skill 描述（默认 true）
- includeEnvironmentInfo: boolean  # 是否包含环境信息（默认 true）
- context.tools: ToolDefinition[]  # 可用工具列表
- context.params.loadedSkills: Array<{id, description}>  # 已加载 Skill 列表
- context.params.skillListEntries: Array<{name, description, whenToUse, source}>  # 预算感知技能列表
- context.params.availableSkills: Array<{id, description}>  # 可用技能列表（旧格式兼容）
- context.params.memories: Array<{key, value}>  # 记忆条目列表

## 失败模式
- 工具列表为空 → 不注入工具描述 section
- Skill 列表为空 → 不注入 Skill 描述 section
- 记忆条目为空 → 不注入记忆 section
- 多个 Skill 注入重复片段 → deduplicateSection() 按行去重
- 旧格式与新格式同时存在 → 优先使用新格式 skillListEntries