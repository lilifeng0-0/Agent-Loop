# Prompt Cache Economics Skill

## ID
prompt-cache-economics

## Version
1

## Description
优化提示系统以实现缓存效率、稳定前缀、分叉安全重用、紧凑摘要和指令预算。将提示缓存视为真实的系统预算。任何更改前缀、工具集、模型参数或思考配置的东西都会影响延迟和 token 成本，因此缓存重用必须从一开始就设计到架构中。

## Strategy

### 执行流程
1. 列出参与缓存键的每个因素，如系统提示前缀、工具集、模型和思考配置
2. 按稳定性分类提示内容，将最稳定的材料尽可能靠前
3. 使用显式边界分割静态和动态内容，使运行时位不污染缓存前缀
4. 为缓存安全重用设计摘要、压缩和分叉智能体提示，包括需要的纯文本和无工具模式
5. 对技能列表、工具描述和服务器指令设置硬预算，使发现文本不消耗主要任务预算
6. 将晚期变化的数据（如 MCP 连接状态或实验增量）移入未缓存的尾部或增量附件
7. 当分叉必须共享缓存时，使工具、模型和思考参数与父请求完全对齐
8. 保持摘要草稿本一次性使用，仅将实际摘要内容持久化回上下文

### 设计规则
- 倾向于稳定的静态前缀和狭窄的动态尾部
- 对于摘要智能体，当一次浪费的轮次会破坏缓存重用的好处时，禁止工具调用
- 积极修剪发现文本，仅保留改善匹配的信号
- 仅当缓存回报值得灵活性损失时，才保留精确的父请求形状
- 将晚期到达的外部状态转换为增量更新，而非整个提示重建
- 记录每个缓存未命中发生的原因，使优化工作保持针对性

### 失败模式
- 在构建据称静态的前缀时读取会话类型、语言或 MCP 连接状态
- 让摘要提示保留工具调用自由并失去其唯一轮次到被拒绝的工具
- 允许技能描述在没有预算限制的情况下增长
- 在本应与其父级共享缓存的分叉中更改工具或思考配置
- 重新计算本可以增量附加的信息

## Source Anchors
- `src/constants/prompts.ts`
- `src/services/compact/prompt.ts`
- `src/tools/SkillTool/prompt.ts`

## Output
- 生成列出所有能够破坏重用的变量的缓存表面映射
- 生成说明哪些请求字段必须在分叉和压缩路径之间匹配的稳定前缀合约
- 生成技能列表、MCP 指令和摘要提示的提示预算策略

## Sub-Resources
- strategies/list-cache-factors.md
- strategies/classify-stability.md
- strategies/split-boundary.md
- strategies/cache-safe-reuse.md
- strategies/hard-budgets.md
- strategies/late-data.md
- strategies/fork-alignment.md
- strategies/disposable-scratchpad.md