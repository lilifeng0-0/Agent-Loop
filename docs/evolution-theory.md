# 进化理论文档

> skill-canvas — 画布工作流 + Skill 离线进化系统

## 概述

skill-canvas 的进化引擎融合了 9 篇核心论文的关键思路，构建了一套完整的 Skill 离线进化管线。本文档详细阐述每篇论文的核心贡献，以及它们如何被整合到 skill-canvas 中。

---

## 论文基础

### 1. EmbodiSkill — skill-changing vs execution-lapse

**核心洞察**：执行失败时，必须区分两种根本不同的情况：

| 类型 | 含义 | 是否需要进化 |
|------|------|-------------|
| **skill-changing** | Skill 本身有问题（策略错误、参数不当、缺少覆盖） | ✅ 需要进化 |
| **execution-lapse** | 执行环境/参数有问题（网络超时、API 限流、用户中断） | ❌ 不需要进化 |

**为什么这个区分至关重要？**

不做这个区分，就会把执行问题误归因为 Skill 问题，导致错误进化。例如：

- 网络超时导致 LLM 调用失败 → 这是 execution-lapse，不应该进化 error-recovery Skill
- 压缩策略参数不当导致信息丢失 → 这是 skill-changing，应该进化 compression Skill

**在 skill-canvas 中的实现**：

归因分类器（`AttributionClassifier`）是进化管线的第一步，负责区分 skill-changing 和 execution-lapse：

```typescript
// 规则归因分类器
const classifier = new AttributionClassifier()
const result = classifier.classify(signal, logs)

if (result.type === 'skill-changing') {
  // 触发进化流程
} else {
  // execution-lapse，跳过进化
}

// LLM 归因分类器（更精确，但需要 LLM 调用）
const llmClassifier = new LLMAttributionClassifier({
  client: llmClient,
  provider: 'anthropic',
  model: 'claude-sonnet-4-20250514',
})
const llmResult = await llmClassifier.classify(signal, logs)
```

### 2. SkillOpt — 验证集接受 + 文本学习率 + 拒绝编辑缓冲区

**核心机制**：

#### 验证集接受

只有通过 held-out 日志回放验证的 Patch 才能合并到 Skill 中。这防止了"看起来对但实际有副作用"的修改。

```typescript
// Patch 验证流程
const validation = patchGenerator.validate(patch, heldOutLogs)

if (validation.passed) {
  // 合并 Patch
  versionManager.createVersion(skillId, patch, validation)
} else {
  // 记录到拒绝缓冲区
  rejectedBuffer.add(patch, validation.failureReason)
}
```

验证结果包含：

| 字段 | 说明 |
|------|------|
| `passed` | 是否通过验证 |
| `score` | 验证分数（-1 到 1，正数表示改进） |
| `hasRegression` | 是否引入回退 |
| `withinBudget` | 修改幅度是否在学习率预算内 |

#### 文本学习率

每次修改幅度有限，防止过度修改。文本学习率是一个 0-1 的值，控制每次 Patch 的 `editMagnitude`：

- 学习率 0.1：非常保守，每次只做微小修改
- 学习率 0.3：默认值，平衡修改幅度和稳定性
- 学习率 0.5：较激进，每次修改幅度较大

```typescript
// 文本学习率在 EvolutionOrchestratorConfig 中配置
const orchestrator = new EvolutionOrchestrator({
  learningRate: 0.3,  // 默认值
})
```

#### 拒绝编辑缓冲区

记录被拒绝的 Patch，避免生成相似的无效修改。这是 SkillOpt 的关键机制之一：

```typescript
// 检查是否与之前被拒绝的编辑相似
const tempPatch = createTempPatch(diagnosis, currentSkill)
if (rejectedBuffer.isSimilar(tempPatch)) {
  continue  // 跳过，避免重复生成
}

// 如果验证未通过，记录到拒绝缓冲区
if (!validation.passed) {
  rejectedBuffer.add(patch, validation.failureReason)
}
```

### 3. SkillForge — Failure → Diagnosis → Optimization 三阶段

**核心管线**：

```mermaid
flowchart LR
    F[Failure<br/>失败日志] --> D[Diagnosis<br/>诊断]
    D --> O[Optimization<br/>优化/Patch]
```

skill-canvas 完整实现了这个三阶段管线：

1. **Failure（失败日志）**：从执行日志和反馈信号中构建 `FailureLog`
2. **Diagnosis（诊断）**：对失败日志进行诊断，生成 `Diagnosis`
3. **Optimization（优化）**：根据诊断生成 `SkillPatch`

**诊断分类**（来自 SkillForge）：

