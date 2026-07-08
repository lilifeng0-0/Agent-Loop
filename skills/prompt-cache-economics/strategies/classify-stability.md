# 分类稳定性

## 来源
- 源码文件：src/constants/prompts.ts
- 关键函数：getSystemPrompt()（第444行起）中的章节排列顺序

## 核心逻辑
按稳定性分类提示内容，最稳定的材料靠前。源码中系统提示的章节顺序体现稳定性排序：1) 最稳定（身份+安全）：getSimpleIntroSection → getSimpleSystemSection → getSimpleDoingTasksSection → getActionsSection；2) 中等稳定（工具指导+风格）：getUsingYourToolsSection → getSimpleToneAndStyleSection → getOutputEfficiencySection；3) 动态（环境+会话）：SYSTEM_PROMPT_DYNAMIC_BOUNDARY 之后的所有内容。getSessionSpecificGuidanceSection() 包含运行时条件（hasAgentTool、isForkSubagentEnabled 等），必须放在边界后，否则 2^N 个 Blake2b 前缀哈希变体会碎片化缓存。

## 关键参数
- 稳定性排序: 身份 > 安全规则 > 行为策略 > 工具指导 > 风格 > 环境详情
- 边界位置: getOutputEfficiencySection 之后
- 运行时条件: hasAgentTool、isForkSubagentEnabled、areExplorePlanAgentsEnabled

## 失败模式
- 运行时条件放在边界前导致 2^N 哈希变体碎片化缓存
- 环境详情（CWD、日期）放在静态前缀中导致每次会话缓存未命中
- MCP 指令放在静态前缀中导致连接变化时缓存失效
