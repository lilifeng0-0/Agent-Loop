# 列出缓存因素

## 来源
- 源码文件：src/utils/api.ts
- 关键函数：splitSysPromptPrefix()、toolToAPISchema()

## 核心逻辑
列出参与缓存键的每个因素。源码中影响缓存命中的因素：1) 系统提示前缀：splitSysPromptPrefix() 将提示分为 attribution header（cacheScope=null）、system prompt prefix（cacheScope='org'或null）、静态内容（cacheScope='global'）、动态内容（cacheScope=null）；2) 工具集：toolToAPISchema() 使用 toolSchemaCache 缓存工具定义，防止 GrowthBook 翻转或 tool.prompt() 漂移导致序列化字节变化，缓存键包含 inputJSONSchema（StructuredOutput 和 MCP 工具）；3) 模型：通过 resolvedAgentModel 影响 API 请求；4) 思考配置：thinkingConfig 变更导致缓存未命中；5) cache_control 标记：scope（global/org）、ttl（5m/1h）影响缓存行为。

## 关键参数
- toolSchemaCache: Map  # 工具定义会话级缓存
- cacheScope: 'global' | 'org' | null  # 缓存范围
- SYSTEM_PROMPT_DYNAMIC_BOUNDARY: string  # 静态/动态分割标记
- shouldUseGlobalCacheScope: boolean  # 全局缓存特性开关

## 失败模式
- GrowthBook 特性翻转导致工具定义变化破坏缓存
- tool.prompt() 输出漂移导致序列化字节变化
- 遗漏缓存键因素（如 thinkingConfig）导致错误缓存命中
