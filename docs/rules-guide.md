# Rules 系统配置指南

> skill-canvas V2 — Rules 规则系统

## 目录

- [Rules 系统简介](#rules-系统简介)
- [4 级优先级目录](#4-级优先级目录)
- [YAML frontmatter 格式](#yaml-frontmatter-格式)
- [paths 条件匹配](#paths-条件匹配)
- [@include 指令](#include-指令)
- [规则文件示例](#规则文件示例)
- [与 SystemPromptSkill 的集成](#与-systempromptskill-的集成)
- [性能约束](#性能约束)

---

## Rules 系统简介

Rules 系统允许项目开发者在 Markdown 文件中定义行为规则，指导 Agent 的行为约束和偏好。规则文件放置在 `.skill-canvas/rules/` 目录下，Agent 启动时自动加载，合并后的规则文本注入到 system prompt 中。

### 核心特性

- **Markdown 格式**：规则文件使用 Markdown 编写，易于阅读和维护
- **4 级优先级**：Managed → User → Project → Local，越靠近 CWD 优先级越高
- **条件匹配**：通过 `paths` 字段控制规则仅在特定文件路径下生效
- **@include 指令**：支持引用其他文件内容，含循环引用检测
- **实时生效**：每轮 Agent Loop 迭代重新加载，修改规则后立即生效

### 架构概览

```mermaid
sequenceDiagram
    participant AL as Agent Loop
    participant RL as RulesLoader
    participant RP as RuleParser
    participant RCM as RuleConditionMatcher
    participant RI as IncludeResolver
    participant RM as RuleMerger
    participant SPS as SystemPromptSkill

    AL->>RL: loadRules(cwd)
    RL->>RL: scanRuleDirs() — 4 级目录
    RL->>RP: parse(file)
    RP-->>RL: ParsedRule{frontmatter, body}
    RL->>RCM: match(rule.paths, cwd)
    RCM-->>RL: boolean
    RL->>RI: resolveIncludes(rule.body)
    RI->>RI: 检测循环引用
    RI-->>RL: 展开后的 body
    RL->>RM: merge(matchedRules[])
    RM-->>RL: 合并后的规则文本
    RL-->>AL: rulesText
    AL->>SPS: execute({rules: rulesText})
```

### 配置入口

Rules 系统通过 `AgentLoopConfig.enableRules` 字段控制：

```typescript
import { AgentLoop } from 'skill-canvas'

const loop = new AgentLoop({
  modelConfig: { model: 'claude-sonnet-4-20250514', maxTokens: 8192 },
  workingDirectory: process.cwd(),
  maxIterations: 20,

  // 是否启用 Rules 系统（默认 true）
  enableRules: true,
})
```

---

## 4 级优先级目录

Rules 系统按照以下优先级顺序加载规则，数值越大优先级越高，越靠近 CWD 优先级越高：

| 优先级 | 标签 | 目录位置 | 说明 |
|--------|------|---------|------|
| 0 | Managed | `~/.skill-canvas/rules/` | 全局管理规则（由管理员设置） |
| 1 | User | `~/.skill-canvas/rules/` | 用户级规则（个人偏好） |
| 2 | Project | `{projectRoot}/.skill-canvas/rules/` | 项目级规则（团队共享） |
| 3 | Local | `{cwd}/.skill-canvas/rules/` | 本地/CWD 级规则（当前目录特有） |

### 目录扫描流程

```typescript
// 伪代码：4 级规则目录扫描
function scanRuleDirs(cwd: string): Map<RulePriority, string[]> {
  const result = new Map<RulePriority, string[]>()

  // Level 0: Managed — 全局安装目录
  const managedDir = path.join(os.homedir(), '.skill-canvas', 'rules')
  result.set(0, scanDir(managedDir))

  // Level 2: Project — 项目根目录
  const projectDir = path.join(findProjectRoot(cwd), '.skill-canvas', 'rules')
  result.set(2, scanDir(projectDir))

  // Level 3: Local — 当前工作目录
  const localDir = path.join(cwd, '.skill-canvas', 'rules')
  result.set(3, scanDir(localDir))

  return result
}
```

### 优先级合并策略

规则按优先级从低到高排序，高优先级的规则追加在后面，覆盖低优先级的规则：

```
Managed 规则文本
    ↓ 追加
User 规则文本
    ↓ 追加
Project 规则文本
    ↓ 追加
Local 规则文本
```

### 典型目录结构

```
~/.skill-canvas/rules/
├── security.md              # Managed: 全局安全规则
└── coding-style.md          # User: 个人编码风格

my-project/
├── .skill-canvas/rules/
│   ├── typescript.md        # Project: 项目 TypeScript 规范
│   ├── api-design.md        # Project: API 设计规范
│   └── testing.md           # Project: 测试规范
└── src/
    └── .skill-canvas/rules/
        └── react.md         # Local: React 组件规范
```

---

## YAML frontmatter 格式

规则文件支持可选的 YAML frontmatter，用于配置规则的元数据和条件：

```markdown
---
paths: "src/**/*.ts"
description: "TypeScript 代码规范"
enabled: true
---

## TypeScript 规范

- 使用 strict mode
- 禁止使用 any 类型
- 所有公共函数必须有类型注解
```

### frontmatter 字段

| 字段 | 类型 | 必填 | 默认值 | 说明 |
|------|------|------|--------|------|
| `paths` | `string \| string[]` | 否 | — | 条件匹配的 glob 模式，仅在匹配时加载该规则 |
| `description` | `string` | 否 | — | 规则描述（用于日志和调试） |
| `enabled` | `boolean` | 否 | `true` | 是否启用该规则 |

### 无 frontmatter 的规则文件

如果规则文件不需要条件匹配，可以省略 frontmatter：

```markdown
## 通用规则

- 每次修改代码后运行测试
- 提交前检查 TypeScript 编译
- 保持函数简洁，单一职责
```

---

## paths 条件匹配

`paths` 字段使用 glob 模式匹配当前工作目录，仅在匹配时加载该规则。

### 单个模式

```markdown
---
paths: "src/**/*.ts"
---

仅在操作 src 目录下的 TypeScript 文件时加载此规则。
```

### 多个模式

```markdown
---
paths:
  - "src/**/*.ts"
  - "src/**/*.tsx"
---

在操作 src 目录下的 TypeScript 或 TSX 文件时加载此规则。
```

### 匹配逻辑

```typescript
// 伪代码：条件匹配
function matchPaths(rule: ParsedRule, cwd: string): boolean {
  // 如果没有 paths 字段，无条件匹配
  if (!rule.frontmatter.paths) return true

  const patterns = Array.isArray(rule.frontmatter.paths)
    ? rule.frontmatter.paths
    : [rule.frontmatter.paths]

  // 使用 minimatch 进行 glob 匹配
  // 任一模式匹配即加载该规则
  return patterns.some(pattern => minimatch(cwd, pattern))
}
```

### 匹配示例

| paths 模式 | 当前路径 | 是否匹配 |
|-----------|---------|---------|
| `src/**/*.ts` | `/project/src/index.ts` | ✅ 匹配 |
| `src/**/*.ts` | `/project/test/bar.ts` | ❌ 不匹配 |
| `src/**/*.ts` | `/project/src/utils/helper.ts` | ✅ 匹配 |
| `["src/**/*.ts", "test/**/*.ts"]` | `/project/test/foo.ts` | ✅ 匹配 |

---

## @include 指令

`@include` 指令允许在规则文件中引用其他文件的内容，实现规则复用。

### 基本用法

```markdown
---
description: "TypeScript 项目规则"
---

## TypeScript 规范

- 使用 strict mode
- 禁止 any 类型

@include ./common-rules.md
```

`@include` 后面的路径相对于当前规则文件所在目录解析。

### 引用流程

```typescript
// 伪代码：@include 解析
async function resolveIncludes(body: string, basePath: string): Promise<string> {
  const includeRegex = /@include\s+(.+)/g

  for (const match of body.matchAll(includeRegex)) {
    const includePath = path.resolve(basePath, match[1].trim())

    // 1. 循环引用检测
    if (isResolving(includePath)) {
      // 记录警告，跳过
      continue
    }

    // 2. 自引用检测
    if (includePath === basePath) {
      // 记录警告，跳过
      continue
    }

    // 3. 读取被引用文件
    if (await fileExists(includePath)) {
      const content = await readFile(includePath, 'utf-8')
      // 递归解析被引用文件中的 @include
      const resolved = await resolveIncludes(content, includePath)
      body = body.replace(match[0], resolved)
    } else {
      // 文件不存在，跳过并记录警告
      body = body.replace(match[0], '')
    }
  }

  return body
}
```

### 循环引用检测

如果 `@include` 指令形成循环引用，系统检测到循环并跳过后续引用：

```markdown
<!-- A.md -->
规则 A 的内容
@include ./B.md

<!-- B.md -->
规则 B 的内容
@include ./A.md    ← 检测到循环引用，跳过
```

**结果**：加载 A.md 和 B.md 的内容各一次，记录循环引用警告。

### 自引用检测

规则文件不能引用自身：

```markdown
<!-- rules.md -->
规则内容
@include ./rules.md    ← 自引用，跳过
```

### 引用不存在的文件

如果 `@include` 引用的文件不存在，该指令被替换为空字符串，并记录警告日志：

```markdown
规则内容
@include ./nonexistent.md    ← 文件不存在，替换为空
```

---

## 规则文件示例

### 示例 1：TypeScript 代码规范

```markdown
---
paths: "src/**/*.ts"
description: "TypeScript 代码规范"
enabled: true
---

## TypeScript 代码规范

### 基本规则

- 使用 TypeScript strict mode
- 禁止使用 `any` 类型，必须使用具体类型或 `unknown`
- 所有公共函数必须有类型注解和 JSDoc 注释
- 优先使用 `interface` 而非 `type` 定义对象类型

### 命名规范

- 类名使用 PascalCase：`UserService`
- 函数名使用 camelCase：`getUserById`
- 常量使用 UPPER_SNAKE_CASE：`MAX_RETRY_COUNT`
- 文件名使用 kebab-case：`user-service.ts`

### 错误处理

- 使用统一的 `AppError` 类和 `handleError` 工具函数
- 不要在 catch 块中吞掉错误
- 异步操作必须使用 try-catch 包裹

@include ./testing-rules.md
```

### 示例 2：API 设计规范

```markdown
---
paths:
  - "src/api/**/*.ts"
  - "src/routes/**/*.ts"
description: "API 设计规范"
---

## API 设计规范

### RESTful 设计

- 使用名词复数作为资源路径：`/api/users` 而非 `/api/getUsers`
- 使用 HTTP 方法表示操作：GET（查询）、POST（创建）、PUT（更新）、DELETE（删除）
- 响应格式统一为 `{ code, data, message }`

### 错误处理

- 使用标准 HTTP 状态码
- 错误响应包含错误码和可读的错误消息
- 不要暴露内部实现细节

### 安全

- 所有 API 端点必须经过认证
- 敏感数据使用加密传输
- 实施请求频率限制
```

### 示例 3：通用项目规则（无条件匹配）

```markdown
## 项目规则

### 提交规范

- 提交信息格式：`type(scope): description`
- type 取值：feat / fix / docs / refactor / test / chore
- 每次提交只做一件事

### 代码审查

- 所有代码变更必须经过 Code Review
- PR 描述必须包含变更原因和测试方法
- 审查关注：正确性、可读性、安全性、性能

### 测试要求

- 新功能必须有对应的单元测试
- Bug 修复必须有回归测试
- 测试覆盖率不低于 80%
```

### 示例 4：被引用的公共规则

```markdown
<!-- .skill-canvas/rules/testing-rules.md -->
## 测试规范

### 单元测试

- 使用 Node.js 原生测试运行器（`node --import tsx --test`）
- 使用 tsx 执行 TypeScript 测试文件
- 测试文件命名：`*.test.ts`
- 测试目录：与源文件同目录或 `tests/` 目录

### 集成测试

- 测试文件命名：`*.integration.test.ts`
- 使用真实的依赖而非 Mock
- 测试完成后清理测试数据
```

---

## 与 SystemPromptSkill 的集成

Rules 加载的合并结果通过 `SkillRulesIntegration` 注入到 SystemPromptSkill 中，作为 system prompt 的一部分。

### 注入流程

```mermaid
sequenceDiagram
    participant AL as Agent Loop
    participant RL as RulesLoader
    participant CI as ContextInjector
    participant SRI as SkillRulesIntegration
    participant SPS as SystemPromptSkill

    AL->>RL: loadRules(cwd)
    RL-->>AL: RulesLoadResult
    AL->>CI: loadContext(cwd, userMessage)
    CI-->>AL: ContextInjectionResult
    AL->>SRI: injectRulesToPrompt(rules, context, params)
    SRI-->>AL: 扩展后的参数
    AL->>SPS: execute({rules, claudeMd, ...})
    SPS-->>AL: 完整 system prompt
```

### 注入位置

Rules 内容注入到 system prompt 的**用户上下文部分**，不覆盖基础模板：

```
┌─────────────────────────────────┐
│ System Prompt 基础模板           │
│ （身份、工具描述、工作空间等）     │
├─────────────────────────────────┤
│ ## Project Rules                │  ← V2 新增
│ （合并后的规则文本）              │
├─────────────────────────────────┤
│ ## User Context (CLAUDE.md)     │  ← V2 新增
│ （CLAUDE.md 内容）               │
├─────────────────────────────────┤
│ ## Design Context (DESIGN.md)   │  ← V2 新增（条件加载）
│ （DESIGN.md 内容）               │
└─────────────────────────────────┘
```

### 扩展后的 PromptSections

```typescript
interface ExtendedPromptSections {
  identity: string    // 角色身份
  tools: string       // 工具描述
  workspace: string   // 工作空间信息
  skills: string      // Skill 描述
  memories: string    // 记忆信息
  rules: string       // V2 新增：Rules 合并后的规则文本
  claudeMd: string    // V2 新增：CLAUDE.md 内容
  designMd: string    // V2 新增：DESIGN.md 内容（条件加载）
  dynamic: string     // 动态调整
}
```

### 冲突处理

如果 Rules 内容与 system prompt 基础模板矛盾，Rules 内容追加到用户上下文部分，不覆盖基础模板。Agent 同时遵循基础模板和规则，如有矛盾以用户上下文为准。

---

## 性能约束

| 指标 | 约束 | 说明 |
|------|------|------|
| 加载时间 | ≤ 500ms | 规则文件总量不超过 100KB |
| 单文件大小 | ≤ 50KB | 超过则截断并记录警告 |
| 总规则大小 | ≤ 100KB | 超过则截断并记录警告 |
| 加载频率 | 每轮迭代 | 确保规则实时生效 |

### 大小限制配置

```typescript
interface RulesLoaderConfig {
  workingDirectory: string
  rulesDirName?: string          // 默认 .skill-canvas/rules
  maxFileSize?: number           // 默认 50KB
  maxTotalSize?: number          // 默认 100KB
}
```

### 规则文件不存在

如果 `.skill-canvas/rules/` 目录不存在或为空，Agent Loop 正常运行，不注入任何规则内容。这是正常情况，不需要特殊处理。