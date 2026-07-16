---
id: prompt-assembly-architecture
version: 1
type: prompt
label: 提示词组装架构
description: 设计、审查或重构具有静态和动态提示边界、节注册表、缓存感知组合、功能门控覆盖和会话特定指令注入的提示组装系统。
category: strategy
icon: promptAssembly
strategiesDir: strategies
sectionOrder:
  - section-intro
  - section-system
  - section-doing-tasks
  - section-using-tools
  - section-actions
  - section-output-efficiency
  - section-tone-style
  - section-scratchpad
  - section-session-guidance
  - section-proactive
  - section-mcp-instructions
  - section-env-info
---

# Prompt Assembly Architecture Skill

## ID
prompt-assembly-architecture

## Version
1

## Description
设计、审查或重构具有静态和动态提示边界、节注册表、缓存感知组合、功能门控覆盖和会话特定指令注入的提示组装系统。将提示构造视为管道而非临时字符串拼接。保持长期存在的静态前缀稳定，晚期注入易变部分，并使缓存行为成为显式设计关注点。

## Strategy

### 执行流程
1. 清点每个提示成分并将其分类为跨会话稳定或每轮易变
2. 将身份框架、基线行为、安全规则和通用格式保持在静态区域
3. 将语言偏好、环境详情、技能发现、MCP 指令、内存、草稿本和 token 预算移入动态区域
4. 添加显式边界标记，使缓存层、调试工具和 API 层都在同一点分割
5. 通过注册表或解析器管理动态部分，而非分散的字符串追加
6. 将任何可以更改前缀哈希的运行时功能门放在边界之后，或惰性解析它
7. 将提示部分作为数组返回，仅在最后连接它们，使测试、过滤和差异保持简单
8. 为部分分配稳定 ID，以便可以跟踪回归、缓存未命中和部分级更改

### 设计规则
- 保持静态前缀尽可能长和稳定
- 分离身份框架、行为策略和工具指导，而非让它们重叠
- 将运行时可变性视为一等风险源，而非实现细节
- 晚期注入 MCP、技能和实验特定指令，使晚期连接不会破坏缓存前缀
- 将每个可重用规则保持在一个地方，使部分不会随时间漂移
- 记录每个动态部分依赖的输入，使缓存未命中可解释

### 失败模式
- 在构建静态前缀时读取运行时状态
- 先生成一个巨大的字符串然后尝试分割或修剪它
- 让功能门在据称稳定的前缀内乘增提示变体
- 从多个助手追加语气或格式规则直到它们冲突
- 即使没有变化，也在每轮重新计算 MCP 或技能指令

## Source Anchors
- `src/constants/prompts.ts`
- `SYSTEM_PROMPT_DYNAMIC_BOUNDARY`
- `getSessionSpecificGuidanceSection()`
- `getSystemPrompt()`

## Output
- 生成包含每个块的来源、稳定性和缓存所有权的节映射
- 生成说明哪些条件必须留在动态区域的边界检查清单
- 生成将配置加环境映射到节数组和最终提示的最小提示构建器

## Sub-Resources
- strategies/inventory-ingredients.md
- strategies/static-zone.md
- strategies/dynamic-zone.md
- strategies/boundary-marker.md
- strategies/registry-resolver.md
- strategies/feature-gate.md
- strategies/section-array.md
- strategies/stable-ids.md