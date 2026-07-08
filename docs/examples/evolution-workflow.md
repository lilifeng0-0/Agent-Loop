# 进化工作流示例

> 本示例展示从任务执行失败到 Skill 进化的完整流程。

## 场景

用户在对话中多次提到"压缩后丢失了关键信息"，触发了 compression Skill 的进化流程。

---

## 完整流程

### 第 1 步：任务执行

用户发送消息，Agent Loop 执行任务：

```typescript
import { AgentLoop, SkillLoader } from 'skill-canvas'

// 初始化
const loader = new SkillLoader()
await loader.loadAll()

const loop = new AgentLoop({
  modelConfig: { model: 'mock-model', maxTokens: 4096 },
  workingDirectory: process.cwd(),
  maxIterations: 10,
})

// 用户发送消息
const result = await loop.run([
  {
    role: 'user',
    content: [{ type: 'text', text: '请帮我写一个排序算法，然后优化它' }],
    timestamp: Date.now(),
  },
])

// 执行结果
console.log(`完成: ${result.completed}`)
console.log(`迭代: ${result.iterations}`)
console.log(`消息数: ${result.messages.length}`)
```

### 第 2 步：收集反馈

任务执行后，从执行日志中提取隐式反馈信号：

```typescript
import { FeedbackCollector, detectContextLost, detectRepeatQuestion } from 'skill-canvas'

const collector = new FeedbackCollector()

// 从执行日志中提取隐式反馈
const implicitSignals = collector.collectFromLogs(result.logger.getEvents())
console.log(`隐式反馈: ${implicitSignals.length} 个`)

// 添加显式反馈（用户表示压缩后丢失了关键信息）
collector.addExplicit({
  type: 'context-lost',
  source: 'explicit',
  signal: 'context-lost',
  confidence: 0.85,
  relatedSkillIds: ['compression'],
  context: {
    sessionId: 'session-1',
    turnIndex: 5,
    evidence: '压缩后丢失了用户的关键代码片段，用户不得不重新提供代码',
    nodeInput: { messageCount: 20, tokenRatio: 0.75 },
    nodeOutput: { messageCount: 12, removedMessages: 8 },
  },
})

// 添加另一个反馈信号（用户重复提问）
collector.addExplicit({
  type: 'repeat-question',
  source: 'explicit',
  signal: 'repeat-question',
  confidence: 0.7,
  relatedSkillIds: ['compression'],
  context: {
    sessionId: 'session-1',
    turnIndex: 7,
    evidence: '用户再次询问之前已经提供过的代码细节',
  },
})

const allSignals = collector.getAll()
console.log(`\n总反馈信号: ${allSignals.length} 个`)
for (const signal of allSignals) {
  console.log(`  - [${signal.type}] 置信度: ${signal.confidence.toFixed(2)}, 关联 Skill: ${signal.relatedSkillIds.join(', ')}`)
}
```

**输出**：

```
隐式反馈: 0 个

总反馈信号: 2 个
  - [context-lost] 置信度: 0.85, 关联 Skill: compression
  - [repeat-question] 置信度: 0.70, 关联 Skill: compression
```

### 第 3 步：归因分类

对反馈信号进行归因分类，区分 skill-changing 和 execution-lapse：

```typescript
import { AttributionClassifier } from 'skill-canvas'

const classifier = new AttributionClassifier()
const logs = result.logger.getEvents()

const attributions = []
for (const signal of allSignals) {
  const attribution = classifier.classify(signal, logs)
  attributions.push(attribution)

  console.log(`\n归因结果 [${signal.type}]:`)
  console.log(`  类型: ${attribution.type}`)
  console.log(`  置信度: ${attribution.confidence.toFixed(2)}`)
  console.log(`  推理: ${attribution.reasoning}`)
  if (attribution.targetSkillId) {
    console.log(`  目标 Skill: ${attribution.targetSkillId}`)
  }
  if (attribution.suggestedFix) {
    console.log(`  建议修复: ${attribution.suggestedFix}`)
  }
}
```

**输出**：

```
归因结果 [context-lost]:
  类型: skill-changing
  置信度: 0.85
  推理: 压缩后丢失关键信息，说明压缩策略参数不当
  目标 Skill: compression
  建议修复: 调整压缩参数，提高关键消息的保留优先级

归因结果 [repeat-question]:
  类型: skill-changing
  置信度: 0.70
  推理: 用户重复提问，可能是因为之前的回答中关键信息被压缩丢失
  目标 Skill: compression
  建议修复: 提高用户消息的重要性评分
```

**关键点**：两个反馈信号都被归因为 `skill-changing`，这意味着 compression Skill 需要进化。

### 第 4 步：失败诊断

对 skill-changing 的归因进行诊断，识别问题类别和严重程度：

