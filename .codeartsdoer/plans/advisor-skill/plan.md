# Advisor Skill 实施计划

## 1. 功能概述

### 核心价值

Advisor Skill 为 EvoForge Agent Loop 引入「在线策略审查」能力。它借鉴 Trae IDE 的 AdvisorTool 双模型审查概念，但完全适配 EvoForge 现有架构——作为一个标准的 `StrategySkill`，复用现有 Skill 加载/进化/替换生命周期、Hook 系统、LLM Client Factory 基础设施。

**核心价值主张**：
- **执行前策略审查**：在 LLM 生成方案后、工具执行前，由更强模型审查方案的合理性
- **错误根因策略评估**：错误发生时，不只是恢复，而是评估策略是否需要调整
- **方案级风险评估**：超越 blast-radius-permission 的工具级权限控制，提供方案级风险视角
- **双轨触发**：Skill 轨道（PipelineStrategy 内嵌）+ Hook 轨道（生命周期事件驱动）

### 定位

Advisor Skill 是一个标准的 `StrategySkill`，遵循 Skill 加载/进化/替换的生命周期。不引入新的架构概念，复用现有 Skill 系统、Hook 系统、LLM 客户端基础设施。

### 与现有 Skill 的边界

| 现有 Skill | 职责 | Advisor Skill 职责 |
|---|---|---|
| verification-agent | 代码变更后的对抗性验证（PASS/FAIL） | 执行前的策略审查（proceed/revise/abort） |
| error-recovery | 工具执行错误后的恢复策略 | 错误发生时的根因策略评估 |
| blast-radius-permission | 工具调用的权限控制 | 方案级别的风险评估 |
| behavior-institution | 行为规则注入 | 策略合规性审查 |

---

## 2. 架构设计

### 2.1 在 EvoForge 现有架构中的精确位置

```
V3 Pipeline 执行流程（插入点标注 ★）：

提示词层：context-hygiene → behavior-institution
执行层：LLM → ★advisor-review★ → blast-radius-permission → hook-governance → tool-runtime-pipeline
协作层：verification-agent → error-recovery → post-process
```

**Skill 轨道插入点**：在 `V3PipelineStrategy` 中，LLM 响应后、`blast-radius-permission` 前，新增 `advisor-review` 步骤。

**Hook 轨道**：通过现有 Hook 系统的 `prompt` 类型 Hook，在关键生命周期事件触发审查。

### 2.2 六种触发场景映射

| 场景 | EvoForge 映射 | 触发方式 | 实现位置 |
|---|---|---|---|
| 提交方案前 | LLM 响应后、工具执行前 | Skill 轨道（PipelineStrategy） | `V3PipelineStrategy.executeAdvisorReview()` |
| 任务完成前 | AgentResponseComplete / Stop 事件 | Hook 轨道 | `advisor-hook-config` |
| 遇到困难/错误 | ErrorOccurred 事件 | Hook 轨道 | `advisor-hook-config` |
| 改变方法前 | 连续工具失败检测 | Skill 轨道（条件触发） | `AdvisorSkill.execute()` 内部逻辑 |
| 工具调用反复失败 | consecutiveToolFailures > 阈值 | Skill 轨道（条件触发） | `AdvisorSkill.execute()` 内部逻辑 |
| 用户表达不满 | UserPromptSubmit 事件 + 情绪检测 | Hook 轨道 | `advisor-hook-config` |

### 2.3 审查结果格式

```typescript
interface AdvisorAdvice {
  verdict: 'proceed' | 'revise' | 'abort' | 'escalate'
  reasoning: string
  suggestions: string[]
  riskLevel: 'low' | 'medium' | 'high' | 'critical'
  revisedPlan?: string  // verdict 为 revise 时的修正方案
}
```

### 2.4 配置结构

在 `config.json` 中新增 `advisor` 配置段：

```json
{
  "advisor": {
    "enabled": true,
    "reviewerModel": "claude-opus-4-20250514",
    "triggers": {
      "preCommit": true,
      "preComplete": true,
      "onError": true,
      "onApproachChange": true,
      "onToolFailure": true,
      "onUserDissatisfaction": false
    },
    "maxAdvicePerSession": 5,
    "timeout": 30000
  }
}
```

---

## 3. 实施步骤

### 步骤 1：新增 Advisor 配置类型和加载逻辑

