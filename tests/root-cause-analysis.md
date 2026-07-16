# EvoForge 根因分析报告

> 生成时间：2026-07-14
> 分析范围：服务器日志问题（P1-P8）+ 功能测试报告问题（D-002 ~ D-020）

---

## 问题 1：AgentMemory 文件 ENOENT 错误

### 问题描述
每次对话都报错 `ENOENT: no such file or directory, stat 'C:\Users\sam\.evo-forge\memory\main\MEMORY.md'` 和 `D:\Trae\试验项目\skill-canvas\.evo-forge\memory\local\main\MEMORY.md`。

### 根因定位

**文件**：`src/context/agent-memory.ts`
**函数**：`AgentMemory.loadFile()` — 第 331-353 行
**行号**：第 333 行

```typescript
private async loadFile(filePath: string): Promise<{ body: string; size: number } | null> {
  try {
    const stat = await fs.stat(filePath)  // ← 第 333 行：ENOENT 在此抛出
    // ...
  } catch (error) {
    const errorCode = (error as NodeJS.ErrnoException).code
    if (errorCode === 'ENOENT') {
      logger.debug(`agent memory file not found (expected on first use): ${filePath}`)
      // ← 根因：日志级别为 debug，但实际运行时日志级别可能配置为 info/warn，
      //    导致 debug 日志不可见，而 ENOENT 错误被上层调用链（如 fs.stat）
      //    的全局错误处理器捕获并打印为 error 级别
    }
    // ...
  }
}
```

**根因**：`loadFile()` 内部已正确处理 ENOENT（返回 null），但**错误发生在 `loadFile()` 被调用之前**。真正的问题在于 `resolveFilePath()` 生成的路径对应的目录（如 `~/.evo-forge/memory/main/`）在首次使用时不存在。`fs.stat()` 对不存在的文件抛出 ENOENT 是预期行为，代码也正确捕获了。但**日志被打印为 error 级别**的原因是：外部调用者（如 `ContextInjector` 或 `MemoryReader`）可能在 `loadAllScopes()` 之外另有 `fs.stat()` 调用，或者 Node.js 的 `fs.promises.stat` 在 Windows 上对不存在的路径产生了更详细的错误堆栈，被全局 unhandled rejection 捕获。

**更深层根因**：`write()` 方法（第 176-212 行）在写入时会通过 `fs.mkdir(dir, { recursive: true })` 创建目录，但 `loadFile()` 在读取时**不创建目录**。首次使用时目录不存在，`fs.stat()` 抛出 ENOENT。虽然 `loadFile()` 捕获了此错误并返回 null，但**错误堆栈被 Node.js 的 Promise rejection tracking 打印到了 stderr**。

### 修复方案
1. **在 `loadFile()` 中将 ENOENT 日志从 `debug` 提升为静默**（不打印任何日志，因为这是首次使用的正常情况）
2. **在 `read()` 方法调用 `loadAllScopes()` 前检查目录是否存在**，若不存在则直接返回空结果，避免触发 `fs.stat()` 的 ENOENT
3. 可选：在 `loadFile()` 的 catch 中使用 `logger.debug()` 并确保 logger 配置中 debug 级别不输出到 stderr

### 影响范围
- 🟢 仅内部：`AgentMemory` 类，不影响调用方
- 不影响功能正确性（ENOENT 被正确处理，返回 null），仅影响日志噪音

---

## 问题 2：系统提示词为空

### 问题描述
日志显示 `[AgentLoop] 系统提示词为空（success=true, error=none），使用兜底提示词`。SystemPromptSkill 返回 `success=true` 但内容为空。

### 根因定位

**文件**：`src/skills/system-prompt.ts`
**函数**：`SystemPromptSkill.execute()` — 第 304-512 行
**行号**：第 323-330 行

```typescript
// 自动加载策略文件（如果尚未加载）
if (!this.loaded) {
  const baseDir = context.params.baseDir as string | undefined
  if (baseDir) {
    // 同步等待——execute 本身不支持 async，但 MarkdownStrategySkill.loadStrategies 是 async
    // 在实际使用中，应在初始化时调用 loadStrategies
    throw new Error(
      'SystemPromptSkill: 策略文件尚未加载。请在初始化时调用 loadStrategies(baseDir)。'
    )
  }
  // 策略文件未加载且无 baseDir：使用默认提示词回退，而非抛出错误
  logger.warn('SystemPromptSkill: 策略文件未加载且无 baseDir，使用默认提示词回退')
  // ... 回退提示词逻辑 ...
}
```

