# DEVELOP.md — Skill Canvas 开发实践指南

> 本文档在用户消息包含编码/开发关键词时条件加载（如 `代码`、`code`、`实现`、`debug`、`修复`、`重构`、`API`、`test`、`build` 等），聚焦于**开发实践**内容。

---

## 1. 开发环境搭建

### 1.1 前置要求

| 依赖 | 最低版本 | 说明 |
|------|---------|------|
| Node.js | >= 18.0.0 | 推荐 LTS 版本 |
| npm | >= 9.0 | 随 Node.js 安装 |
| TypeScript | >= 5.4.0 | 项目内安装，无需全局 |

### 1.2 安装步骤

```bash
# 1. 克隆仓库
git clone <repo-url> skill-canvas
cd skill-canvas

# 2. 安装后端依赖
npm install

# 3. 安装前端依赖
cd web
npm install
cd ..

# 4. 复制环境变量模板
cp .env.example .env
# 编辑 .env 填写 API Key 等敏感信息

# 5. 检查配置文件
# 非敏感配置在 config.json 中，默认值已覆盖所有配置项
# 敏感配置在 .env 中
```

### 1.3 配置文件体系

项目采用三层配置优先级：

```
环境变量 (.env) > config.json > 代码默认值
```

| 文件 | 用途 | 是否提交到 Git |
|------|------|---------------|
| `config.json` | 非敏感配置（200+ 项，覆盖服务器/LLM/Token/进化/MCP/Fork/工具/Hook/A/B测试等） | 是 |
| `.env` | 敏感配置（API Key、加密密钥、代理地址） | 否 |
| `.env.example` | 敏感配置模板，不含实际值 | 是 |

**关键配置项速查：**

```jsonc
// config.json 核心配置
{
  "server": { "port": 3000, "corsOrigin": "http://localhost:5173" },
  "llm": {
    "provider": "anthropic",              // "anthropic" | "openai"
    "defaultModel": "claude-sonnet-4-20250514",
    "maxTokens": 4096,
    "requestTimeout": 120000
  },
  "evolution": { "mode": "rule" },        // "rule" | "llm" | "hybrid"
  "debug": false                           // 开启详细日志
}
```

```bash
# .env 必填项（生产环境）
LLM_API_KEY=your-llm-api-key-here
# 或分别设置
ANTHROPIC_API_KEY=sk-ant-...
OPENAI_API_KEY=sk-...
```

### 1.4 开发模式启动

```bash
# 后端 — TypeScript 监听编译 + 启动服务器
npm run dev          # tsc --watch（编译监听）
npm run server       # npx tsx src/server/index.ts（启动服务器）

# 前端 — Vite 开发服务器
cd web
npm run dev          # http://localhost:5173

# 完整开发流程：开两个终端
# 终端 1: npm run dev && npm run server
# 终端 2: cd web && npm run dev
```

### 1.5 构建与类型检查

```bash
# 后端编译
npm run build        # tsc → dist/

# 前端构建
cd web && npm run build   # tsc -b && vite build

# 类型检查（不生成文件）
npm run typecheck    # tsc --noEmit

# 代码检查
npm run lint         # eslint src/
```

---

## 2. 项目架构深入

### 2.1 核心数据流

```
用户消息
  │
  ▼
ContextInjector ─── 加载 CLAUDE.md / DESIGN.md / DEVELOP.md / MEMORY.md
  │
  ▼
AgentLoop (while true)
  ├── 1. SkillLoader ─── 从 skills/ 加载 Skill 配置
  ├── 2. CompressionSkill ─── 上下文压缩（budget → snip → micro → auto → reactive）
  ├── 3. SystemPromptSkill ─── 组装 System Prompt
  ├── 4. LLMClient ─── 调用 Anthropic / OpenAI API
  │       │
  │       ▼ 流式管道（SSE 解析 → 内容块累积 → yield → 渲染）
  │       │ ⚠ 流式管道直连前端，不经过工作流
  ├── 5. PermissionSkill + ToolExecutor ─── 权限检查 + 工具执行
  ├── 6. ErrorRecoverySkill ─── 错误恢复
  ├── 7. MessagePostprocessSkill ─── 消息后处理
  └── 8. 检查 stop_reason → 继续或退出

任务完成后：
  EvolutionOrchestrator ─── 反馈收集 → 归因 → 诊断 → Patch → 版本
```

### 2.2 核心模块交互关系

```
┌─────────────────────────────────────────────────────────────┐
│                        Server (Express 5)                    │
│  REST API + WebSocket (/ws)                                  │
│  routes/: chat, skills, evolve, ab-test, mcp, hooks, ...    │
└──────────┬──────────────────────────────────┬───────────────┘
           │                                  │
           ▼                                  ▼
┌──────────────────────┐        ┌──────────────────────────────┐
│     AgentLoop        │        │       WebSocket              │
│  (engine/agent-loop) │◄──────►│  流式消息 / 进化进度 / A/B   │
└──────┬───────────────┘        └──────────────────────────────┘
       │
       ├── SkillLoader ──► skills/ 目录 (SKILL.md)
       ├── LLMClient ────► Anthropic / OpenAI SDK
       ├── ToolRegistry ─► tools/ (Bash, Read, Write, Edit, ...)
       ├── ContextInjector ─► CLAUDE.md / DESIGN.md / DEVELOP.md / MEMORY.md
       ├── HookExecutor ──► hooks/ (PreToolUse, PostToolUse, ...)
       ├── RulesLoader ──► rules/ (条件匹配、Include 指令)
       ├── MCPClientManager ─► MCP 服务器 (stdio, SSE)
       ├── ForkAgentManager ─► 子会话隔离、Worktree
       └── EvolutionOrchestrator ─► 进化引擎
              │
              ├── FeedbackCollector (显式 + 隐式信号)
              ├── AttributionClassifier (规则 / LLM)
              ├── FailureDiagnostician (规则 / LLM)
              ├── PatchGenerator (规则 / LLM)
              ├── VersionManager (SkillVersion / DecisionHistory)
              ├── DreamAgent (记忆整理)
              └── DistillAgent (模式固化)
```

