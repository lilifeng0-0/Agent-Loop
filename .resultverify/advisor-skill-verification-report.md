# Advisor Skill 功能验证报告

## 执行概要

- **验证对象**：EvoForge 项目中 Advisor Skill 功能
- **验证依据**：`.codeartsdoer/plans/advisor-skill/plan.md` 中定义的验收标准
- **验证方法**：代码审查 + 编译验证 + 测试验证 + 对抗性探测
- **验证日期**：2026-07-12

## 执行流程

1. **代码审查**：逐文件阅读所有新增和修改的源码文件，对照验收标准逐条检查
2. **编译验证**：运行 `npx tsc --noEmit`，TypeScript strict 模式编译通过
3. **测试验证**：运行 `node --import tsx --test tests/advisor-skill.test.ts tests/advisor-config.test.ts tests/advisor-hook.test.ts`，80 个测试全部通过
4. **对抗性探测**：检查 AdvisorPanel 是否真正集成到主界面、边界条件、命名规范等

## 验证方法

- **Oracle 检查**：对照实施计划中的验收标准，逐条验证代码实现是否满足
- **一致性检查**：验证新增代码与项目现有架构和编码规范的一致性
- **可达性检查**：验证新增功能是否真正可达（非"代码存在但功能不可达"的空壳）

---

## 功能验收标准验证结果

### F1: `config.json` 中 `advisor` 配置段正确加载，所有字段有默认值 — ✅ PASS

**验证方法**：代码审查 + 测试执行

**证据**：
- `config.json` 第 208-221 行包含完整的 `advisor` 配置段
- `src/config/loader.ts` 第 239-267 行定义了 `AdvisorTriggersConfig` 和 `AdvisorConfig` 接口
- `src/config/loader.ts` 第 296 行 `AppConfig` 接口包含 `advisor: AdvisorConfig` 字段
- `src/config/loader.ts` 第 451-464 行 `loadConfig()` 中 `advisor` 段提供完整默认值
- `tests/advisor-config.test.ts` 测试了所有字段的默认值

**命令输出**：测试 `Advisor 配置 > 字段默认值` 全部通过（6 个测试）

---

### F2: `AdvisorAdvice` 类型定义完整，可被其他模块导入 — ✅ PASS

**验证方法**：代码审查 + 编译验证

**证据**：
- `src/types/advisor.ts` 完整定义了所有类型：
  - `AdvisorVerdict` (4 种裁决)
  - `AdvisorRiskLevel` (4 种风险等级)
  - `AdvisorTriggerType` (6 种触发场景)
  - `AdvisorAdvice` (审查结果接口)
  - `AdvisorReviewContext` (审查上下文接口)
  - `AdvisorReviewRequest` (审查请求接口)
  - `AdvisorReviewOutcome` (审查结果接口)
- 所有接口有 JSDoc 注释
- `advisor-skill.ts`、`advisor-hook-config.ts`、`advisor.ts`(routes) 均成功导入了这些类型
- TypeScript 编译通过，证明类型可正确导入和使用

---

### F3: `AdvisorSkill` 实现完整 `StrategySkill` 接口，可被 SkillRegistry 注册 — ✅ PASS

**验证方法**：代码审查 + 编译验证 + 测试执行

**证据**：
- `src/skills/advisor-skill.ts` 第 95 行 `class AdvisorSkill implements StrategySkill`
- 实现了 `StrategySkill` 接口的所有必需属性：`id`、`version`、`description`、`subResources`
- 实现了 `execute()` 方法
- `src/skills/bootstrap.ts` 第 190-194 行在 `createSkillFromScanned()` 中注册了 `advisor-review`
- 测试验证了 `id='advisor-review'`、`version=1`、`description` 非空、`subResources=[]`

---

### F4: V3 管道中 LLM 响应后、权限检查前执行 Advisor 审查 — ✅ PASS

**验证方法**：代码审查

**证据**：
- `src/engine/agent-loop.ts` 第 335 行 `PipelineStrategy` 接口定义了 `executeAdvisorReview` 方法
- `src/engine/agent-loop.ts` 第 530-600 行 `V3PipelineStrategy.executeAdvisorReview()` 实现了完整审查逻辑
- `src/engine/agent-loop.ts` 第 1462-1479 行在主循环中，Advisor 审查位于 LLM 响应解析后、权限检查前（第 1481 行 `// ─── V2: PreToolUse Hook ───────────────────` 之前）
- 审查结果正确处理了 proceed/revise/abort/escalate 四种裁决

---

### F5: V1 管道中不执行 Advisor 审查 — ✅ PASS

**验证方法**：代码审查

