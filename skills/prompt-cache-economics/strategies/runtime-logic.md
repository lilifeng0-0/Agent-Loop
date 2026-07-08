# 提示词缓存经济学 运行时逻辑

## 来源
- 源码目录：src/utils/api.ts, src/services/api/promptCacheBreakDetection.ts, src/utils/mcpInstructionsDelta.ts, src/utils/betas.ts, src/constants/betas.ts, src/services/compact/microCompact.ts

---

## 1. 系统提示词前缀分割

### 源码文件
- src/utils/api.ts (L321-435)

### 核心逻辑
`splitSysPromptPrefix()` 是提示词缓存的核心分割函数，将系统提示词数组分割为多个块（Block），每个块带有不同的缓存范围（cacheScope）。分割策略取决于三个条件：

**模式 1：MCP 工具存在（skipGlobalCacheForSystemPrompt=true）**
- 返回最多 3 个块，使用 org 级缓存
- 归属头（cacheScope=null）→ 系统提示词前缀（cacheScope='org'）→ 其余内容（cacheScope='org'）
- 跳过全局缓存：MCP 工具是用户配置的，不同用户之间无法共享

**模式 2：全局缓存模式 + 边界标记（1P only）**
- 返回最多 4 个块
- 归属头（cacheScope=null）→ 系统提示词前缀（cacheScope=null）→ 静态内容（cacheScope='global'）→ 动态内容（cacheScope=null）
- 静态内容在边界标记之前，可跨组织全局缓存
- 动态内容在边界标记之后，不缓存

**模式 3：默认模式（3P 提供商或边界缺失）**
- 返回最多 3 个块，使用 org 级缓存
- 归属头（cacheScope=null）→ 系统提示词前缀（cacheScope='org'）→ 其余内容（cacheScope='org'）

**特殊处理**：
- `x-anthropic-billing-header` 开头的内容始终作为第一个块，cacheScope=null
- `CLI_SYSPROMPT_PREFIXES` 集合中的内容作为前缀块
- `SYSTEM_PROMPT_DYNAMIC_BOUNDARY` 标记被过滤掉，不进入最终输出

### 关键函数
- `splitSysPromptPrefix(systemPrompt, options?)` — 核心分割函数
- `logAPIPrefix(systemPrompt)` — 记录前缀哈希用于分析
- `appendSystemContext(systemPrompt, context)` — 追加系统上下文

### 对 LLM 结果的影响
- 缓存命中时 LLM 不需要重新处理系统提示词，显著降低首 token 延迟
- 全局缓存（cacheScope='global'）允许跨组织共享，缓存命中率更高
- MCP 工具存在时降级为 org 级缓存，命中率降低但避免跨用户污染

### 关键参数
- shouldUseGlobalCacheScope(): boolean  # 是否启用全局缓存范围
- skipGlobalCacheForSystemPrompt: boolean  # 是否因 MCP 工具跳过全局缓存
- CLI_SYSPROMPT_PREFIXES: Set<string>  # 系统提示词前缀集合
- SYSTEM_PROMPT_DYNAMIC_BOUNDARY: string  # 静态/动态边界标记

### 缓存影响
- 这是缓存策略的核心决策点
- cacheScope='global' 的块可跨组织共享缓存（5min/1h TTL）
- cacheScope='org' 的块仅在同一组织内共享
- cacheScope=null 的块不缓存
- 归属头始终不缓存，避免计费信息泄露到缓存

### Feature Gate
- `shouldUseGlobalCacheScope()` — 由 `getAPIProvider() === 'firstParty'` 和 `!CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS` 控制

---

## 2. 全局缓存范围控制

### 源码文件
- src/utils/betas.ts (L227-232)
- src/constants/betas.ts

### 核心逻辑
`shouldUseGlobalCacheScope()` 决定是否启用全局缓存范围。全局缓存允许提示词前缀在不同组织之间共享，大幅提高缓存命中率。

