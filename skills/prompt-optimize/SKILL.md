---
id: prompt-optimize
version: 2
type: prompt
label: 提示词优化
description: 基于 Anthropic 提示工程交互式教程的方法论，系统化地分析、诊断和优化提示词。通过优先级驱动的诊断协议定位问题根因，按单变量修改原则迭代优化，输出优化后提示词及诊断报告。
category: strategy
icon: promptOptimize
strategiesDir: strategies
sectionOrder:
  - diagnosis-protocol
  - basic-structure
  - clarity-directness
  - role-prompting
  - data-separation
  - output-formatting
  - step-by-step
  - few-shot
  - anti-hallucination
  - complex-prompts
  - chaining
---

# Prompt Optimize Skill

## ID
prompt-optimize

## Version
2

## Description
基于 Anthropic 提示工程交互式教程的方法论，系统化地分析、诊断和优化提示词。通过优先级驱动的诊断协议定位问题根因，按单变量修改原则迭代优化，输出优化后提示词及诊断报告。

## Strategy

### 执行流程
1. 接收待优化提示词，识别其结构要素（system prompt / user message / 数据 / 指令 / 示例 / 格式要求）
2. 对照诊断协议（`strategies/diagnosis-protocol.md`）定位问题类型和根因
3. 按优先级选择对应策略（防幻觉 > 推理错误 > 格式不符 > 内容遗漏 > 数据混淆 > 风格不当 > 不一致 > 过度输出）
4. 单变量修改，基线对比，迭代优化——每次只改一个要素，观察效果后再决定下一步
5. 输出优化后提示词 + 诊断报告 + 对比说明

### 设计规则
- **单变量修改**：每次只改一个要素，观察效果后再决定下一步，避免多变量同时修改导致无法归因
- **先诊断后修改**：不凭直觉修改，先按诊断协议系统化诊断，明确问题类型和根因后再选择策略
- **优先级驱动**：幻觉 > 推理错误 > 格式不符 > 内容遗漏 > 数据混淆 > 风格不当 > 不一致 > 过度输出——高优先级问题必须先解决
- **基线对比**：修改前建立3次基线输出，修改后对比差异，确认优化有效而非随机波动

### 失败模式
- **过度优化**：追求完美导致提示词过于复杂，反而降低模型遵循能力
- **过度链化**：简单任务也拆成多步链式调用，增加延迟和出错概率
- **示例偏差**：示例只覆盖一种类型，模型无法泛化到其他情况
- **角色冲突**：system prompt 和 user message 中设置矛盾角色，模型行为不可预测
- **顺序偏见**：选项顺序影响模型选择，未调换顺序验证结果稳定性

## Source Anchors
- `src/skills/markdown-strategy-skill.ts`（策略解析器）
- `src/tools/skill-tool.ts`（技能调用工具）

## Output
- 优化后的完整提示词
- 诊断报告（问题类型、原因、对应策略、修改记录）
- 优化前后对比说明（每项修改的依据和预期效果）

## Sub-Resources
- strategies/basic-structure.md
- strategies/clarity-directness.md
- strategies/role-prompting.md
- strategies/data-separation.md
- strategies/output-formatting.md
- strategies/step-by-step.md
- strategies/few-shot.md
- strategies/anti-hallucination.md
- strategies/complex-prompts.md
- strategies/chaining.md
- strategies/diagnosis-protocol.md