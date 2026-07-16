---
id: system-prompt
version: 1
type: prompt
label: 系统提示词
description: 管理系统提示词的构建和注入，根据上下文动态调整提示词内容。
category: strategy
icon: systemPrompt
strategiesDir: strategies
---

# System Prompt Skill

## ID
system-prompt

## Version
1

## Description
管理系统提示词的构建和注入，根据上下文动态调整提示词内容。

## Strategy

### 提示词构建顺序
1. 角色定义：Agent 的基本身份和能力描述
2. 上下文注入：工作目录、可用工具、环境信息
3. Skill 描述注入：将已加载 Skill 的描述注入系统提示词
4. 动态调整：根据任务类型和阶段调整提示词

### 参数
- maxPromptLength: 8000    # 系统提示词最大长度
- includeToolDescriptions: true  # 是否包含工具描述
- includeSkillDescriptions: true # 是否包含 Skill 描述
- includeEnvironmentInfo: true   # 是否包含环境信息

### Skill 描述格式
每个 Skill 的描述以如下格式注入：
```
## {SkillId} Strategy
{description}
```

### 动态调整规则
- 代码任务：强调工具使用规范
- 对话任务：强调回答质量
- 调试任务：强调错误分析能力

## Sub-Resources
- strategies/base-prompt.md
- strategies/context-injection.md
- strategies/dynamic-adjustment.md