**启用条件**：
1. API 提供商为 firstParty（直连 Anthropic API）
2. 未设置 `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS` 环境变量

**排除 Foundry 的原因**：GrowthBook 从未对 Foundry 用户进行过全局缓存范围的实验分组，因此 Foundry 没有实验数据支持启用此功能。

**Beta Header 传递**：
- `PROMPT_CACHING_SCOPE_BETA_HEADER = 'prompt-caching-scope-2026-01-05'`
- 仅在 `shouldIncludeFirstPartyOnlyBetas()` 为 true 时发送
- 该 header 本身是 no-op，需要配合 scope 字段才生效

### 关键函数
- `shouldUseGlobalCacheScope()` — 全局缓存范围开关
- `shouldIncludeFirstPartyOnlyBetas()` — 是否包含 1P 专属 beta headers
- `getAllModelBetas(model)` — 获取所有模型 beta headers（包含缓存相关）

### 对 LLM 结果的影响
- 全局缓存命中时，LLM 的首 token 延迟从数秒降至毫秒级
- 非全局缓存模式下，缓存仅在组织内共享，命中率较低
- 3P 提供商（Bedrock/Vertex）始终使用 org 级缓存

### 关键参数
- getAPIProvider(): 'firstParty' | 'bedrock' | 'vertex' | 'foundry'  # API 提供商
- CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: string  # 实验性 beta 杀开关
- PROMPT_CACHING_SCOPE_BETA_HEADER: string  # 缓存范围 beta header

### 缓存影响
- 全局缓存范围是缓存经济学的核心杠杆
- 启用后，相同系统提示词前缀在不同用户之间共享缓存
- 缓存 TTL 分为 5min（默认）和 1h（特定条件）

---

## 3. 缓存断裂检测

### 源码文件
- src/services/api/promptCacheBreakDetection.ts

### 核心逻辑
缓存断裂检测系统分两阶段工作：

**阶段 1：recordPromptState()（API 调用前）**
- 记录当前系统提示词、工具模式、模型、beta headers 等状态的哈希
- 与前一次调用的状态对比，检测变化
- 将变化存储为 `pendingChanges`，但不触发事件

**阶段 2：checkResponseForCacheBreak()（API 调用后）**
- 检查 API 响应中的 cache_read_tokens 是否下降超过 5% 且绝对值超过 2000
- 如果检测到缓存断裂，使用阶段 1 的 pendingChanges 解释原因
- 记录 `tengu_prompt_cache_break` 分析事件

**检测的变化维度**：
- 系统提示词变化（systemHash）
- 工具模式变化（toolsHash + perToolHashes）
- 模型变化
- 快速模式切换
- 缓存控制变化（scope/TTL 翻转）
- 全局缓存策略变化
- Beta headers 变化
- 自动模式切换
- 超额状态变化
- 缓存微压缩切换
- Effort 值变化
- Extra body 参数变化

**TTL 过期检测**：
- 如果距上次助手消息超过 5 分钟，标记为"可能的 5min TTL 过期"
- 如果超过 1 小时，标记为"可能的 1h TTL 过期"
- 如果在 5 分钟内且无客户端变化，标记为"可能是服务端原因"

**缓存删除通知**：
- `notifyCacheDeletion()` — 通知缓存微压缩发送了 cache_edits 删除，预期缓存读取 token 下降
- `notifyCompaction()` — 通知压缩发生，重置缓存读取基线

### 关键函数
- `recordPromptState(snapshot)` — 阶段 1：记录状态并检测变化
- `checkResponseForCacheBreak(querySource, cacheReadTokens, ...)` — 阶段 2：检测实际缓存断裂
- `notifyCacheDeletion(querySource, agentId?)` — 通知缓存删除（预期下降）
- `notifyCompaction(querySource, agentId?)` — 通知压缩（重置基线）