| 分类 | 含义 | 修复策略 |
|------|------|---------|
| `threshold-misconfigured` | 阈值参数配置不当 | parameter-update |
| `strategy-inappropriate` | 策略选择不合适 | strategy-update |
| `missing-coverage` | 缺少对某种情况的处理 | resource-add |
| `incorrect-logic` | 逻辑错误 | code-update |
| `performance-degradation` | 性能退化 | parameter-update / strategy-update |

**严重程度**（1-5）：

| 严重程度 | 含义 | 修复优先级 |
|----------|------|-----------|
| 1 | 轻微问题，不影响功能 | 低 |
| 2 | 小问题，偶尔影响功能 | 中 |
| 3 | 中等问题，经常影响功能 | 高 |
| 4 | 严重问题，导致功能失败 | 紧急 |
| 5 | 致命问题，导致系统崩溃 | 最高 |

### 4. Trace2Skill — 轨迹→归纳推理→SoP 压缩

**核心思路**：从执行轨迹（Trace）中通过归纳推理提取标准操作流程（SoP），然后压缩为 Skill。

在 skill-canvas 中，这个思路体现为：

1. **执行日志**：Agent Loop 的每一步执行都记录到 `ExecutionLogger`
2. **反馈收集**：从执行日志中提取隐式反馈信号
3. **归纳推理**：归因分类器和诊断器从反馈信号中归纳出问题模式
4. **SoP 压缩**：Patch 生成器将诊断结果压缩为具体的修改操作

```typescript
// 执行日志 → 反馈收集 → 归因 → 诊断 → Patch
const logs = result.logger.getEvents()
const signals = feedbackCollector.collectFromLogs(logs)
const attributions = await classifier.classifyBatch(signals, logs)
const failureLogs = buildFailureLogs(attributions, logs)
const diagnoses = await diagnostician.diagnoseBatch(failureLogs)
const patches = []
for (const diagnosis of diagnoses) {
  const patch = await patchGenerator.generate(diagnosis, currentSkill)
  patches.push(patch)
}
```

### 5. EvoSkill — Pareto 前沿选择

**核心思路**：在多个目标（成功率、执行时间、Token 消耗）之间进行 Pareto 优化，淘汰被支配的版本。

在 skill-canvas 中，`VersionManager.paretoPrune()` 实现了这个思路：

```typescript
// Pareto 剪枝：淘汰被支配的版本
const paretoFront = versionManager.paretoPrune('compression')
```

**Pareto 支配关系**：

版本 B 支配版本 A，当且仅当：
- B 在所有指标上都不劣于 A
- B 至少在一个指标上严格优于 A

```
例如：
版本 A：成功率 0.8，耗时 600ms
版本 B：成功率 0.85，耗时 550ms  → B 支配 A（成功率更高且耗时更短）
版本 C：成功率 0.9，耗时 700ms  → C 不支配 A（成功率更高但耗时更长）
```

### 6. SkillJuror — Progressive Disclosure

**核心思路**：Skill 的组织应该采用渐进式披露（Progressive Disclosure），根文件精简，子资源按需加载。

在 skill-canvas 中，这个思路体现在 SKILL.md 的存储结构：

```
skills/
├── compression/
│   ├── SKILL.md                    # 根文件（精简）
│   │   - ID、版本、描述、参数
│   │   - 直接注入到 LLM 上下文
│   └── strategies/                 # 子资源（按需加载）
│       ├── budget.md               # 详细策略说明
│       ├── snip.md
│       └── ...
```

**为什么 Progressive Disclosure？**

1. **LLM 上下文限制**：根文件内容可以直接注入到 LLM 上下文中，不需要加载所有子资源
2. **加载效率**：只在需要时加载子资源，减少 I/O 和内存消耗
3. **进化友好**：Patch 可以只修改参数区域，不需要重写整个 Skill

### 7. Memento-Skills — Skill = 结构化 markdown + Read-Write 循环

**核心思路**：Skill 应该存储为结构化 markdown 文件，通过 Read-Write 循环来修改。

在 skill-canvas 中，这个思路体现为：

1. **Skill 存储**：SKILL.md 是结构化 markdown 文件
2. **SkillReader**：读取和解析 SKILL.md
3. **SkillWriter**：将修改写回 SKILL.md
4. **Patch 应用**：通过 `SkillWriter.applyPatch()` 将 Patch 应用到 SKILL.md

```typescript
// Read-Write 循环
const reader = new SkillReader('./skills')
const writer = new SkillWriter('./skills')

// Read：读取当前 Skill
const skill = await reader.read('compression')

// Write：应用 Patch
const updatedSkill = await writer.applyPatch('compression', patch)
```