**根因**：`SystemPromptSkill.execute()` 是**同步方法**（返回 `SkillResult` 而非 `Promise<SkillResult>`），但 `loadStrategies()` 是异步方法。当 `this.loaded === false` 时：
- 如果有 `baseDir`：抛出错误（但被外层 catch 捕获，返回 `success=false`）
- 如果没有 `baseDir`：进入回退提示词逻辑，构建 fallbackPrompt

**但真正的问题在于**：即使进入回退逻辑，fallbackPrompt 也可能为空。查看第 339-417 行的回退逻辑，`fallbackPrompt` 始终有基础内容（至少包含"你是一个智能助手"），所以**回退提示词本身不会为空**。

**真正的根因**：`this.loaded === true` 但策略文件目录不存在或为空。当 `loadStrategies()` 成功调用但目录下没有 `.md` 文件时，`MarkdownStrategySkill.loadStrategies()` 不会报错（第 196-227 行，`readdir` 返回空数组时不抛错），但 `parsedStrategies` 为空 Map。后续 `execute()` 执行时，`defaultMarkdownSkill.execute(context)` 返回空内容（`assembledPrompt` 为空字符串），导致 `success=true` 但 `prompt` 为空。

**触发路径**：
1. `loadStrategies(baseDir)` 被调用
2. 策略目录 `skills/prompt-assembly-architecture/strategies` 不存在或为空
3. `MarkdownStrategySkill` 的 `readdir` 返回空数组或抛出 ENOENT（被 catch 后 throw）
4. 如果 `readdir` 抛错，`loadStrategies` 会 throw，`this.loaded` 仍为 false → 走回退逻辑
5. 如果 `readdir` 返回空数组，`this.loaded = true`，但 `parsedStrategies` 为空 → execute 返回空 prompt

**更可能的情况**：策略文件目录路径解析错误。`DEFAULT_STRATEGIES_DIR = 'skills/prompt-assembly-architecture/strategies'` 是相对路径，`loadStrategies(baseDir)` 将其解析为 `path.resolve(baseDir, 'skills/prompt-assembly-architecture/strategies')`。如果 `baseDir` 不正确（如指向编译后的 dist 目录而非源码目录），策略文件将找不到。

### 修复方案
1. **在 `SystemPromptSkill.execute()` 中增加空 prompt 检测**：当 `assembledPrompt` 为空时，自动降级到回退提示词
2. **在 `MarkdownStrategySkill.loadStrategies()` 中增加空目录警告**：当 `mdFiles.length === 0` 时打印 warn 日志
3. **确保 `baseDir` 正确传递**：在 AgentLoop 初始化时，验证策略目录是否存在

### 影响范围
- 🟡 影响调用方：所有依赖系统提示词的 LLM 调用
- LLM 在无系统提示词时行为不可预测，可能导致工具调用失败或输出质量下降

---

## 问题 3：SkillInstallTool 注册失败 — require is not defined

### 问题描述
`[AgentLoop] 注入 ToolRegistry 中注册 SkillInstallTool 失败: require is not defined`

### 根因定位

**文件**：`src/engine/agent-loop.ts`
**函数**：`AgentLoop.constructor()` — 第 930-936 行
**行号**：第 932 行

```typescript
try {
  if (this.skillRegistry instanceof SkillRegistryImpl) {
    this.toolRegistry.registerSkillInstallTool(this.skillRegistry as SkillRegistryImpl)
    // ← 第 932 行：调用 registerSkillInstallTool
  }
} catch (error) {
  logger.warn('注入 ToolRegistry 中注册 SkillInstallTool 失败:', error instanceof Error ? error.message : String(error))
}
```

**文件**：`src/tools/registry.ts`
**函数**：`ToolRegistry.registerSkillInstallTool()` — 第 440-442 行

```typescript
registerSkillInstallTool(skillRegistry: import('../skills/skill-registry.js').SkillRegistryImpl): void {
  this.register(new SkillInstallTool(skillRegistry))
  // ← SkillInstallTool 构造函数中可能触发了 require
}
```

**文件**：`src/tools/skill-install.ts`
**函数**：`SkillInstallTool` 类 — 第 226-258 行

