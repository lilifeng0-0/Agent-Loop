# 自定义 Skill 开发教程

> 本教程将带你从零开发一个自定义 Skill，包含完整的代码和说明。

## 目标

我们将开发一个 **SmartCompressionSkill**，它基于消息重要性评分来选择性地保留消息，替代默认的 CompressionSkill。

## 前置知识

- TypeScript 基础
- 了解 skill-canvas 的 [架构](../architecture.md) 和 [API](../api.md)
- 了解 `StrategySkill` 接口

---

## 第 1 步：理解 StrategySkill 接口

所有 Skill 必须实现 `StrategySkill` 接口：

```typescript
interface StrategySkill {
  id: SkillId                           // Skill 唯一标识
  version: number                       // 当前版本号
  description: string                   // 人类可读的描述
  subResources: string[]                // 子资源路径
  execute(context: SkillContext): SkillResult | Promise<SkillResult>  // 核心执行接口
  diagnose?(failure: FailureLog): Diagnosis | null                    // 进化接口（可选）
  patch?(diagnosis: Diagnosis): SkillPatch                             // 进化接口（可选）
  validate?(patch: SkillPatch, heldOutLogs: FailureLog[]): PatchValidation  // 进化接口（可选）
}
```

**核心概念**：

- `execute()` 是必须实现的，定义 Skill 的核心逻辑
- `diagnose()`、`patch()`、`validate()` 是可选的进化接口
- `SkillContext` 包含 Skill 做决策所需的所有信息
- `SkillResult` 是 Skill 执行后的输出

## 第 2 步：创建 Skill 目录和 SKILL.md

```bash
mkdir -p skills/compression/strategies
```

创建 `skills/compression/SKILL.md`：

```markdown
# Smart Compression Skill

## ID
compression

## Version
2

## Description
基于语义重要性评分的选择性压缩策略。优先保留用户消息和包含代码的消息。

## Strategy

### 决策逻辑
1. token < 50% 限制 → 不压缩
2. token 50-80% 限制 → 移除低重要性消息（零 API 调用）
3. token > 80% 限制 → + 摘要压缩（1 次 LLM 调用）

### 重要性评分规则
- 用户消息：0.9
- 包含代码的消息：0.8
- 最近 5 轮消息：0.7
- 其他助手消息：0.3

### 参数
- importanceThreshold: 0.5  # 重要性阈值
- maxMessages: 50           # 最大保留消息数
- recentWindow: 5           # 最近窗口大小
- enableSummary: true       # 是否启用摘要压缩

## Sub-Resources
- strategies/semantic-scoring.md
- strategies/summary-compression.md
```

## 第 3 步：实现 Skill 类

创建 `src/skills/smart-compression.ts`：