**证据**：
- `src/engine/agent-loop.ts` 第 713-719 行 `V1PipelineStrategy.executeAdvisorReview()` 为空操作，直接返回 `{ toolCalls, shouldAbortIteration: false }`
- JSDoc 明确注释"V1 管道不执行 Advisor 审查"

---

### F6: `advisor-review` Skill 在系统启动时正确注册 — ✅ PASS

**验证方法**：代码审查

**证据**：
- `src/skills/bootstrap.ts` 第 190-194 行：当 `scanned.manifest.id === 'advisor-review'` 时，动态导入 `AdvisorSkill` 并创建实例
- `src/skills/builtin-phase-map.ts` 第 63 行：`'advisor-review': { phase: 'security', orderInPhase: 0 }` 定义了阶段映射
- `skills/advisor-review/SKILL.md` 存在且格式合法，可被 SkillScanner 扫描
- `skills/advisor-review/strategies/` 目录下包含 6 个策略文件

---

### F7: Hook 轨道在 ErrorOccurred/Stop/AgentResponseComplete 事件触发审查 — ✅ PASS

**验证方法**：代码审查 + 测试执行

**证据**：
- `src/skills/advisor-hook-config.ts` 第 141-197 行 `getAdvisorHookConfigs()` 函数：
  - `preComplete` → `AgentResponseComplete` + `Stop` 事件（第 149-168 行）
  - `onError` → `ErrorOccurred` 事件（第 171-180 行）
  - `onUserDissatisfaction` → `UserPromptSubmit` 事件（第 184-194 行）
- `src/skills/advisor-hook-config.ts` 第 214-222 行 `registerAdvisorHooks()` 函数将配置注册到 HookRegistry
- `tests/advisor-hook.test.ts` 测试了所有 Hook 配置生成和注册

---

### F8: 工具反复失败时条件触发 Advisor 审查 — ✅ PASS

**验证方法**：代码审查

**证据**：
- `src/engine/agent-loop.ts` 第 813 行 `private consecutiveToolFailures = 0` 计数器
- `src/engine/agent-loop.ts` 第 1712-1713 行：工具失败时递增计数器
- `src/engine/agent-loop.ts` 第 1719-1740 行：当 `consecutiveToolFailures >= 3` 时触发 `onToolFailure` 审查
- 审查结果为 revise 时注入修正方案到消息流

---

### F9: Advisor REST API 可查询配置和审查历史 — ✅ PASS

**验证方法**：代码审查

**证据**：
- `src/server/routes/advisor.ts` 实现了 4 个 API 端点：
  - `GET /api/advisor/config` — 获取配置（第 130-147 行）
  - `PUT /api/advisor/config` — 更新配置（第 151-224 行）
  - `POST /api/advisor/review` — 手动触发审查（第 228-332 行）
  - `GET /api/advisor/history` — 获取审查历史（第 336-349 行）
- `src/server/index.ts` 第 44 行导入路由，第 400 行注册路由 `app.use('/api/advisor', createAdvisorRouter({ skillRegistry }))`
- 审查历史使用内存存储（`reviewHistory` 数组，最大 100 条）

---

### F10: 前端 Advisor 面板可显示配置和审查历史 — ⚠️ PARTIAL

**验证方法**：代码审查 + 对抗性探测

**证据**：
- `web/src/components/AdvisorPanel.tsx` 组件已创建（887 行），功能完整：
  - 配置区域：总开关、审查模型、最大审查次数、超时时间、6 个触发场景开关
  - 审查状态指示器
  - 手动触发审查区域
  - 审查历史列表（可展开详情）
- `web/src/store/useAdvisorStore.ts` Zustand store 已创建，实现了配置读写、审查历史、手动触发审查

**问题**：
- **AdvisorPanel 未被集成到主界面**。搜索整个 `web/src/` 目录，`AdvisorPanel` 没有被任何其他组件 import 或使用。`App.tsx` 中没有引用它，`SettingsPanel` 中也没有引用它。
- 组件代码完整且功能正确，但用户无法在界面上看到或使用该面板。
- 这属于"代码存在但功能不可达"的空壳问题。

**严重性**：中等。组件本身实现完整，只需在 `App.tsx` 或 `SettingsPanel` 中添加一行 import 和渲染即可修复。

---

### F11: 所有测试通过 — ✅ PASS

**验证方法**：测试执行

**命令输出**：
```
ℹ tests 80
ℹ suites 19
ℹ pass 80
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ duration_ms 311.0729
```

三个测试文件全部通过：
- `tests/advisor-config.test.ts`：15 个测试
- `tests/advisor-hook.test.ts`：22 个测试
- `tests/advisor-skill.test.ts`：43 个测试