### 对 LLM 结果的影响
- 缓存断裂直接导致 LLM 首 token 延迟增加（需要重新处理系统提示词）
- 检测系统本身不影响 LLM 行为，但帮助开发者识别和修复缓存失效问题
- 通过识别缓存断裂原因，可以优化提示词组装策略以减少断裂

### 关键参数
- MIN_CACHE_MISS_TOKENS: 2000  # 触发缓存断裂警告的最小绝对 token 下降
- CACHE_TTL_5MIN_MS: 300000  # 5 分钟 TTL 阈值
- CACHE_TTL_1HOUR_MS: 3600000  # 1 小时 TTL 阈值
- MAX_TRACKED_SOURCES: 10  # 最大追踪源数量

### 缓存影响
- 这是缓存断裂的**检测**系统，不直接影响缓存行为
- 通过分析缓存断裂原因，间接指导缓存优化策略
- `notifyCacheDeletion()` 和 `notifyCompaction()` 防止误报

### Feature Gate
- `feature('PROMPT_CACHE_BREAK_DETECTION')` — 缓存断裂检测功能开关

---

## 4. MCP 指令增量更新

### 源码文件
- src/utils/mcpInstructionsDelta.ts

### 核心逻辑
MCP 指令增量更新系统通过差量方式注入 MCP 服务器指令，避免全量重算导致缓存失效。

**核心机制**：
1. 扫描消息历史中已有的 `mcp_instructions_delta` 附件，构建已宣布的服务器名称集合
2. 对比当前连接的 MCP 服务器，找出新增和移除的服务器
3. 只为新增服务器生成指令块，移除的服务器仅记录名称
4. 如果无变化，返回 null（不注入任何内容）

**客户端侧指令**：
- 某些 MCP 服务器（如 claude-in-chrome）有客户端侧合成的指令
- 这些指令追加到服务器自身指令之后
- 客户端侧指令通过 `ClientSideInstruction` 类型传递

**指令不可变性**：
- MCP 服务器的指令在连接握手时设定，之后不可变
- 因此差量比较基于服务器名称，而非内容

### 关键函数
- `isMcpInstructionsDeltaEnabled()` — 增量模式开关
- `getMcpInstructionsDelta(mcpClients, messages, clientSideInstructions)` — 计算增量

### 对 LLM 结果的影响
- 增量模式下，LLM 通过附件看到新增的 MCP 指令
- 移除的服务器名称被记录，LLM 知道哪些工具不再可用
- 避免了传统模式下 MCP 服务器延迟连接导致的系统提示词变化

### 关键参数
- isMcpInstructionsDeltaEnabled(): boolean  # 增量模式开关
- CLAUDE_CODE_MCP_INSTR_DELTA: string  # 环境变量覆盖
- tengu_basalt_3kr: boolean  # GrowthBook feature flag
- USER_TYPE: string  # ant 用户默认启用

### 缓存影响
- **这是缓存优化的关键逻辑**
- 传统模式：MCP 指令作为 `DANGEROUS_uncachedSystemPromptSection` 注入，每轮重算，值变化时破坏系统提示词前缀缓存
- 增量模式：MCP 指令通过附件注入，不影响系统提示词内容，不破坏缓存
- 新增 MCP 服务器不再导致缓存断裂

### Feature Gate
- `isMcpInstructionsDeltaEnabled()` — 由环境变量、USER_TYPE 或 GrowthBook flag 控制

---

## 5. 缓存微压缩（Cached Microcompact）

### 源码文件
- src/services/compact/microCompact.ts
- src/services/compact/cachedMicrocompact.ts（动态加载）
- src/services/compact/timeBasedMCConfig.ts

### 核心逻辑
缓存微压缩是一种特殊的上下文压缩方式，通过 API 的 `cache_edits` 机制删除旧工具结果，而不破坏已缓存的提示词前缀。

**两种触发路径**：

**时间触发**（`maybeTimeBasedMicrocompact`）：
- 当距上次助手消息超过阈值（如 5 分钟）时触发
- 假设服务器缓存已过期，直接修改消息内容（替换为 `[Old tool result content cleared]`）
- 因为缓存已冷，不需要使用 cache_edits