```typescript
/**
 * SmartCompressionSkill — 基于语义重要性评分的选择性压缩策略
 *
 * 替代默认的 CompressionSkill，优先保留用户消息和包含代码的消息。
 */

import type { StrategySkill, SkillId } from '../types/skill'
import type { SkillContext, SkillResult } from '../types/context'
import type { Message, ToolResultContent } from '../types/message'

/** 压缩统计信息 */
interface CompressionStats {
  /** 应用的压缩策略 */
  strategy: string
  /** 压缩前 token 比例 */
  ratio: number
  /** 被移除的消息数 */
  removed: number
  /** 保留的消息数 */
  kept: number
}

/**
 * SmartCompressionSkill 实现
 */
export class SmartCompressionSkill implements StrategySkill {
  id: SkillId = 'compression'
  version = 2
  description = '基于语义重要性评分的选择性压缩策略。优先保留用户消息和包含代码的消息。'
  subResources = [
    'strategies/semantic-scoring.md',
    'strategies/summary-compression.md',
  ]

  // 可配置参数
  private importanceThreshold = 0.5
  private maxMessages = 50
  private recentWindow = 5
  private enableSummary = true

  execute(context: SkillContext): SkillResult {
    const startTime = Date.now()

    // 从上下文参数中读取可覆盖的配置
    this.loadParams(context.params)

    const { messages, tokenUsage, modelConfig } = context
    const ratio = tokenUsage.totalTokens / modelConfig.maxTokens

    // 如果 token 使用率低于 50%，不需要压缩
    if (ratio < 0.5) {
      return {
        skillId: this.id,
        success: true,
        output: {
          messages,
          stats: { strategy: 'none', ratio, removed: 0, kept: messages.length } as CompressionStats,
        },
        duration: Date.now() - startTime,
      }
    }

    // 为每条消息计算重要性评分
    const scored = messages.map((msg, idx) => ({
      message: msg,
      score: this.computeImportance(msg, idx, messages.length),
      index: idx,
    }))

    // 按重要性排序，保留高重要性消息
    scored.sort((a, b) => b.score - a.score)
    const kept = scored.slice(0, this.maxMessages)

    // 恢复原始顺序
    kept.sort((a, b) => a.index - b.index)
    const compressed = kept.map(s => s.message)

    // 记录执行日志
    context.logger.log({
      timestamp: Date.now(),
      skillId: this.id,
      eventType: 'compression-complete',
      input: { originalCount: messages.length, ratio },
      output: { compressedCount: compressed.length, strategy: 'semantic-scoring' },
      duration: Date.now() - startTime,
    })

    const removedCount = messages.length - compressed.length

    return {
      skillId: this.id,
      success: true,
      output: {
        messages: compressed,
        stats: {
          strategy: 'semantic-scoring',
          ratio,
          removed: removedCount,
          kept: compressed.length,
        } as CompressionStats,
      },
      duration: Date.now() - startTime,
    }
  }

  /**
   * 计算消息的重要性评分
   *
   * 评分规则：
   * - 基础分 0.3
   * - 用户消息 +0.6
   * - 包含代码 +0.5
   * - 最近窗口内 +0.4
   * - system 消息 1.0（必须保留）
   */
  private computeImportance(msg: Message, index: number, total: number): number {
    let score = 0.3  // 基础分

    // 用户消息优先级高
    if (msg.role === 'user') score += 0.6

    // 包含代码的消息优先级高
    if (this.hasCodeContent(msg)) score += 0.5

    // 最近的消息优先级高
    if (index >= total - this.recentWindow) score += 0.4

    // system 消息必须保留
    if (msg.role === 'system') score = 1.0

    return Math.min(score, 1.0)
  }

  /**
   * 检查消息是否包含代码内容
   */
  private hasCodeContent(msg: Message): boolean {
    return msg.content.some(block => {
      if (block.type === 'text') {
        return block.text.includes('```') || block.text.includes('function')
      }
      if (block.type === 'tool_result') {
        return block.content.length > 100
      }
      return false
    })
  }

  /**
   * 从上下文参数中加载可覆盖的配置
   */
  private loadParams(params: Record<string, unknown>): void {
    if (typeof params.importanceThreshold === 'number') {
      this.importanceThreshold = params.importanceThreshold
    }
    if (typeof params.maxMessages === 'number') {
      this.maxMessages = params.maxMessages
    }
    if (typeof params.recentWindow === 'number') {
      this.recentWindow = params.recentWindow
    }
    if (typeof params.enableSummary === 'boolean') {
      this.enableSummary = params.enableSummary
    }
  }
}
```

## 第 4 步：实现进化接口（可选）

为了让 Skill 支持自动进化，可以实现 `diagnose()`、`patch()` 和 `validate()` 方法：

```typescript
import type { FailureLog } from '../types/diagnosis'
import type { Diagnosis, DiagnosisCategory } from '../types/diagnosis'
import type { SkillPatch, PatchValidation } from '../types/patch'

export class SmartCompressionSkill implements StrategySkill {
  // ... 前面的代码 ...