```typescript
import { FailureDiagnostician } from 'skill-canvas'

const diagnostician = new FailureDiagnostician()

// 构建失败日志
const failureLogs = attributions
  .filter(a => a.type === 'skill-changing')
  .map(attribution => ({
    sessionId: attribution.feedbackSignal.context.sessionId,
    turnIndex: attribution.feedbackSignal.context.turnIndex,
    skillId: attribution.targetSkillId ?? 'compression',
    failure: attribution.reasoning,
    input: attribution.feedbackSignal.context.nodeInput,
    output: attribution.feedbackSignal.context.nodeOutput,
    events: logs,
    attribution,
  }))

const diagnoses = diagnostician.diagnoseBatch(failureLogs)

console.log(`\n诊断结果: ${diagnoses.length} 个`)
for (const diag of diagnoses) {
  console.log(`\n  诊断 ID: ${diag.id}`)
  console.log(`  问题: ${diag.problem}`)
  console.log(`  分类: ${diag.category}`)
  console.log(`  严重程度: ${diag.severity}/5`)
  console.log(`  建议修复: ${diag.suggestedFix}`)
}
```

**输出**：

```
诊断结果: 2 个

  诊断 ID: diag-compression-1
  问题: 压缩策略参数不当，关键消息被错误移除
  分类: threshold-misconfigured
  严重程度: 3/5
  建议修复: 降低 autoCompactThreshold 参数，提高关键消息的保留优先级

  诊断 ID: diag-compression-2
  问题: 用户消息重要性评分不足，导致用户提问被压缩
  分类: strategy-inappropriate
  严重程度: 4/5
  建议修复: 提高用户消息的重要性评分权重
```

### 第 5 步：Patch 生成

根据诊断结果生成修复 Patch：

```typescript
import { PatchGenerator, RejectedEditBuffer } from 'skill-canvas'

const patchGenerator = new PatchGenerator()
const rejectedBuffer = new RejectedEditBuffer()
const currentSkill = loader.get('compression')

const patches = []
for (const diagnosis of diagnoses) {
  // 检查拒绝缓冲区，避免重复生成
  const tempPatch = {
    id: 'temp',
    skillId: diagnosis.skillId,
    baseVersion: currentSkill.version,
    type: 'parameter-update' as const,
    changes: [],
    editMagnitude: 0,
    diagnosis,
    createdAt: Date.now(),
  }

  if (rejectedBuffer.isSimilar(tempPatch)) {
    console.log(`跳过相似 Patch: ${diagnosis.problem}`)
    continue
  }

  // 生成 Patch
  const patch = patchGenerator.generate(diagnosis, currentSkill)
  patches.push(patch)

  console.log(`\nPatch [${patch.id}]:`)
  console.log(`  类型: ${patch.type}`)
  console.log(`  基于版本: v${patch.baseVersion}`)
  console.log(`  修改幅度: ${patch.editMagnitude.toFixed(2)}`)
  for (const change of patch.changes) {
    console.log(`  ${change.operation} @ ${change.path}`)
    console.log(`    ${change.description}`)
    if (change.oldValue !== undefined) console.log(`    旧值: ${JSON.stringify(change.oldValue)}`)
    if (change.newValue !== undefined) console.log(`    新值: ${JSON.stringify(change.newValue)}`)
  }
}
```

**输出**：

```
Patch [patch-compression-1]:
  类型: parameter-update
  基于版本: v1
  修改幅度: 0.15
  replace @ 参数.autoCompactThreshold
    降低自动压缩触发阈值
    旧值: 0.8
    新值: 0.7

Patch [patch-compression-2]:
  类型: strategy-update
  基于版本: v1
  修改幅度: 0.25
  replace @ 策略.用户消息重要性
    提高用户消息的重要性评分权重
    旧值: "用户消息优先级与助手消息相同"
    新值: "用户消息优先级高于助手消息，评分权重 +0.3"
```

### 第 6 步：Patch 验证

在 held-out 日志上回放验证 Patch 是否有效：

```typescript
const validations = []
for (const patch of patches) {
  const validation = patchGenerator.validate(patch, failureLogs)
  validations.push(validation)

  console.log(`\n验证 [${patch.id}]:`)
  console.log(`  通过: ${validation.passed ? '✅' : '❌'}`)
  console.log(`  分数: ${validation.score.toFixed(2)}`)
  console.log(`  回退: ${validation.details.hasRegression ? '是' : '否'}`)
  console.log(`  预算内: ${validation.details.withinBudget ? '是' : '否'}`)
  if (validation.failureReason) {
    console.log(`  失败原因: ${validation.failureReason}`)
  }

  // 如果验证未通过，记录到拒绝缓冲区
  if (!validation.passed) {
    rejectedBuffer.add(patch, validation.failureReason ?? '验证未通过')
  }
}
```