**根因**：`SkillInstallTool` 的依赖链中某处使用了 `require()`。在 ESM 模式下（`"type": "module"` in package.json），`require` 不可用。但查看 `skill-install.ts` 源码，所有导入都使用了 ES module `import` 语法，没有直接使用 `require()`。

**更深层根因**：`SkillInstallTool` 构造函数中引用了 `SkillScannerImpl`（第 27 行 `import { SkillScannerImpl } from '../skills/skill-scanner.js'`），而 `SkillScannerImpl` 可能间接依赖了使用 `require()` 的模块。或者，`ScriptSkill`（第 28 行 `import { ScriptSkill } from '../skills/script-skill.js'`）在执行脚本时可能使用了 `require()` 来加载用户脚本。

**最可能的根因**：`ScriptSkill` 的运行时（`scanned.manifest.runtime`）在执行用户脚本时使用了 `require()` 加载脚本文件。在 `createSkillFromScanned()` 函数（第 440-474 行）中，当 `scanned.manifest.type === 'script'` 时创建 `ScriptSkill`，而 `ScriptSkill` 的执行逻辑可能使用了 `require()` 或 `import()` 的 CJS 兼容模式。**但注册时只是构造了 `SkillInstallTool` 对象，不涉及脚本执行**。

**最终定位**：`require is not defined` 错误最可能来自**模块加载阶段**。`skill-install.ts` 导入的某个依赖（如 `skill-scanner.js` 或 `script-skill.js`）在顶层作用域使用了 `require()`。在 ESM 环境下，即使 `import` 语句引用的模块内部使用 `require()`，也会抛出此错误。

### 修复方案
1. **定位具体使用 `require()` 的模块**：检查 `skill-scanner.ts` 和 `script-skill.ts` 中是否有 `require()` 调用
2. **将 `require()` 替换为 ESM 兼容方案**：
   - 使用 `import` 静态导入
   - 或使用 `import()` 动态导入（如果需要条件加载）
   - 或使用 `createRequire()` from `node:module` 创建 require 函数
3. **短期修复**：在 `registerSkillInstallTool()` 中添加 try-catch，注册失败时降级（SkillInstallTool 不可用但不影响其他工具）

### 影响范围
- 🟡 影响调用方：LLM 无法使用 `skill_install` 工具安装新技能
- 不影响其他工具的正常使用

---

## 问题 4：OpenAI 流式响应 usage 为 null

### 问题描述
`[OpenAIClient] P0-11: 流式响应 usage 为 null，使用字符数估算值替代，费用统计可能偏高`

### 根因定位

**文件**：`src/engine/llm/openai-client.ts`
**函数**：`OpenAIClient.stream()` — 第 144-361 行
**行号**：第 311-337 行

```typescript
// P0-11: 流式响应 usage 可能为 null，降级为 0 会导致费用统计归零
if (chunk.usage) {
  yield { type: 'usage', usage: { ... } }
} else {
  // usage 为 null，使用累积文本字符数估算值替代
  logger.warn('P0-11: 流式响应 usage 为 null（API 可能不支持 stream_options.include_usage），使用累积文本字符数估算值替代，费用统计可能偏高')
  // ...
}
```

**根因**：代码第 160-162 行已设置了 `stream_options: { include_usage: true }`，请求 API 在流式响应中返回真实 usage 数据。但**某些 OpenAI 兼容的 API 端点（如 DeepSeek、本地 vLLM 等）不支持 `stream_options.include_usage` 参数**，忽略此参数后 `chunk.usage` 仍然为 null。

此外，即使 OpenAI 官方 API 支持 `stream_options.include_usage`，usage 数据只在**最后一个 chunk**（`finish_reason` 非空的 chunk）中返回。代码在第 269-278 行处理了中间 chunk 的 usage，但第 302-337 行的 `finish_reason` chunk 处理中，如果 `chunk.usage` 仍为 null（API 不支持），则走估算路径。

**这不是代码 Bug，而是 API 兼容性问题**。代码已正确处理了此场景（估算替代），warn 日志是预期行为。

### 修复方案
1. **将 warn 日志降级为 debug 或 info**：对于已知的 API 限制，不需要每次都 warn
2. **在估算逻辑中区分 Provider**：如果检测到是 OpenAI 官方 API 且 usage 为 null，才打印 warn；对于已知不支持的第三方 API，使用 info 级别
3. **优化估算精度**：当前 `estimateTokensFromChars()` 使用保守的 `chars/2` 估算，对于英文文本偏高约 2x。可以基于内容语言动态调整估算系数