### 8. The Last Harness — Worker + Evaluator + Evolution 三层 Agent

**核心架构**：

```mermaid
graph TB
    W[Worker<br/>执行任务] --> E[Evaluator<br/>评估结果]
    E --> EV[Evolution<br/>进化改进]
    EV --> W
```

在 skill-canvas 中，这个架构映射为：

| 论文角色 | skill-canvas 对应 | 职责 |
|----------|------------------|------|
| Worker | AgentLoop + 6 个 Skill | 执行任务 |
| Evaluator | FeedbackCollector + AttributionClassifier | 评估执行结果 |
| Evolution | EvolutionOrchestrator | 进化改进 |

### 9. Harness-Bench — 三层评分 + harness 效应量化

**核心思路**：

1. **三层评分**：对 Skill 的进化效果进行多层次评估
2. **harness 效应量化**：量化测试环境本身对结果的影响

在 skill-canvas 中，这个思路体现为 A/B 测试框架的多指标评估：

```typescript
// 多指标评估
const metrics: MetricType[] = [
  'success_rate',          // 成功率
  'token_efficiency',      // Token 效率
  'tool_call_accuracy',    // 工具调用准确率
  'error_rate',            // 错误率
  'execution_time',        // 执行时间
]
```

每个指标有方向（越高越好 or 越低越好）和权重，综合评估进化效果。

---

## 归因分类：为什么这是最关键的步骤

归因分类是进化管线中最关键的步骤，原因如下：

### 1. 防止错误进化

把 execution-lapse 误归因为 skill-changing，会导致对 Skill 进行不必要的修改。这些修改可能：
- 引入新的 Bug
- 破坏已有的正确行为
- 浪费计算资源

### 2. 减少无效进化

正确分类可以避免对 execution-lapse 进行进化，节省：
- LLM 调用成本（LLM 归因、诊断、Patch 生成）
- 验证计算成本（held-out 日志回放）
- 版本管理开销

### 3. 保护 Skill 质量

错误的进化可能让 Skill 变差。归因分类是第一道防线，确保只有真正需要进化的 Skill 才会被修改。

### 4. 归因错误的传播

归因错误会在后续步骤中传播和放大：

```
错误归因 → 错误诊断 → 错误 Patch → 错误进化 → Skill 变差
```

因此，归因分类的准确性直接决定了整个进化管线的质量。

### skill-canvas 的归因策略

skill-canvas 提供三种归因模式：

| 模式 | 归因方法 | 优点 | 缺点 |
|------|---------|------|------|
| `rule` | 规则引擎 | 快速、无成本 | 覆盖面有限 |
| `llm` | LLM 驱动 | 更精确、覆盖面广 | 需要 LLM 调用 |
| `hybrid` | LLM + 规则 fallback | 兼顾精确性和可靠性 | 实现复杂 |

**推荐**：生产环境使用 `hybrid` 模式，开发和测试使用 `rule` 模式。

---

## 离线进化 vs 在线进化

### 为什么选择离线进化？

| 维度 | 离线进化 | 在线进化 |
|------|---------|---------|
| **时机** | 任务结束后 | 任务执行中 |
| **稳定性** | ✅ 不影响正在运行的任务 | ❌ 可能导致行为不可预测 |
| **可验证** | ✅ 可以 A/B 测试验证效果 | ❌ 无法验证 |
| **可回滚** | ✅ 可以回滚到之前的版本 | ❌ 难以回滚 |
| **资源控制** | ✅ 可以控制资源消耗 | ❌ 可能影响正在运行的任务 |
| **响应速度** | ❌ 需要等待任务结束 | ✅ 实时改进 |

### skill-canvas 的离线进化时机

```mermaid
sequenceDiagram
    participant User as 用户
    participant AL as Agent Loop
    participant FC as 反馈收集
    participant EO as 进化引擎

    User->>AL: 发送消息
    AL->>AL: 执行任务（使用当前 Skill）
    AL->>FC: 传递执行日志
    Note over AL,FC: 任务结束后才开始进化
    FC->>EO: 反馈信号
    EO->>EO: 归因→诊断→Patch→验证
    EO->>AL: 更新 Skill（下次任务生效）
```

关键点：
1. **任务执行期间**：Skill 配置不变，保证执行一致性
2. **任务结束后**：收集反馈，执行进化
3. **下次任务**：使用进化后的 Skill

---

## 文本学习率：如何控制进化速度

### 什么是文本学习率？

文本学习率（Text Learning Rate）来自 SkillOpt 论文，控制每次 Patch 的修改幅度。它是一个 0-1 的值：