### 2.3 关键设计模式

#### 策略模式（Strategy Pattern）— Skill 系统

6 个核心策略节点由 Skill 实现，Agent Loop 每轮迭代顶部加载：

```typescript
// Agent Loop 中的策略注入点
const skills = await skillLoader.load()  // 每轮迭代顶部加载
// compression → system-prompt → permission → tool-execution → error-recovery → message-postprocess
```

Skill 可在任务间离线进化，不影响运行时管道。

#### 流式管道直连

流式管道（SSE 解析 → 内容块累积 → yield → 渲染）保持直连，**不经过工作流**：

```
LLM API ──SSE──► ChatPanel.tsx（前端直接渲染）
                    │
                    └─ 不经过 React Flow 工作流
```

工作流只控制策略节点的**配置**（拦截点、Skill 挂载、参数绑定），不拦截流式内容。

#### Progressive Disclosure — Skill 内容组织

Skill 采用三级加载：

```
Level 1: Metadata (name + description) — 始终在上下文中 (~100 词)
Level 2: SKILL.md body — Skill 触发时加载 (理想 < 500 行)
Level 3: Bundled resources — 按需加载 (无限制)
```

#### Fallback 优先 — 进化引擎

LLM 失败时自动降级到规则引擎：

```
evolution.mode = "hybrid"
  → LLM 归因失败 → 降级到规则归因
  → LLM 诊断失败 → 降级到规则诊断
  → LLM Patch 生成失败 → 降级到规则 Patch
```

#### 统一错误处理

全模块统一使用 `AppError` + `handleError` 模式：

```typescript
import { AppError, handleError } from '../utils/error'

// 抛出业务错误
throw new AppError('SKILL_NOT_FOUND', `Skill ${id} not found`, { skillId: id })

// 统一捕获
try {
  await riskyOperation()
} catch (err) {
  handleError(err, { module: 'AgentLoop', operation: 'executeTool' })
}
```

---

## 3. 后端开发指南

### 3.1 新增 Skill

**步骤：**

1. 在 `skills/` 目录下创建 Skill 目录和 `SKILL.md`：

```
skills/
└── my-new-skill/
    ├── SKILL.md              # 必需
    └── strategies/           # 可选，子策略文件
        └── main.md
```

2. 编写 `SKILL.md`（参见第 5 节 Skill 开发详解）

3. 如果是核心策略 Skill，在 `src/skills/` 中注册：

```typescript
// src/skills/bootstrap.ts 或 skill-registry.ts
// 确保 Skill 能被 SkillLoader 发现
```

4. 编写测试 `tests/skills/my-new-skill.test.ts`

5. 验证加载：

```bash
npm run server
# 通过 /api/skills 确认新 Skill 出现
```

### 3.2 新增工具

**步骤：**

1. 在 `src/tools/` 下创建工具文件，实现 `ToolDefinition` 接口：

```typescript
// src/tools/my-tool.ts
import type { ToolDefinition } from './types'

export const myTool: ToolDefinition = {
  name: 'my_tool',
  description: 'My custom tool description',
  inputSchema: {
    type: 'object' as const,
    properties: {
      param1: { type: 'string', description: 'Parameter 1' }
    },
    required: ['param1']
  },
  async execute(params, context) {
    // 实现工具逻辑
    return { success: true, data: result }
  }
}
```

2. 在 `src/tools/index.ts` 中导出：

```typescript
export { myTool } from './my-tool.js'
```

3. 在 `src/tools/registry.ts` 中注册：

```typescript
registry.register(myTool)
```

4. 如果工具需要危险操作确认，在 `src/engine/confirm-manager.ts` 中添加确认规则

5. 编写测试 `tests/tools/my-tool.test.ts`

### 3.3 新增 API 路由

**步骤：**

1. 在 `src/server/routes/` 下创建路由文件：

```typescript
// src/server/routes/my-feature.ts
import { Router } from 'express'

const router = Router()

router.get('/api/my-feature', async (req, res) => {
  try {
    const result = await myFeatureService.getData()
    res.json({ success: true, data: result })
  } catch (err) {
    handleError(err, { module: 'MyFeatureRoute', operation: 'getData' })
    res.status(500).json({ success: false, error: 'Internal error' })
  }
})

router.post('/api/my-feature', async (req, res) => {
  // ...
})

export default router
```

2. 在 `src/server/routes/index.ts` 中注册：