---

## 非功能验收标准验证结果

### NF1: 审查模型调用失败时不阻塞主流程（降级为 proceed） — ✅ PASS

**证据**：
- `src/skills/advisor-skill.ts` 第 44-49 行定义了 `FALLBACK_ADVICE_ON_ERROR`（verdict: 'proceed'）
- `src/skills/advisor-skill.ts` 第 159-176 行 `execute()` 的 catch 块返回降级结果
- `src/skills/advisor-skill.ts` 第 285-290 行 `performReview()` 的 catch 块返回降级结果
- `src/engine/agent-loop.ts` 第 540-600 行 `V3PipelineStrategy.executeAdvisorReview()` 的 try-catch 确保失败不阻塞
- 测试 `在审查模型调用失败时降级为 proceed` 通过

---

### NF2: 会话内审查次数受 `maxAdvicePerSession` 限制 — ✅ PASS

**证据**：
- `src/skills/advisor-skill.ts` 第 105-108 行 `adviceCount` 和 `maxAdvicePerSession` 属性
- `src/skills/advisor-skill.ts` 第 208-214 行 `shouldTrigger()` 中检查 `adviceCount >= maxAdvicePerSession`
- `src/skills/advisor-skill.ts` 第 277 行 `performReview()` 成功后递增 `adviceCount`
- `src/skills/advisor-skill.ts` 第 856-859 行 `resetSession()` 重置计数器
- 测试 `达到上限后不再触发审查` 通过

---

### NF3: 审查超时由 `advisor.timeout` 控制，默认 30 秒 — ✅ PASS

**证据**：
- `src/config/loader.ts` 第 463 行默认值 `timeout: 30000`
- `src/skills/advisor-skill.ts` 第 261 行 `requestTimeout: config.timeout`
- `src/skills/advisor-hook-config.ts` 第 156、165、178、191 行 Hook 配置使用 `advisorConfig.timeout`

---

### NF4: TypeScript strict 模式编译通过 — ✅ PASS

**命令输出**：`npx tsc --noEmit` 执行成功，无错误输出

---

### NF5: 使用 `AppError` + `handleError` 统一错误处理 — ⚠️ PARTIAL

**证据**：
- 项目中不存在 `AppError` 类和全局 `handleError` 工具函数
- `src/utils/` 目录中没有错误处理工具文件
- `advisor-skill.ts` 使用 try-catch + logger.error 模式处理错误
- `advisor.ts`（routes）使用 try-catch + res.status(500).json() 模式处理错误

**评估**：NF5 要求使用 `AppError` + `handleError`，但项目中这两个工具尚未实现。Advisor 模块的错误处理模式与项目其他模块（如 `edit.ts`、`openai-client.ts`）一致——使用私有的 `handleError` 方法和 try-catch。这不是 Advisor 模块的独特问题，而是项目级别的缺失。

---

### NF6: 文件名使用 kebab-case — ✅ PASS

**证据**：
- `src/types/advisor.ts` ✅
- `src/skills/advisor-skill.ts` ✅
- `src/skills/advisor-hook-config.ts` ✅
- `src/server/routes/advisor.ts` ✅
- `skills/advisor-review/SKILL.md` ✅
- `skills/advisor-review/strategies/*.md` ✅
- `tests/advisor-skill.test.ts` ✅
- `tests/advisor-config.test.ts` ✅
- `tests/advisor-hook.test.ts` ✅

---

### NF7: 变量/函数使用 camelCase — ✅ PASS

**证据**：
- `advisor-skill.ts` 中的变量和函数命名均为 camelCase（`adviceCount`、`maxAdvicePerSession`、`shouldTrigger`、`performReview`、`buildReviewPrompt` 等）
- 唯一出现的 snake_case 是消息类型的字面量值（`'tool_use'`、`'tool_result'`），不是变量/函数命名

---

### NF8: 前端使用 CSS 自定义属性 / design tokens — ✅ PASS

**证据**：
- `AdvisorPanel.tsx` 使用了 19 个不同的 CSS 自定义属性
- 示例：`var(--color-mint)`、`var(--color-amber)`、`var(--color-crimson)`、`var(--color-signal-violet)`、`var(--spacing-16)`、`var(--color-paper)` 等

---

### NF9: 前端使用 inline style 对象（非 Tailwind className） — ✅ PASS

**证据**：
- `AdvisorPanel.tsx` 全文 887 行，**零个** `className` 属性使用
- 所有样式均通过 `style={{ ... }}` inline style 对象实现
- hover/active 状态通过 JavaScript state（`hovered`、`setHovered`）处理