**目标文件**：
- `src/config/loader.ts` — 新增 `AdvisorConfig` 接口和加载逻辑
- `config.json` — 新增 `advisor` 配置段

**修改内容**：

1. 在 `src/config/loader.ts` 中新增 `AdvisorConfig` 接口：

```typescript
export interface AdvisorTriggersConfig {
  preCommit: boolean
  preComplete: boolean
  onError: boolean
  onApproachChange: boolean
  onToolFailure: boolean
  onUserDissatisfaction: boolean
}

export interface AdvisorConfig {
  enabled: boolean
  reviewerModel: string
  triggers: AdvisorTriggersConfig
  maxAdvicePerSession: number
  timeout: number
}
```

2. 在 `AppConfig` 接口中新增 `advisor: AdvisorConfig` 字段

3. 在 `loadConfig()` 函数中新增 `advisor` 段的加载逻辑，提供完整默认值

4. 在 `config.json` 中新增 `advisor` 配置段

**依赖关系**：无前置依赖

**验收标准**：
- `getConfig().advisor` 返回完整配置对象
- 所有字段有合理默认值
- TypeScript 编译通过

---

### 步骤 2：新增 AdvisorAdvice 类型定义

**目标文件**：
- `src/types/advisor.ts` — 新建文件

**修改内容**：

1. 定义 `AdvisorAdvice` 接口（审查结果）
2. 定义 `AdvisorReviewContext` 接口（审查上下文，自动收集）
3. 定义 `AdvisorTriggerType` 类型（6 种触发场景枚举）
4. 定义 `AdvisorReviewRequest` 接口（审查请求）
5. 定义 `AdvisorReviewResult` 接口（审查结果，扩展 SkillResult）

```typescript
/** 审查裁决 */
export type AdvisorVerdict = 'proceed' | 'revise' | 'abort' | 'escalate'

/** 风险等级 */
export type AdvisorRiskLevel = 'low' | 'medium' | 'high' | 'critical'

/** 触发场景 */
export type AdvisorTriggerType =
  | 'preCommit'
  | 'preComplete'
  | 'onError'
  | 'onApproachChange'
  | 'onToolFailure'
  | 'onUserDissatisfaction'

/** 审查结果 */
export interface AdvisorAdvice {
  verdict: AdvisorVerdict
  reasoning: string
  suggestions: string[]
  riskLevel: AdvisorRiskLevel
  revisedPlan?: string
}

/** 审查上下文（自动收集） */
export interface AdvisorReviewContext {
  messages: Message[]
  recentToolResults: Array<{ toolName: string; success: boolean; result: string }>
  errors: Array<{ code: string; message: string }>
  tokenUsage: TokenUsage
  iteration: number
  triggerType: AdvisorTriggerType
}
```

**依赖关系**：步骤 1（引用 `AdvisorTriggerType` 与配置中的 triggers 对应）

**验收标准**：
- 类型定义完整，所有接口有 JSDoc 注释
- TypeScript strict 模式编译通过
- 类型可被其他模块正确导入

---

### 步骤 3：实现 AdvisorSkill 核心 Skill

**目标文件**：
- `src/skills/advisor-skill.ts` — 新建文件

**修改内容**：

1. 实现 `AdvisorSkill` 类，实现 `StrategySkill` 接口：

```typescript
export class AdvisorSkill implements StrategySkill {
  readonly id: SkillId = 'advisor-review'
  readonly version = 1
  readonly description = '在线策略审查：在关键决策点由更强模型审查方案合理性'
  readonly subResources: string[] = []

  private llmClient: LLMClient | null = null
  private adviceCount = 0
  private maxAdvicePerSession: number

  constructor(llmClient?: LLMClient) { ... }

  async execute(context: SkillContext): Promise<SkillResult> { ... }

  /** 核心审查逻辑：调用审查模型 */
  private async performReview(
    reviewContext: AdvisorReviewContext,
    config: AdvisorConfig,
  ): Promise<AdvisorAdvice> { ... }

  /** 构建审查提示词 */
  private buildReviewPrompt(reviewContext: AdvisorReviewContext): string { ... }

  /** 解析审查模型输出 */
  private parseAdviceResponse(response: string): AdvisorAdvice { ... }

  /** 收集审查上下文 */
  private collectReviewContext(
    context: SkillContext,
    triggerType: AdvisorTriggerType,
  ): AdvisorReviewContext { ... }

  /** 检查是否应触发审查 */
  shouldTrigger(
    triggerType: AdvisorTriggerType,
    context: SkillContext,
  ): boolean { ... }

  /** 重置会话级计数器 */
  resetSession(): void { ... }
}
```

