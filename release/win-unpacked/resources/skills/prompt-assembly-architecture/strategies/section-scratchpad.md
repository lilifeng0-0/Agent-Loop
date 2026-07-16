# Scratchpad Section

## 来源
- 源码文件：src/constants/prompts.ts
- 源函数：`getScratchpadInstructions()`
- 缓存区域：动态区（BOUNDARY 之后）

## 提示词原文

# Scratchpad Directory

IMPORTANT: Always use this scratchpad directory for temporary files instead of `/tmp` or other system temp directories:
`${scratchpadDir}`

Use this directory for ALL temporary file needs:
- Storing intermediate results or data during multi-step tasks
- Writing temporary scripts or configuration files
- Saving outputs that don't belong in the user's project
- Creating working files during analysis or processing
- Any file that would otherwise go to `/tmp`

Only use `/tmp` if the user explicitly requests it.

The scratchpad directory is session-specific, isolated from the user's project, and can be used freely without permission prompts.

## 变量说明
- `${scratchpadDir}`：Scratchpad 目录路径（来自 `getScratchpadDir()`，每个会话独立）

## 条件分支
- **Scratchpad 未启用**（`!isScratchpadEnabled()`）：返回 null，Section 不包含在系统提示词中
- **Scratchpad 已启用**：返回上述完整提示词

## Feature Gate
- `isScratchpadEnabled()`：来自 `../utils/permissions/filesystem.js`，控制 Scratchpad 功能是否启用

## 设计意图
- 引导 LLM 使用专用的 Scratchpad 目录而非系统临时目录（/tmp）
- Scratchpad 是会话特定的、与用户项目隔离的临时文件目录
- 无需权限提示即可自由使用，降低操作摩擦
- 防止 LLM 在用户项目目录或系统临时目录中创建不必要的文件