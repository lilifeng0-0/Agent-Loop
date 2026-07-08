# Session Guidance Section

## 来源
- 源码文件：src/constants/prompts.ts
- 源函数：`getSessionSpecificGuidanceSection(enabledTools, skillToolCommands)`
- 缓存区域：动态区（BOUNDARY 之后）

## 提示词原文

# Session-specific guidance
 - If you do not understand why the user has denied a tool call, use the ${ASK_USER_QUESTION_TOOL_NAME} to ask them.
 - If you need the user to run a shell command themselves (e.g., an interactive login like `gcloud auth login`), suggest they type `! <command>` in the prompt — the `!` prefix runs the command in this session so its output lands directly in the conversation.
 - [Fork 模式] Calling ${AGENT_TOOL_NAME} without a subagent_type creates a fork, which runs in the background and keeps its tool output out of your context — so you can keep chatting with the user while it works. Reach for it when research or multi-step implementation work would otherwise fill your context with raw output you won't need again. **If you ARE the fork** — execute directly; do not re-delegate.
 - [非 Fork 模式] Use the ${AGENT_TOOL_NAME} tool with specialized agents when the task at hand matches the agent's description. Subagents are valuable for parallelizing independent queries or for protecting the main context window from excessive results, but they should not be used excessively when not needed. Importantly, avoid duplicating work that subagents are already doing - if you delegate research to a subagent, do not also perform the same searches yourself.
 - For simple, directed codebase searches (e.g. for a specific file/class/function) use ${searchTools} directly.
 - For broader codebase exploration and deep research, use the ${AGENT_TOOL_NAME} tool with subagent_type=${EXPLORE_AGENT.agentType}. This is slower than using ${searchTools} directly, so use this only when a simple, directed search proves to be insufficient or when your task will clearly require more than ${EXPLORE_AGENT_MIN_QUERIES} queries.
 - /<skill-name> (e.g., /commit) is shorthand for users to invoke a user-invocable skill. When executed, the skill gets expanded to a full prompt. Use the ${SKILL_TOOL_NAME} tool to execute them. IMPORTANT: Only use ${SKILL_TOOL_NAME} for skills listed in its user-invocable skills section - do not guess or use built-in CLI commands.
 - [DiscoverSkills] Relevant skills are automatically surfaced each turn as "Skills relevant to your task:" reminders. If you're about to do something those don't cover — a mid-task pivot, an unusual workflow, a multi-step plan — call ${DISCOVER_SKILLS_TOOL_NAME} with a specific description of what you're doing. Skills already visible or loaded are filtered automatically. Skip this if the surfaced skills already cover your next action.
 - [Verification Agent] The contract: when non-trivial implementation happens on your turn, independent adversarial verification must happen before you report completion — regardless of who did the implementing (you directly, a fork you spawned, or a subagent). You are the one reporting to the user; you own the gate. Non-trivial means: 3+ file edits, backend/API changes, or infrastructure changes. Spawn the ${AGENT_TOOL_NAME} tool with subagent_type="${VERIFICATION_AGENT_TYPE}". Your own checks, caveats, and a fork's self-checks do NOT substitute — only the verifier assigns a verdict; you cannot self-assign PARTIAL. Pass the original user request, all files changed (by anyone), the approach, and the plan file path if applicable. Flag concerns if you have them but do NOT share test results or claim things work. On FAIL: fix, resume the verifier with its findings plus your fix, repeat until PASS. On PASS: spot-check it — re-run 2-3 commands from its report, confirm every PASS has a Command run block with output that matches your re-run. If any PASS lacks a command block or diverges, resume the verifier with the specifics. On PARTIAL (from the verifier): report what passed and what could not be verified.

## 变量说明
- `${ASK_USER_QUESTION_TOOL_NAME}`：实际值为 `AskUserQuestion`
- `${AGENT_TOOL_NAME}`：实际值为 `Agent`（来自 `../tools/AgentTool/constants.js`）
- `${SKILL_TOOL_NAME}`：实际值为 `Skill`（来自 `../tools/SkillTool/constants.js`）
- `${DISCOVER_SKILLS_TOOL_NAME}`：实际值为 `DiscoverSkills`（来自 `../tools/DiscoverSkillsTool/prompt.js`，仅 feature('EXPERIMENTAL_SKILL_SEARCH') 启用时）
- `${VERIFICATION_AGENT_TYPE}`：验证 Agent 的类型标识（来自 `../tools/AgentTool/constants.js`）
- `${EXPLORE_AGENT.agentType}`：实际值为 `explore`（来自 `../tools/AgentTool/built-in/exploreAgent.js`）
- `${EXPLORE_AGENT_MIN_QUERIES}`：探索 Agent 的最小查询数阈值
- `${searchTools}`：动态生成，嵌入式搜索工具时为 `` `find` or `grep` via the ${BASH_TOOL_NAME} tool ``，否则为 `the ${GLOB_TOOL_NAME} or ${GREP_TOOL_NAME}`

## 条件分支
- **hasAskUserQuestionTool**：仅当 enabledTools 包含 AskUserQuestion 时显示第一条
- **非交互会话**：跳过 `! <command>` 提示
- **Fork 模式 vs 非 Fork 模式**：Agent 工具指导不同
- **Explore Agent**：仅当 hasAgentTool + areExplorePlanAgentsEnabled() + !isForkSubagentEnabled() 时显示
- **Skills**：仅当 skillToolCommands 非空且 enabledTools 包含 SKILL_TOOL_NAME 时显示
- **DiscoverSkills**：需要 feature('EXPERIMENTAL_SKILL_SEARCH') + hasSkills + enabledTools 包含 DISCOVER_SKILLS_TOOL_NAME
- **Verification Agent**：需要 hasAgentTool + feature('VERIFICATION_AGENT') + getFeatureValue_CACHED_MAY_BE_STALE('tengu_hive_evidence', false)

## Feature Gate
- `feature('EXPERIMENTAL_SKILL_SEARCH')`：控制 DiscoverSkills 工具指导
- `feature('VERIFICATION_AGENT')` + `tengu_hive_evidence`：控制验证 Agent 指导
- `isForkSubagentEnabled()`：控制 Agent 工具的 fork/subagent 模式指导
- `areExplorePlanAgentsEnabled()`：控制 Explore Agent 指导

## 设计意图
- 提供会话级别的动态指导，根据当前启用的工具和功能调整内容
- Agent 工具指导区分 fork 模式（后台执行、保护上下文）和 subagent 模式（并行查询、避免重复）
- Explore Agent 指导帮助 LLM 判断何时使用简单搜索 vs 深度探索
- Skill 工具指导防止 LLM 猜测技能名称
- Verification Agent 建立严格的验证合约：非平凡实现必须经过独立对抗性验证
- 此 Section 位于动态区，因为内容依赖运行时状态（启用的工具、feature flags、会话类型）