2. 核心逻辑：
   - `execute()` 接收 `SkillContext`，从 `params.triggerType` 读取触发场景
   - `shouldTrigger()` 检查配置中该触发场景是否启用 + 会话内审查次数是否超限
   - `performReview()` 通过 `LLMClient` 调用审查模型，传入构建的审查提示词
   - `buildReviewPrompt()` 根据触发场景构建不同的审查提示词
   - `parseAdviceResponse()` 解析审查模型的 JSON 输出为 `AdvisorAdvice`
   - 错误处理：审查模型调用失败时返回 `{ verdict: 'proceed', riskLevel: 'low' }`，不阻塞主流程

3. 审查提示词设计（按触发场景差异化）：
   - `preCommit`：审查即将执行的工具调用是否合理
   - `preComplete`：审查当前方案是否真正完成了用户任务
   - `onError`：审查错误根因是否需要策略调整
   - `onApproachChange`：审查方法变更是否合理
   - `onToolFailure`：审查工具反复失败是否需要换方案
   - `onUserDissatisfaction`：审查用户不满是否需要调整策略

**依赖关系**：步骤 1（配置）、步骤 2（类型定义）

**验收标准**：
- `AdvisorSkill` 实现完整的 `StrategySkill` 接口
- 审查模型调用失败时不阻塞主流程（降级为 proceed）
- 会话内审查次数受 `maxAdvicePerSession` 限制
- 超时由 `advisor.timeout` 控制
- TypeScript strict 模式编译通过
- 使用 `AppError` + `handleError` 统一错误处理

---

### 步骤 4：在 V3PipelineStrategy 中集成 Advisor 审查步骤

**目标文件**：
- `src/engine/agent-loop.ts` — 修改 `PipelineStrategy` 接口和 `V3PipelineStrategy` 实现

**修改内容**：

1. 在 `PipelineStrategy` 接口中新增方法：

```typescript
interface PipelineStrategy {
  // ... 现有方法 ...

  /**
   * 执行 Advisor 审查（V3 独有步骤）
   *
   * V3: 在 LLM 响应后、blast-radius-permission 前执行策略审查
   * V1: 不执行审查
   *
   * @returns 审查结果，如果审查建议 revise/abort 则可能修改 toolCalls
   */
  executeAdvisorReview(
    loop: AgentLoop,
    skills: Record<SkillId, StrategySkill>,
    toolCalls: ToolUseContent[],
  ): Promise<AdvisorReviewOutcome>
}

/** Advisor 审查结果 */
interface AdvisorReviewOutcome {
  /** 审查后的工具调用列表（可能被过滤或修改） */
  toolCalls: ToolUseContent[]
  /** 审查建议（如果有） */
  advice?: AdvisorAdvice
  /** 是否应中止当前迭代 */
  shouldAbortIteration: boolean
}
```

2. 在 `V3PipelineStrategy` 中实现 `executeAdvisorReview()`：

```typescript
async executeAdvisorReview(
  loop: AgentLoop,
  skills: Record<SkillId, StrategySkill>,
  toolCalls: ToolUseContent[],
): Promise<AdvisorReviewOutcome> {
  const advisorSkill = skills['advisor-review']
  if (!advisorSkill) {
    return { toolCalls, shouldAbortIteration: false }
  }

  try {
    const advisorResult = await loop.executeSkill(advisorSkill, {
      params: {
        triggerType: 'preCommit',
        toolCalls,
      },
    })

    if (!advisorResult.success || !advisorResult.output) {
      return { toolCalls, shouldAbortIteration: false }
    }

    const advice = advisorResult.output as AdvisorAdvice

    switch (advice.verdict) {
      case 'proceed':
        return { toolCalls, advice, shouldAbortIteration: false }
      case 'revise':
        // 将修正方案注入消息流，让 LLM 重新生成
        if (advice.revisedPlan) {
          loop['messages'].push({
            role: 'user',
            content: [{ type: 'text', text: `[Advisor] 建议修正方案：${advice.revisedPlan}` }],
            timestamp: Date.now(),
          })
        }
        return { toolCalls: [], advice, shouldAbortIteration: true }
      case 'abort':
        // 中止当前迭代
        loop['messages'].push({
          role: 'user',
          content: [{ type: 'text', text: `[Advisor] 建议中止：${advice.reasoning}` }],
          timestamp: Date.now(),
        })
        return { toolCalls: [], advice, shouldAbortIteration: true }
      case 'escalate':
        // 上报用户
        return { toolCalls, advice, shouldAbortIteration: false }
    }
  } catch (error) {
    // Advisor 审查失败不阻塞主流程
    logger.warn('Advisor 审查执行失败:', error instanceof Error ? error.message : String(error))
    return { toolCalls, shouldAbortIteration: false }
  }
}
```