```typescript
import myFeatureRouter from './my-feature.js'
// ...
app.use(myFeatureRouter)
```

3. 如果需要 WebSocket 推送，在 `src/server/websocket.ts` 中添加消息类型

4. 编写测试 `tests/api/my-feature.test.ts`

### 3.4 新增进化策略

**步骤：**

1. **反馈收集器** — 在 `src/evolution/feedback/` 中扩展隐式信号检测：

```typescript
// src/evolution/feedback/implicit-collector.ts
// 添加新的隐式信号类型
export type ImplicitSignalType =
  | 'repeated_question' | 'repeated_edit' | 'tool_rejected'
  | 'excessive_retry' | 'context_lost' | 'user_interrupted'
  | 'doom_loop' | 'positive_signal'
  | 'my_new_signal'  // ← 新增
```

2. **归因分类器** — 在 `src/evolution/attribution/` 中扩展分类逻辑：

```typescript
// 规则分类器: src/evolution/attribution/classifier.ts
// LLM 分类器: src/evolution/attribution/llm-classifier.ts
```

3. **诊断器** — 在 `src/evolution/diagnosis/` 中扩展诊断逻辑

4. **Patch 生成器** — 在 `src/evolution/patch/` 中扩展 Patch 生成逻辑

5. **在 `src/evolution/evolution-orchestrator.ts` 中集成新策略**

6. 在 `config.json` 的 `evolution` 节中添加新配置项

7. 编写测试 `tests/evolution/my-strategy.test.ts`

---

## 4. 前端开发指南

### 4.1 技术栈概览

| 库 | 版本 | 用途 |
|----|------|------|
| React | 19 | UI 框架 |
| Zustand | 5 | 状态管理 |
| @xyflow/react | 12 | 画布工作流可视化 |
| Monaco Editor | latest | 代码编辑器 |
| Vite | 6 | 构建工具 |
| Tailwind CSS | 4 | 样式（优先使用 inline style 对象） |

### 4.2 新增组件

**步骤：**

1. 在 `web/src/components/` 下创建组件文件：

```tsx
// web/src/components/MyFeaturePanel.tsx
import React, { useState } from 'react'

interface MyFeaturePanelProps {
  initialData?: unknown
  onUpdate?: (data: unknown) => void
}

export const MyFeaturePanel: React.FC<MyFeaturePanelProps> = ({
  initialData,
  onUpdate
}) => {
  const [data, setData] = useState(initialData)

  // ⚠ 样式规范：优先使用 inline style 对象，而非 Tailwind className
  // ✅ 正确：
  const containerStyle: React.CSSProperties = {
    padding: 'var(--space-4)',
    backgroundColor: 'var(--color-canvas)',
    borderRadius: 'var(--radius-md)',
  }

  // ❌ 避免：
  // <div className="p-4 bg-gray-100 rounded-md">

  const [isHovered, setIsHovered] = useState(false)
  const buttonStyle: React.CSSProperties = {
    padding: 'var(--space-2) var(--space-3)',
    backgroundColor: isHovered ? 'var(--color-primary-hover)' : 'var(--color-primary)',
    color: 'var(--color-text-inverse)',
    borderRadius: 'var(--radius-sm)',
    border: 'none',
    cursor: 'pointer',
    transition: 'background-color 0.15s ease',
  }

  return (
    <div style={containerStyle}>
      {/* 组件内容 */}
      <button
        style={buttonStyle}
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
        onClick={() => onUpdate?.(data)}
      >
        操作
      </button>
    </div>
  )
}
```

2. 在 `App.tsx` 或父组件中引入

3. 如果组件涉及服务端通信，在 `web/src/services/` 中添加服务层

### 4.3 新增 Store

**步骤：**

1. 在 `web/src/store/` 下创建 Store 文件：

```typescript
// web/src/store/useMyFeatureStore.ts
import { create } from 'zustand'

interface MyFeatureState {
  data: unknown[]
  isLoading: boolean
  error: string | null
  fetchData: () => Promise<void>
  updateItem: (id: string, updates: Partial<unknown>) => void
}

export const useMyFeatureStore = create<MyFeatureState>((set, get) => ({
  data: [],
  isLoading: false,
  error: null,

  fetchData: async () => {
    set({ isLoading: true, error: null })
    try {
      const response = await fetch('/api/my-feature')
      const result = await response.json()
      if (result.success) {
        set({ data: result.data, isLoading: false })
      } else {
        set({ error: result.error, isLoading: false })
      }
    } catch (err) {
      set({ error: String(err), isLoading: false })
    }
  },

  updateItem: (id, updates) => {
    set(state => ({
      data: state.data.map(item =>
        (item as any).id === id ? { ...item, ...updates } : item
      )
    }))
  }
}))
```

2. 在组件中使用：

```tsx
const { data, isLoading, fetchData } = useMyFeatureStore()
```

### 4.4 React Flow 节点/边扩展

**步骤：**

1. 在 `web/src/components/nodes/` 下创建自定义节点：

