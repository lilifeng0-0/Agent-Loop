# 收集去重

## 来源
- 源码文件：src/services/compact/compactWarningState.ts, src/services/compact/grouping.ts
- 关键函数：compactWarningState 管理, grouping 分组逻辑

## 核心逻辑
轮次结束时的收集和去重：
1. **压缩警告状态**（compactWarningState.ts）：
   - 跟踪压缩警告的触发条件
   - 避免重复发送相同的压缩警告

2. **消息分组**（grouping.ts）：
   - 将相关消息分组以便压缩
   - 去重相同内容的附件
   - 从快照读取排队命令而非实时读取

3. **工具使用摘要**：
   - ToolUseSummaryMessage 类型记录工具使用摘要
   - 去重相同工具的重复摘要

## 关键参数
- compactWarningState: 压缩警告状态
- grouping 分组策略
- ToolUseSummaryMessage: 工具使用摘要消息类型
- TombstoneMessage: 墓碑消息（标记已删除内容）

## 失败模式
- 重复附件浪费 token → 去重处理
- 实时读取排队命令导致不一致 → 从快照读取
- 去重丢失关键信息 → 保留不同内容的附件