3. 在 `V1PipelineStrategy` 中实现空操作：

```typescript
async executeAdvisorReview(
  _loop: AgentLoop,
  _skills: Record<SkillId, StrategySkill>,
  toolCalls: ToolUseContent[],
): Promise<AdvisorReviewOutcome> {
  return { toolCalls, shouldAbortIteration: false }
}
```

4. 在 `AgentLoop.run()` 的主循环中，在权限检查前插入 Advisor 审查调用：

在 `agent-loop.ts` 约第 1344-1346 行（`// ─── V2: PreToolUse Hook ───────────────────` 之前），插入：

```typescript
// ─── Advisor 审查（策略差异：V3 执行 advisor-review / V1 跳过）───
if (strategy.label === 'V3') {
  this.notifySkillStatus('advisor-review', 'running', '策略审查')
}
const advisorOutcome = await strategy.executeAdvisorReview(this, skills, toolCalls)
if (strategy.label === 'V3') {
  this.notifySkillStatus('advisor-review', 'success', '策略审查完成')
}
if (advisorOutcome.shouldAbortIteration) {
  // Advisor 建议中止或修正，跳过本轮工具执行
  continue
}
// 使用审查后的工具调用列表
toolCalls = advisorOutcome.toolCalls
if (toolCalls.length === 0) {
  // 审查后无工具调用可执行，继续下一轮
  continue
}
```

**依赖关系**：步骤 3（AdvisorSkill 实现）

**验收标准**：
- V3 管道中，LLM 响应后、权限检查前执行 Advisor 审查
- V1 管道中，不执行 Advisor 审查
- 审查失败不阻塞主流程
- `verdict=revise/abort` 时正确中止当前迭代
- `verdict=proceed` 时正常继续执行
- TypeScript strict 模式编译通过

---

### 步骤 5：在 Skill 注册和阶段映射中注册 Advisor Skill

**目标文件**：
- `src/skills/bootstrap.ts` — 在 `createSkillFromScanned()` 中新增 advisor-review 的特殊处理
- `src/skills/builtin-phase-map.ts` — 新增 advisor-review 的阶段映射
- `skills/advisor-review/SKILL.md` — 新建 Skill 描述文件
- `skills/advisor-review/strategies/` — 新建策略文件目录

**修改内容**：

1. 在 `src/skills/builtin-phase-map.ts` 中新增：

```typescript
// 在 security 阶段，blast-radius-permission 之前
'advisor-review': { phase: 'security', orderInPhase: 0 },
// 调整 blast-radius-permission 的 orderInPhase
'blast-radius-permission': { phase: 'security', orderInPhase: 1 },
'permission': { phase: 'security', orderInPhase: 2 },
```

注意：实际上 advisor-review 在 PipelineStrategy 中被显式调用，阶段映射主要用于前端展示和排序。将其放在 security 阶段最前面，反映其"权限检查前的策略审查"定位。

2. 在 `src/skills/bootstrap.ts` 的 `createSkillFromScanned()` 中新增：

```typescript
// advisor-review：使用 AdvisorSkill（需要 LLM 客户端进行策略审查）
if (scanned.manifest.id === 'advisor-review') {
  const { AdvisorSkill } = await import('./advisor-skill.js')
  // LLM 客户端通过 SkillContext 传入，构造时不需要
  return new AdvisorSkill()
}
```

3. 创建 `skills/advisor-review/SKILL.md`：