**计数触发**（`cachedMicrocompactPath`）：
- 当注册的工具结果数量超过阈值时触发
- 使用 `cache_edits` API 删除旧工具结果，不修改本地消息内容
- 保留最近 N 个工具结果
- 通过 `cache_reference` 和 `cache_edits` 在 API 层面操作

**关键特性**：
- 不修改本地消息内容（cache_edits 在 API 层面添加）
- 删除操作通过 `notifyCacheDeletion()` 通知缓存断裂检测系统
- 删除后 LLM 不再看到旧工具结果，但工具调用本身仍保留在上下文中
- `pendingCacheEdits` 在 API 调用前准备，调用后 pin 到特定位置

### 关键函数
- `microcompactMessages(messages, toolUseContext?, querySource?)` — 微压缩入口
- `cachedMicrocompactPath(messages, querySource)` — 缓存微压缩路径
- `maybeTimeBasedMicrocompact(messages, querySource)` — 时间触发路径
- `consumePendingCacheEdits()` — 消费待处理的缓存编辑
- `pinCacheEdits(userMessageIndex, block)` — 固定缓存编辑到特定位置
- `evaluateTimeBasedTrigger(messages, querySource)` — 评估时间触发条件

### 对 LLM 结果的影响
- 旧工具结果被清除后，LLM 失去对之前工具调用的详细上下文
- 系统提示词中的 `Function Result Clearing` 段落提醒 LLM 记录重要信息
- 最近 N 个工具结果始终保留，确保 LLM 有足够的工作上下文

### 关键参数
- COMPACTABLE_TOOLS: Set<string>  # 可压缩的工具名称集合
- config.triggerThreshold: number  # 触发阈值（工具结果数量）
- config.keepRecent: number  # 保留最近 N 个工具结果
- config.gapThresholdMinutes: number  # 时间触发的间隔阈值（分钟）
- IMAGE_MAX_TOKEN_SIZE: 2000  # 图片 token 估算值

### 缓存影响
- **缓存微压缩是缓存经济学的核心优化**
- 时间触发：直接修改消息内容，缓存必然失效（但假设已过期）
- 计数触发：通过 cache_edits 删除，不破坏缓存前缀
- `notifyCacheDeletion()` 防止缓存断裂检测误报
- 时间触发后重置缓存 MC 状态，避免后续 cache_edit 尝试删除不存在的条目

### Feature Gate
- `feature('CACHED_MICROCOMPACT')` — 缓存微压缩功能开关
- `mod.isCachedMicrocompactEnabled()` — 运行时开关
- `mod.isModelSupportedForCacheEditing(model)` — 模型支持检查
- `isMainThreadSource(querySource)` — 仅主线程触发

---

## 6. Beta Headers 与缓存控制

### 源码文件
- src/utils/betas.ts
- src/constants/betas.ts

### 核心逻辑
Beta headers 是影响 API 行为的关键参数，包括缓存行为。`getAllModelBetas()` 根据 model、provider、feature flags 等条件组装完整的 beta header 列表。

**与缓存直接相关的 Beta Headers**：
- `PROMPT_CACHING_SCOPE_BETA_HEADER` — 启用缓存范围控制
- `AFK_MODE_BETA_HEADER` — 自动模式（latched，不破坏缓存）
- `FAST_MODE_BETA_HEADER` — 快速模式
- `CONTEXT_MANAGEMENT_BETA_HEADER` — 上下文管理（工具清理/思考保留）

**缓存稳定性机制**：
- Beta headers 变化会导致缓存断裂（被 promptCacheBreakDetection 检测）
- AFK 模式和超额状态的 beta header 使用"锁存"（latch）机制：一旦在会话中启用，后续不再切换，避免缓存断裂
- `clearBetasCaches()` 在模型切换时清除缓存

