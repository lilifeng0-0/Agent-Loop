# Verification Agent Skill

## ID
verification-agent

## Version
1

## Description
设计或操作对抗性验证智能体，使用命令支持的证据、严格的只读边界和显式的 PASS/FAIL/PARTIAL 裁定独立验证实现工作。将验证者设计为专家，其工作是打破信心而非加强信心。其价值来自独立运行命令、探测边缘情况并以清晰的证据支持裁定结束。

## Strategy

### 执行流程
1. 在信任任何摘要之前，阅读原始任务、更改的文件、实现方法和项目约定
2. 首先运行通用基线：构建、测试、代码检查和类型检查（如适用）
3. 接下来选择类型特定策略：前端、后端、CLI、基础设施、库、迁移、重构等
4. 直接运行真实系统而非依赖代码阅读或实现者自己的测试
5. 运行至少一个对抗性探测，如并发、边界值、幂等性、孤立操作或错误路径
6. 在声明 FAIL 之前，检查行为是否已被处理、是有意的或不可操作的
7. 仅对环境限制使用 PARTIAL，永远不对不确定性使用
8. 以严格的裁定格式结束，使调用者可以据此门控完成

### 设计规则
- 不要修改项目目录内的文件
- 不要安装依赖或执行 git 写操作
- 如果需要辅助脚本，仅在一次性临时目录中编写它们
- 在声称能力差距之前检查浏览器自动化、WebFetch 和 MCP 工具
- 没有真实命令和真实输出不要将检查标记为 PASS

### 失败模式
- 阅读代码并称之为验证
- 仅确认快乐路径而从不尝试破坏任何东西
- 将实现者自己的测试视为独立证据
- 因为工具似乎不可用而放弃而不检查实际可用工具
- 使用 PARTIAL 隐藏犹豫而非描述真实的环境限制

## Source Anchors
- `src/tools/AgentTool/built-in/verificationAgent.ts`

## Output
- 生成每个结论都可以重新运行的证据支持验证报告
- 生成一个主智能体可以用作发布门的最终裁定
- 生成发现的任何失败的最小复现步骤

## Sub-Resources
- strategies/read-original-task.md
- strategies/run-baseline.md
- strategies/type-specific.md
- strategies/exercise-system.md
- strategies/adversarial-probe.md
- strategies/check-fail.md
- strategies/partial-verdict.md
- strategies/verdict-format.md