  /**
   * 诊断失败
   *
   * 分析失败日志，识别问题类别和严重程度。
   */
  diagnose(failure: FailureLog): Diagnosis | null {
    // 只诊断 compression 相关的失败
    if (failure.skillId !== 'compression') return null

    // 分析失败原因
    const { attribution } = failure

    if (attribution.type !== 'skill-changing') return null

    // 根据归因推理确定诊断分类
    let category: DiagnosisCategory
    let problem: string
    let suggestedFix: string
    let severity: number

    if (attribution.reasoning.includes('压缩率不足') || attribution.reasoning.includes('信息丢失')) {
      category = 'threshold-misconfigured'
      problem = '重要性阈值过高，导致过多消息被移除'
      suggestedFix = '降低 importanceThreshold 参数值'
      severity = 3
    } else if (attribution.reasoning.includes('代码丢失') || attribution.reasoning.includes('关键内容丢失')) {
      category = 'strategy-inappropriate'
      problem = '重要性评分规则不合适，代码消息被错误地标记为低重要性'
      suggestedFix = '调整代码检测规则，提高代码消息的评分权重'
      severity = 4
    } else if (attribution.reasoning.includes('system 消息丢失')) {
      category = 'incorrect-logic'
      problem = 'system 消息被错误地移除'
      suggestedFix = '确保 system 消息的重要性评分始终为 1.0'
      severity = 5
    } else {
      category = 'missing-coverage'
      problem = '存在未覆盖的压缩场景'
      suggestedFix = '添加新的重要性评分规则'
      severity = 2
    }

    return {
      id: `diag-compression-${Date.now()}`,
      skillId: 'compression',
      problem,
      category,
      severity,
      suggestedFix,
      evidence: attribution.evidence,
      feedbackSignals: [attribution.feedbackSignal],
    }
  }

  /**
   * 生成修复 Patch
   *
   * 根据诊断结果生成具体的修改操作。
   */
  patch(diagnosis: Diagnosis): SkillPatch {
    const changes: SkillPatch['changes'] = []

    switch (diagnosis.category) {
      case 'threshold-misconfigured':
        changes.push({
          path: '参数.importanceThreshold',
          operation: 'replace',
          oldValue: this.importanceThreshold,
          newValue: Math.max(0.1, this.importanceThreshold - 0.1),
          description: `降低重要性阈值从 ${this.importanceThreshold} 到 ${Math.max(0.1, this.importanceThreshold - 0.1)}`,
        })
        break

      case 'strategy-inappropriate':
        changes.push({
          path: '参数.recentWindow',
          operation: 'replace',
          oldValue: this.recentWindow,
          newValue: this.recentWindow + 2,
          description: `增加最近窗口大小从 ${this.recentWindow} 到 ${this.recentWindow + 2}`,
        })
        break

      case 'incorrect-logic':
        changes.push({
          path: '策略.系统消息保护',
          operation: 'add',
          newValue: 'system 消息的重要性评分必须始终为 1.0，不可被移除',
          description: '添加系统消息保护规则',
        })
        break

      case 'missing-coverage':
        changes.push({
          path: 'strategies/new-scoring-rule.md',
          operation: 'add',
          newValue: '# 新评分规则\n\n添加对未覆盖场景的重要性评分规则。',
          description: '添加新的评分规则子资源',
        })
        break
    }

    return {
      id: `patch-compression-${Date.now()}`,
      skillId: 'compression',
      baseVersion: this.version,
      type: diagnosis.category === 'threshold-misconfigured' ? 'parameter-update' : 'strategy-update',
      changes,
      editMagnitude: this.computeEditMagnitude(changes),
      diagnosis,
      createdAt: Date.now(),
    }
  }

  /**
   * 验证 Patch
   *
   * 在 held-out 日志上回放验证 Patch 是否有效。
   */
  validate(patch: SkillPatch, heldOutLogs: FailureLog[]): PatchValidation {
    // 简化验证：检查修改幅度是否在学习率预算内
    const withinBudget = patch.editMagnitude <= 0.3

    // 检查是否引入回退
    let hasRegression = false
    for (const log of heldOutLogs) {
      // 如果 Patch 的修改可能影响之前成功的场景，标记为回退
      if (log.attribution.type === 'execution-lapse') {
        hasRegression = true
        break
      }
    }

    const passed = withinBudget && !hasRegression

    return {
      passed,
      score: passed ? 0.5 : -0.5,
      details: {
        replayResults: [],
        hasRegression,
        withinBudget,
      },
      failureReason: passed ? undefined : (
        !withinBudget ? '修改幅度超过学习率预算' :
        hasRegression ? 'Patch 引入了回退' :
        '未知原因'
      ),
    }
  }

