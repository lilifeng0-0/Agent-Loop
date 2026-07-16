# 上下文卫生系统 运行时逻辑

## 来源
- 源码目录：src/query.ts, src/services/compact/, src/memdir/memdir.ts, src/utils/attachments.ts

---

## 1. 主查询循环与压缩决策

### 源码文件
- src/query.ts

### 核心逻辑
`query()` 函数是 Claude Code 的主查询循环，每轮对话都经过以下压缩决策链：

**查询循环中的压缩层次（按执行顺序）**：

1. **工具结果预算**（`applyToolResultBudget`）
   - 在微压缩之前执行
   - 对聚合工具结果大小施加每消息预算
   - 缓存微压缩通过 tool_use_id 操作，不检查内容，因此两者可干净组合

2. **Snip 压缩**（`feature('HISTORY_SNIP')`）
   - 在微压缩之前执行
   - 释放的 token 数传递给自动压缩，使其阈值检查反映 snip 的节省
   - 边界消息通过 yield 发出

3. **微压缩**（`deps.microcompact`）
   - 在自动压缩之前执行
   - 可能产生 `pendingCacheEdits`（缓存微压缩路径）
   - 边界消息延迟到 API 响应后

4. **上下文折叠**（`feature('CONTEXT_COLLAPSE')`）
   - 在自动压缩之前执行
   - 投影折叠视图并可能提交更多折叠
   - 不 yield 任何消息——折叠视图是对 REPL 完整历史的读取时投影
   - 如果折叠将上下文降到自动压缩阈值以下，自动压缩成为 no-op

5. **自动压缩**（`deps.autocompact`）
   - 最后执行的压缩层
   - 如果前面的层次已将上下文降到阈值以下，此步骤跳过
   - 压缩后重置 autoCompactTracking 状态

**阻塞检查**：
- 当自动压缩关闭且 token 超过阻塞限制时，阻止查询继续
- 压缩刚完成后跳过检查（token 估算使用旧值）
- compact/session_memory 查询源跳过检查（会死锁）
- 反应式压缩或上下文折叠启用时跳过（它们有自己的恢复机制）

**task_budget 追踪**：
- 压缩后捕获压缩前最终上下文窗口
- 从总预算中减去，跨多次压缩累计

### 关键函数
- `query(params)` — 主查询生成器
- `queryLoop(params, consumedCommandUuids)` — 查询循环核心
- `buildQueryConfig()` — 构建查询配置（快照不可变环境状态）
- `applyToolResultBudget(messages, ...)` — 应用工具结果预算
- `createBudgetTracker()` — 创建 token 预算追踪器

### 对 LLM 结果的影响
- 压缩决策链决定了 LLM 在每轮对话中看到的上下文内容
- 过早压缩会丢失重要上下文，过晚压缩会导致 prompt-too-long 错误
- 各压缩层次的执行顺序确保了最优的上下文管理
- Snip 的 token 节省被传递给自动压缩，避免重复压缩

### 关键参数
- AUTOCOMPACT_BUFFER_TOKENS: 13000  # 自动压缩缓冲区
- MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES: 3  # 连续失败上限
- taskBudget: {total: number}  # API 任务预算
- snipTokensFreed: number  # Snip 释放的 token 数

### 缓存影响
- 压缩后通过 `notifyCompaction()` 重置缓存读取基线
- 缓存微压缩的 `pendingCacheEdits` 延迟到 API 响应后处理
- 上下文折叠不修改消息内容，不影响缓存

### Feature Gate
- `feature('HISTORY_SNIP')` — Snip 压缩
- `feature('CONTEXT_COLLAPSE')` — 上下文折叠
- `feature('CACHED_MICROCOMPACT')` — 缓存微压缩
- `feature('TOKEN_BUDGET')` — Token 预算
- `feature('REACTIVE_COMPACT')` — 反应式压缩

---

## 2. 自动压缩服务

### 源码文件
- src/services/compact/autoCompact.ts

### 核心逻辑
自动压缩服务在上下文接近窗口上限时自动触发压缩，避免 prompt-too-long 错误。

**触发条件**（`shouldAutoCompact`）：
1. 查询源不是 `session_memory` 或 `compact`（避免递归死锁）
2. 查询源不是 `marble_origami`（上下文折叠代理，避免破坏主线程状态）
3. 自动压缩未被禁用（`DISABLE_COMPACT`、`DISABLE_AUTO_COMPACT`、用户设置）
4. 非反应式压缩优先模式（`tengu_cobalt_raccoon`）
5. 非上下文折叠优先模式
6. token 使用量超过自动压缩阈值

