# 动态调整策略

## 来源
- 源码文件：src/skills/system-prompt.ts
- 关键函数：truncatePrompt(), loadParams(), assemblePrompt(), deduplicateSection()

## 核心逻辑

动态调整规则根据任务类型、提示词长度和运行时状态，对系统提示词进行针对性调整，确保 LLM 在不同场景下获得最有效的指令。

### 根据任务类型调整提示词

SKILL.md 定义了三种任务类型的调整规则：

1. **代码任务**：强调工具使用规范
   - 优先保留 `Using Tools` section
   - 确保工具描述完整注入
   - 强调 function calling 机制的正确使用
   - 在回退提示词中包含完整的工具调用规则

2. **对话任务**：强调回答质量
   - 优先保留 `Tone & Style` section
   - 确保输出效率和回答风格指导
   - 减少工具使用相关的冗余描述

3. **调试任务**：强调错误分析能力
   - 优先保留 `Doing Tasks` section
   - 确保任务执行和行动谨慎性指导
   - 强调错误追踪和根因分析

### 提示词截断策略

当系统提示词超过 `maxPromptLength`（默认 16000）时，按优先级从低到高移除 section：

**低优先级**（优先移除）：
- `toneStyle` — 语气与风格
- `outputEfficiency` — 输出效率
- `actions` — 行动谨慎性
- `doingTasks` — 任务执行指导

**中优先级**（次优先移除）：
- `system` — 系统规则
- `usingTools` — 工具使用指导
- `sessionGuidance` — 会话级指导
- `envInfo` — 环境信息

**高优先级**（尽量保留）：
- `intro` — 角色身份
- `mcpInstructions` — MCP 服务器指令
- `scratchpad` — Scratchpad 目录
- `proactive` — 自主运行模式

**不可截断**（动态生成区，必须保留）：
- `tools` — 工具描述列表
- `skills` — Skill 描述
- `availableSkills` — 可用技能列表
- `memories` — 记忆信息

截断流程：
1. 按优先级从低到高遍历 section
2. 在 prompt 字符串中定位 section 内容
3. 移除该 section 的文本
4. 如果仍然超长，保留前 `maxLength - 50` 个字符
5. 添加截断标记：`[...prompt truncated to fit within length limit...]`

### 边界标记（BOUNDARY_MARKER）的使用

`BOUNDARY_MARKER = '__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__'` 是静态区和动态区的分隔标记：

**用途**：
- 标识静态区（可缓存）和动态区（不可缓存）的边界
- 计算边界位置：`boundaryPosition = prompt.indexOf(BOUNDARY_MARKER)`
- 边界位置信息输出到 `SystemPromptOutput.boundaryPosition`

**处理流程**：
1. `assemblePrompt()` 在静态区和动态区之间插入 BOUNDARY_MARKER
2. 计算边界位置后，从最终 prompt 中移除 BOUNDARY_MARKER
3. 移除原因：它是内部标记，不应出现在发送给 LLM 的实际提示词中

**缓存优化**：
- 静态区（BOUNDARY 之前）内容在会话期间稳定不变，可被上游 prompt cache 缓存
- 动态区（BOUNDARY 之后）内容随上下文变化，每次需要重新生成
- hermes-agent 的三层架构（stable/context/volatile）也遵循类似原则：stable 层在会话期间不变，volatile 层每次重建

### 参数覆盖机制

`loadParams()` 从 `context.params` 中读取可覆盖的配置：

- `maxPromptLength`：覆盖系统提示词最大长度
- `includeToolDescriptions`：覆盖是否包含工具描述
- `includeSkillDescriptions`：覆盖是否包含 Skill 描述
- `includeEnvironmentInfo`：覆盖是否包含环境信息

### 回退提示词的动态调整

当策略文件未加载时，回退提示词根据运行时状态动态调整：
- 有工具时追加工具列表
- 有技能时追加技能列表和技能目录信息
- 始终包含工具调用强制指导和任务完成规则

## 关键参数
- maxPromptLength: number  # 系统提示词最大长度（默认 16000，从 SKILL.md 的 8000 增大）
- BOUNDARY_MARKER: string  # 静态/动态边界标记
- lowPrioritySections: string[]  # 低优先级截断 section 列表
- mediumPrioritySections: string[]  # 中优先级截断 section 列表
- _lastSections: PromptSections | null  # 最近一次构建的 sections（供截断定位使用）

## 失败模式
- 提示词超长且截断后仍超限 → 强制截断到 maxLength - 50 字符并添加截断标记
- 截断时 section 内容在 prompt 中未找到 → 跳过该 section，继续尝试下一个
- _lastSections 为 null 时截断 → 无法精确定位 section，退化为简单字符截断
- BOUNDARY_MARKER 在最终 prompt 中未找到 → boundaryPosition 返回 -1