  /**
   * 计算修改幅度
   */
  private computeEditMagnitude(changes: SkillPatch['changes']): number {
    if (changes.length === 0) return 0
    // 简化计算：每个 change 贡献 0.1 的幅度
    return Math.min(changes.length * 0.1, 1.0)
  }
}
```

## 第 5 步：注册自定义 Skill

### 方式 1：通过 SkillLoader 替换

```typescript
import { SkillLoader, AgentLoop } from 'skill-canvas'
import { SmartCompressionSkill } from './skills/smart-compression'

// 加载所有默认 Skill
const loader = new SkillLoader()
await loader.loadAll()

// 替换 compression Skill
loader.replace('compression', new SmartCompressionSkill())

// 使用替换后的 Skill
const loop = new AgentLoop({
  modelConfig: { model: 'mock-model', maxTokens: 4096 },
  workingDirectory: process.cwd(),
  maxIterations: 10,
})

const result = await loop.run([
  { role: 'user', content: [{ type: 'text', text: 'Hello' }], timestamp: Date.now() }
])
```

### 方式 2：通过 SKILL.md 文件

将 SKILL.md 文件放在 `skills/compression/` 目录下，SkillLoader 会自动加载：

```typescript
import { SkillLoader } from 'skill-canvas'

const loader = new SkillLoader()
await loader.loadAll()  // 自动从 skills/ 目录加载所有 SKILL.md
```

## 第 6 步：测试自定义 Skill

### 单元测试

```typescript
import { describe, it, expect } from 'vitest'
import { SmartCompressionSkill } from '../skills/smart-compression'
import type { SkillContext } from '../types/context'

describe('SmartCompressionSkill', () => {
  const skill = new SmartCompressionSkill()

  it('应该在 token 使用率低于 50% 时不压缩', () => {
    const context: SkillContext = {
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'Hello' }], timestamp: Date.now() },
      ],
      tokenUsage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
      modelConfig: { model: 'test', maxTokens: 4096 },
      tools: [],
      workingDirectory: '/tmp',
      sessionId: 'test',
      turnIndex: 0,
      logger: { log: () => {}, getEvents: () => [] },
      params: {},
    }

    const result = skill.execute(context)
    expect(result.success).toBe(true)
    expect(result.output.stats.strategy).toBe('none')
  })

  it('应该在 token 使用率高于 50% 时压缩', () => {
    const messages = Array.from({ length: 100 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: [{ type: 'text', text: `Message ${i}` }],
      timestamp: Date.now(),
    }))

    const context: SkillContext = {
      messages,
      tokenUsage: { promptTokens: 3000, completionTokens: 1000, totalTokens: 4000 },
      modelConfig: { model: 'test', maxTokens: 4096 },
      tools: [],
      workingDirectory: '/tmp',
      sessionId: 'test',
      turnIndex: 0,
      logger: { log: () => {}, getEvents: () => [] },
      params: {},
    }

    const result = skill.execute(context)
    expect(result.success).toBe(true)
    expect(result.output.stats.strategy).toBe('semantic-scoring')
    expect(result.output.messages.length).toBeLessThan(100)
  })

  it('应该优先保留用户消息', () => {
    const messages = [
      { role: 'assistant', content: [{ type: 'text', text: 'Response 1' }], timestamp: Date.now() },
      { role: 'user', content: [{ type: 'text', text: 'User question' }], timestamp: Date.now() },
      { role: 'assistant', content: [{ type: 'text', text: 'Response 2' }], timestamp: Date.now() },
    ]

    const context: SkillContext = {
      messages,
      tokenUsage: { promptTokens: 3000, completionTokens: 1000, totalTokens: 4000 },
      modelConfig: { model: 'test', maxTokens: 4096 },
      tools: [],
      workingDirectory: '/tmp',
      sessionId: 'test',
      turnIndex: 0,
      logger: { log: () => {}, getEvents: () => [] },
      params: { maxMessages: 2 },
    }

    const result = skill.execute(context)
    expect(result.success).toBe(true)
    // 用户消息应该被保留
    const hasUserMessage = result.output.messages.some(
      (m: any) => m.role === 'user'
    )
    expect(hasUserMessage).toBe(true)
  })
})
```

### 集成测试

```typescript
import { AgentLoop, SkillLoader } from 'skill-canvas'
import { SmartCompressionSkill } from './skills/smart-compression'