```tsx
// web/src/components/nodes/MyCustomNode.tsx
import { Handle, Position, type NodeProps } from '@xyflow/react'

interface MyCustomNodeData {
  label: string
  skillId?: string
  config?: Record<string, unknown>
}

export function MyCustomNode({ data }: NodeProps) {
  const nodeStyle: React.CSSProperties = {
    padding: 'var(--space-3)',
    backgroundColor: 'var(--color-surface)',
    border: '1px solid var(--color-border)',
    borderRadius: 'var(--radius-md)',
    minWidth: 150,
  }

  return (
    <div style={nodeStyle}>
      <Handle type="target" position={Position.Top} />
      <div style={{ fontWeight: 600 }}>{data.label}</div>
      {data.skillId && (
        <div style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>
          Skill: {data.skillId}
        </div>
      )}
      <Handle type="source" position={Position.Bottom} />
    </div>
  )
}
```

2. 在 `web/src/components/edges/` 下创建自定义边（如需）

3. 在 `FlowCanvas.tsx` 中注册节点/边类型：

```tsx
const nodeTypes = {
  myCustom: MyCustomNode,
  // ... 其他节点类型
}
```

4. 在 `useFlowStore.ts` 中扩展节点/边状态管理

### 4.5 前端样式规范

**核心原则：**

- **优先使用 inline style 对象**而非 Tailwind CSS className
- hover/active 状态通过 JavaScript state 管理
- 使用 CSS 自定义属性 / design tokens：

```typescript
// ✅ 推荐的样式写法
const styles: Record<string, React.CSSProperties> = {
  container: {
    padding: 'var(--space-4)',
    backgroundColor: 'var(--color-canvas)',
    borderRadius: 'var(--radius-md)',
    border: '1px solid var(--color-border)',
  },
  title: {
    fontSize: 'var(--font-size-lg)',
    fontWeight: 600,
    color: 'var(--color-text-primary)',
  },
  button: {
    padding: 'var(--space-2) var(--space-3)',
    backgroundColor: 'var(--color-primary)',
    color: 'var(--color-text-inverse)',
    borderRadius: 'var(--radius-sm)',
  }
}
```

---

## 5. Skill 开发

### 5.1 Skill 目录结构

```
skills/
└── my-skill/
    ├── SKILL.md              # 必需 — Skill 主文件
    ├── strategies/           # 可选 — 子策略文件（Progressive Disclosure Level 3）
    │   ├── main.md
    │   └── advanced.md
    ├── scripts/              # 可选 — 可执行脚本
    ├── references/           # 可选 — 参考文档
    └── assets/               # 可选 — 资源文件（模板、图标等）
```

### 5.2 SKILL.md 格式

SKILL.md 由两部分组成：**YAML frontmatter** + **Markdown 正文**。

#### Frontmatter 字段

```yaml
---
name: "my-skill"                    # 必需 — Skill 标识符（kebab-case）
description: "何时触发、做什么"       # 必需 — 触发描述 + 功能描述
id: my-skill                        # 可选 — 显式 ID（默认取 name）
version: 1                          # 可选 — 版本号（默认 1）
type: strategy                      # 可选 — 类型：strategy | prompt | workflow
label: 我的技能                      # 可选 — 显示名称
category: strategy                  # 可选 — 分类
icon: mySkill                       # 可选 — 图标标识
strategiesDir: strategies           # 可选 — 子策略目录
---
```

**`description` 字段是主要的触发机制**，需同时包含：
- Skill 做什么
- 何时使用（触发上下文）
- 建议写得"主动"一些，避免欠触发

#### Markdown 正文结构

```markdown
# My Skill — 简短标题

## 何时使用
触发条件和适用场景。

## 执行协议
### 步骤 1：xxx
- 具体操作
- 验证方式

### 步骤 2：xxx
...

## 约束
- 禁止事项
- 边界条件

## 输出格式
\`\`\`
预期输出模板
\`\`\`

## Sub-Resources
- strategies/main.md
- strategies/advanced.md
```

### 5.3 Progressive Disclosure 组织

Skill 内容按三级加载组织：

| 级别 | 内容 | 大小建议 | 加载时机 |
|------|------|---------|---------|
| Level 1 | frontmatter 的 name + description | ~100 词 | 始终在上下文中 |
| Level 2 | SKILL.md 正文 | < 500 行 | Skill 触发时加载 |
| Level 3 | strategies/ 子资源 | 无限制 | 按需加载 |

**组织原则：**

1. **SKILL.md 保持精简**：接近 500 行时，拆分子资源
2. **从 SKILL.md 明确引用子资源**：说明何时读取哪个文件
3. **大参考文件（> 300 行）**：包含目录
4. **多域/多框架组织**：按变体拆分到 references/

```
cloud-deploy/
├── SKILL.md (工作流 + 选择逻辑)
└── references/
    ├── aws.md
    ├── gcp.md
    └── azure.md
```

### 5.4 Skill Compose 协议

Skill Compose 支持将多个 Skill 组合成复合执行管道：

```typescript
// 串行执行
const sequentialStep: SequentialStep = {
  type: 'sequential',
  skillIds: ['compose-plan', 'compose-execute', 'compose-verify'],
  errorStrategy: 'fail-fast'  // 立即中止
}

// 并行执行
const parallelStep: ParallelStep = {
  type: 'parallel',
  skillIds: ['compose-brainstorm', 'compose-feedback'],
  errorStrategy: 'fail-safe'  // 跳过失败的 Skill
}

// 条件分支
const conditionalStep: ConditionalStep = {
  type: 'conditional',
  predicate: (context) => context.hasTests,
  trueStep: { type: 'sequential', skillIds: ['compose-tdd'] },
  falseStep: { type: 'sequential', skillIds: ['compose-execute'] }
}

// 管道传递
const pipelineStep: PipelineStep = {
  type: 'pipeline',
  skillIds: ['compose-plan', 'compose-execute'],
  errorStrategy: 'fail-fast'
  // 前序 Skill 的 output 自动注入后序 Skill 的 params
}
```

