---
id: loop-guard
version: 1
type: script
script: detect.py
runtime: python3
timeout: 10000
phase: security
orderInPhase: 3
category: strategy
label: 循环检测守卫
description: 多模式循环检测与自动阻止，覆盖精确重复、同类失败、无进展、文本重复四种模式
icon: arrow-counterclockwise
fields:
  - key: sameCallThreshold
    label: 精确重复阈值
    type: slider
    defaultValue: 3
    min: 2
    max: 10
    step: 1
    unit: 次
    description: 同一工具+相同参数连续调用多少次后触发阻止
  - key: sameToolThreshold
    label: 同类失败阈值
    type: slider
    defaultValue: 5
    min: 2
    max: 10
    step: 1
    unit: 次
    description: 同一工具连续失败多少次后触发警告
  - key: noProgressThreshold
    label: 无进展阈值
    type: slider
    defaultValue: 3
    min: 2
    max: 5
    step: 1
    unit: 次
    description: 幂等工具返回相同结果多少次后触发阻止
  - key: textRepeatThreshold
    label: 文本重复率阈值
    type: slider
    defaultValue: 0.8
    min: 0.5
    max: 1.0
    step: 0.1
    description: 输出文本 n-gram 重复率超过此值时触发警告
---

# 循环检测守卫

## ID
loop-guard

## Version
1

## Description
多模式循环检测与自动阻止，覆盖精确重复、同类失败、无进展、文本重复四种模式。作为 security 阶段的守门人，在 Agent Loop 陷入重复调用时及时干预，避免资源浪费和死循环。

## Strategy

### 执行流程
1. 从 stdin 读取 JSON 上下文，提取 toolCalls、callHistory、recentOutputs 和 params
2. 对每个待执行的工具调用依次执行四种检测模式：
   - **精确重复检测**：计算工具调用签名（工具名 + 参数 MD5），检查最近 N 次调用历史中相同签名的次数，超过 sameCallThreshold → decision: 'deny'
   - **同类失败检测**：统计同一工具名在最近 N 次调用中的失败次数，超过 sameToolThreshold → decision: 'modify'（注入警告）
   - **无进展检测**：仅对幂等工具（read, glob, grep, list）检测，比较最近 N 次同一工具的返回结果，结果完全相同 → decision: 'deny'
   - **文本重复检测**：对最近的文本输出计算 4-gram 重复率，超过 textRepeatThreshold → decision: 'modify'（注入警告）
3. 汇总所有检测结果，输出 EnforcementOutput 格式的 JSON 到 stdout

### 设计规则
- 精确重复是最高优先级，直接阻止而非警告——相同调用反复出现毫无意义
- 同类失败仅注入警告而非阻止——失败可能是暂时的，但需要提醒 Agent 改变策略
- 无进展检测仅适用于幂等工具——写操作即使结果相同也不构成循环
- 文本重复检测使用 n-gram 而非精确匹配——捕捉语义层面的重复模式
- 四种模式独立运行，结果按优先级合并：deny > modify > allow

### 失败模式
- 仅依赖精确匹配而忽略语义重复，导致换参数不换逻辑的循环漏检
- 对非幂等工具做无进展检测，误阻止合法的重复写入操作
- 文本重复阈值设置过低，正常的长文本输出被误判为重复
- 同类失败阈值设置过高，Agent 在反复失败中浪费大量轮次
- 未考虑调用历史为空的边界情况

## Source Anchors
- `skills/permission/SKILL.md`（权限决策模式参考）
- `skills/error-recovery/SKILL.md`（错误恢复策略参考）
- `skills/cache-guard/SKILL.md`（脚本 Skill 实现模式参考）

## Output
- EnforcementOutput JSON：包含 decision（allow/deny/modify）、reason、blockedItems、modifiedData

## Sub-Resources
- strategies/exact-repeat.md
- strategies/same-tool-failure.md
- strategies/no-progress.md
- strategies/text-repeat.md