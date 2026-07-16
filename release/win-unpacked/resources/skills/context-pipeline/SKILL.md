---
id: context-pipeline
version: 1
type: script
script: manage.py
runtime: python3
timeout: 15000
phase: preprocess
orderInPhase: 0
category: strategy
label: 上下文管理管道
description: 四层渐进式上下文管理管道（Snip→Microcompact→Collapse→Autocompact），自动根据上下文压力选择压缩策略
icon: layers
fields:
  - key: snipThreshold
    label: Snip 触发阈值
    type: slider
    defaultValue: 0.5
    min: 0.3
    max: 0.8
    step: 0.1
    description: 上下文使用率超过此值时触发 Snip（裁剪旧消息）
  - key: microcompactThreshold
    label: Microcompact 触发阈值
    type: slider
    defaultValue: 0.6
    min: 0.4
    max: 0.8
    step: 0.1
    description: 上下文使用率超过此值时触发 Microcompact（缓存编辑）
  - key: collapseThreshold
    label: Collapse 触发阈值
    type: slider
    defaultValue: 0.75
    min: 0.5
    max: 0.9
    step: 0.05
    description: 上下文使用率超过此值时触发 Context Collapse（消息分组折叠）
  - key: autocompactThreshold
    label: Autocompact 触发阈值
    type: slider
    defaultValue: 0.85
    min: 0.7
    max: 0.95
    step: 0.05
    description: 上下文使用率超过此值时触发 Autocompact（LLM 摘要压缩）
---

# 上下文管理管道

## ID
context-pipeline

## Version
1

## Description
四层渐进式上下文管理管道（Snip→Microcompact→Collapse→Autocompact），自动根据上下文压力选择压缩策略。作为 preprocess 阶段的策略执行器，在对话上下文接近模型限制时逐步升级压缩力度，从零成本的裁剪到 LLM 摘要压缩，确保上下文窗口始终在安全范围内。

## Strategy

### 四层渐进式管道

**层1：Snip — 裁剪旧消息**
- 触发条件：usage_ratio > snipThreshold（默认 0.5）
- 根据使用率决定裁剪比例：
  - 0.5-0.6: 裁剪 1/8 旧消息
  - 0.6-0.8: 裁剪 1/4 旧消息
  - 0.8+: 裁剪 1/3 旧消息
- 零成本操作，仅移除最早的用户/助手消息对

**层2：Microcompact — 缓存编辑**
- 触发条件：usage_ratio > microcompactThreshold（默认 0.6）
- 查找超过 5 轮的工具结果消息，标记为可删除
- 返回 deletions 列表（消息索引），由 agent-loop 执行删除
- 零 API 调用成本

**层3：Context Collapse — 消息分组折叠**
- 触发条件：usage_ratio > collapseThreshold（默认 0.75）
- 将连续 3 条以上的纯文本 assistant 消息合并为一组
- 返回 collapse_groups 列表，由 agent-loop 执行折叠
- 零 API 调用成本

**层4：Autocompact — LLM 摘要压缩**
- 触发条件：usage_ratio > autocompactThreshold（默认 0.85）
- 返回 autocompact 动作（实际 LLM 调用由 agent-loop.ts 处理）
- 指定保留最近 5 轮对话、最近 3 个编辑的文件
- 需要 1 次 LLM 调用

### 工具结果预算
- usage_ratio < 0.5: 无限制
- 0.5-0.85: 最多 50K token
- 0.85+: 最多 20K token

### 执行流程
1. 从 stdin 读取 JSON 上下文，提取 messages、tokenUsage、modelConfig、params
2. 计算上下文使用率（promptTokens / maxTokens）
3. 按阈值从低到高依次检查四层管道触发条件
4. 收集所有触发的压缩动作，生成 compactionActions 列表
5. 计算工具结果预算
6. 输出 EnforcementOutput 格式的 JSON 到 stdout

### 设计规则
- 便宜先跑，昂贵后跑——零成本操作优先于 LLM 调用
- 每层管道独立触发，可同时激活多层
- 裁剪比例随使用率递增，压力越大裁剪越激进
- 工具结果预算与使用率负相关，高压力时限制更严格
- Autocompact 仅在极端压力下触发，保留最近对话上下文

### 失败模式
- 阈值配置不当导致过早或过晚触发压缩
- 裁剪比例过高导致关键上下文丢失
- Microcompact 误删仍在使用的工具结果
- Collapse 折叠了包含重要指令的助手消息
- Autocompact 在 LLM 不可用时无法执行
- 工具结果预算过低导致工具输出被截断

## Source Anchors
- `skills/compression/SKILL.md`（压缩策略定义）
- `skills/cache-guard/SKILL.md`（缓存经济学守卫）
- `skills/prompt-cache-economics/SKILL.md`（缓存表面映射）

## Output
- EnforcementOutput JSON：包含 decision（pass/modify）、compactionActions、toolResultBudget、usageRatio

## Sub-Resources
- compact.py（辅助计算模块）