```markdown
---
id: advisor-review
version: 1
type: prompt
description: 在线策略审查：在关键决策点由更强模型审查方案合理性
strategiesDir: strategies
sectionOrder:
  - pre-commit-review
  - pre-complete-review
  - error-strategy-review
  - approach-change-review
  - tool-failure-review
  - user-dissatisfaction-review
---

# Advisor Review Skill

在 Agent Loop 的关键决策点，由更强模型审查当前方案的合理性。

## 核心逻辑

1. 检查触发条件是否启用
2. 收集当前上下文（消息、工具结果、错误、token 使用量）
3. 调用审查模型进行策略评估
4. 返回审查建议（proceed/revise/abort/escalate）

## 触发场景

- preCommit: LLM 响应后、工具执行前
- preComplete: Agent 响应完成时
- onError: 错误发生时
- onApproachChange: 方法变更时
- onToolFailure: 工具反复失败时
- onUserDissatisfaction: 用户表达不满时
```

4. 创建策略文件目录 `skills/advisor-review/strategies/`，包含 6 个策略文件：
   - `pre-commit-review.md`
   - `pre-complete-review.md`
   - `error-strategy-review.md`
   - `approach-change-review.md`
   - `tool-failure-review.md`
   - `user-dissatisfaction-review.md`

**依赖关系**：步骤 3（AdvisorSkill 类）

**验收标准**：
- `advisor-review` Skill 在系统启动时正确注册
- 前端画布中可见 advisor-review 节点
- 阶段映射正确（security 阶段）
- SKILL.md 格式合法，可被 SkillScanner 扫描

---

### 步骤 6：实现 Advisor Hook 配置

**目标文件**：
- `src/skills/advisor-hook-config.ts` — 新建文件，提供 Advisor Hook 配置生成

**修改内容**：

1. 实现 `getAdvisorHookConfigs()` 函数，根据 `advisor.triggers` 配置生成 Hook 配置列表：

```typescript
export function getAdvisorHookConfigs(advisorConfig: AdvisorConfig): HookConfig[] {
  if (!advisorConfig.enabled) return []

  const configs: HookConfig[] = []

  // preComplete: AgentResponseComplete / Stop 事件
  if (advisorConfig.triggers.preComplete) {
    configs.push({
      event: 'AgentResponseComplete',
      type: 'prompt',
      executionMode: 'sync',
      prompt: {
        prompt: ADVISOR_PRE_COMPLETE_PROMPT,
        timeout: advisorConfig.timeout,
      },
    })
    configs.push({
      event: 'Stop',
      type: 'prompt',
      executionMode: 'sync',
      prompt: {
        prompt: ADVISOR_PRE_COMPLETE_PROMPT,
        timeout: advisorConfig.timeout,
      },
    })
  }

  // onError: ErrorOccurred 事件
  if (advisorConfig.triggers.onError) {
    configs.push({
      event: 'ErrorOccurred',
      type: 'prompt',
      executionMode: 'sync',
      prompt: {
        prompt: ADVISOR_ERROR_REVIEW_PROMPT,
        timeout: advisorConfig.timeout,
      },
    })
  }

  // onUserDissatisfaction: UserPromptSubmit 事件
  if (advisorConfig.triggers.onUserDissatisfaction) {
    configs.push({
      event: 'UserPromptSubmit',
      type: 'prompt',
      executionMode: 'sync',
      prompt: {
        prompt: ADVISOR_DISSATISFACTION_PROMPT,
        timeout: advisorConfig.timeout,
      },
    })
  }

  return configs
}
```

2. 定义各场景的审查提示词常量（`ADVISOR_PRE_COMPLETE_PROMPT`、`ADVISOR_ERROR_REVIEW_PROMPT`、`ADVISOR_DISSATISFACTION_PROMPT`）

3. 实现 `registerAdvisorHooks()` 函数，在 HookRegistry 中注册 Advisor Hooks

**依赖关系**：步骤 1（配置）、步骤 2（类型）

**验收标准**：
- 根据 advisor.triggers 配置正确生成 Hook 配置
- Hook 注册到 HookRegistry 后，在对应事件触发时执行审查
- Hook 执行失败不阻塞 Agent Loop
- 提示词内容清晰，引导审查模型输出结构化 JSON

---

### 步骤 7：在 AgentLoop 中集成条件触发逻辑

**目标文件**：
- `src/engine/agent-loop.ts` — 在主循环中添加条件触发检测

**修改内容**：

1. 在 `AgentLoop` 类中新增 `advisorSkill` 实例引用和 `advisorAdviceCount` 计数器

2. 在工具执行失败时检测 `consecutiveToolFailures`，超过阈值时触发 Advisor 审查：