**自动压缩阈值计算**：
- `getAutoCompactThreshold(model)` = `getEffectiveContextWindowSize(model) - 13000`
- 有效上下文窗口 = 模型上下文窗口 - 摘要输出预留 token
- 环境变量 `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` 可覆盖阈值百分比

**压缩路径**：
1. **会话记忆压缩**（`trySessionMemoryCompaction`）— 优先尝试
2. **标准压缩**（`compactConversation`）— 回退路径

**断路器**：
- 连续失败 3 次后停止尝试自动压缩
- 防止上下文不可恢复地超过限制时反复浪费 API 调用

**压缩后清理**：
- `runPostCompactCleanup()` — 清理压缩后状态
- `notifyCompaction()` — 通知缓存断裂检测系统重置基线
- `markPostCompaction()` — 标记压缩后状态

### 关键函数
- `shouldAutoCompact(messages, model, querySource?, snipTokensFreed)` — 是否应该自动压缩
- `autoCompactIfNeeded(messages, toolUseContext, cacheSafeParams, ...)` — 执行自动压缩
- `getAutoCompactThreshold(model)` — 获取自动压缩阈值
- `getEffectiveContextWindowSize(model)` — 获取有效上下文窗口大小
- `isAutoCompactEnabled()` — 自动压缩是否启用
- `calculateTokenWarningState(tokenUsage, model)` — 计算 token 警告状态

### 对 LLM 结果的影响
- 自动压缩将旧对话摘要化，LLM 失去详细的历史上下文
- 摘要质量直接影响 LLM 在压缩后轮次的表现
- 断路器防止无限重试，但在极端情况下 LLM 可能因上下文不足而表现下降

### 关键参数
- AUTOCOMPACT_BUFFER_TOKENS: 13000  # 自动压缩缓冲区
- WARNING_THRESHOLD_BUFFER_TOKENS: 20000  # 警告阈值缓冲区
- ERROR_THRESHOLD_BUFFER_TOKENS: 20000  # 错误阈值缓冲区
- MANUAL_COMPACT_BUFFER_TOKENS: 3000  # 手动压缩缓冲区
- MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES: 3  # 连续失败上限
- MAX_OUTPUT_TOKENS_FOR_SUMMARY: 20000  # 摘要输出 token 上限
- CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: string  # 阈值百分比覆盖
- CLAUDE_CODE_AUTO_COMPACT_WINDOW: string  # 上下文窗口覆盖

### 缓存影响
- 压缩后通过 `notifyCompaction()` 重置缓存读取基线
- 压缩使用 forked-agent 路径共享主会话的提示词缓存
- `tengu_compact_cache_prefix` feature flag 控制缓存共享（默认启用）

### Feature Gate
- `DISABLE_COMPACT` / `DISABLE_AUTO_COMPACT` — 禁用压缩
- `feature('REACTIVE_COMPACT')` + `tengu_cobalt_raccoon` — 反应式优先模式
- `feature('CONTEXT_COLLAPSE')` — 上下文折叠优先模式
- `tengu_compact_cache_prefix` — 压缩缓存共享

---

## 3. 对话压缩核心逻辑

### 源码文件
- src/services/compact/compact.ts

### 核心逻辑
`compactConversation()` 是对话压缩的核心实现，将旧消息摘要化并保留最近的对话历史。

**压缩流程**：
1. **Pre-compact Hooks** — 执行预压缩钩子，允许自定义压缩指令
2. **摘要生成** — 使用 forked-agent 生成对话摘要
   - 共享主会话的提示词缓存（`tengu_compact_cache_prefix`）
   - 如果摘要请求本身触发 prompt-too-long，截断最旧的 API 轮次并重试（最多 3 次）
3. **状态清理** — 清除 readFileState 和 loadedNestedMemoryPaths
4. **后压缩附件生成**：
   - 文件附件恢复（最多 5 个文件，每个 5000 token）
   - 异步代理附件
   - 计划附件
   - 计划模式附件
   - 技能附件（每个最多 5000 token，总预算 25000 token）
   - 延迟工具增量附件（重新宣布完整集合）
   - 代理列表增量附件
   - MCP 指令增量附件
