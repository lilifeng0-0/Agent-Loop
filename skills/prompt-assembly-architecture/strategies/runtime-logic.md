# 提示词组装架构 运行时逻辑

## 来源
- 源码目录：src/constants/, src/commands/, src/constants/outputStyles.ts

---

## 1. 系统提示词段落注册与缓存标记

### 源码文件
- src/constants/systemPromptSections.ts

### 核心逻辑
系统提示词被拆分为多个"段落"（Section），每个段落通过 `systemPromptSection()` 或 `DANGEROUS_uncachedSystemPromptSection()` 注册。两者核心区别在于 `cacheBreak` 标记：
- `systemPromptSection()` 设置 `cacheBreak: false`，表示该段落计算一次后可缓存，直到 `/clear` 或 `/compact` 才重新计算
- `DANGEROUS_uncachedSystemPromptSection()` 设置 `cacheBreak: true`，表示每轮都重新计算，当值变化时会破坏提示词缓存

`resolveSystemPromptSections()` 在解析时检查缓存：如果段落未标记 `cacheBreak` 且缓存中已有值，直接返回缓存值；否则重新计算并写入缓存。

### 关键函数
- `systemPromptSection(name, compute)` — 创建可缓存的系统提示词段落
- `DANGEROUS_uncachedSystemPromptSection(name, compute, _reason)` — 创建不可缓存的系统提示词段落，需提供破坏缓存的原因
- `resolveSystemPromptSections(sections)` — 批量解析段落，返回提示词字符串数组
- `clearSystemPromptSections()` — 清除所有段落缓存和 beta header 锁存状态

### 对 LLM 结果的影响
- 决定了 LLM 在每轮对话中看到的系统提示词内容是否稳定
- 标记为 `cacheBreak` 的段落（如 MCP 指令）在值变化时会导致整个提示词前缀缓存失效，增加延迟和成本
- 缓存段落只在会话重置时重新计算，保证 LLM 看到的指令在会话内一致

### 关键参数
- cacheBreak: boolean  # 是否每轮重新计算（true = 破坏缓存）
- name: string  # 段落名称，用作缓存键

### 缓存影响
- `cacheBreak: false` 的段落计算结果缓存在 `getSystemPromptSectionCache()` 中，不会导致缓存失效
- `cacheBreak: true` 的段落每轮重算，值变化时破坏系统提示词前缀缓存
- `/clear` 和 `/compact` 触发 `clearSystemPromptSections()` 清除所有缓存

### Feature Gate
- 无直接 feature gate，但被 `getSystemPrompt()` 中的 feature gate 间接控制

---

## 2. getSystemPrompt() 完整组装流程

### 源码文件
- src/constants/prompts.ts (L444-577)

### 核心逻辑
`getSystemPrompt()` 是系统提示词的核心组装函数，负责将所有段落按特定顺序排列，并划分静态区与动态区：

**组装流程：**
1. **简单模式检查**：如果 `CLAUDE_CODE_SIMPLE=1`，返回极简提示词
2. **Proactive/KAIROS 模式**：如果 proactive 模式激活，走简化路径
3. **标准模式**：
   - **静态区**（边界标记之前，可全局缓存）：
     - `getSimpleIntroSection()` — 自我介绍
     - `getSimpleSystemSection()` — 系统规则
     - `getSimpleDoingTasksSection()` — 编码任务指导（受 outputStyleConfig.keepCodingInstructions 控制）
     - `getActionsSection()` — 行动谨慎性指导
     - `getUsingYourToolsSection()` — 工具使用指导
     - `getSimpleToneAndStyleSection()` — 语气风格
     - `getOutputEfficiencySection()` — 输出效率
   - **SYSTEM_PROMPT_DYNAMIC_BOUNDARY** — 动态边界标记（仅在 `shouldUseGlobalCacheScope()` 为 true 时插入）
   - **动态区**（边界标记之后，通过注册表管理）：
     - `session_guidance` — 会话特定指导
     - `memory` — 记忆系统提示
     - `ant_model_override` — Ant 模型覆盖
     - `env_info_simple` — 环境信息
     - `language` — 语言偏好
     - `output_style` — 输出风格
     - `mcp_instructions` — MCP 服务器指令（DANGEROUS_uncached）
     - `scratchpad` — 临时目录说明
     - `frc` — 函数结果清理
     - `summarize_tool_results` — 工具结果摘要提示
     - `numeric_length_anchors` — 数值长度锚点（ant-only）
     - `token_budget` — token 预算提示
     - `brief` — Brief 工具提示