async function integrationTest() {
  // 替换 compression Skill
  const loader = new SkillLoader()
  await loader.loadAll()
  loader.replace('compression', new SmartCompressionSkill())

  // 创建 Agent Loop
  const loop = new AgentLoop({
    modelConfig: { model: 'mock-model', maxTokens: 4096 },
    workingDirectory: process.cwd(),
    maxIterations: 10,
  })

  // 运行
  const result = await loop.run([
    { role: 'user', content: [{ type: 'text', text: '请帮我写一个排序算法' }], timestamp: Date.now() }
  ])

  console.log(`完成: ${result.completed}`)
  console.log(`迭代: ${result.iterations}`)
  console.log(`消息数: ${result.messages.length}`)
}

integrationTest()
```

## 第 7 步：触发进化并验证

```typescript
import {
  SkillLoader,
  FeedbackCollector,
  EvolutionOrchestrator,
} from 'skill-canvas'
import { SmartCompressionSkill } from './skills/smart-compression'

async function evolveSkill() {
  // 初始化
  const loader = new SkillLoader()
  await loader.loadAll()

  // 替换为自定义 Skill
  loader.replace('compression', new SmartCompressionSkill())

  // 收集反馈
  const collector = new FeedbackCollector()
  collector.addExplicit({
    type: 'context-lost',
    source: 'explicit',
    signal: 'context-lost',
    confidence: 0.85,
    relatedSkillIds: ['compression'],
    context: {
      sessionId: 'session-1',
      turnIndex: 5,
      evidence: '压缩后丢失了用户的关键代码片段',
    },
  })

  // 运行进化
  const orchestrator = new EvolutionOrchestrator({
    mode: 'rule',
    learningRate: 0.3,
  })

  const result = await orchestrator.evolve(
    'compression',
    collector.getAll(),
    [],
    loader,
  )

  console.log(`进化: ${result.evolved}`)
  console.log(`归因: ${result.attributions.length}`)
  console.log(`诊断: ${result.diagnoses.length}`)
  console.log(`Patch: ${result.patches.length}`)
  console.log(`验证: ${result.validations.length}`)

  // 查看诊断详情
  for (const diag of result.diagnoses) {
    console.log(`  [${diag.category}] ${diag.problem} (严重程度: ${diag.severity})`)
    console.log(`  建议: ${diag.suggestedFix}`)
  }

  // 查看 Patch 详情
  for (const patch of result.patches) {
    console.log(`  ${patch.type} (幅度: ${patch.editMagnitude.toFixed(2)})`)
    for (const change of patch.changes) {
      console.log(`    ${change.operation} @ ${change.path}: ${change.description}`)
    }
  }
}

evolveSkill()
```

## 总结

本教程涵盖了自定义 Skill 开发的完整流程：

1. **理解接口**：`StrategySkill` 接口是所有 Skill 的基础契约
2. **创建 SKILL.md**：使用结构化 markdown 存储 Skill 配置
3. **实现核心逻辑**：`execute()` 方法定义 Skill 的核心行为
4. **实现进化接口**：`diagnose()`、`patch()`、`validate()` 支持自动进化
5. **注册 Skill**：通过 `SkillLoader.replace()` 或 SKILL.md 文件注册
6. **测试 Skill**：单元测试 + 集成测试
7. **触发进化**：使用 `EvolutionOrchestrator` 触发进化并验证效果

### 关键要点

- Skill 的参数应该可以通过 `SkillContext.params` 覆盖，支持进化修改
- 执行日志（`context.logger.log()`）是反馈收集和归因分析的基础
- 进化接口是可选的，但实现后可以让 Skill 自动改进
- SKILL.md 采用 Progressive Disclosure 组织，根文件精简，子资源按需加载