5. **Session Start Hooks** — 压缩后执行会话开始钩子
6. **构建后压缩消息** — boundaryMarker + summaryMessages + messagesToKeep + attachments + hookResults

**图片剥离**：
- 压缩前从用户消息中剥离图片块，替换为 `[image]`/`[document]` 标记
- 防止压缩 API 调用本身触发 prompt-too-long

**重复注入附件剥离**：
- 过滤掉 `skill_discovery` 和 `skill_listing` 附件（压缩后会重新注入）

**PTL 重试**：
- 压缩请求本身触发 prompt-too-long 时，截断最旧的 API 轮次
- 保留至少一个轮次用于摘要
- 最多重试 3 次

### 关键函数
- `compactConversation(messages, context, cacheSafeParams, ...)` — 核心压缩函数
- `buildPostCompactMessages(result)` — 构建后压缩消息数组
- `stripImagesFromMessages(messages)` — 剥离图片
- `stripReinjectedAttachments(messages)` — 剥离重复注入附件
- `truncateHeadForPTLRetry(messages, ptlResponse)` — PTL 重试截断
- `mergeHookInstructions(userInstructions, hookInstructions)` — 合并钩子指令

### 对 LLM 结果的影响
- 压缩后 LLM 看到的是摘要而非原始对话，丢失细节但保留关键信息
- 后压缩附件恢复确保 LLM 仍然有文件、计划、技能等关键上下文
- 延迟工具/MCP 指令增量重新宣布确保 LLM 知道所有可用工具
- 图片被剥离，LLM 不再看到之前的图片内容

### 关键参数
- POST_COMPACT_MAX_FILES_TO_RESTORE: 5  # 恢复文件数上限
- POST_COMPACT_TOKEN_BUDGET: 50000  # 后压缩 token 预算
- POST_COMPACT_MAX_TOKENS_PER_FILE: 5000  # 每文件 token 上限
- POST_COMPACT_MAX_TOKENS_PER_SKILL: 5000  # 每技能 token 上限
- POST_COMPACT_SKILLS_TOKEN_BUDGET: 25000  # 技能总 token 预算
- MAX_COMPACT_STREAMING_RETRIES: 2  # 流式重试上限
- MAX_PTL_RETRIES: 3  # PTL 重试上限

### 缓存影响
- 压缩使用 forked-agent 路径，共享主会话的提示词缓存前缀
- 压缩后通过 `notifyCompaction()` 重置缓存读取基线
- 延迟工具/MCP 增量附件在压缩后重新宣布，确保工具上下文完整

---

## 4. 记忆注入逻辑

### 源码文件
- src/memdir/memdir.ts

### 核心逻辑
`loadMemoryPrompt()` 构建并注入记忆系统的提示词到系统提示词中。根据启用的记忆系统类型，分派不同的构建路径：

**分派逻辑**：
1. **KAIROS 每日日志模式**（`feature('KAIROS')` + `autoEnabled` + `getKairosActive()`）
   - 长期助手会话使用追加式日志而非维护 MEMORY.md 索引
   - 日志路径模式：`{memoryDir}/logs/YYYY/MM/YYYY-MM-DD.md`
   - 提示词被 `systemPromptSection('memory')` 缓存，日期变化时通过 `date_change` 附件通知

2. **团队记忆 + 个人记忆**（`feature('TEAMMEM')` + `isTeamMemoryEnabled()`）
   - 合并提示词，包含两个目录
   - 团队目录在个人目录的子目录下

3. **仅个人记忆**（`autoEnabled`）
   - 标准记忆提示词，包含 MEMORY.md 索引

4. **记忆禁用**
   - 返回 null，记录 `tengu_memdir_disabled` 事件

**MEMORY.md 截断**：
- 行数上限：200 行
- 字节上限：25,000 字节
- 超限时截断并附加警告
- 长行索引会被字节上限捕获

**目录保证**：
- `ensureMemoryDirExists()` 确保记忆目录存在
- 提示词中声明"目录已存在"，避免 LLM 浪费轮次检查

**Cowork 额外指导**：
- `CLAUDE_COWORK_MEMORY_EXTRA_GUIDELINES` 环境变量注入额外记忆指导

**搜索过去上下文**（`tengu_coral_fern` feature flag）：
- 启用时添加"搜索过去上下文"段落
- 提供记忆目录和会话转录日志的搜索命令

