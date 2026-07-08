# 分层规则

## 来源
- 源码文件：src/constants/prompts.ts
- 关键函数：getSystemPrompt()（第444行起）中的章节组织结构

## 核心逻辑
将规则分为层次，源码通过系统提示的章节顺序体现分层：1) 任务执行层（getSimpleDoingTasksSection）：核心工作流规则——不添加超出请求的功能、不创建不必要的文件、先读后改、注意安全漏洞；2) 风险操作层（getActionsSection）：破坏性和共享状态操作规则——确认不可逆操作、不使用破坏性捷径、调查未知状态；3) 用户通信层（getOutputEfficiencySection）：面向用户的报告和消息规则——直奔主题、聚焦决策和状态；4) 格式约束层（getSimpleToneAndStyleSection）：输出格式规则——不用emoji、引用格式、工具调用前不用冒号；5) 如实报告层（getSimpleDoingTasksSection ant-only）：诚实性和验证规则——如实报告结果、不压制失败。层间无循环依赖，高层规则优先于低层。

## 关键参数
- 层级顺序: 任务执行 > 风险操作 > 如实报告 > 用户通信 > 格式约束
- 层间优先级: 高层覆盖低层冲突
- ant-only 层: 如实报告和注释策略仅 ant 环境启用

## 失败模式
- 层间规则冲突未解决（如简洁要求 vs 诚实报告需要详述失败）
- ant-only 规则泄漏到外部用户环境
- 格式约束层规则覆盖安全规则