在 `agent-loop.ts` 中工具执行失败处理逻辑附近（约第 1486 行 `this.consecutiveToolFailures = 0` 附近），添加：

```typescript
// 工具执行失败计数
if (toolResult.success && toolResult.output && !toolIsEnforcement) {
  this.consecutiveToolFailures = 0
} else if (!toolResult.success) {
  this.consecutiveToolFailures++
}

// Advisor 条件触发：工具反复失败
if (this.consecutiveToolFailures >= 3 && advisorSkill) {
  const shouldReview = advisorSkill.shouldTrigger('onToolFailure', currentSkillContext)
  if (shouldReview) {
    const advisorResult = await this.executeSkill(advisorSkill, {
      params: { triggerType: 'onToolFailure' },
    })
    // 处理审查结果...
  }
}
```

3. 在方法变更检测时触发 Advisor 审查（检测连续工具调用中工具类型是否发生显著变化）

**依赖关系**：步骤 4（PipelineStrategy 集成）、步骤 3（AdvisorSkill）

**验收标准**：
- `consecutiveToolFailures >= 3` 时触发 Advisor 审查
- 方法变更检测合理（不误触发）
- 审查次数受 `maxAdvicePerSession` 限制
- 审查失败不阻塞主流程

---

### 步骤 8：实现 Advisor REST API 路由

**目标文件**：
- `src/server/routes/advisor.ts` — 新建文件

**修改内容**：

1. 实现 Advisor 相关的 REST API：

| 方法 | 路径 | 功能 |
|------|------|------|
| GET | `/api/advisor/config` | 获取 Advisor 配置 |
| PUT | `/api/advisor/config` | 更新 Advisor 配置 |
| POST | `/api/advisor/review` | 手动触发审查 |
| GET | `/api/advisor/history` | 获取审查历史 |

2. 在 `src/server/index.ts` 中注册路由

**依赖关系**：步骤 1（配置）、步骤 3（AdvisorSkill）

**验收标准**：
- API 路由正确注册
- 配置读取/更新正确
- 手动触发审查返回结构化结果
- 审查历史可查询
- 使用 `AppError` 统一错误处理

---

### 步骤 9：实现前端 Advisor 面板

**目标文件**：
- `web/src/components/AdvisorPanel.tsx` — 新建文件
- `web/src/store/useAdvisorStore.ts` — 新建文件

**修改内容**：

1. `AdvisorPanel.tsx`：
   - 显示 Advisor 配置开关和参数
   - 显示审查历史列表
   - 显示当前审查状态
   - 使用 CSS 自定义属性 / design tokens
   - 使用 inline style 对象（非 Tailwind className）

2. `useAdvisorStore.ts`：
   - Zustand store 管理 Advisor 状态
   - 配置读写
   - 审查历史
   - WebSocket 事件监听

3. 在主界面中集成 AdvisorPanel

**依赖关系**：步骤 8（API 路由）

**验收标准**：
- Advisor 面板可显示/隐藏
- 配置开关可切换
- 审查历史实时更新
- 样式使用 CSS 自定义属性 / design tokens
- 使用 inline style 对象

---

### 步骤 10：编写测试

**目标文件**：
- `tests/advisor-skill.test.ts` — 新建文件
- `tests/advisor-config.test.ts` — 新建文件
- `tests/advisor-hook.test.ts` — 新建文件

**修改内容**：

1. `tests/advisor-skill.test.ts`：
   - 测试 AdvisorSkill 的核心审查逻辑
   - 测试各触发场景的 shouldTrigger 判断
   - 测试审查模型调用失败时的降级行为
   - 测试 maxAdvicePerSession 限制
   - 测试 parseAdviceResponse 的解析逻辑
   - 测试审查结果对主流程的影响（proceed/revise/abort/escalate）

2. `tests/advisor-config.test.ts`：
   - 测试 AdvisorConfig 的加载和默认值
   - 测试配置值范围校验
   - 测试触发场景开关

3. `tests/advisor-hook.test.ts`：
   - 测试 Advisor Hook 配置生成
   - 测试 Hook 注册和触发
   - 测试 Hook 执行失败时的降级行为

**测试运行命令**：`node --import tsx --test tests/advisor-skill.test.ts`

**依赖关系**：步骤 1-7 全部完成后编写

**验收标准**：
- 所有测试通过
- 覆盖核心路径：审查逻辑、触发条件、降级行为、次数限制
- 使用 Node.js 原生测试运行器
- 测试文件命名 `*.test.ts`