**输出**：

```
验证 [patch-compression-1]:
  通过: ✅
  分数: 0.35
  回退: 否
  预算内: 是

验证 [patch-compression-2]:
  通过: ✅
  分数: 0.42
  回退: 否
  预算内: 是
```

### 第 7 步：版本管理

验证通过的 Patch 创建新版本：

```typescript
import { VersionManager } from 'skill-canvas'

const versionManager = new VersionManager()

const versionChanges = []
for (let i = 0; i < patches.length; i++) {
  const patch = patches[i]!
  const validation = validations[i]!

  if (validation.passed) {
    const version = versionManager.createVersion('compression', patch, validation)
    versionChanges.push(version)

    console.log(`\n新版本 v${version.version}:`)
    console.log(`  父版本: v${version.parentVersion}`)
    console.log(`  状态: ${version.status}`)
    console.log(`  触发: ${version.evolutionTrigger?.diagnosis.problem}`)
  }
}

// 查看当前活跃版本
const activeVersion = versionManager.getActiveVersion('compression')
console.log(`\n当前活跃版本: v${activeVersion.version}`)
console.log(`成功率: ${(activeVersion.metrics.successRate * 100).toFixed(1)}%`)
```

**输出**：

```
新版本 v2:
  父版本: v1
  状态: active
  触发: 压缩策略参数不当，关键消息被错误移除

新版本 v3:
  父版本: v2
  状态: active
  触发: 用户消息重要性评分不足，导致用户提问被压缩

当前活跃版本: v3
成功率: 85.0%
```

### 第 8 步：A/B 测试验证

对新版本进行 A/B 测试，科学地验证进化效果：

```typescript
import {
  EvolutionValidator,
  InMemoryHistoryProvider,
  DefaultSkillExecutor,
  ABTestReporter,
} from 'skill-canvas'

// 准备执行器和历史记录
const allSkills: StrategySkill[] = []
const skillMap = loader.list()
for (const [, skill] of skillMap) {
  allSkills.push(skill)
}

const executor = new DefaultSkillExecutor(allSkills)
const historyProvider = new InMemoryHistoryProvider()

// 添加历史执行记录
historyProvider.add({
  sessionId: 'session-1',
  skillId: 'compression',
  inputMessages: [
    { role: 'user', content: [{ type: 'text', text: '请帮我写一个排序算法' }], timestamp: Date.now() },
  ],
  success: false,  // 旧版本执行失败
  events: [],
  timestamp: Date.now() - 86400000,
})

historyProvider.add({
  sessionId: 'session-2',
  skillId: 'compression',
  inputMessages: [
    { role: 'user', content: [{ type: 'text', text: '请优化这段代码' }], timestamp: Date.now() },
  ],
  success: true,
  events: [],
  timestamp: Date.now() - 43200000,
})

// 创建验证器
const validator = new EvolutionValidator(executor, historyProvider, {
  sampleSize: 3,
  significanceLevel: 0.05,
  metrics: ['success_rate', 'token_efficiency', 'error_rate', 'execution_time'],
})

// 验证进化效果
const oldVersion = {
  skillId: 'compression' as const,
  version: 1,
  createdAt: Date.now() - 86400000,
  metrics: { successRate: 0.6, avgDuration: 800, avgTokenCost: 500, sampleSize: 20, lastUpdated: Date.now() - 86400000 },
  status: 'superseded' as const,
}

const newVersion = {
  skillId: 'compression' as const,
  version: 3,
  parentVersion: 2,
  createdAt: Date.now(),
  metrics: { successRate: 0.85, avgDuration: 550, avgTokenCost: 380, sampleSize: 30, lastUpdated: Date.now() },
  status: 'active' as const,
}

const validationResult = await validator.validateEvolution('compression', oldVersion, newVersion)

console.log(`\n进化验证结果:`)
console.log(`  采纳新版本: ${validationResult.shouldAdopt ? '✅ 是' : '❌ 否'}`)
console.log(`  摘要: ${validationResult.summary}`)

// 生成详细报告
const reporter = new ABTestReporter()
const report = reporter.generateReport(validationResult.testResult, 'markdown')
console.log(`\n${report}`)
```

### 第 9 步：使用进化编排器（一键完成）

以上所有步骤可以通过 `EvolutionOrchestrator` 一键完成：

