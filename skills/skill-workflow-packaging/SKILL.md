# Skill Workflow Packaging Skill

## ID
skill-workflow-packaging

## Version
1

## Description
将可重用工作流打包为可发现的技能，具有命令元数据、调用合约、字符预算列表、分叉执行和 MCP 源技能合并。将技能视为受控的工作流包，而非仅仅是一个 markdown 文档。它必须是可发现的、可触发的、为列表预算的、需要时可隔离的，并在转录中清晰表示。

## Strategy

### 执行流程
1. 首先定义命令身份：名称、描述、whenToUse、别名以及用户是否可以直接调用它
2. 对列表文本设置硬限制，使技能发现保持足够便宜以保留在主提示中
3. 当请求明确匹配技能时，使技能调用成为阻塞要求
4. 小心合并本地技能和 MCP 技能，但过滤掉不是真正技能的普通 MCP 提示
5. 根据隔离、token 预算和工作流复杂性在行内和分叉执行之间选择
6. 对于分叉技能，显式准备上下文、流式传输进度并将结果记录回转录
7. 跟踪使用、发现来源和执行上下文，使排名和推荐可以稍后改进
8. 当技能已加载或已在运行时防止重复调用

### 设计规则
- 将 whenToUse 写为高信号触发语言，而非通用营销文案
- 倾向于保留匹配质量的简短列表描述，而非浪费零轮预算的长描述
- 保持调用语义显式，使模型不会提及技能而不调用它
- 给分叉技能自己的 token 预算和消息收集，使它们不污染主推理路径
- 为插件和市集技能保留命名空间以避免冲突
- 在技能注入时添加转录标记，使递归重入可以被干净地阻止

### 失败模式
- 编写从不可靠触发的模糊 whenToUse
- 让技能描述增长直到列表成本超过任务本身
- 在散文中提及技能但从不调用 Skill 工具
- 将原始 MCP 提示暴露为技能
- 运行分叉技能而没有进度或结果报告，使调用者处于黑盒中

## Source Anchors
- `src/tools/SkillTool/SkillTool.ts`
- `src/tools/SkillTool/prompt.ts`

## Output
- 生成包含名称、描述、whenToUse 和执行模式的技能命令合约
- 生成解释截断和排序的列表预算策略
- 生成说明技能何时应行内运行和何时应在隔离子智能体中运行的分叉标准

## Sub-Resources
- strategies/define-identity.md
- strategies/listing-budget.md
- strategies/blocking-invocation.md
- strategies/merge-skills.md
- strategies/execution-mode.md
- strategies/forked-execution.md
- strategies/track-usage.md
- strategies/prevent-duplicates.md