### 关键函数
- `loadMemoryPrompt()` — 加载记忆提示词（入口）
- `buildMemoryPrompt(params)` — 构建包含 MEMORY.md 内容的完整提示词
- `buildMemoryLines(displayName, memoryDir, extraGuidelines?, skipIndex?)` — 构建记忆行为指令
- `buildAssistantDailyLogPrompt(skipIndex?)` — 构建 KAIROS 每日日志提示词
- `truncateEntrypointContent(raw)` — 截断 MEMORY.md 内容
- `ensureMemoryDirExists(memoryDir)` — 确保记忆目录存在
- `buildSearchingPastContextSection(autoMemDir)` — 构建搜索指导段落

### 对 LLM 结果的影响
- 记忆提示词让 LLM 知道有持久化的文件记忆系统可用
- LLM 可以主动保存和回忆用户偏好、项目上下文等信息
- MEMORY.md 索引始终加载到上下文中，LLM 可以通过索引找到具体记忆文件
- KAIROS 模式下 LLM 使用追加式日志而非维护索引
- 搜索指导让 LLM 知道如何搜索过去的上下文

### 关键参数
- MAX_ENTRYPOINT_LINES: 200  # MEMORY.md 行数上限
- MAX_ENTRYPOINT_BYTES: 25000  # MEMORY.md 字节上限
- ENTRYPOINT_NAME: 'MEMORY.md'  # 入口文件名
- CLAUDE_CODE_DISABLE_AUTO_MEMORY: string  # 禁用自动记忆
- CLAUDE_COWORK_MEMORY_EXTRA_GUIDELINES: string  # Cowork 额外指导
- tengu_moth_copse: boolean  # 跳过索引模式
- tengu_coral_fern: boolean  # 搜索过去上下文

### 缓存影响
- 记忆提示词缓存在 `systemPromptSection('memory')` 中
- MEMORY.md 内容变化不会在会话中自动反映（缓存直到 /clear 或 /compact）
- KAIROS 模式下日期变化通过 `date_change` 附件通知，不破坏提示词缓存
- 记忆目录创建是幂等的，不影响缓存

### Feature Gate
- `feature('KAIROS')` — KAIROS 每日日志模式
- `feature('TEAMMEM')` — 团队记忆
- `isAutoMemoryEnabled()` — 自动记忆开关
- `tengu_moth_copse` — 跳过索引模式
- `tengu_coral_fern` — 搜索过去上下文

---

## 5. 附件系统

### 源码文件
- src/utils/attachments.ts

### 核心逻辑
附件系统是 Claude Code 上下文注入的核心机制，通过 `getAttachments()` 和 `getAttachmentMessages()` 在每轮对话中注入各种类型的上下文信息。

**附件类型分类**：

**用户输入附件**（`userInputAttachments`）：
- `at_mentioned_files` — 用户 @提及的文件
- `mcp_resources` — MCP 资源附件
- `agent_mentions` — 代理提及
- `skill_discovery` — Turn-0 技能发现（EXPERIMENTAL_SKILL_SEARCH）

**线程安全附件**（`allThreadAttachments`，子代理也可用）：
- `queued_commands` — 队列命令
- `date_change` — 日期变化通知
- `ultrathink_effort` — 超级思考级别
- `deferred_tools_delta` — 延迟工具增量
- `mcp_instructions_delta` — MCP 指令增量
- `agent_listing_delta` — 代理列表增量

**主线程附件**（仅主线程）：
- `memory_files` — 记忆文件（CLAUDE.md 等）
- `nested_memory` — 嵌套记忆
- `relevant_memories` — 相关记忆
- `skill_listing` — 技能列表
- `todo_reminder` — Todo 提醒
- `plan_mode` — 计划模式
- `auto_mode` — 自动模式
- `diagnostics` — 诊断信息
- `token_usage` / `budget_usd` — Token/预算使用
- `teammate_mailbox` — 团队邮箱
- `team_context` — 团队上下文

**关键附件逻辑**：

**记忆文件附件**：
- CLAUDE.md 文件通过 `getMemoryFiles()` 加载
- 条件规则通过 `getConditionalRulesForCwdLevelDirectory()` 加载
- 嵌套记忆通过 `getNestedMemoryAttachments()` 加载
- 相关记忆通过 `findRelevantMemories()` 搜索，每文件 4KB 上限，会话总上限 60KB

**Skill 发现附件**：
- Turn-0 通过用户输入触发
- 后续轮次通过 `startSkillDiscoveryPrefetch` 异步预取
- 发现结果作为 `skill_discovery` 附件注入