### 关键函数
- `getSystemPrompt(tools, model, additionalWorkingDirectories, mcpClients)` — 核心组装函数
- `shouldUseGlobalCacheScope()` — 决定是否插入动态边界标记
- `resolveSystemPromptSections(dynamicSections)` — 解析动态段落

### 对 LLM 结果的影响
- 静态区内容在全局缓存命中时 LLM 几乎"免费"获得，不影响首 token 延迟
- 动态区内容每次可能不同，直接影响 LLM 的行为指导
- `outputStyleConfig.keepCodingInstructions` 控制是否包含编码任务指导段落
- `mcp_instructions` 是唯一标记为 `DANGEROUS_uncached` 的段落，MCP 服务器连接/断开时破坏缓存

### 关键参数
- SYSTEM_PROMPT_DYNAMIC_BOUNDARY: '__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__'  # 静态/动态分界标记
- shouldUseGlobalCacheScope(): boolean  # 是否启用全局缓存范围
- outputStyleConfig.keepCodingInstructions: boolean  # 是否保留编码指令

### 缓存影响
- 静态区可使用 `cacheScope: 'global'`，跨组织共享缓存
- 动态区使用 `cacheScope: null` 或 `cacheScope: 'org'`
- 边界标记的位置决定了哪些内容可全局缓存
- MCP 指令变化（`cacheBreak: true`）会导致动态区缓存失效

### Feature Gate
- `feature('PROACTIVE')` / `feature('KAIROS')` — proactive 模式
- `feature('CACHED_MICROCOMPACT')` — 函数结果清理段落
- `feature('TOKEN_BUDGET')` — token 预算段落
- `feature('KAIROS')` / `feature('KAIROS_BRIEF')` — Brief 段落
- `feature('EXPERIMENTAL_SKILL_SEARCH')` — Skill 发现指导
- `feature('VERIFICATION_AGENT')` — 验证代理指导
- `shouldUseGlobalCacheScope()` — 全局缓存范围（firstParty only）
- `isMcpInstructionsDeltaEnabled()` — MCP 指令增量模式

---

## 3. 子智能体提示词增强

### 源码文件
- src/constants/prompts.ts (L760-791)

### 核心逻辑
`enhanceSystemPromptWithEnvDetails()` 为子智能体（Agent Tool 的子代理）增强系统提示词。子智能体不经过 `getSystemPrompt()` 的完整流程，因此需要单独注入关键信息：

1. 添加子智能体专用注意事项（绝对路径、避免 emoji、不用冒号引出工具调用）
2. 注入 Skill 发现指导（如果 EXPERIMENTAL_SKILL_SEARCH 启用且 DiscoverSkills 工具可用）
3. 注入环境信息（工作目录、git 状态、平台、模型名称等）

### 关键函数
- `enhanceSystemPromptWithEnvDetails(existingSystemPrompt, model, additionalWorkingDirectories, enabledToolNames)` — 子智能体提示词增强
- `computeEnvInfo(modelId, additionalWorkingDirectories)` — 计算环境信息
- `getDiscoverSkillsGuidance()` — Skill 发现指导文本

### 对 LLM 结果的影响
- 子智能体通过此函数获得与主会话等价的环境上下文
- Skill 发现指导使子智能体也能在任务中动态发现和调用技能
- 环境信息让子智能体知道当前工作目录、git 状态等，避免盲目操作

### 关键参数
- enabledToolNames: ReadonlySet<string>  # 子智能体启用的工具名称集合
- CLAUDE_COWORK_MEMORY_EXTRA_GUIDELINES: string  # Cowork 模式额外记忆指导

### 缓存影响
- 子智能体使用独立的缓存键（agentId），不影响主会话缓存
- Skill 发现指导的注入条件检查在每次调用时执行，不缓存