**错误策略：**

| 策略 | 行为 |
|------|------|
| `fail-fast` | 立即中止整个管道 |
| `fail-safe` | 跳过失败的 Skill，继续执行 |
| `fallback` | 使用回退 Skill 替代 |

**约束：**
- 组合操作不可在 Agent Loop 迭代中途执行，只在任务前/后
- 组合后的 Skill 仍然是 StrategySkill，可被 SkillRegistry 管理

### 5.5 核心 Skill 列表

| Skill ID | 职责 | Agent Loop 位置 |
|----------|------|----------------|
| `compression` | 上下文压缩（budget → snip → micro → auto → reactive） | 迭代开始 |
| `system-prompt` | System Prompt 构建 | LLM 调用前 |
| `permission` | 权限控制（Allow / Confirm / Deny） | 工具执行前 |
| `tool-execution` | 工具执行管理（验证、超时、截断、并发） | 工具执行时 |
| `error-recovery` | 错误恢复（重试、降级、上报） | 错误发生时 |
| `message-postprocess` | 消息后处理（格式化、过滤、流式控制） | 消息输出时 |

### 5.6 Compose Skill 列表

| Skill ID | 职责 |
|----------|------|
| `compose-plan` | 计划驱动执行 |
| `compose-execute` | 任务执行 |
| `compose-verify` | 验证 |
| `compose-debug` | 调试 |
| `compose-brainstorm` | 头脑风暴 |
| `compose-feedback` | 反馈收集 |
| `compose-review` | 代码审查 |
| `compose-tdd` | 测试驱动开发 |
| `compose-merge` | 合并 |
| `compose-subagent` | 子代理 |
| `compose-worktree` | Worktree 隔离 |
| `compose-report` | 报告生成 |
| `compose-new-skill` | 新建 Skill |
| `compose-parallel` | 并行执行 |

---

## 6. 进化系统开发

### 6.1 进化流程总览

```
任务执行完成
  │
  ▼
反馈收集 (FeedbackCollector + ImplicitCollector)
  │ 显式反馈：用户评分、修正操作
  │ 隐式信号：重复问题、重复编辑、工具拒绝、过度重试、
  │          上下文丢失、用户中断、Doom Loop、正面信号
  │
  ▼
归因分类 (AttributionClassifier / LLMAttributionClassifier)
  │ skill-changing：Skill 策略本身需要修改
  │ execution-lapse：执行偏差，Skill 策略无需修改
  │
  ├── execution-lapse → 不触发进化
  │
  ▼ (skill-changing)
失败诊断 (FailureDiagnostician / LLMFailureDiagnostician)
  │ 识别根因：策略缺陷 / 参数不当 / 覆盖不足 / 冲突规则
  │
  ▼
Patch 生成 (PatchGenerator / LLMPatchGenerator)
  │ 生成 Skill 修改补丁
  │ 文本学习率控制：每次修改量有上限
  │ 拒绝缓冲区：避免重复生成类似 Patch
  │
  ▼
Patch 验证 (ReplayValidator)
  │ 结构验证：关键 section 必须保留
  │ 回放验证：在历史执行上回放
  │
  ├── 验证通过 → 版本合并
  └── 验证失败 → 拒绝，记录到拒绝缓冲区
  │
  ▼
版本管理 (VersionManager)
  │ SkillVersion / DecisionHistory
  │ 支持回滚
```

### 6.2 进化模式

```typescript
// config.json → evolution.mode
type EvolutionMode = 'rule' | 'llm' | 'hybrid'

// rule: 纯规则引擎，无 LLM 调用
// llm: 纯 LLM 驱动，归因/诊断/Patch 全部使用 LLM
// hybrid: LLM 优先，失败时降级到规则引擎（推荐）
```

### 6.3 反馈信号检测

隐式信号检测配置在 `config.json` 的 `feedback` 节：

```jsonc
{
  "feedback": {
    "textSimilarity": 0.7,      // 重复问题检测阈值
    "editCount": 3,              // 重复编辑次数阈值
    "toolRejected": 0.8,         // 工具拒绝信号强度
    "maxRetries": 3,             // 过度重试阈值
    "contextLost": 0.9,          // 上下文丢失信号强度
    "userInterrupted": 0.7,      // 用户中断信号强度
    "doomLoop": 3,               // Doom Loop 迭代阈值
    "taskCompleted": 0.8,        // 正面信号置信度
    "sessionWindow": 300000,     // 会话窗口（毫秒）
    "positiveConfidence": 0.8    // 正面信号置信度阈值
  }
}
```

### 6.4 新增隐式信号

1. 在 `src/types/feedback.ts` 中扩展 `ImplicitSignalType`

2. 在 `src/evolution/feedback/implicit-collector.ts` 中实现检测逻辑

3. 在 `config.json` 的 `feedback` 节中添加对应阈值