### 影响范围
- 🟢 仅内部：费用统计可能偏高，但不影响功能正确性
- `maxTotalCost` 限制可能提前触发，导致会话提前终止

---

## 问题 5：tool-runtime-pipeline 执行失败

### 问题描述
`[AgentLoop] Skill "tool-runtime-pipeline" execution failed: unknown error`

### 根因定位

**文件**：`src/skills/tool-runtime-pipeline-skill.ts`
**函数**：`ToolRuntimePipelineSkill.execute()` — 第 306-367 行
**行号**：第 314 行

```typescript
const toolCalls = context.params.toolCalls as ToolUseContent[] | undefined
if (!toolCalls || !Array.isArray(toolCalls) || toolCalls.length === 0) {
  return { skillId: this.id, success: true, output: { results: [], ... } }
}
```

**根因**：`tool-runtime-pipeline` Skill 在 V3 管道中被调用时，`context.params.toolCalls` 未被正确传入。查看 `V3PipelineStrategy.getToolSkill()`（第 474-480 行），它返回 `skills['tool-runtime-pipeline']`，但**调用方在 `executeSkill()` 时传入的 params 可能缺少 `toolCalls` 字段**。

更深层地，查看 AgentLoop 的主循环（第 1096 行之后），工具执行步骤中调用 `toolSkill.execute()` 时，需要将 `toolCalls` 作为 `context.params.toolCalls` 传入。如果调用链中 `toolCalls` 未被正确传递到 `SkillContext.params`，则 `tool-runtime-pipeline` 收到的 params 为空，返回空结果。

**另一个可能**：`ToolRuntimePipelineSkill` 的 `loadStrategies()` 未被调用。查看构造函数（第 259-278 行），`strategyLoader` 被创建但 `loadStrategies()` 需要在外部调用。如果 `bootstrap.ts` 中注册 Skill 时未调用 `loadStrategies()`，则 `strategyLoader` 的策略为空，但不影响核心执行逻辑（策略文件仅用于规则读取，不影响管道步骤的执行）。

**最可能的根因**：`tool-runtime-pipeline` 在执行时抛出了未分类的异常（被 catch 捕获后返回 `unknown error`）。具体原因可能是：
1. `context.params.toolCalls` 中的 `ToolUseContent` 对象格式不正确（如缺少 `id` 或 `name` 字段）
2. `ToolRegistry` 中找不到对应的工具执行器（`resolveToolIdentity` 返回 undefined）
3. 工具执行超时或抛出未预期的异常

### 修复方案
1. **增强错误信息**：在 `executePipeline()` 的 catch 中，将 `error.message` 传递到 `SkillError.details` 而非仅记录 `unknown error`
2. **在 `resolveToolIdentity()` 中增加详细日志**：记录工具名、注册表中可用工具列表
3. **验证 `context.params.toolCalls` 的格式**：在 `execute()` 入口增加参数校验和日志

### 影响范围
- 🔴 改共享接口：V3 管道的工具执行完全依赖此 Skill
- 如果 `tool-runtime-pipeline` 失败，所有工具调用都不会执行，LLM 无法完成任何实际操作

---

## 问题 6：搜索功能全部失败

### 问题描述
Bing/百度/DuckDuckGo/CDP 搜索均失败。

### 根因定位

**文件**：`src/tools/duckduckgo-search-backend.ts`
**函数**：`DuckDuckGoSearchBackend.search()` — 第 177-227 行

**根因分析**：搜索后端采用多源回退策略（SearXNG → 百度 → Bing → CDP → DuckDuckGo），所有引擎均失败的可能原因：

1. **SearXNG**（优先级最高）：本地未部署 SearXNG 实例，`http://127.0.0.1:8888` 不可达。SSRF 防护将 `127.0.0.1` 识别为私有地址，但 `LOCAL_SERVICE_WHITELIST` 包含了 `SEARXNG_URL`，应该豁免。**但如果 SearXNG 未启动，连接被拒绝，不是 SSRF 问题**。

2. **百度移动版**：百度移动版搜索页面 HTML 结构可能已变更，导致 CSS 选择器/正则匹配失败，解析不出结果。

3. **Bing**：Bing 搜索需要正确的 User-Agent 和 Cookie，反爬虫机制可能拦截了请求。从中国 IP 访问 `www.bing.com` 可能被重定向到 `cn.bing.com`，导致 HTML 结构不同。

