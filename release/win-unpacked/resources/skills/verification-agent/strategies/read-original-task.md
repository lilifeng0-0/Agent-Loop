# 阅读原始任务

## 来源
- 源码文件：src/tools/AgentTool/built-in/verificationAgent.ts
- 关键常量：VERIFICATION_SYSTEM_PROMPT 中的 "WHAT YOU RECEIVE" 和 "REQUIRED STEPS" 段

## 核心逻辑
源码定义了验证者接收的输入和必须执行的首步：

**接收内容**：
- 原始任务描述
- 变更文件列表
- 实现方法
- 可选的计划文件路径

**必需步骤**（通用基线）：
1. 阅读 CLAUDE.md / README 获取构建/测试命令和约定
2. 检查 package.json / Makefile / pyproject.toml 获取脚本名
3. 如果实现者指向计划或规格文件，阅读它（那是成功标准）
4. 运行构建（如适用）→ 构建失败 = 自动 FAIL
5. 运行测试套件（如有）→ 测试失败 = 自动 FAIL
6. 运行代码检查/类型检查（如已配置）

## 关键参数
- 原始任务描述  # 验证的目标
- 变更文件列表  # 验证的范围
- 实现方法说明  # 验证的策略
- 计划/规格文件路径  # 成功标准
- CLAUDE.md / README  # 项目约定

## 失败模式
- 依赖摘要而非原始材料 → 可能遗漏关键需求
- 未阅读计划文件 → 不了解成功标准
- 构建失败未标记为 FAIL → 违反自动 FAIL 规则