4. 编写测试

### 6.5 Dream Agent 与 Distill Agent

| Agent | 触发条件 | 职责 |
|-------|---------|------|
| Dream Agent | 会话数 >= `dream.sessionGate`（默认 5） | 记忆整理，自动触发门控 |
| Distill Agent | 执行日志中模式出现次数 >= `distill.patternThreshold`（默认 3） | 模式固化，从执行日志提取通用 Skill |

```jsonc
{
  "dream": { "maxSkills": 50, "sessionGate": 5 },
  "distill": { "patternThreshold": 3, "minPatternLength": 2 }
}
```

---

## 7. 测试策略

### 7.1 测试运行方式

```bash
# 运行全部测试
npm test
# 等价于: node --import tsx --test tests/*.test.ts

# 运行单个测试文件
node --import tsx --test tests/engine.test.ts

# 运行子目录测试
node --import tsx --test tests/evolution/*.test.ts

# 运行集成测试
node --import tsx --test tests/integration/*.test.ts

# 运行真实 LLM 调用测试（需要 API Key）
node --import tsx --test tests/real-llm.test.ts
```

### 7.2 测试文件组织

```
tests/
├── *.test.ts              # 模块级测试
├── api/                   # API 路由测试
├── context/               # 上下文注入测试
├── engine/                # 引擎模块测试
├── evolution/             # 进化子系统测试
├── fork/                  # Fork/Checkpoint 测试
├── hooks/                 # Hook 系统测试
├── integration/           # 集成测试
├── mcp/                   # MCP 集成测试
├── rules/                 # Rules 系统测试
├── skills/                # Skill 系统测试
├── storage/               # 存储层测试
└── tools/                 # 工具系统测试
```

**关键测试文件：**

| 文件 | 覆盖范围 |
|------|---------|
| `engine.test.ts` | Agent Loop 核心逻辑 |
| `evolution-pipeline.test.ts` | 进化完整管线 |
| `evolution-modules.test.ts` | 进化子模块 |
| `fork.test.ts` | Fork/Checkpoint |
| `mcp.test.ts` | MCP 集成 |
| `rules.test.ts` | Rules 系统 |
| `hooks.test.ts` | Hook 系统 |
| `tools.test.ts` | 工具系统 |
| `storage.test.ts` | 存储层 |
| `compression.test.ts` | 上下文压缩 |
| `attribution.test.ts` | 归因分类 |
| `ab-test.test.ts` | A/B 测试框架 |
| `agent-tool.test.ts` | Agent 工具 |
| `web-tools.test.ts` | Web 工具 |
| `real-llm.test.ts` | 真实 LLM 调用 |

### 7.3 Mock 模式

测试中 LLM 调用默认使用 Mock：

```typescript
// Mock LLMClient
const mockLLMClient: LLMClient = {
  async *stream(messages, config) {
    yield { type: 'content_block_delta', delta: { text: 'mock response' } }
    yield { type: 'message_stop' }
  },
  async complete(messages, config) {
    return {
      content: 'mock response',
      usage: { inputTokens: 100, outputTokens: 50 },
      stopReason: 'end_turn'
    }
  }
}
```

### 7.4 A/B 测试框架

A/B 测试用于对比 Skill 进化前后的效果：

```typescript
// 通过 API 创建 A/B 测试
POST /api/ab-test
{
  "skillId": "compression",
  "variantA": { "version": 1 },     // 旧版本
  "variantB": { "version": 2 },     // 新版本
  "sampleSize": 100,
  "significanceLevel": 0.05
}

// 结果通过 WebSocket 推送
// ws: /ws → type: "ab_test_result"
```

配置在 `config.json`：

```jsonc
{ "abTest": { "significanceLevel": 0.05 } }
```

---

## 8. 调试技巧

### 8.1 日志系统

项目使用统一的 Logger 工具：

```typescript
import { createLogger } from '../utils/logger'

const logger = createLogger('MyModule')

logger.info('Operation started', { params })
logger.warn('Unexpected condition', { detail })
logger.error('Operation failed', { error: err.message })
```

**开启调试模式：**

```jsonc
// config.json
{ "debug": true }
```

或通过环境变量：

```bash
DEBUG=true npm run server
```

### 8.2 WebSocket 调试

**浏览器端：**

```javascript
// 在浏览器控制台中
const ws = new WebSocket('ws://localhost:3000/ws')
ws.onmessage = (e) => console.log('WS:', JSON.parse(e.data))
ws.send(JSON.stringify({ type: 'chat', message: 'test' }))
```

**服务端日志：**

WebSocket 消息会在 `debug: true` 时打印完整内容。

### 8.3 LLM 调用调试

**关键配置：**

```jsonc
// config.json → llm
{
  "llm": {
    "requestTimeout": 120000,   // 请求超时
    "maxRetries": 3,            // 最大重试
    "retryDelay": 1000,         // 重试延迟
    "generalTemperature": 0,    // 通用温度
    "generatorTemperature": 0.4, // Patch 生成温度
    "classifierTemperature": 0.3, // 归因分类温度
    "diagnosticianTemperature": 0.3, // 诊断温度
  }
}
```

**调试技巧：**