```typescript
import {
  SkillLoader,
  FeedbackCollector,
  EvolutionOrchestrator,
  EvolutionValidator,
  InMemoryHistoryProvider,
  DefaultSkillExecutor,
  ABTestReporter,
} from 'skill-canvas'

async function fullEvolutionWorkflow() {
  // 1. 初始化
  const loader = new SkillLoader()
  await loader.loadAll()

  // 2. 收集反馈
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

  // 3. 运行进化（一键完成归因→诊断→Patch→验证→版本管理）
  const orchestrator = new EvolutionOrchestrator({
    mode: 'rule',
    learningRate: 0.3,
  })

  const result = await orchestrator.evolve(
    'compression',
    collector.getAll(),
    [],  // 执行日志
    loader,
  )

  // 4. 输出结果
  console.log('\n═══ 进化结果 ═══')
  console.log(`触发进化: ${result.evolved ? '✅ 是' : '❌ 否'}`)
  console.log(`归因结果: ${result.attributions.length} 个`)
  console.log(`诊断结果: ${result.diagnoses.length} 个`)
  console.log(`Patch 数量: ${result.patches.length} 个`)
  console.log(`验证结果: ${result.validations.length} 个`)
  console.log(`版本变更: ${result.versionChanges.length} 个`)

  // 5. A/B 测试验证
  if (result.evolved) {
    const allSkills: StrategySkill[] = []
    for (const [, skill] of loader.list()) {
      allSkills.push(skill)
    }

    const executor = new DefaultSkillExecutor(allSkills)
    const historyProvider = new InMemoryHistoryProvider()

    const validator = new EvolutionValidator(executor, historyProvider)
    const abResult = await validator.validateEvolution(
      'compression',
      { skillId: 'compression', version: 1, createdAt: 0, metrics: { successRate: 0.6, avgDuration: 800, avgTokenCost: 500, sampleSize: 20, lastUpdated: 0 }, status: 'superseded' },
      { skillId: 'compression', version: 2, parentVersion: 1, createdAt: Date.now(), metrics: { successRate: 0.85, avgDuration: 550, avgTokenCost: 380, sampleSize: 30, lastUpdated: Date.now() }, status: 'active' },
    )

    console.log(`\nA/B 测试: ${abResult.shouldAdopt ? '✅ 采纳新版本' : '❌ 拒绝新版本'}`)

    const reporter = new ABTestReporter()
    console.log(reporter.generateReport(abResult.testResult, 'markdown'))
  }
}

fullEvolutionWorkflow()
```

---

## 使用 CLI 快速体验

如果你不想写代码，可以使用 CLI 快速体验进化流程：

```bash
# 1. 列出所有 Skill
npx tsx src/cli.ts list

# 2. 对 compression Skill 运行进化
npx tsx src/cli.ts evolve compression --mode rule

# 3. 对 compression Skill 运行 A/B 测试
npx tsx src/cli.ts test compression --alpha 0.05

# 4. 再次列出 Skill，查看版本变化
npx tsx src/cli.ts list
```

---

## 进化流程图

```mermaid
flowchart TD
    A[用户发送消息] --> B[Agent Loop 执行任务]
    B --> C[记录执行日志]
    C --> D[反馈收集<br/>context-lost + repeat-question]
    D --> E[归因分类<br/>skill-changing × 2]
    E --> F[失败诊断<br/>threshold-misconfigured + strategy-inappropriate]
    F --> G[Patch 生成<br/>parameter-update + strategy-update]
    G --> H[Patch 验证<br/>held-out 回放]
    H -->|通过| I[版本管理<br/>v1 → v2 → v3]
    H -->|未通过| J[拒绝缓冲区]
    I --> K[A/B 测试<br/>Welch's t-test]
    K -->|adopt| L[✅ 部署新版本]
    K -->|reject| M[❌ 回滚]
    K -->|inconclusive| N[增加样本量]
```

---

## 总结

本示例展示了 skill-canvas 进化工作流的完整流程：

| 步骤 | 组件 | 输入 | 输出 |
|------|------|------|------|
| 1. 任务执行 | AgentLoop | 用户消息 | 执行结果 + 日志 |
| 2. 反馈收集 | FeedbackCollector | 执行日志 | FeedbackSignal[] |
| 3. 归因分类 | AttributionClassifier | FeedbackSignal[] | AttributionResult[] |
| 4. 失败诊断 | FailureDiagnostician | FailureLog[] | Diagnosis[] |
| 5. Patch 生成 | PatchGenerator | Diagnosis[] | SkillPatch[] |
| 6. Patch 验证 | PatchGenerator.validate | SkillPatch[] | PatchValidation[] |
| 7. 版本管理 | VersionManager | 通过的 Patch | SkillVersion[] |
| 8. A/B 测试 | EvolutionValidator | 新旧版本 | ValidationResult |

**关键洞察**：

- **归因分类是关键**：只有 skill-changing 的归因才触发进化，避免错误进化
- **离线进化是安全的**：进化在任务边界执行，不影响正在运行的任务
- **文本学习率控制速度**：每次修改幅度有限，防止过度修改
- **A/B 测试科学验证**：统计检验确保进化效果真实可靠