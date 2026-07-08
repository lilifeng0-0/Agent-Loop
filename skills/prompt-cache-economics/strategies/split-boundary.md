# 分割边界

## 来源
- 源码文件：src/constants/prompts.ts、src/utils/api.ts
- 关键函数：SYSTEM_PROMPT_DYNAMIC_BOUNDARY 常量（第114行）、splitSysPromptPrefix()

## 核心逻辑
使用显式边界分割静态和动态内容。SYSTEM_PROMPT_DYNAMIC_BOUNDARY = '__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__' 是边界标记，位于 getOutputEfficiencySection() 之后。splitSysPromptPrefix() 的三种模式：1) MCP 工具存在时（skipGlobalCacheForSystemPrompt=true）：过滤边界标记，返回 attribution header(null) + prefix(org) + 其余(org)，无全局缓存；2) 全局缓存模式且找到边界：attribution header(null) + prefix(null) + 静态内容(global) + 动态内容(null)；3) 默认模式（3P 或边界缺失）：attribution header(null) + prefix(org) + 其余(org)。边界前的内容必须完全静态，运行时状态不能出现在边界前。

## 关键参数
- SYSTEM_PROMPT_DYNAMIC_BOUNDARY: '__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__'  # 边界标记
- boundaryIndex: number  # 边界在系统提示数组中的位置
- shouldUseGlobalCacheScope: boolean  # 全局缓存特性开关
- skipGlobalCacheForSystemPrompt: boolean  # MCP 存在时跳过全局缓存

## 失败模式
- 边界标记被移动或删除导致缓存逻辑失效
- 运行时条件（会话类型、语言、MCP 状态）泄漏到静态前缀
- MCP 存在时仍使用全局缓存导致跨组织数据泄漏
