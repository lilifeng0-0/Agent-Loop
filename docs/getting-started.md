# 使用指南

> skill-canvas — 画布工作流 + Skill 离线进化系统

## 目录

- [安装](#安装)
- [快速开始](#快速开始)
- [配置](#配置)
- [CLI 使用](#cli-使用)
- [自定义 Skill](#自定义-skill)
- [常见问题](#常见问题)

---

## 安装

### 前置条件

- Node.js >= 18.0.0
- npm 或 pnpm

### 安装步骤

```bash
# 克隆项目
git clone <repo-url> skill-canvas
cd skill-canvas

# 安装依赖
npm install

# 构建
npm run build
```

### 环境变量

在项目根目录创建 `.env` 文件：

```bash
# LLM API Key（使用真实 LLM 时需要）
ANTHROPIC_API_KEY=sk-ant-xxx
# 或
OPENAI_API_KEY=sk-xxx

# 自定义端点（可选）
# ANTHROPIC_BASE_URL=https://xxx
# OPENAI_BASE_URL=https://xxx
```

> 💡 不配置 API Key 也可以使用，系统会自动使用 MockLLM 进行开发和测试。

---

## 快速开始

### 5 分钟上手

#### 1. 启动后端服务

```bash
npm run server
```

看到以下输出表示启动成功：

```
╔══════════════════════════════════════════════╗
║  Skill Canvas API Server                     ║
║  ─────────────────────────────────────────── ║
║  REST API:    http://localhost:3001/api      ║
║  WebSocket:   ws://localhost:3001/ws         ║
║  Health:      http://localhost:3001/api/health║
╚══════════════════════════════════════════════╝
```

#### 2. 启动 Web UI

```bash
cd web
npm install
npm run dev
```

在浏览器中打开 `http://localhost:5173`，你会看到三栏布局的界面。

#### 3. 在对话框中发送消息

在右侧面板的「对话」标签页中输入消息：

```
请帮我列出所有 TypeScript 文件
```

如果使用 MockLLM，你会看到模拟的回复。如果配置了真实 LLM，会看到流式响应。

#### 4. 查看画布上的消息流动

在中间的 ReactFlow 画布上，你可以看到 6 个 Skill 节点。当 Agent Loop 执行时，每个 Skill 的执行状态会实时反映在节点上：

- 🟢 绿色：执行成功
- 🟡 黄色：执行中
- 🔴 红色：执行出错

#### 5. 触发 Skill 进化

在右侧面板切换到「进化」标签页，选择一个 Skill，点击「触发进化」按钮。

进化过程会实时显示：
1. 归因分类结果（skill-changing / execution-lapse）
2. 失败诊断（问题分类和严重程度）
3. Patch 生成（修改内容和幅度）
4. 验证结果（是否通过、是否有回退）

#### 6. 查看 A/B 测试结果

在右侧面板切换到「A/B」标签页，查看进化效果的统计验证结果：
- 成功率对比
- p 值和效应量
- 行动建议（adopt / reject / inconclusive）

### 使用 CLI（无需 Web UI）

如果你不需要 Web UI，可以直接使用 CLI：

```bash
# 运行任务
npx tsx src/cli.ts run "请帮我列出所有 TypeScript 文件"

# 对指定 Skill 运行进化
npx tsx src/cli.ts evolve compression --mode rule

# 对指定 Skill 运行 A/B 测试
npx tsx src/cli.ts test compression --alpha 0.05

# 列出所有 Skill 及版本
npx tsx src/cli.ts list
```

---

## 配置

### LLM 提供商选择

skill-canvas 支持两种 LLM Provider：

| Provider | 环境变量 | 支持的模型 |
|----------|---------|-----------|
| Anthropic | `ANTHROPIC_API_KEY` | claude-sonnet-4-20250514, claude-haiku-4-20250414 等 |
| OpenAI | `OPENAI_API_KEY` | gpt-4o, gpt-4o-mini 等 |

**使用代码配置**：

```typescript
import { AgentLoop, createLLMClient } from 'skill-canvas'

// 创建 LLM 客户端
const llmClient = createLLMClient({
  provider: 'anthropic',
  model: 'claude-sonnet-4-20250514',
  apiKey: process.env.ANTHROPIC_API_KEY,
})

// 传入 AgentLoop
const loop = new AgentLoop({
  modelConfig: { model: 'claude-sonnet-4-20250514', maxTokens: 8192 },
  workingDirectory: process.cwd(),
  maxIterations: 20,
  provider: 'anthropic',
  stream: true,
}, llmClient)
```

### Skill 配置

Skill 的配置存储在 `skills/{skillId}/SKILL.md` 文件中。修改参数后，下一轮 Agent Loop 迭代会自动加载新配置。

**Compression Skill 参数示例**：

```markdown
### 参数
- budgetThreshold: 30000  # 工具结果持久化阈值
- snipKeepHead: 3          # 裁剪时保留头部消息数
- snipKeepTail: 47         # 裁剪时保留尾部消息数
- microKeepRecent: 3       # 微压缩保留最近 tool_result 数
- autoCompactThreshold: 0.8  # 自动压缩触发比例
- maxRetries: 3            # reactive compact 最大重试次数
```

**Error Recovery Skill 参数示例**：

```markdown
### 参数
- maxRetries: 3            # 最大重试次数
- retryDelay: 1000         # 初始重试延迟（毫秒）
- backoffMultiplier: 2     # 退避倍数
```

### 进化参数

进化引擎的参数通过 `EvolutionOrchestratorConfig` 配置：

| 参数 | 默认值 | 说明 |
|------|--------|------|
| `mode` | `'hybrid'` | 进化模式：`'llm'`（纯 LLM）、`'rule'`（纯规则）、`'hybrid'`（LLM + 规则 fallback） |
| `learningRate` | `0.3` | 文本学习率（0-1），控制每次修改幅度 |
| `llmTimeout` | `60000` | LLM 调用超时（毫秒） |
| `maxEvolutionRounds` | `3` | 最大连续进化次数 |

```typescript
import { EvolutionOrchestrator } from 'skill-canvas'

const orchestrator = new EvolutionOrchestrator({
  mode: 'rule',           // 纯规则模式（不需要 LLM）
  learningRate: 0.2,      // 更保守的修改幅度
  maxEvolutionRounds: 5,  // 允许更多轮进化
})
```

---

## CLI 使用

### run — 运行 Agent Loop

```bash
npx tsx src/cli.ts run "任务描述" [选项]
```

**选项**：

| 选项 | 默认值 | 说明 |
|------|--------|------|
| `--model` | `mock-model` | LLM 模型名称 |
| `--maxTokens` | `4096` | 最大 token 数 |
| `--maxIterations` | `10` | 最大迭代次数 |
| `--workDir` | 当前目录 | 工作目录 |
| `--skillsDir` | `./skills` | skills/ 目录路径 |

**示例**：

```bash
# 使用 MockLLM 运行任务
npx tsx src/cli.ts run "请帮我列出所有 TypeScript 文件"

# 指定模型和最大迭代次数
npx tsx src/cli.ts run "分析代码质量" --model claude-sonnet-4-20250514 --maxIterations 20

# 指定 skills 目录
npx tsx src/cli.ts run "重构代码" --skillsDir ./my-skills
```

### evolve — 对指定 Skill 运行进化

```bash
npx tsx src/cli.ts evolve <skillId> [选项]
```

**参数**：

| 参数 | 说明 |
|------|------|
| `skillId` | 目标 Skill ID（compression / error-recovery / tool-execution / system-prompt / permission / message-postprocess） |

**选项**：

| 选项 | 默认值 | 说明 |
|------|--------|------|
| `--mode` | `rule` | 进化模式：rule / llm / hybrid |
| `--learningRate` | `0.3` | 文本学习率 |
| `--skillsDir` | `./skills` | skills/ 目录路径 |

**示例**：

```bash
# 使用规则引擎进化 compression Skill
npx tsx src/cli.ts evolve compression --mode rule

# 使用 LLM 进化 error-recovery Skill
npx tsx src/cli.ts evolve error-recovery --mode llm

# 使用混合模式，更保守的学习率
npx tsx src/cli.ts evolve tool-execution --mode hybrid --learningRate 0.2
```

### test — 对指定 Skill 运行 A/B 测试

```bash
npx tsx src/cli.ts test <skillId> [选项]
```

**选项**：

| 选项 | 默认值 | 说明 |
|------|--------|------|
| `--alpha` | `0.1` | 显著性水平 |
| `--format` | `markdown` | 报告格式：markdown / json |
| `--skillsDir` | `./skills` | skills/ 目录路径 |

**示例**：

```bash
# 运行 A/B 测试
npx tsx src/cli.ts test compression --alpha 0.05

# 生成 JSON 格式报告
npx tsx src/cli.ts test error-recovery --format json
```

### list — 列出所有 Skill 及版本

```bash
npx tsx src/cli.ts list [选项]
```

**选项**：

| 选项 | 默认值 | 说明 |
|------|--------|------|
| `--skillsDir` | `./skills` | skills/ 目录路径 |

**示例**：

```bash
npx tsx src/cli.ts list
```

输出示例：

```
📋 Skill 列表

┌─ compression ─────────────────────
│ 版本: v1
│ 描述: 管理对话上下文窗口，防止超出 token 限制...
│ 子资源: 5 个
│ 活跃版本: 无（首次运行）
└────────────────────────────

┌─ error-recovery ─────────────────────
│ 版本: v1
│ 描述: 处理执行过程中的各类错误...
│ 子资源: 3 个
│ 活跃版本: 无（首次运行）
└────────────────────────────

总计: 6 个 Skill
```

---

## 自定义 Skill

### 从零开发一个新 Skill

本教程将创建一个自定义的 `SmartCompressionSkill`，它基于消息重要性评分来选择性地保留消息。

#### 第 1 步：创建 Skill 目录

```bash
mkdir -p skills/compression/strategies
```

#### 第 2 步：编写 SKILL.md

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
- importanceThreshold: 0.5  # 重要性阈值（低于此值的消息可能被移除）
- maxMessages: 50           # 最大保留消息数
- recentWindow: 5           # 最近窗口大小
- enableSummary: true       # 是否启用摘要压缩

## Sub-Resources
- strategies/semantic-scoring.md
- strategies/summary-compression.md
```

#### 第 3 步：实现 Skill 类

创建 `src/skills/smart-compression.ts`：

```typescript
import type { StrategySkill, SkillId } from '../types/skill'
import type { SkillContext, SkillResult } from '../types/context'
import type { Message } from '../types/message'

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
        output: { messages, stats: { strategy: 'none', ratio } },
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
    })

    return {
      skillId: this.id,
      success: true,
      output: {
        messages: compressed,
        stats: {
          strategy: 'semantic-scoring',
          ratio,
          removed: messages.length - compressed.length,
        },
      },
      duration: Date.now() - startTime,
    }
  }

  /**
   * 计算消息的重要性评分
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
        return block.content.length > 100  // 长结果可能包含代码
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

#### 第 4 步：注册自定义 Skill

```typescript
import { SkillLoader } from 'skill-canvas'
import { SmartCompressionSkill } from './skills/smart-compression'

const loader = new SkillLoader()
await loader.loadAll()

// 替换默认的 compression Skill
loader.replace('compression', new SmartCompressionSkill())
```

#### 第 5 步：测试自定义 Skill

```typescript
import { AgentLoop } from 'skill-canvas'
import { SmartCompressionSkill } from './skills/smart-compression'

const loop = new AgentLoop({
  modelConfig: { model: 'mock-model', maxTokens: 4096 },
  workingDirectory: process.cwd(),
  maxIterations: 10,
})

// 运行
const result = await loop.run([
  { role: 'user', content: [{ type: 'text', text: '请帮我写一个排序算法' }], timestamp: Date.now() }
])

console.log(`完成: ${result.completed}, 迭代: ${result.iterations}`)
```

---

## 常见问题

### Q: 不配置 API Key 能用吗？

**A**: 可以。不配置 API Key 时，系统会自动使用 MockLLM，返回模拟的回复。这适用于开发和测试场景。

### Q: 如何切换 LLM Provider？

**A**: 通过 `AgentLoopConfig.provider` 字段或环境变量切换：

```typescript
// 方式 1：代码配置
const loop = new AgentLoop({
  provider: 'openai',
  // ...
})

// 方式 2：环境变量
// 设置 OPENAI_API_KEY 后，系统会自动使用 OpenAI
```

### Q: Skill 进化会不会让 Skill 变差？

**A**: 不会。进化管线有多重保护机制：

1. **归因分类**：只有 skill-changing 的归因才会触发进化
2. **Patch 验证**：在 held-out 日志上回放验证
3. **文本学习率**：每次修改幅度有限（默认 0.3）
4. **拒绝编辑缓冲区**：避免重复生成类似的无效修改
5. **A/B 测试**：进化后自动验证效果
6. **版本回滚**：如果新版本效果不好，可以回滚

### Q: 如何回滚 Skill 到之前的版本？

**A**: 使用 VersionStore 的 rollback 方法：

```typescript
import { VersionStore } from 'skill-canvas'

const store = new VersionStore(process.cwd())
await store.rollback('compression', 2)  // 回滚到版本 2
```

### Q: 如何查看 Skill 的进化历史？

**A**: 使用 VersionStore 的 getDecisionHistory 方法：

```typescript
import { VersionStore } from 'skill-canvas'

const store = new VersionStore(process.cwd())
const history = await store.getDecisionHistory('compression')

for (const entry of history.entries) {
  console.log(`v${entry.version}: ${entry.diagnosis.problem} → ${entry.patch.type}`)
}
```

### Q: 进化模式 rule / llm / hybrid 有什么区别？

| 模式 | 归因分类 | 失败诊断 | Patch 生成 | 需要 LLM |
|------|---------|---------|-----------|---------|
| `rule` | 规则引擎 | 规则引擎 | 规则引擎 | 否 |
| `llm` | LLM | LLM | LLM | 是 |
| `hybrid` | LLM（失败降级到规则） | LLM（失败降级到规则） | LLM（失败降级到规则） | 是（可选） |

**推荐**：
- 开发和测试：使用 `rule` 模式（不需要 LLM）
- 生产环境：使用 `hybrid` 模式（LLM 效果更好，失败时自动降级）

### Q: 文本学习率应该设置多少？

**A**: 文本学习率控制每次修改的幅度：

| 学习率 | 效果 | 适用场景 |
|--------|------|---------|
| 0.1 | 非常保守，每次只做微小修改 | 稳定性要求高的场景 |
| 0.3 | 默认值，平衡修改幅度和稳定性 | 大多数场景 |
| 0.5 | 较激进，每次修改幅度较大 | 需要快速改进的场景 |
| 0.8 | 非常激进，可能过度修改 | 实验性场景 |

### Q: 如何开发自定义工具？

**A**: 实现 `ToolExecutor` 接口并注册到 `ToolRegistry`：

```typescript
import type { ToolExecutor, ToolExecutionResult, ToolExecutionContext } from 'skill-canvas'

export class MyCustomTool implements ToolExecutor {
  name = 'my_tool'
  description = '我的自定义工具'
  concurrentSafe = true
  inputSchema = { type: 'object', properties: { input: { type: 'string' } }, required: ['input'] }

  async execute(input: Record<string, unknown>, context: ToolExecutionContext): Promise<ToolExecutionResult> {
    // 实现工具逻辑
    return { success: true, output: '结果', isError: false, duration: 100 }
  }
}
```

详见 [API 文档 - 工具开发 API](./api.md#工具开发-api)。

### Q: 如何在 Web UI 中查看进化过程？

**A**: 在右侧面板切换到「进化」标签页，选择一个 Skill，点击「触发进化」按钮。进化过程会实时显示归因→诊断→Patch→验证的完整流程。

### Q: A/B 测试的显著性水平应该设置多少？

**A**: 常见的显著性水平选择：

| 显著性水平 | 含义 | 适用场景 |
|-----------|------|---------|
| 0.01 | 非常严格，假阳性率 1% | 关键场景，不允许误判 |
| 0.05 | 标准水平，假阳性率 5% | 大多数场景 |
| 0.10 | 较宽松，假阳性率 10% | 样本量较少时 |

**推荐**：默认使用 0.05。如果样本量较少（每组 < 10），可以使用 0.10。

### Q: 如何贡献代码？

**A**: 欢迎贡献！请遵循以下步骤：

1. Fork 项目
2. 创建功能分支
3. 编写代码和测试
4. 提交 Pull Request

请确保代码通过 `npm run typecheck` 和 `npm test`。