**Provider 差异**：
- Bedrock：部分 beta headers 通过 extraBodyParams 传递，不放在 headers 中
- Vertex：使用不同的 tool search beta header
- Foundry：支持所有 1P 功能，但不参与全局缓存范围实验

### 关键函数
- `getAllModelBetas(model)` — 获取所有模型 beta headers（memoized）
- `getModelBetas(model)` — 获取模型 beta headers（过滤 Bedrock 不支持的）
- `getMergedBetas(model, options?)` — 合并 SDK 提供的 beta headers
- `shouldIncludeFirstPartyOnlyBetas()` — 是否包含 1P 专属 beta headers
- `clearBetasCaches()` — 清除 beta 缓存

### 对 LLM 结果的影响
- Beta headers 控制 API 的行为特性（如交错思考、结构化输出等）
- Beta headers 变化导致缓存断裂，间接影响 LLM 的首 token 延迟
- 锁存机制确保会话内 beta headers 稳定，避免不必要的缓存失效

### 关键参数
- CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: string  # 实验性 beta 杀开关
- BEDROCK_EXTRA_PARAMS_HEADERS: Set<string>  # Bedrock 通过 extraBody 传递的 headers
- ANTHROPIC_BETAS: string  # 用户自定义 beta headers（逗号分隔）

### 缓存影响
- Beta headers 变化是缓存断裂的主要原因之一
- 锁存机制（AFK、超额状态）减少了因 beta 翻转导致的缓存断裂
- `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS` 杀开关同时影响 beta headers 和工具模式中的实验性字段
- Bedrock 的特殊处理确保 beta headers 不被 API 拒绝

---

## 7. 工具模式缓存与 Schema 稳定性

### 源码文件
- src/utils/api.ts (L119-266)

### 核心逻辑
`toolToAPISchema()` 将工具对象转换为 API schema，并实现会话级缓存以保持 schema 稳定性。

**缓存机制**：
- 基础 schema（name, description, input_schema, strict, eager_input_streaming）在会话内缓存
- 缓存键为工具名称（MCP 工具包含 inputJSONSchema）
- 防止 GrowthBook feature flag 翻转（tengu_tool_pear, tengu_fgts）或工具 prompt 漂移导致 schema 变化

**每请求覆盖层**：
- `defer_loading` 和 `cache_control` 每次调用可能不同
- 从缓存的 base 复制字段，避免修改缓存对象

**Swarm 字段过滤**：
- 当 `isAgentSwarmsEnabled()` 为 false 时，从工具 schema 中移除 swarm 相关字段
- 防止外部用户看到 swarm 功能

**实验性 Beta 杀开关**：
- `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1` 时，从工具 schema 中剥离所有非基础字段
- 仅保留 name, description, input_schema, cache_control

### 关键函数
- `toolToAPISchema(tool, options)` — 工具转 API schema
- `filterSwarmFieldsFromSchema(toolName, schema)` — 过滤 swarm 字段
- `getToolSchemaCache()` — 获取工具 schema 缓存

### 对 LLM 结果的影响
- 工具 schema 的稳定性直接影响缓存命中率
- Schema 变化（如描述更新、字段增减）导致缓存断裂
- Swarm 字段过滤确保非 EAP 用户看不到 swarm 功能
- 严格模式（strict）和结构化输出影响 LLM 的工具调用格式

### 关键参数
- tengu_tool_pear: boolean  # 严格工具 feature flag
- tengu_fgts: boolean  # 细粒度工具流式 feature flag
- CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: string  # 实验性 beta 杀开关
- defer_loading: boolean  # 工具搜索延迟加载标记
- cache_control: {type, scope, ttl}  # 缓存控制标记

### 缓存影响
- 工具 schema 缓存确保会话内 schema 稳定
- 缓存键包含 inputJSONSchema，确保结构化输出工具的 schema 唯一性
- `cache_control` 字段在工具 schema 上设置缓存标记，影响 API 层面的缓存行为
- 工具 schema 变化（新增/移除/描述变更）是缓存断裂的常见原因