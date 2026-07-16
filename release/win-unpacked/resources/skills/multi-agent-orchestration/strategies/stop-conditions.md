# 停止条件

## 来源
- 源码文件：src/tools/AgentTool/runAgent.ts
- 关键函数：runAgent()

## 核心逻辑
停止条件通过多种机制控制智能体运行：

1. **maxTurns**：
   - 限制智能体的最大查询轮次
   - 在 query() 调用中传递

2. **中止传播**：
   - 同步智能体共享父级的 abortController
   - 异步智能体获得独立的 AbortController
   - override.abortController 可显式覆盖

3. **完成回调**：
   - onCacheSafeParams() 在系统提示构建后回调
   - 用于后台摘要化 fork 智能体对话

4. **钩子停止**：
   - SubagentStart 钩子可提供附加上下文
   - frontmatter 钩子中的 Stop → 转换为 SubagentStop

## 关键参数
- maxTurns?: number  # 最大轮次
- isAsync: boolean  # 是否异步（决定 AbortController 策略）
- override.abortController?: AbortController  # 显式中止控制器
- onCacheSafeParams?: (params) => void  # 缓存安全参数回调
- onQueryProgress?: () => void  # 查询进度回调

## 失败模式
- 异步智能体中止不传播到父级 → 独立控制器
- 长时间 thinking 流无消息 → onQueryProgress 检测活跃性
- maxTurns 未设置 → 可能无限运行