---

### NF10: 测试使用 Node.js 原生测试运行器 — ✅ PASS

**证据**：
- 测试文件使用 `import { describe, it, beforeEach } from 'node:test'`
- 断言使用 `import assert from 'node:assert/strict'`
- 运行命令 `node --import tsx --test` 执行成功

---

## 对抗性探测结果

### 探测 1：AdvisorPanel 可达性检查 — ⚠️ FAIL

**探测方法**：搜索整个 `web/src/` 目录中所有 `import.*AdvisorPanel` 和 `<AdvisorPanel` 的引用

**结果**：AdvisorPanel 组件已创建但未被任何父组件导入或渲染。用户无法在界面上看到或使用该面板。

**影响**：F10 验收条件"前端 Advisor 面板可显示配置和审查历史"部分不满足——组件代码存在但不可达。

### 探测 2：审查历史持久性检查 — ⚠️ OBSERVATION

**探测方法**：检查审查历史的存储方式

**结果**：审查历史使用内存存储（`reviewHistory` 数组），服务器重启后历史丢失。这不是 bug（计划中未要求持久化），但值得记录为观察。

### 探测 3：AppError/handleError 项目级缺失 — ⚠️ OBSERVATION

**探测方法**：搜索项目中 `AppError` 和 `handleError` 的定义

**结果**：项目中不存在全局 `AppError` 类和 `handleError` 工具函数。Advisor 模块的错误处理模式与项目其他模块一致，但不符合 CLAUDE.md 中描述的规范。这是项目级别的问题，不是 Advisor 模块独有的缺陷。

---

## 最终裁决

### VERDICT: PARTIAL

### 通过项（18/21）

| 编号 | 验收条件 | 结果 |
|------|---------|------|
| F1 | `config.json` 中 `advisor` 配置段正确加载 | ✅ PASS |
| F2 | `AdvisorAdvice` 类型定义完整 | ✅ PASS |
| F3 | `AdvisorSkill` 实现完整 `StrategySkill` 接口 | ✅ PASS |
| F4 | V3 管道中 LLM 响应后、权限检查前执行 Advisor 审查 | ✅ PASS |
| F5 | V1 管道中不执行 Advisor 审查 | ✅ PASS |
| F6 | `advisor-review` Skill 在系统启动时正确注册 | ✅ PASS |
| F7 | Hook 轨道在关键事件触发审查 | ✅ PASS |
| F8 | 工具反复失败时条件触发 Advisor 审查 | ✅ PASS |
| F9 | Advisor REST API 可查询配置和审查历史 | ✅ PASS |
| F11 | 所有测试通过（80/80） | ✅ PASS |
| NF1 | 审查失败不阻塞主流程 | ✅ PASS |
| NF2 | 会话内审查次数受限制 | ✅ PASS |
| NF3 | 审查超时由 `advisor.timeout` 控制 | ✅ PASS |
| NF4 | TypeScript strict 模式编译通过 | ✅ PASS |
| NF6 | 文件名使用 kebab-case | ✅ PASS |
| NF7 | 变量/函数使用 camelCase | ✅ PASS |
| NF8 | 前端使用 CSS 自定义属性 / design tokens | ✅ PASS |
| NF9 | 前端使用 inline style 对象 | ✅ PASS |
| NF10 | 测试使用 Node.js 原生测试运行器 | ✅ PASS |

### 未通过项（2/21）

| 编号 | 验收条件 | 结果 | 详情 |
|------|---------|------|------|
| F10 | 前端 Advisor 面板可显示配置和审查历史 | ⚠️ PARTIAL | AdvisorPanel 组件代码完整（887 行），但未被集成到主界面（App.tsx 或 SettingsPanel 中无 import/渲染）。用户无法在界面上看到或使用该面板。 |
| NF5 | 使用 `AppError` + `handleError` 统一错误处理 | ⚠️ PARTIAL | 项目中不存在 `AppError` 类和全局 `handleError` 工具函数。Advisor 模块的错误处理模式与项目其他模块一致（try-catch + logger），但不符合 CLAUDE.md 描述的规范。这是项目级别的问题。 |

### 修复建议

1. **F10 修复**：在 `web/src/App.tsx` 或 `web/src/components/SettingsPanel.tsx` 中 import 并渲染 `AdvisorPanel`，使其对用户可见可达。
2. **NF5 修复**：在 `src/utils/` 中创建 `AppError` 类和 `handleError` 工具函数，然后在 Advisor 模块和其他模块中统一使用。这是项目级改进，非 Advisor 模块独有。