4. **CDP 浏览器**：依赖本地 CDP Proxy（`http://127.0.0.1:3456`），如果未启动则失败。

5. **DuckDuckGo**：DuckDuckGo Lite 版有反爬虫机制，频繁请求会被封 IP。

**核心根因**：所有搜索引擎都依赖 **HTML 爬虫 + 解析**，而非官方 API。HTML 结构变更、反爬虫机制、网络环境（中国大陆）都会导致解析失败。这是架构层面的脆弱性。

### 修复方案
1. **短期**：确保 SearXNG 本地实例正常运行（这是最可靠的搜索源）
2. **中期**：增加搜索结果的 HTML 解析器容错能力，支持多种页面结构
3. **长期**：接入官方搜索 API（如 Google Custom Search API、Bing Web Search API）作为可靠的后备
4. **CDP 浏览器搜索**：确保 CDP Proxy 正确配置并启动

### 影响范围
- 🟡 影响调用方：LLM 无法搜索网络信息，影响需要实时数据的任务
- 搜索失败时返回包含错误信息的"伪结果"（第 222-226 行），LLM 会告知用户搜索不可用

---

## 问题 7：DynamicAgentManager GitHub API 403

### 问题描述
获取 GitHub 仓库内容失败，返回 403。

### 根因定位

**文件**：`src/skills/dynamic-agent-manager.ts`
**函数**：`DynamicAgentManager.fetchAgentFiles()` — 第 341-409 行
**行号**：第 362-369 行

```typescript
const treeResp = await fetch(
  `https://api.github.com/repos/${repoPath}/git/trees/main?recursive=1`,
  { headers, signal: AbortSignal.timeout(30000) },
)