**延迟工具增量**：
- 通过 `getDeferredToolsDelta()` 计算工具池变化
- 只注入新增/移除的工具，避免全量重算

**MCP 指令增量**：
- 通过 `getMcpInstructionsDelta()` 计算 MCP 服务器指令变化
- 只注入新增/移除的服务器指令

**相关记忆**：
- 通过 `findRelevantMemories()` 基于当前上下文搜索最相关的记忆文件
- 每文件 4KB 上限，每会话 60KB 总上限
- 记忆新鲜度文本在附件创建时计算，避免跨轮次变化导致缓存断裂

### 关键函数
- `getAttachments(input, toolUseContext, ideSelection, queuedCommands, ...)` — 获取所有附件
- `getAttachmentMessages(messages, toolUseContext, ...)` — 获取附件消息
- `createAttachmentMessage(attachment)` — 创建附件消息
- `filterDuplicateMemoryAttachments(messages, newAttachments)` — 过滤重复记忆附件
- `startRelevantMemoryPrefetch(messages, toolUseContext)` — 启动相关记忆预取

### 对 LLM 结果的影响
- 附件系统决定了 LLM 在每轮对话中看到的额外上下文
- 记忆文件附件让 LLM 了解用户偏好和项目上下文
- Skill 发现附件让 LLM 知道可用的技能
- 延迟工具/MCP 增量附件让 LLM 知道工具池的变化
- 相关记忆附件让 LLM 回忆过去的重要信息
- Todo/计划模式附件影响 LLM 的工作方式

### 关键参数
- MAX_MEMORY_LINES: 200  # 记忆文件行数上限
- MAX_MEMORY_BYTES: 4096  # 每记忆文件字节上限
- RELEVANT_MEMORIES_CONFIG.MAX_SESSION_BYTES: 61440  # 相关记忆会话总上限
- TODO_REMINDER_CONFIG.TURNS_SINCE_WRITE: 10  # Todo 提醒间隔
- PLAN_MODE_ATTACHMENT_CONFIG.TURNS_BETWEEN_ATTACHMENTS: 5  # 计划模式附件间隔
- CLAUDE_CODE_DISABLE_ATTACHMENTS: string  # 禁用附件
- CLAUDE_CODE_SIMPLE: string  # 简单模式

### 缓存影响
- 附件作为用户消息注入，不影响系统提示词缓存
- `relevant_memories` 的 header 字段在创建时计算，避免跨轮次 Date.now() 变化导致缓存断裂
- `skill_discovery` 和 `skill_listing` 在压缩后被剥离并重新注入
- `date_change` 附件在午夜时注入，通知 LLM 日期变化

### Feature Gate
- `feature('EXPERIMENTAL_SKILL_SEARCH')` — Skill 发现
- `feature('KAIROS')` / `feature('KAIROS_BRIEF')` — Brief 工具
- `feature('TRANSCRIPT_CLASSIFIER')` — 自动模式
- `isMcpInstructionsDeltaEnabled()` — MCP 指令增量
- `isDeferredToolsDeltaEnabled()` — 延迟工具增量

---

## 6. 微压缩触发与执行

### 源码文件
- src/services/compact/microCompact.ts

### 核心逻辑
微压缩是一种轻量级的上下文压缩方式，在自动压缩之前执行，清除旧的工具结果以释放上下文空间。

**两种触发路径**：

**时间触发**（`maybeTimeBasedMicrocompact`）：
- 条件：距上次助手消息超过 `gapThresholdMinutes`（如 5 分钟）
- 假设：服务器缓存已过期，全量前缀将被重写
- 行为：直接修改消息内容，将旧工具结果替换为 `[Old tool result content cleared]`
- 保留最近 `keepRecent` 个工具结果
- 触发后重置缓存 MC 状态

**计数触发**（`cachedMicrocompactPath`）：
- 条件：注册的工具结果数量超过 `triggerThreshold`
- 使用 `cache_edits` API 删除旧工具结果，不修改本地消息内容
- 保留最近 `keepRecent` 个工具结果
- 通过 `notifyCacheDeletion()` 通知缓存断裂检测系统

**可压缩工具集合**（`COMPACTABLE_TOOLS`）：
- FileRead, Bash, Grep, Glob, WebSearch, WebFetch, FileEdit, FileWrite
- 这些工具的结果通常较大且可被摘要替代