- **低学习率（0.1-0.2）**：每次只做微小修改，稳定性高但进化慢
- **中学习率（0.3-0.4）**：平衡修改幅度和稳定性，适合大多数场景
- **高学习率（0.5-0.8）**：每次修改幅度较大，进化快但风险高

### 学习率如何影响 Patch？

学习率影响 Patch 的 `editMagnitude` 字段：

```typescript
interface SkillPatch {
  // ...
  editMagnitude: number  // 修改幅度（0-1），受学习率控制
  // ...
}
```

Patch 类型与学习率的关系：

| Patch 类型 | 典型 editMagnitude | 说明 |
|-----------|-------------------|------|
| `parameter-update` | 0.1-0.3 | 参数微调，修改幅度小 |
| `strategy-update` | 0.2-0.5 | 策略调整，修改幅度中等 |
| `code-update` | 0.3-0.8 | 代码修改，修改幅度大 |
| `resource-add` | 0.1-0.3 | 添加子资源，修改幅度小 |
| `resource-remove` | 0.2-0.4 | 移除子资源，修改幅度中等 |

### 如何选择学习率？

```typescript
// 场景 1：生产环境，稳定性优先
const orchestrator = new EvolutionOrchestrator({
  learningRate: 0.1,  // 非常保守
})

// 场景 2：一般场景，平衡稳定性和进化速度
const orchestrator = new EvolutionOrchestrator({
  learningRate: 0.3,  // 默认值
})

// 场景 3：实验性场景，快速改进
const orchestrator = new EvolutionOrchestrator({
  learningRate: 0.5,  // 较激进
})
```

---

## A/B 测试验证：如何科学地验证进化效果

### 为什么需要 A/B 测试？

进化后的 Skill 不一定比之前更好。A/B 测试通过统计检验来科学地验证进化效果，避免：

1. **假阳性**：看起来有改进，但实际是随机波动
2. **假阴性**：实际有改进，但因为样本量不足而未检测到
3. **过度自信**：没有统计显著性就采纳新版本

### skill-canvas 的 A/B 测试流程

```mermaid
flowchart TD
    EV[进化完成] --> GT[自动生成测试任务<br/>基于历史执行记录]
    GT --> RT[运行 A/B 测试<br/>对照组 vs 实验组]
    RT --> ST[统计分析<br/>Welch's t-test + Bonferroni 校正]
    ST --> REC{建议}
    REC -->|adopt| ADOPT[采纳新版本]
    REC -->|reject| REJECT[拒绝新版本]
    REC -->|inconclusive| MORE[增加样本量]
```

### 统计检验方法

skill-canvas 使用 **Welch's t-test** 进行统计检验，不依赖外部统计库：

| 方法 | 说明 |
|------|------|
| Welch's t-test | 不需要等方差假设的两样本 t 检验 |
| Cohen's d | 效应量，衡量差异的标准化大小 |
| Bonferroni 校正 | 多指标时控制族错误率 |
| 置信区间 | 效应量的 95% 置信区间 |

### 效应量解释

| Cohen's d | 解释 | 含义 |
|-----------|------|------|
| \|d\| < 0.2 | 微小效应 | 差异可以忽略 |
| 0.2 ≤ \|d\| < 0.5 | 小效应 | 差异存在但不明显 |
| 0.5 ≤ \|d\| < 0.8 | 中等效应 | 差异明显 |
| \|d\| ≥ 0.8 | 大效应 | 差异非常明显 |

### 评估指标

| 指标 | 方向 | 权重 | 说明 |
|------|------|------|------|
| `success_rate` | 越高越好 | 1.0 | 任务是否成功完成 |
| `token_efficiency` | 越低越好 | 0.5 | 单位产出的 token 消耗 |
| `tool_call_accuracy` | 越高越好 | 0.7 | 工具调用是否合理 |
| `error_rate` | 越低越好 | 0.8 | 执行过程中出错的频率 |
| `execution_time` | 越低越好 | 0.3 | 任务完成耗时 |
| `user_satisfaction` | 越高越好 | 0.2 | 用户满意度（预留） |

### 决策规则

```typescript
// 综合建议规则
function makeRecommendation(metricResults, metrics): TestRecommendation {
  let hasImprovement = false
  let hasRegression = false

  for (const { type, direction } of metrics) {
    const result = metricResults.get(type)
    if (!result.isSignificant) continue

    // 判断效应方向是否为改进
    if (isPositiveEffect) hasImprovement = true
    if (isNegativeEffect) hasRegression = true
  }

  if (hasRegression) return 'reject'     // 有退化 → 拒绝
  if (hasImprovement) return 'adopt'     // 有改进 → 采纳
  return 'inconclusive'                  // 无显著差异 → 不确定
}
```