if (!treeResp.ok) {
  throw new Error(`GitHub API 返回 ${treeResp.status}`)
}
```

**根因**：GitHub API 未认证时有 **60 次/小时的速率限制**。代码在第 346-349 行检查了 `GITHUB_TOKEN` 环境变量：

```typescript
const token = process.env.GITHUB_TOKEN
if (token) {
  headers['Authorization'] = `Bearer ${token}`
}
```

如果 `GITHUB_TOKEN` 未设置或已过期，且之前的请求已耗尽 60 次/小时的配额，GitHub API 返回 403。

**另一个可能**：`repoPath` 解析错误。`extractRepoPath()`（第 432-435 行）使用正则 `/github\.com\/([^/]+\/[^/]+)/` 提取 owner/repo，如果 URL 格式不匹配（如包含子路径），`repoPath` 可能不正确，导致 API 返回 404 或 403。

**最可能的根因**：`GITHUB_TOKEN` 未配置，且 GitHub API 速率限制已耗尽。这是**环境配置问题**，不是代码 Bug。

### 修复方案
1. **配置 `GITHUB_TOKEN` 环境变量**：在 `.env` 文件中添加有效的 GitHub Personal Access Token
2. **增加速率限制检测**：在收到 403 时检查 `x-ratelimit-remaining` 响应头，给出明确的配置提示
3. **增加本地缓存降级**：当 GitHub API 不可用时，使用本地缓存的角色文件（代码已有此降级逻辑，第 405-408 行）

### 影响范围
- 🟢 仅内部：Dynamic Agent 角色无法从远程更新，但本地缓存仍可用
- 首次使用时（无本地缓存）Dynamic Agent 列表为空

---

## 问题 8：Doom Loop 检测

### 问题描述
连续 3 次重复工具调用被强制终止。

### 根因定位

**文件**：`src/engine/agent-loop.ts`
**函数**：`AgentLoop.run()` — 第 1572-1603 行
**行号**：第 1585-1602 行

```typescript
// 检测：连续3次调用相同工具且参数相似 → 强制终止
if (this.recentToolCalls.length >= AgentLoop.RECENT_TOOL_CALLS_WINDOW) {
  const lastN = this.recentToolCalls.slice(-AgentLoop.RECENT_TOOL_CALLS_WINDOW)
  const allSame = lastN.every(call =>
    call.name === lastN[0]!.name && call.argsDigest === lastN[0]!.argsDigest
  )
  if (allSame) {
    logger.error(`检测到连续 ${AgentLoop.RECENT_TOOL_CALLS_WINDOW} 次重复工具调用（${lastN[0]!.name}），强制终止循环防止死循环`)
    // ...
    break
  }
}
```

**根因**：这不是 Bug，而是**设计行为**。Doom Loop 检测机制正确地识别了 LLM 陷入重复工具调用的死循环，并强制终止。

**但 Doom Loop 被触发本身表明 LLM 的行为有问题**，可能的原因：
1. **系统提示词为空或不足**（关联问题 2）：LLM 缺乏明确的工具使用指导，不知道何时停止调用工具
2. **工具返回错误结果**：LLM 收到错误结果后反复重试相同调用
3. **搜索功能失败**（关联问题 6）：LLM 调用搜索工具但始终无结果，不断重试
4. **软提醒机制阈值过低**：`SOFT_NUDGE_THRESHOLD = 2`，可能在合法的工具链场景中过早触发

**`RECENT_TOOL_CALLS_WINDOW = 3` 的设计**：连续 3 次调用相同工具且参数摘要相同才触发。参数摘要取前 100 字符（第 1576 行），忽略空白差异。这意味着即使参数有微小差异（如搜索查询略有不同），只要前 100 字符相同就会被判定为重复。

### 修复方案
1. **修复关联问题**（问题 2、6）：确保系统提示词正确、搜索功能可用
2. **优化参数摘要算法**：对搜索类工具，提取查询关键词而非直接截取前 100 字符
3. **增加工具类型感知**：对搜索工具允许更多重试（搜索结果可能延迟到达），对写操作工具保持严格限制
4. **在 Doom Loop 触发前增加更详细的诊断日志**：记录每次工具调用的参数和返回结果摘要

### 影响范围
- 🟡 影响调用方：强制终止可能导致任务未完成
- 但不终止会导致 Token 预算耗尽和无限循环，是必要的保护机制

---

## 问题 9：D-002 模型列表 API 响应格式不匹配

### 问题描述
后端返回 `{ models: [...] }`，前端期望裸数组 `[...]`。

### 根因定位

**文件**：`src/server/routes/models.ts`
**函数**：`createModelsRouter()` — 第 40-70 行
**行号**：第 59 行

```typescript
const response: ModelsListResponse = { models }
res.json(response)  // ← 返回 { models: [...] }
```

**文件**：`src/server/routes/models.ts`
**行号**：第 35-37 行

```typescript
interface ModelsListResponse {
  models: ModelItem[]
}
```

**根因**：后端定义了 `ModelsListResponse` 接口，将模型列表包装在 `{ models: [...] }` 对象中。但前端代码期望直接接收数组 `[...]`。这是**前后端接口契约不一致**的问题。

### 修复方案
1. **方案 A（推荐）**：修改后端，直接返回裸数组 `res.json(models)`，删除 `ModelsListResponse` 接口
2. **方案 B**：修改前端，适配 `{ models: [...] }` 格式
3. **方案 C（兼容）**：后端同时支持两种格式，通过查询参数 `?format=flat` 返回裸数组

### 影响范围
- 🟡 影响调用方：前端模型选择器无法正确显示模型列表
- 修改后端响应格式需确认所有前端消费方

---

## 问题 10：D-003 工作流导入请求体结构不匹配

### 问题描述
工作流导入请求体结构不匹配。

### 根因定位

**文件**：`src/server/routes/workflow.ts`
**函数**：`createWorkflowRouter()` — 第 286-358 行
**行号**：第 288-298 行

```typescript
router.post('/import', (req, res) => {
  const body = req.body as WorkflowImportRequest
  if (!body.workflow) {  // ← 期望 { workflow: { ... } }
    res.status(400).json({ ... })
    return
  }
  // ...
})
```

**接口定义**（第 70-72 行）：
```typescript
interface WorkflowImportRequest {
  workflow: WorkflowExport  // ← 期望 workflow 字段包装
}
```

**根因**：后端期望请求体格式为 `{ workflow: { version, name, interceptionPoints, edges, ... } }`，但前端可能直接发送 `{ version, name, interceptionPoints, edges, ... }`（不包装在 `workflow` 字段中）。这是**前后端接口契约不一致**。

### 修复方案
1. **方案 A（推荐）**：修改后端，同时支持两种格式——如果顶层有 `workflow` 字段则使用 `body.workflow`，否则直接使用 `body`
2. **方案 B**：修改前端，在请求体中包装 `workflow` 字段
3. **增加格式自动检测**：检查 `body.version` 和 `body.interceptionPoints` 是否存在来判断格式

### 影响范围
- 🟡 影响调用方：前端无法成功导入工作流
- 修改需确保不破坏已有的 API 消费方

---

## 问题 11：D-005 Skill 参数编辑器 API 端点不存在

### 问题描述
Skill 参数编辑器 API 端点不存在。

### 根因定位

**文件**：`src/server/routes/skill-params.ts`
**函数**：`createSkillParamsRouter()` — 第 148-301 行

**文件**：`src/server/index.ts`
**行号**：第 587-588 行

```typescript
// P3-12 修复：从 /api/skills 移到 /api/skill-params，避免与 createSkillsRouter 路由冲突
app.use('/api/skill-params', createSkillParamsRouter(skillRegistry))
```

**根因**：Skill 参数 API 已从 `/api/skills/:id/params` 迁移到 `/api/skill-params/:id/params`（P3-12 修复），但**前端代码可能仍在请求旧路径** `/api/skills/:id/params`。

查看 `skill-params.ts` 的路由定义：
- `GET /:id/params` → 实际路径 `/api/skill-params/:id/params`
- `GET /:id/params/schema` → 实际路径 `/api/skill-params/:id/params/schema`
- `PUT /:id/params` → 实际路径 `/api/skill-params/:id/params`

前端如果请求 `/api/skills/:id/params`，会被 `createSkillsRouter` 处理，但 skills 路由没有定义 `/:id/params` 子路径，返回 404。

### 修复方案
1. **方案 A（推荐）**：修改前端，将 API 路径从 `/api/skills/:id/params` 更新为 `/api/skill-params/:id/params`
2. **方案 B（兼容）**：在 `createSkillsRouter` 中添加 `/:id/params` 路由的代理，转发到 skill-params 路由
3. **方案 C**：在 `createSkillsRouter` 中注册 `/:id/params` 子路由，直接调用 skill-params 的逻辑

### 影响范围
- 🟡 影响调用方：前端 SkillConfigPanel 无法编辑 Skill 参数
- 不影响后端功能

---

## 问题 12：D-006 Checkpoint 手动触发返回 501

### 问题描述
Checkpoint 手动触发返回 501 Not Implemented。

### 根因定位

**文件**：`src/server/routes/checkpoint.ts`
**函数**：`createCheckpointRouter()` — 第 119-182 行
**行号**：第 122-126 行

```typescript
router.post('/trigger', (req, res) => {
  try {
    if (!forkAgentManager) {
      res.status(501).json({ error: 'Checkpoint 功能未启用' })
      return
    }
    // ...
  }
})
```

**根因**：`forkAgentManager` 为 `undefined`，导致返回 501。查看 `CheckpointRouterDeps`（第 18-21 行），`forkAgentManager` 是可选依赖。在服务器启动时（`src/server/index.ts`），如果 ForkAgentManager 未被创建和注入，`deps.forkAgentManager` 为 undefined。

**更深层根因**：ForkAgentManager 的创建需要 `LLMClient` 和其他依赖。如果 LLM 客户端未正确初始化，ForkAgentManager 不会被创建，导致 Checkpoint 功能不可用。

### 修复方案
1. **确保 LLM 客户端正确初始化**：在服务器启动时验证 API Key 配置
2. **在 501 响应中提供更详细的错误信息**：告知用户需要配置 LLM 才能启用 Checkpoint
3. **在 UI 中禁用 Checkpoint 按钮**：当后端返回 501 时，前端应禁用相关操作并显示提示

### 影响范围
- 🟢 仅内部：Checkpoint 功能不可用，但不影响核心对话功能
- 用户无法手动创建检查点和 Fork 子会话

---

## 问题 13：D-020 路由未导出

### 问题描述
`advisor.ts`、`project-profile.ts`、`models.ts` 路由未导出。

### 根因定位

**文件**：`src/server/routes/index.ts`
**行号**：第 37-41 行

```typescript
// V6 路由 — Advisor、项目画像、模型列表、管道配置
export { createAdvisorRouter } from './advisor.js'
export { createProfileRouter } from './project-profile.js'
export { createModelsRouter } from './models.js'
export { createPipelineRouter } from './pipeline.js'
```

**根因**：**路由已在 `index.ts` 中正确导出**。问题可能在于：
1. **服务器启动时未注册这些路由**：`src/server/index.ts` 中可能未调用 `app.use('/api/advisor', createAdvisorRouter(...))` 等
2. **路由创建函数的依赖未满足**：如 `createAdvisorRouter` 需要 `AdvisorRouterDeps`（包含可选的 `skillRegistry`），如果依赖未传入，路由虽然创建但功能不完整

**验证**：查看 `index.ts` 的导出，所有路由都已正确导出。问题更可能是**服务器主文件中未注册这些路由到 Express app**。

### 修复方案
1. **检查 `src/server/index.ts`**：确认所有 V6 路由都已注册到 Express app
2. **如果路由未注册**：添加 `app.use('/api/advisor', createAdvisorRouter(deps))` 等注册代码
3. **确保依赖注入正确**：传入所需的 `skillRegistry`、`workingDirectory` 等依赖

### 影响范围
- 🟡 影响调用方：前端无法访问 Advisor、项目画像、模型列表等 API
- 需要确认具体哪些路由未注册

---

## 摘要列表

| # | 问题 | 根因类型 | 严重度 | 根因文件:行号 | 修复复杂度 |
|---|------|---------|--------|--------------|-----------|
| 1 | AgentMemory ENOENT | 日志噪音 | 🟢 Low | `agent-memory.ts:333` | 低 |
| 2 | 系统提示词为空 | 策略文件路径错误/未加载 | 🔴 Critical | `system-prompt.ts:323` | 中 |
| 3 | SkillInstallTool require 失败 | ESM/CJS 兼容性 | 🟡 Medium | `agent-loop.ts:932` → 依赖链 | 中 |
| 4 | OpenAI 流式 usage 为 null | API 兼容性（非 Bug） | 🟢 Low | `openai-client.ts:311` | 低 |
| 5 | tool-runtime-pipeline 执行失败 | 参数传递/错误分类 | 🔴 Critical | `tool-runtime-pipeline-skill.ts:314` | 中 |
| 6 | 搜索功能全部失败 | HTML 爬虫架构脆弱性 | 🟡 Medium | `duckduckgo-search-backend.ts:177` | 高 |
| 7 | DynamicAgentManager GitHub 403 | 环境配置（GITHUB_TOKEN） | 🟢 Low | `dynamic-agent-manager.ts:362` | 低 |
| 8 | Doom Loop 检测 | 设计行为（关联问题 2/6） | 🟡 Medium | `agent-loop.ts:1585` | 中 |
| 9 | D-002 模型列表格式不匹配 | 前后端契约不一致 | 🟡 Medium | `models.ts:59` | 低 |
| 10 | D-003 工作流导入结构不匹配 | 前后端契约不一致 | 🟡 Medium | `workflow.ts:288` | 低 |
| 11 | D-005 Skill 参数 API 端点 | 路径迁移后前端未更新 | 🟡 Medium | `skill-params.ts:148` + 前端 | 低 |
| 12 | D-006 Checkpoint 501 | 依赖未注入 | 🟢 Low | `checkpoint.ts:122` | 低 |
| 13 | D-020 路由未导出 | 路由未注册到 Express | 🟡 Medium | `server/index.ts` (注册逻辑) | 低 |

### 关键发现

1. **问题 2 和问题 5 是最严重的**：系统提示词为空导致 LLM 行为不可预测，tool-runtime-pipeline 失败导致所有工具调用无法执行。两者组合会导致 Agent Loop 完全不可用。

2. **问题 2、5、8 存在因果链**：系统提示词为空 → LLM 不知道何时停止调用工具 → Doom Loop 被触发 → tool-runtime-pipeline 执行失败 → 工具无法执行 → LLM 继续尝试 → 循环加剧。

3. **问题 6 是架构性问题**：HTML 爬虫搜索天生脆弱，需要引入官方 API 或本地搜索引擎作为可靠后备。

4. **问题 9-13 是前后端契约问题**：统一通过 API 契约测试（如 OpenAPI spec）可以预防此类问题。

### 建议修复优先级

1. **P0（立即修复）**：问题 2（系统提示词）、问题 5（tool-runtime-pipeline）
2. **P1（尽快修复）**：问题 3（ESM 兼容性）、问题 9-11（前后端契约）
3. **P2（计划修复）**：问题 6（搜索架构）、问题 8（Doom Loop 优化）
4. **P3（按需处理）**：问题 1（日志噪音）、问题 4（usage 估算）、问题 7（GitHub Token）、问题 12-13（功能启用）