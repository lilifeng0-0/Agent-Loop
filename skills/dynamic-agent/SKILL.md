---
id: dynamic-agent
version: 1
type: prompt
label: Dynamic Agent
description: 从远程仓库下载并管理动态 Agent 角色，支持格式适配和定时更新检查
category: function
phase: collaboration
orderInPhase: 1
---

## ID
dynamic-agent

## Version
1

## Description
Dynamic Agent Skill 从 GitHub 仓库下载预定义的 Agent 角色，
将它们适配为 skill-canvas 的 AgentDefinition 格式，注册到 AgentDefinitionRegistry 中，
使得 LLM 在需要子 Agent 时可以自主选择最匹配的角色。

### 功能
1. 从远程仓库下载 Agent 角色文件
2. 将 agency-agents 格式（YAML frontmatter + Markdown）适配为 AgentDefinition
3. 每次服务启动时检查是否有更新
4. 下载的角色保存在 skills/dynamic-agent/agents/ 目录下

### 来源仓库
- 默认源：`https://github.com/msitarzewski/agency-agents`
- 更新检查间隔：默认 24 小时（可配置）

### 角色适配规则
| agency-agents 字段 | → AgentDefinition 字段 | 说明 |
|---|---|---|
| name | name | 直接映射 |
| description | description | 直接映射 |
| model | model | 直接映射 |
| tools | tools | 转换为小写格式 |
| (正文) | promptExtension | 正文作为角色提示词 |
| (自动生成) | agentType | 从文件名生成 kebab-case ID |
| (自动生成) | permissionMode | 默认 readonly |
| (自动生成) | color | 根据角色类别自动分配 |
| (自动生成) | effort | 默认 medium |

## Sub-Resources
无