**仅主线程触发**：
- 子代理（session_memory, prompt_suggestion 等）不触发微压缩
- 防止子代理的工具结果注册到全局 cachedMCState

### 关键函数
- `microcompactMessages(messages, toolUseContext?, querySource?)` — 微压缩入口
- `cachedMicrocompactPath(messages, querySource)` — 缓存微压缩路径
- `maybeTimeBasedMicrocompact(messages, querySource)` — 时间触发路径
- `evaluateTimeBasedTrigger(messages, querySource)` — 评估时间触发条件
- `collectCompactableToolIds(messages)` — 收集可压缩工具 ID
- `estimateMessageTokens(messages)` — 估算消息 token 数

### 对 LLM 结果的影响
- 旧工具结果被清除后，LLM 失去对之前工具调用的详细上下文
- 系统提示词中的 `Function Result Clearing` 段落提醒 LLM 记录重要信息
- 最近 N 个工具结果始终保留，确保 LLM 有足够的工作上下文
- 时间触发假设缓存已过期，直接修改内容不影响缓存命中

### 关键参数
- COMPACTABLE_TOOLS: Set<string>  # 可压缩工具集合
- TIME_BASED_MC_CLEARED_MESSAGE: '[Old tool result content cleared]'  # 清除标记
- config.triggerThreshold: number  # 计数触发阈值
- config.keepRecent: number  # 保留最近 N 个工具结果
- config.gapThresholdMinutes: number  # 时间触发间隔阈值
- IMAGE_MAX_TOKEN_SIZE: 2000  # 图片 token 估算值

### 缓存影响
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

## 7. 会话记忆压缩

### 源码文件
- src/services/compact/sessionMemoryCompact.ts

### 核心逻辑
会话记忆压缩是自动压缩的优先路径，在标准压缩之前尝试。它使用更轻量的方式压缩上下文，通过会话记忆系统保留关键信息。

**与标准压缩的区别**：
- 更轻量，不需要完整的 forked-agent 摘要生成
- 通过会话记忆系统保留关键信息
- 成本更低，延迟更短
- 如果失败，回退到标准压缩路径

### 关键函数
- `trySessionMemoryCompaction(messages, agentId, autoCompactThreshold)` — 尝试会话记忆压缩

### 对 LLM 结果的影响
- 压缩后 LLM 看到的上下文更精简，但关键信息通过会话记忆保留
- 比标准压缩保留更多结构化信息

### 缓存影响
- 压缩后通过 `notifyCompaction()` 重置缓存读取基线
- 避免缓存断裂误报

---

## 8. 压缩后清理与状态重置

### 源码文件
- src/services/compact/postCompactCleanup.ts
- src/constants/systemPromptSections.ts (clearSystemPromptSections)

### 核心逻辑
压缩后需要进行一系列清理操作，确保后续查询在干净的状态下运行：

**清理操作**：
1. `runPostCompactCleanup(querySource)` — 执行压缩后清理
2. `clearSystemPromptSections()` — 清除系统提示词段落缓存和 beta header 锁存状态
3. `setLastSummarizedMessageId(undefined)` — 重置最后摘要消息 ID
4. `markPostCompaction()` — 标记压缩后状态

**系统提示词段落缓存清除**：
- 清除所有 `systemPromptSection` 的缓存值
- 清除 beta header 锁存状态（AFK 模式、超额状态、缓存微压缩）
- 确保新会话段获得最新的 feature flag 评估

**为什么需要清除**：
- 压缩后上下文已变化，缓存的段落值可能过时
- Beta header 锁存状态需要重新评估（如 AFK 模式可能在压缩后不再适用）
- 新的会话段应该获得最新的环境状态

### 关键函数
- `runPostCompactCleanup(querySource)` — 压缩后清理
- `clearSystemPromptSections()` — 清除系统提示词段落缓存
- `clearBetaHeaderLatches()` — 清除 beta header 锁存状态
- `markPostCompaction()` — 标记压缩后状态

### 对 LLM 结果的影响
- 清除缓存后，LLM 在压缩后的轮次中获得最新的系统提示词
- Beta header 重新评估确保 API 行为与当前状态一致
- 避免过时的缓存值影响 LLM 行为

### 缓存影响
- 清除系统提示词段落缓存意味着压缩后首次 API 调用不会命中段落缓存
- 但系统提示词前缀缓存（API 层面）不受影响
- Beta header 锁存重置可能导致 beta 变化，进而导致缓存断裂