1. 查看 LLM 请求/响应日志（`debug: true`）
2. 检查 Token 用量：`/api/llm` 端点
3. 使用 `real-llm.test.ts` 验证 API 连通性
4. 检查 `confirmTimeout` — 工具确认超时可能导致 LLM 调用中断

### 8.4 进化引擎调试

```bash
# 1. 检查进化模式
# config.json → evolution.mode: "rule" | "llm" | "hybrid"

# 2. 查看进化日志
# debug: true 时会打印完整的归因→诊断→Patch 流程

# 3. 检查拒绝缓冲区
# evolution.rejectedBufferSize: 100
# 被拒绝的 Patch 会记录，避免重复生成

# 4. 查看版本历史
GET /api/skills/{skillId}/versions
```

### 8.5 常用调试端点

| 端点 | 用途 |
|------|------|
| `GET /api/skills` | 查看已加载的 Skill |
| `GET /api/context` | 查看上下文注入结果 |
| `GET /api/llm` | 查看 LLM 配置和状态 |
| `GET /api/models` | 查看可用模型 |
| `GET /api/mcp` | 查看 MCP 服务器状态 |
| `GET /api/hooks` | 查看 Hook 配置 |
| `GET /api/rules` | 查看 Rules 配置 |
| `GET /api/sessions` | 查看会话列表 |

---

## 9. 部署与运维

### 9.1 生产环境配置

**必填环境变量：**

```bash
# .env（生产环境）
SKILL_CANVAS_API_KEY=<strong-api-key>        # API 认证密钥
SKILL_CANVAS_ENCRYPTION_KEY=<encryption-key>  # 凭证加密密钥
LLM_API_KEY=<your-llm-api-key>               # LLM API 密钥
```

**config.json 生产环境调整：**

```jsonc
{
  "server": {
    "nodeEnv": "production",
    "corsOrigin": "https://your-domain.com",  // 限制 CORS
    "rateLimit": 30                            // 降低速率限制
  },
  "debug": false,                              // 关闭调试
  "evolution": {
    "mode": "hybrid"                           // 推荐 hybrid 模式
  }
}
```

### 9.2 构建部署

```bash
# 后端构建
npm run build    # tsc → dist/

# 前端构建
cd web && npm run build  # dist/ 目录

# 启动生产服务器
NODE_ENV=production node dist/server/index.js
```

### 9.3 安全注意事项

1. **API Key 保护**：
   - 所有 API Key 必须通过 `.env` 配置，不提交到 Git
   - 生产环境必须设置 `SKILL_CANVAS_API_KEY`
   - `.gitignore` 已包含 `.env`

2. **速率限制**：
   - REST API：`server.rateLimit`（默认 60 次/分钟）
   - WebSocket：`websocket.rateLimitPerSecond`（默认 10 次/秒）

3. **Prompt 注入防护**：
   - `src/engine/prompt-sanitizer.ts` 负责清理 Prompt
   - 用户输入不直接拼入 System Prompt

4. **工具执行安全**：
   - 危险操作（写入、执行命令）需用户确认
   - `src/engine/confirm-manager.ts` 管理确认流程
   - `confirmTimeout: 60000`（确认超时 60 秒）

5. **敏感信息过滤**：
   - `message-postprocess` Skill 自动过滤 API Key、Token 等敏感信息
   - 正则模式：`sk-[a-zA-Z0-9]{32,}`、`ghp_[a-zA-Z0-9]{36}` 等

6. **MCP OAuth 安全**：
   - OAuth 回调端口：`mcp.oauthCallbackPort: 19876`
   - Token 过期缓冲：`mcp.tokenExpiryBufferSeconds: 60`

7. **SSRF 防护**：
   - `src/utils/ssrf-protection.ts` 提供网络请求安全检查

8. **路径验证**：
   - `src/tools/path-validator.ts` 防止路径遍历攻击

### 9.4 性能调优

**Token 管理：**

```jsonc
{
  "token": { "maxTokens": 200000 },           // 最大 Token 预算
  "pruning": {
    "maxToolOutput": 5000,                     // 工具输出截断长度
    "softHead": 2000,                          // 软裁剪保留头部
    "softTail": 1000,                          // 软裁剪保留尾部
    "recentTurns": 2                           // 保留最近轮次
  }
}
```

**并发控制：**

```jsonc
{
  "fork": {
    "maxConcurrentForks": 5,                   // 最大并发 Fork
    "maxSpawnDepth": 2                         // 最大嵌套深度
  },
  "tools": {
    "actorMaxConcurrent": 5,                   // Actor 最大并发
    "agentToolMaxIterations": 10               // Agent 工具最大迭代
  }
}
```

**WebSocket 调优：**

```jsonc
{
  "websocket": {
    "heartbeatInterval": 30000,                // 心跳间隔
    "heartbeatTimeout": 60000,                 // 心跳超时
    "maxFrameSize": 1048576,                   // 最大帧大小 (1MB)
    "maxMessageSize": 1048576                  // 最大消息大小 (1MB)
  }
}
```

**数据库调优：**

```jsonc
{
  "storage": {
    "busyTimeout": 5000                        // SQLite 忙等待超时
  }
}
```

---

## 10. 常见问题与陷阱

### 10.1 TypeScript 编译问题

**问题：`tsc` 报错 `Module not found`**

```
Error: Cannot find module '../utils/logger.js'
```

