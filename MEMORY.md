# Skill Canvas 项目级记忆文件

> **注意区分**：本文件（项目根目录 `MEMORY.md`）与 `.skill-canvas/memory/<agentType>/MEMORY.md` 是**两套独立的记忆系统**。
>
> | 文件 | 管理模块 | 作用域 | 说明 |
> |------|---------|--------|------|
> | 本文件（`<cwd>/MEMORY.md`） | MemoryExtractor + MemoryReader | 项目级（session/project） | 从对话中自动提取的扁平化记忆日志，按时间追加写入 |
> | `.skill-canvas/memory/*/MEMORY.md` | AgentMemory | Agent 级（user/project/local） | 每个 Agent 类型独立维护的三级作用域记忆 |
>
> **不要手动编辑本文件**——它由系统自动维护。

---

## 格式说明

本文件由 `extract-memories.ts`（MemoryExtractor）自动追加写入，每条记忆格式：

```
## 记忆提取 (<ISO 时间戳>)

- **类别**: 内容
```

类别包括：用户偏好、项目约定、决策、修复、代码修改、配置变更、技术选型

MemoryReader（`memory-reader.ts`）会从 CWD 向上遍历查找本文件，将内容注入 Agent Loop 上下文。

---

## 用户偏好

## 项目约定

## 重要决策

## 修复记录

## 代码修改

## 配置变更

## 技术选型


## 记忆提取 (2026-07-07 02:55:49.622)

- **配置变更**: 或下载任何具体的 Agent 角色实例

- **配置变更**: 远程仓库，可手动拉取或查看已下载的角色列表

- **技术选型**: 了 `agent` 工具的 `list-agents` 操作来获取可用 Agent 类型列表，但工具返回的结果中**未列出具体的 Dynamic Agent 角色**


## 记忆提取 (2026-07-07 03:24:57.852)

- **配置变更**: 仓库** — 查看 `dynamic-agent` 技能所指向的远程仓库地址，确认其中定义的角色列表


## 记忆提取 (2026-07-07 18:48:50.271)

- **配置变更**: 构建的智能助手实例。有什么我可以帮您的吗？
