# Context Hygiene System Skill

## ID
context-hygiene-system

## Version
1

## Description
通过附件过滤、工具结果预算、snip 和 microcompact 传递、上下文折叠、autocompact、反应性恢复和排队命令卫生来保持长时间运行的智能体对话健康。上下文卫生不仅仅是窗口满时进行摘要，它是一个持续清洁系统，预算工具输出、修剪冗余历史、策略性压缩、从溢出中恢复，并保持附件和排队命令的稳定顺序。

## Strategy

### 执行流程
1. 每轮开始时进行内存和技能发现预取，使等待时间隐藏在模型流式传输之后
2. 早期应用工具结果预算，在需要时用过大的结果替换为持久化引用
3. 按照深思熟虑的顺序运行 snip、microcompact、context collapse 和 autocompact，而不是自由混合它们
4. 当压缩成功时，从新状态重建任务预算跟踪、轮次跟踪和压缩后消息
5. 保留 prompt-too-long、媒体溢出和 max-output 错误，直到恢复路径已尝试
6. 使用 context-collapse 排水和反应性压缩作为结构化恢复步骤，在上游暴露失败之前
7. 在轮次结束时，收集工具使用摘要、内存附件、技能附件和排队命令，同时去重
8. 如果能力发生变化，在轮次后刷新工具池，使下一次迭代看到正确的工具表面

### 设计规则
- 优先保留最近的高粒度上下文，而非将所有内容折叠为一个粗略摘要
- 给每个压缩层一个独特的工作：snip 移除冗余，microcompact 局部缩小，collapse 投射更轻的视图，autocompact 全局摘要
- 将恢复路径视为状态机，使中间错误不会过早泄漏
- 跨压缩边界保持任务预算会计连续
- 快照附件和排队命令，使同轮次变异不会创建竞争条件
- 允许摘要提示使用一次性分析块，而只有摘要内容返回到上下文

### 失败模式
- 在恢复尝试之前暴露中间错误
- 压缩后重用过时的 token 计数并使下一轮的决策错误
- 让大型工具结果在没有早期预算的情况下淹没提示
- 以错误顺序运行压缩层并丢失更便宜机制可以保留的细节
- 实时读取排队命令而非从快照读取，创建竞争性轮次行为

## Source Anchors
- `src/query.ts`
- `src/services/compact/`
- `src/services/contextCollapse/`

## Output
- 生成显示模型采样前每个卫生传递的上下文管道图
- 生成溢出、413 和 max-output 条件的恢复阶梯
- 生成定义什么进入上下文、什么延迟和什么去重的附件和队列策略

## Sub-Resources
- strategies/prefetch.md
- strategies/budget-results.md
- strategies/compaction-order.md
- strategies/rebuild-tracking.md
- strategies/withhold-errors.md
- strategies/structured-recovery.md
- strategies/collect-dedup.md
- strategies/refresh-tool-pool.md