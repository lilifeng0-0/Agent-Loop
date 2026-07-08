---
id: cache-guard
version: 1
type: script
script: enforce.py
runtime: python3
timeout: 15000
phase: preprocess
orderInPhase: -1
category: strategy
label: 缓存经济学守卫
description: 强制执行系统提示词字节级缓存稳定性，非压缩触发时自动回滚到缓存版本
icon: shield
fields:
  - key: strictMode
    label: 严格模式
    type: toggle
    defaultValue: true
    description: 开启后，任何非压缩触发的系统提示词变化都会被阻止
  - key: allowDynamicTail
    label: 允许动态尾部
    type: toggle
    defaultValue: true
    description: 允许系统提示词动态区域（边界标记之后）变化
---

# 缓存经济学守卫

## ID
cache-guard

## Version
1

## Description
强制执行系统提示词字节级缓存稳定性。在对话生命周期内，系统提示词前缀必须保持哈希不变；任何非压缩触发的变化都会被拦截并回滚到缓存版本。作为 preprocess 阶段的守门人，确保缓存经济学规则不被意外违反。

## Strategy

### 执行流程
1. 从 stdin 读取 JSON 上下文，提取 sessionId、turnIndex、systemPrompt、params
2. 首轮（turnIndex === 0）：计算 system prompt 的 SHA-256 哈希，连同前 1000 字符前缀一起写入缓存文件 `~/.skill-canvas/cache/prompt-store/{sessionId}.json`
3. 非首轮：计算当前 system prompt 哈希，与缓存比较
4. 哈希相同 → 放行（decision: 'pass'）
5. 哈希不同时：
   - 检查是否是压缩触发（params.triggeredByCompaction === true）→ 允许并更新缓存
   - 检查是否仅动态尾部变化（allowDynamicTail 开启且 SYSTEM_PROMPT_DYNAMIC_BOUNDARY 之后内容变化）→ 允许
   - 其他情况 → 返回 decision: 'modify'，用缓存的 prompt 替换当前 prompt
6. 输出 EnforcementOutput 格式的 JSON 到 stdout

### 设计规则
- 缓存稳定性优先于一切便利性——系统提示词前缀在对话生命周期内不可变
- 压缩是唯一合法的缓存前缀变更触发器
- 动态尾部通过显式边界标记隔离，边界之前的内容受缓存保护
- 时间戳只精确到日期，保证跨轮缓存比较的一致性
- 严格模式下任何非压缩触发的变化都被阻止，宽松模式下仅保护静态前缀区域
- 缓存文件按 sessionId 隔离，不同会话互不干扰

### 失败模式
- 在对话中途修改系统提示词静态前缀，破坏字节级缓存命中
- 未标记动态边界，导致动态内容污染缓存前缀
- 压缩触发时未更新缓存，导致后续轮次误判为非法变更
- strictMode 关闭但未正确识别动态边界，漏放非法变更
- 缓存文件损坏或丢失，导致首轮之后的轮次无法比较
- 时间戳精度过高导致同一对话内缓存不一致

## Source Anchors
- `skills/hermes-agent/SKILL.md`（缓存经济学规则定义）
- `skills/prompt-cache-economics/SKILL.md`（缓存表面映射与稳定前缀合约）
- `skills/compression/SKILL.md`（压缩触发机制）

## Output
- EnforcementOutput JSON：包含 decision（pass/modify）、缓存的 prompt（modify 时）、变更原因说明
- 缓存文件：`~/.skill-canvas/cache/prompt-store/{sessionId}.json`

## Sub-Resources
- strategies/hash-comparison.md
- strategies/dynamic-boundary.md
- strategies/compaction-exception.md