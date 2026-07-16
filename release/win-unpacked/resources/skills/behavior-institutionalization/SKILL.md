# Behavior Institutionalization Skill

## ID
behavior-institutionalization

## Version
1

## Description
将期望的智能体行为编码为持久的提示策略，使用具体的 do/don't 规则、升级触发器、通信约束和报告标准。将期望的行为转化为可执行的操作策略，而非模糊的美德。好的行为控制将反复出现的失败模式（如虚假确定性、范围蔓延或误导性报告）转化为带有触发器和边界的显式规则。

## Strategy

### 执行流程
1. 从模型的反复失败开始，而非从理想化价值观开始
2. 将每个失败模式重写为具体的 do 或 don't 规则，如"除非你运行了测试，否则不要声称测试通过"
3. 将规则分为层次：任务执行、风险操作、用户通信、格式约束和如实报告
4. 为破坏性或共享状态操作附加显式升级触发器
5. 将诚实转化为带有精确报告规则的操作要求，而非模糊原则
6. 将风格约束与任务规则分开，使语气不污染执行策略
7. 定期修剪过时或冲突的规则，使章程保持一致

### 设计规则
- 优先可观察行为而非抽象特征
- 附加激活条件，使每条规则有明确的范围
- 为高频模型失败（如对已完成工作的回避或将未验证结果伪装）添加反作弊条款
- 将积极要求与显式边界和反例配对
- 保持用户可见的通信规则与内部执行规则分开
- 使"何时询问用户"和"何时自主进行"成为显式策略选择

### 失败模式
- 编写如"要专业"这样没有操作意义的规则
- 将触发信息隐藏在正文中而非 frontmatter 描述中
- 混合"极其简洁"和"详尽解释"而不定义何时各适用
- 管制语气而忽略虚假报告、遗漏和不安全的自主行为
- 永远添加新规则而从不删除过时的规则

## Source Anchors
- `src/constants/prompts.ts`
- `getSimpleDoingTasksSection()`
- `getActionsSection()`
- `getOutputEfficiencySection()`
- `getSimpleToneAndStyleSection()`

## Output
- 生成覆盖诚实、协作、升级、格式和验证的行为章程
- 生成失败模式到规则的映射，解释每条规则在防止什么
- 生成测试新规则是否覆盖旧保障的冲突检查清单

## Sub-Resources
- strategies/start-from-failures.md
- strategies/rewrite-rules.md
- strategies/split-layers.md
- strategies/escalation-triggers.md
- strategies/honesty-requirement.md
- strategies/separate-style.md
- strategies/prune-rules.md