---

## 4. 验收标准

### 功能验收

| 编号 | 验收条件 | 对应步骤 |
|------|---------|---------|
| F1 | `config.json` 中 `advisor` 配置段正确加载，所有字段有默认值 | 步骤 1 |
| F2 | `AdvisorAdvice` 类型定义完整，可被其他模块导入 | 步骤 2 |
| F3 | `AdvisorSkill` 实现完整 `StrategySkill` 接口，可被 SkillRegistry 注册 | 步骤 3 |
| F4 | V3 管道中 LLM 响应后、权限检查前执行 Advisor 审查 | 步骤 4 |
| F5 | V1 管道中不执行 Advisor 审查 | 步骤 4 |
| F6 | `advisor-review` Skill 在系统启动时正确注册 | 步骤 5 |
| F7 | Hook 轨道在 ErrorOccurred/Stop/AgentResponseComplete 事件触发审查 | 步骤 6 |
| F8 | 工具反复失败时条件触发 Advisor 审查 | 步骤 7 |
| F9 | Advisor REST API 可查询配置和审查历史 | 步骤 8 |
| F10 | 前端 Advisor 面板可显示配置和审查历史 | 步骤 9 |
| F11 | 所有测试通过 | 步骤 10 |

### 非功能验收

| 编号 | 验收条件 |
|------|---------|
| NF1 | 审查模型调用失败时不阻塞主流程（降级为 proceed） |
| NF2 | 会话内审查次数受 `maxAdvicePerSession` 限制 |
| NF3 | 审查超时由 `advisor.timeout` 控制，默认 30 秒 |
| NF4 | TypeScript strict 模式编译通过 |
| NF5 | 使用 `AppError` + `handleError` 统一错误处理 |
| NF6 | 文件名使用 kebab-case |
| NF7 | 变量/函数使用 camelCase |
| NF8 | 前端使用 CSS 自定义属性 / design tokens |
| NF9 | 前端使用 inline style 对象（非 Tailwind className） |
| NF10 | 测试使用 Node.js 原生测试运行器 |

---

## 5. 风险和缓解措施

### 风险 1：审查模型调用延迟影响 Agent Loop 性能

**影响等级**：高

**描述**：Advisor 审查需要调用更强的模型（如 claude-opus-4），可能增加 5-15 秒延迟。在 Skill 轨道中，这会直接阻塞工具执行。

**缓解措施**：
1. `advisor.timeout` 默认 30 秒，超时后降级为 proceed
2. `maxAdvicePerSession` 默认 5 次，防止频繁调用
3. 可通过 `advisor.enabled = false` 完全禁用
4. 审查模型可配置为更快的模型（如 claude-sonnet-4）
5. 未来可考虑异步审查模式（审查结果在下一轮迭代生效）

### 风险 2：审查模型输出格式不稳定

**影响等级**：中

**描述**：LLM 输出的 JSON 格式可能不完整或不符合 `AdvisorAdvice` 接口，导致解析失败。

**缓解措施**：
1. `parseAdviceResponse()` 使用防御性解析，解析失败时返回 `{ verdict: 'proceed', riskLevel: 'low' }`
2. 审查提示词中明确要求输出 JSON 格式，并提供示例
3. 使用 JSON 修复策略（如提取 JSON 块、补全缺失字段）

### 风险 3：Advisor 与现有 Skill 的职责重叠

**影响等级**：中

**描述**：Advisor 的审查功能可能与 verification-agent、error-recovery、blast-radius-permission 的职责产生混淆。

**缓解措施**：
1. 明确边界：Advisor 是「策略审查」，不是「结果验证」或「权限控制」
2. Advisor 的 verdict 是建议性的（proceed/revise/abort），不是强制性的（PASS/FAIL/allow/deny）
3. 在审查提示词中明确区分 Advisor 与其他 Skill 的职责
4. 文档中清晰描述各 Skill 的职责边界

### 风险 4：V3PipelineStrategy 修改影响现有管道稳定性

**影响等级**：高

**描述**：在 `V3PipelineStrategy` 和 `AgentLoop.run()` 主循环中插入 Advisor 审查步骤，可能影响现有管道的稳定性。

**缓解措施**：
1. Advisor 审查是可选步骤，`advisor.enabled = false` 时完全跳过
2. 审查失败不阻塞主流程（降级为 proceed）
3. 审查结果为 proceed 时，对主流程零影响
4. 修改前运行全量测试，确认基线是绿色的
5. 修改后运行全量测试，确认无回归

