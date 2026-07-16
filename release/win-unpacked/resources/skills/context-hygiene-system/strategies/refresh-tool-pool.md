# 刷新工具池

## 来源
- 源码文件：src/services/compact/compactWarningHook.ts, src/services/mcp/client.ts (fetchToolsForClient)
- 关键函数：compactWarningHook, fetchToolsForClient()

## 核心逻辑
工具池刷新在能力变化时触发：
1. **压缩警告钩子**（compactWarningHook.ts）：
   - 监控压缩触发条件
   - 在压缩前后检查工具池一致性

2. **MCP 工具刷新**：fetchToolsForClient() 重新获取 MCP 服务器工具列表
   - 连接状态变化时触发
   - 工具列表可能动态变化

3. **工具池一致性**：
   - 压缩可能导致工具引用失效
   - 新的 MCP 连接可能添加工具
   - 技能加载/卸载改变可用工具

## 关键参数
- fetchToolsForClient(client): Promise<Tool[]>  # 获取 MCP 工具
- compactWarningHook: 压缩警告钩子
- MCP 连接状态变化事件
- 技能加载/卸载事件

## 失败模式
- MCP 工具刷新失败 → 使用缓存的工具列表
- 压缩后工具引用失效 → 下一轮自动刷新
- 工具池不一致 → 压缩警告钩子检测
