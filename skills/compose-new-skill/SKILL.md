---
id: compose-new-skill
version: 1
type: prompt
label: 创建新 Skill
description: 从重复工作流中提取并创建新的可复用 Skill
category: strategy
icon: sparkles
phase: collaboration
orderInPhase: 10
---

# 创建新 Skill Skill

## 概述

工作流蒸馏原则——识别重复模式，提取通用步骤，参数化可变部分，编写 SKILL.md，注册到 SkillRegistry。过早抽象和过度参数化是 Skill 创建的两大陷阱。本 Skill 强制至少出现 3 次重复再提取，保持简单只参数化真正可变的部分，使用 kebab-case 命名，并包含完整的 YAML front matter。

## 执行流程

### 1. 识别重复模式（至少出现 3 次）

在日常工作中观察重复模式：

- 记录每次执行相似任务的场景
- 当同一模式出现至少 3 次时，标记为候选 Skill
- 分析每次执行的异同点
- 确认提取为 Skill 的价值：是否真正减少重复工作

判断标准：
- **值得提取**：同一模式出现 3 次以上，且每次都需要手动执行相似步骤
- **不值得提取**：只出现 1-2 次，或虽然模式相似但每次差异很大

### 2. 提取通用步骤

确认值得提取后，分析通用步骤：

- 列出每次执行的核心步骤
- 识别哪些步骤是每次都相同的（通用步骤）
- 识别哪些步骤每次都不同（可变部分）
- 将通用步骤按执行顺序排列
- 为每个步骤编写清晰的描述

### 3. 参数化可变部分

将可变部分提取为参数：

- 识别每个步骤中的可变部分
- 为每个可变部分定义参数名（使用 camelCase）
- 为每个参数定义类型和默认值
- 确保参数之间的依赖关系清晰
- 只参数化真正可变的部分，不要过度参数化

### 4. 编写 SKILL.md（含 YAML front matter）

按照标准格式编写 SKILL.md：

```yaml
---
id: skill-name          # 使用 kebab-case
version: 1
type: prompt
label: 中文标签
description: 简短描述
category: strategy
icon: icon-name
phase: phase-name
orderInPhase: N
---
```

正文包含：
- **概述**：Skill 的目的和核心原则
- **执行流程**：按步骤详细描述
- **铁律/规则**：必须做和禁止做
- **反模式**：常见错误和正确做法

### 5. 注册到 SkillRegistry

编写完 SKILL.md 后：

- 将 Skill 注册到 SkillRegistry
- 确保 Skill ID 与 YAML front matter 中的 id 一致
- 验证 Skill 可以被正确发现和加载
- 编写基本的测试用例验证 Skill 的执行流程

## 铁律/规则

### ✅ 必须做

- 新 Skill 必须有 YAML front matter
- 必须参数化可变部分
- 命名使用 kebab-case
- 至少出现 3 次重复再提取

### ❌ 禁止做

- 禁止创建只用于单次任务的 Skill
- 禁止过度参数化

## 反模式

### 反模式 1：过早抽象

**合理化借口**："这个模式以后肯定还会用到，先提取出来。"
**问题**：过早抽象可能导致 Skill 设计不符合实际需求，后续需要频繁修改甚至废弃。
**正确做法**：至少出现 3 次重复再提取，确保 Skill 设计基于真实需求。

### 反模式 2：过度参数化

**合理化借口**："多加几个参数，以后用起来更灵活。"
**问题**：过度参数化增加使用复杂度，大多数参数永远不会被用到，反而增加了理解和维护成本。
**正确做法**：保持简单，只参数化真正可变的部分。固定不变的步骤硬编码即可。

### 反模式 3：命名不规范

**合理化借口**："名字不重要，能用就行。"
**问题**：不规范的命名导致 Skill 难以发现和理解，增加团队协作成本。
**正确做法**：必须使用 kebab-case 命名（如 `compose-new-skill`），名称应简洁且能反映 Skill 的用途。

### 反模式 4：缺少 front matter

**合理化借口**："内容都在正文里了，front matter 是多余的。"
**问题**：缺少 front matter 的 Skill 无法被 SkillRegistry 正确索引和发现，也无法参与自动化流程。
**正确做法**：必须包含完整的 YAML front matter，包括 id、version、type、label、description、category、icon、phase、orderInPhase 等字段。