### 风险 5：Hook 轨道与 Skill 轨道的审查冲突

**影响等级**：低

**描述**：同一事件可能同时触发 Skill 轨道和 Hook 轨道的审查，导致重复审查。

**缓解措施**：
1. Skill 轨道（preCommit）和 Hook 轨道（preComplete/onError）的触发场景不同，天然不重叠
2. `maxAdvicePerSession` 限制会话内总审查次数，防止重复
3. 审查计数器在 Skill 和 Hook 间共享

### 风险 6：Advisor 审查消耗额外 Token 和费用

**影响等级**：中

**描述**：每次审查需要调用审查模型，消耗额外的 Token 和 API 费用。

**缓解措施**：
1. `maxAdvicePerSession` 限制审查次数
2. 审查提示词精简，控制输入 Token 数
3. 审查模型可配置为更便宜的模型
4. 费用控制由 `AgentLoop` 的 P2-26 费用保护机制统一管理

---

## 6. 实施优先级和依赖图

```
步骤 1 (配置) ─────────────────────────────────────────┐
                                                        │
步骤 2 (类型) ─── 依赖步骤 1 ──────────────────────────┤
                                                        │
步骤 3 (AdvisorSkill) ─── 依赖步骤 1, 2 ──────────────┤
                                                        │
步骤 4 (PipelineStrategy) ─── 依赖步骤 3 ─────────────┤
                                                        │
步骤 5 (注册/映射) ─── 依赖步骤 3 ────────────────────┤
                                                        │
步骤 6 (Hook 配置) ─── 依赖步骤 1, 2 ─────────────────┤
                                                        │
步骤 7 (条件触发) ─── 依赖步骤 3, 4 ──────────────────┤
                                                        │
步骤 8 (REST API) ─── 依赖步骤 1, 3 ──────────────────┤
                                                        │
步骤 9 (前端面板) ─── 依赖步骤 8 ─────────────────────┤
                                                        │
步骤 10 (测试) ─── 依赖步骤 1-7 ──────────────────────┘
```

**建议实施顺序**：1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9 → 10

步骤 4 和 5 可并行；步骤 6 和 7 可并行；步骤 8 和 9 可并行。

---

## 7. 关键文件清单

### 新增文件

| 文件路径 | 说明 |
|---------|------|
| `src/types/advisor.ts` | Advisor 类型定义 |
| `src/skills/advisor-skill.ts` | AdvisorSkill 核心实现 |
| `src/skills/advisor-hook-config.ts` | Advisor Hook 配置生成 |
| `src/server/routes/advisor.ts` | Advisor REST API 路由 |
| `skills/advisor-review/SKILL.md` | Skill 描述文件 |
| `skills/advisor-review/strategies/pre-commit-review.md` | 提交前审查策略 |
| `skills/advisor-review/strategies/pre-complete-review.md` | 完成前审查策略 |
| `skills/advisor-review/strategies/error-strategy-review.md` | 错误策略审查 |
| `skills/advisor-review/strategies/approach-change-review.md` | 方法变更审查 |
| `skills/advisor-review/strategies/tool-failure-review.md` | 工具失败审查 |
| `skills/advisor-review/strategies/user-dissatisfaction-review.md` | 用户不满审查 |
| `web/src/components/AdvisorPanel.tsx` | 前端 Advisor 面板 |
| `web/src/store/useAdvisorStore.ts` | 前端 Advisor 状态管理 |
| `tests/advisor-skill.test.ts` | Advisor Skill 测试 |
| `tests/advisor-config.test.ts` | Advisor 配置测试 |
| `tests/advisor-hook.test.ts` | Advisor Hook 测试 |

### 修改文件

| 文件路径 | 修改内容 |
|---------|---------|
| `src/config/loader.ts` | 新增 `AdvisorConfig` 接口和加载逻辑 |
| `config.json` | 新增 `advisor` 配置段 |
| `src/engine/agent-loop.ts` | PipelineStrategy 新增 `executeAdvisorReview` 方法；主循环插入审查步骤 |
| `src/skills/bootstrap.ts` | 新增 `advisor-review` 的特殊创建逻辑 |
| `src/skills/builtin-phase-map.ts` | 新增 `advisor-review` 阶段映射 |