### Feature Gate
- `feature('EXPERIMENTAL_SKILL_SEARCH')` — Skill 发现指导注入
- `skillSearchFeatureCheck?.isSkillSearchEnabled()` — Skill 搜索功能开关
- `isUndercover()` — 隐身模式下隐藏模型名称

---

## 4. Skill 工具命令发现

### 源码文件
- src/commands.ts（通过 getSkillToolCommands 调用）

### 核心逻辑
`getSkillToolCommands()` 发现当前工作目录下可用的 Skill 工具命令。这些命令在系统提示词的 `session_guidance` 段落和 `getUsingYourToolsSection()` 中被引用，告知 LLM 可以通过 `SkillTool` 执行特定的 `/skill-name` 命令。

### 关键函数
- `getSkillToolCommands(cwd)` — 获取 Skill 工具命令列表
- `getMcpSkillCommands()` — 获取 MCP Skill 命令

### 对 LLM 结果的影响
- 决定了 LLM 知道哪些 Skill 命令可用
- Skill 命令列表变化会导致 `session_guidance` 段落内容变化
- 由于 `session_guidance` 是 `systemPromptSection`（可缓存），Skill 变化只在会话重置后生效

### 关键参数
- cwd: string  # 当前工作目录，影响 Skill 发现范围

### 缓存影响
- Skill 命令列表缓存在 `systemPromptSection('session_guidance')` 中
- 会话期间新增的 Skill 不会立即反映到系统提示词

---

## 5. 输出风格配置

### 源码文件
- src/constants/outputStyles.ts

### 核心逻辑
`getOutputStyleConfig()` 决定当前会话的输出风格配置。输出风格影响系统提示词的两个关键位置：
1. `getSimpleIntroSection()` — 自我介绍段落根据是否有输出风格调整措辞
2. `getSimpleDoingTasksSection()` — 编码任务指导段落受 `keepCodingInstructions` 控制
3. `getOutputStyleSection()` — 专门的输出风格段落

**配置优先级**（从低到高）：内置 < 插件 < 用户设置 < 项目设置 < 管理策略

**强制插件风格**：如果插件标记了 `forceForPlugin: true`，自动应用该风格，无需用户选择。

### 关键函数
- `getOutputStyleConfig()` — 获取当前输出风格配置
- `getAllOutputStyles(cwd)` — 获取所有可用输出风格
- `hasCustomOutputStyle()` — 检查是否使用自定义输出风格

### 对 LLM 结果的影响
- 输出风格直接改变 LLM 的行为模式（如 Explanatory 模式要求提供教育性洞察，Learning 模式要求用户参与编码）
- `keepCodingInstructions` 控制是否保留默认编码任务指导
- 自定义风格的 `prompt` 字段直接注入系统提示词，可完全改变 LLM 行为

### 关键参数
- keepCodingInstructions: boolean  # 是否保留编码指令
- forceForPlugin: boolean  # 插件是否强制应用此风格
- source: SettingSource  # 配置来源

### 缓存影响
- 输出风格配置缓存在 `systemPromptSection('output_style')` 中
- 会话期间切换输出风格不会立即生效（需要 `/clear`）

---

## 6. MCP 指令注入与增量模式切换

### 源码文件
- src/constants/prompts.ts (getMcpInstructionsSection)
- src/utils/mcpInstructionsDelta.ts

### 核心逻辑
MCP 服务器指令的注入有两种模式：

**传统模式**（`isMcpInstructionsDeltaEnabled() = false`）：
- MCP 指令作为 `DANGEROUS_uncachedSystemPromptSection('mcp_instructions')` 注入系统提示词
- 每轮重新计算，MCP 服务器连接/断开时破坏提示词缓存

**增量模式**（`isMcpInstructionsDeltaEnabled() = true`）：
- 系统提示词中不再包含 MCP 指令段落（返回 null）
- MCP 指令通过 `mcp_instructions_delta` 附件注入，只发送新增/移除的增量
- 避免了 MCP 服务器延迟连接导致的缓存失效

### 关键函数
- `getMcpInstructionsSection(mcpClients)` — 传统模式的 MCP 指令段落
- `isMcpInstructionsDeltaEnabled()` — 增量模式开关
- `getMcpInstructionsDelta(mcpClients, messages, clientSideInstructions)` — 计算增量

