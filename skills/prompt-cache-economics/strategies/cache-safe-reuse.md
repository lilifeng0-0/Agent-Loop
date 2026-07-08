# 缓存安全重用

## 来源
- 源码文件：src/tools/AgentTool/runAgent.ts、src/utils/forkedAgent.ts
- 关键函数：createSubagentContext()、prepareForkedCommandContext()

## 核心逻辑
为缓存安全重用设计子智能体上下文。createSubagentContext() 构建 CacheSafeParams 包含系统提示、上下文和工具定义，供后台摘要智能体分叉使用。prepareForkedCommandContext() 为分叉技能准备上下文，确保工具集和模型参数与父请求对齐。关键约束：1) 分叉子智能体使用 useExactTools=true 继承父精确工具池（避免 resolveAgentTools 过滤导致字节差异）；2) 分叉子智能体继承父 thinkingConfig（而非禁用思考）以匹配 API 请求前缀；3) 分叉子智能体继承父 isNonInteractiveSession 值。

## 关键参数
- useExactTools: boolean  # 使用父精确工具池，不经过 resolveAgentTools
- CacheSafeParams: { systemPrompt, context, tools }  # 缓存安全参数
- contentReplacementState: ContentReplacementState  # 工具结果替换状态

## 失败模式
- 工具集不一致：resolveAgentTools 过滤导致字节前缀不匹配
- 思考配置不一致：子智能体禁用思考而父启用，缓存未命中
- 替换状态丢失：恢复侧链转录时工具结果未重新替换