**原因**：Node16 模块解析要求 `.js` 扩展名导入。

**解决**：

```typescript
// ✅ 正确
import { createLogger } from '../utils/logger.js'

// ❌ 错误
import { createLogger } from '../utils/logger'
```

---

**问题：`noUnusedLocals` / `noUnusedParameters` 编译报错**

**原因**：tsconfig.json 开启了严格检查。

**解决**：

```typescript
// 未使用的参数用下划线前缀
function handleRequest(_req: Request, res: Response) {
  // ...
}

// 或在 tsconfig.json 中临时关闭（不推荐）
// "noUnusedLocals": false
```

### 10.2 LLM 调用问题

**问题：LLM 调用超时**

**排查**：

1. 检查 `llm.requestTimeout`（默认 120 秒）
2. 检查网络代理配置（`CDP_PROXY_URL`）
3. 检查 API Key 是否有效
4. 运行 `real-llm.test.ts` 验证连通性

**问题：Token 超限**

**排查**：

1. 检查 `token.maxTokens`（默认 200000）
2. 检查上下文压缩是否正常工作
3. 查看 `compression` Skill 的策略选择日志

### 10.3 Skill 加载问题

**问题：新 Skill 未被识别**

**排查**：

1. 确认 `SKILL.md` 文件存在于 `skills/my-skill/` 目录
2. 确认 frontmatter 包含 `name` 和 `description` 字段
3. 确认 `skill-registry.json` 是否需要更新
4. 通过 `GET /api/skills` 查看已加载列表

**问题：Skill 触发不准确（欠触发/过触发）**

**解决**：调整 `description` 字段：
- 欠触发：增加触发上下文描述，写得更"主动"
- 过触发：缩小触发范围，增加限定条件

### 10.4 进化系统问题

**问题：进化 Patch 被反复拒绝**

**排查**：

1. 检查拒绝缓冲区（`evolution.rejectedBufferSize: 100`）
2. 检查文本学习率（`evolution.learningRate: 0.3`）— 可能修改量过大
3. 检查 Patch 结构验证 — 关键 section 不能被删除
4. 检查 `evolution.editMagnitude: 0.3` — 编辑幅度阈值

**问题：进化模式切换后行为异常**

**解决**：

```jsonc
// 确认 evolution.mode 配置正确
// "rule" → 纯规则，无 LLM 调用
// "llm" → 纯 LLM，需要 API Key
// "hybrid" → LLM 优先 + 规则降级（推荐）
```

### 10.5 前端问题

**问题：WebSocket 连接断开**

**排查**：

1. 检查 `websocket.heartbeatInterval` 和 `heartbeatTimeout`
2. 检查 CORS 配置：`server.corsOrigin`
3. 检查前端 `ws-client.ts` 的自动重连逻辑
4. 检查 `server.wsMaxConnections`（默认 100）

**问题：React Flow 节点不显示**

**排查**：

1. 确认节点类型已注册到 `nodeTypes`
2. 确认 `useFlowStore` 中节点数据格式正确
3. 检查节点组件的 `Handle` 组件是否正确放置

### 10.6 数据库问题

**问题：SQLite 锁定错误**

**排查**：

1. 检查 `storage.busyTimeout: 5000`（忙等待超时）
2. 避免多个进程同时写入同一数据库文件
3. 检查是否有未关闭的数据库连接

### 10.7 MCP 集成问题

**问题：MCP 服务器连接失败**

**排查**：

1. 检查 MCP 服务器配置（stdio / SSE）
2. 检查 `mcp.connectTimeout: 5000`
3. 检查 `mcp.maxReconnectAttempts: 10`
4. 通过 `GET /api/mcp` 查看连接状态

**问题：OAuth 认证失败**

**排查**：

1. 检查 `mcp.oauthCallbackPort: 19876` 是否被占用
2. 检查 `mcp.oauthRedirectUri` 配置
3. 检查 `mcp.oauthCallbackTimeoutMs: 300000`

### 10.8 编码规范常见违规

| 违规 | 正确做法 |
|------|---------|
| `import { x } from './module'` | `import { x } from './module.js'` |
| `className="p-4 bg-gray-100"` | `style={{ padding: 'var(--space-4)', backgroundColor: 'var(--color-canvas)' }}` |
| `function foo(a, b)` 未使用 b | `function foo(a, _b)` |
| `export function my_function()` | `export function myFunction()` — camelCase |
| 直接 `throw new Error()` | `throw new AppError(code, message, details)` |

### 10.9 架构级陷阱

| 陷阱 | 说明 |
|------|------|
| 流式管道不经过工作流 | 不要尝试在工作流节点中拦截流式输出，工作流只控制策略配置 |
| 进化是离线过程 | 进化不阻塞当前任务，结果在下一轮迭代生效 |
| Skill 加载时机 | Skill 在每轮迭代顶部加载，修改后需等下一轮生效 |
| 版本管理乐观锁 | 并发修改 Skill 可能导致版本冲突，需处理 `version.lockTimeout: 5000` |
| Fork 深度限制 | `fork.maxSpawnDepth` 默认 2，避免无限递归 |
| 配置覆盖 | 环境变量优先级最高，调试时检查是否有环境变量覆盖了 config.json |
| 测试运行器 | 使用 `node --import tsx --test`，不是 Jest 或 Mocha |