### 对 LLM 结果的影响
- 传统模式下，MCP 服务器延迟连接会导致系统提示词变化，LLM 可能在后续轮次看到新指令
- 增量模式下，MCP 指令作为附件注入，不影响系统提示词稳定性
- 客户端侧指令（如 claude-in-chrome）可追加到服务器指令中

### 关键参数
- isMcpInstructionsDeltaEnabled: boolean  # 增量模式开关
- CLAUDE_CODE_MCP_INSTR_DELTA: string  # 环境变量覆盖
- tengu_basalt_3kr: boolean  # GrowthBook feature flag

### 缓存影响
- 传统模式：MCP 指令变化破坏系统提示词缓存（`cacheBreak: true`）
- 增量模式：MCP 指令通过附件注入，不影响系统提示词缓存
- 增量模式是缓存优化的关键改进

### Feature Gate
- `isMcpInstructionsDeltaEnabled()` — 由 `CLAUDE_CODE_MCP_INSTR_DELTA` 环境变量、`USER_TYPE=ant` 或 `tengu_basalt_3kr` GrowthBook flag 控制

---

## 7. 环境信息计算

### 源码文件
- src/constants/prompts.ts (L606-710)

### 核心逻辑
`computeSimpleEnvInfo()` 计算并格式化当前运行环境信息，注入系统提示词的动态区。包含：
- 工作目录（CWD）
- Git 仓库状态
- 工作树（worktree）检测
- 平台和 Shell 信息
- 模型名称和知识截止日期
- 最新模型家族信息
- Claude Code 可用平台列表

**Undercover 模式**：当 `USER_TYPE=ant` 且 `isUndercover()` 为 true 时，所有模型名称/ID 被隐藏，防止内部信息泄露。

### 关键函数
- `computeSimpleEnvInfo(modelId, additionalWorkingDirectories)` — 简化版环境信息
- `computeEnvInfo(modelId, additionalWorkingDirectories)` — 完整版环境信息（子智能体用）
- `getKnowledgeCutoff(modelId)` — 获取模型知识截止日期

### 对 LLM 结果的影响
- LLM 通过环境信息知道当前工作目录、平台、Shell 类型，影响其生成的命令语法
- 模型名称告知 LLM 自身能力边界
- 知识截止日期帮助 LLM 判断是否了解某个时间点之后的信息
- Windows 平台提示使用 Unix 语法

### 关键参数
- getCwd(): string  # 当前工作目录
- isUndercover(): boolean  # 是否隐藏模型信息
- CLAUDE_4_5_OR_4_6_MODEL_IDS  # 最新模型 ID 映射

### 缓存影响
- 环境信息缓存在 `systemPromptSection('env_info_simple')` 中
- 工作目录变化不会在会话中自动反映

---

## 8. 函数结果清理段落

### 源码文件
- src/constants/prompts.ts (L821-841)

### 核心逻辑
`getFunctionResultClearingSection()` 在启用缓存微压缩（Cached Microcompact）时注入提示，告知 LLM 旧的工具结果会被自动清理。这个段落的存在让 LLM 知道需要在自己的回复中记录重要信息，因为原始工具结果可能后续被清除。

### 关键函数
- `getFunctionResultClearingSection(model)` — 函数结果清理提示段落
- `getCachedMCConfigForFRC()` — 获取缓存 MC 配置

### 对 LLM 结果的影响
- 促使 LLM 在使用工具结果后主动记录关键信息
- 减少 LLM 因工具结果被清除而丢失上下文的情况

### 关键参数
- config.enabled: boolean  # 缓存 MC 是否启用
- config.systemPromptSuggestSummaries: boolean  # 是否在系统提示词中建议摘要
- config.supportedModels: string[]  # 支持的模型模式列表
- config.keepRecent: number  # 保留最近 N 个工具结果

### 缓存影响
- 此段落缓存在 `systemPromptSection('frc')` 中
- 不直接导致缓存失效

### Feature Gate
- `feature('CACHED_MICROCOMPACT')` — 缓存微压缩功能开关