### 使用示例

```typescript
import {
  EvolutionValidator,
  InMemoryHistoryProvider,
  DefaultSkillExecutor,
  ABTestReporter,
} from 'skill-canvas'

// 1. 准备执行器和历史记录
const executor = new DefaultSkillExecutor(allSkills)
const historyProvider = new InMemoryHistoryProvider()

// 添加历史记录
historyProvider.add({
  sessionId: 'session-1',
  skillId: 'compression',
  inputMessages: [/* ... */],
  success: true,
  events: [],
  timestamp: Date.now(),
})

// 2. 创建验证器
const validator = new EvolutionValidator(executor, historyProvider, {
  sampleSize: 3,
  significanceLevel: 0.05,
  metrics: ['success_rate', 'token_efficiency', 'error_rate', 'execution_time'],
})

// 3. 验证进化效果
const result = await validator.validateEvolution('compression', oldVersion, newVersion)

console.log(`采纳新版本: ${result.shouldAdopt}`)
console.log(`摘要: ${result.summary}`)

// 4. 生成详细报告
const reporter = new ABTestReporter()
const report = reporter.generateReport(result.testResult, 'markdown')
console.log(report)
```

---

## 进化管线完整流程

将所有论文的思路整合，skill-canvas 的进化管线如下：

```mermaid
flowchart TD
    subgraph 执行阶段
        AL[Agent Loop 执行任务] --> LOG[记录执行日志]
    end

    subgraph 反馈阶段
        LOG --> FC[反馈收集<br/>EmbodiSkill: 隐式+显式]
        FC --> SIGNALS[FeedbackSignal[]]
    end

    subgraph 归因阶段
        SIGNALS --> AC[归因分类<br/>EmbodiSkill: skill-changing vs execution-lapse]
        AC -->|skill-changing| SC[需要进化]
        AC -->|execution-lapse| SKIP[跳过进化]
    end

    subgraph 诊断阶段
        SC --> FD[失败诊断<br/>SkillForge: Failure→Diagnosis→Optimization]
        FD --> DIAG[Diagnosis[]]
    end

    subgraph 优化阶段
        DIAG --> PG[Patch 生成<br/>SkillOpt: 文本学习率 + 验证集接受]
        REB[拒绝编辑缓冲区<br/>SkillOpt: 避免重复] --> PG
        PG --> PATCH[SkillPatch[]]
    end

    subgraph 验证阶段
        PATCH --> PV[Patch 验证<br/>SkillOpt: held-out 回放]
        PV -->|通过| VM[版本管理<br/>EvoSkill: Pareto 剪枝]
        PV -->|未通过| REB2[拒绝缓冲区]
    end

    subgraph A/B 测试阶段
        VM --> AB[A/B 测试<br/>Harness-Bench: 多指标评估]
        AB -->|adopt| DEPLOY[部署新版本]
        AB -->|reject| ROLLBACK[回滚]
        AB -->|inconclusive| MORE[增加样本量]
    end

    subgraph 存储阶段
        DEPLOY --> SW[写入 SKILL.md<br/>Memento-Skills: Read-Write 循环]
        SW --> PD[Progressive Disclosure<br/>SkillJuror: 根文件精简]
    end
```

---

## 总结

| 论文 | 核心贡献 | skill-canvas 实现 |
|------|---------|------------------|
| **EmbodiSkill** | skill-changing vs execution-lapse | `AttributionClassifier` |
| **SkillOpt** | 验证集接受 + 文本学习率 + 拒绝编辑缓冲区 | `PatchGenerator` + `RejectedEditBuffer` + `learningRate` |
| **SkillForge** | Failure → Diagnosis → Optimization 三阶段 | 进化管线的三阶段架构 |
| **Trace2Skill** | 轨迹→归纳推理→SoP 压缩 | `ExecutionLogger` → `FeedbackCollector` → `AttributionClassifier` |
| **EvoSkill** | Pareto 前沿选择 | `VersionManager.paretoPrune()` |
| **SkillJuror** | Progressive Disclosure | SKILL.md 根文件 + 子资源结构 |
| **Memento-Skills** | Skill = 结构化 markdown + Read-Write 循环 | `SkillReader` + `SkillWriter` |
| **The Last Harness** | Worker + Evaluator + Evolution 三层 | AgentLoop + FeedbackCollector + EvolutionOrchestrator |
| **Harness-Bench** | 三层评分 + harness 效应量化 | `ABTestRunner` + 多指标评估 |