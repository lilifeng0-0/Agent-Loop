# 结构化恢复

## 来源
- 源码文件：src/services/compact/compact.ts, src/services/compact/postCompactCleanup.ts
- 关键函数：compact(), postCompactCleanup()

## 核心逻辑
恢复是分层进行的，从最便宜到最昂贵：
1. **context-collapse 排水**：投射更轻的上下文视图，减少 token 使用
2. **反应性压缩**：触发 autocompact 生成摘要

压缩后清理（postCompactCleanup.ts）负责：
- 重建 token 计数
- 更新任务预算跟踪
- 生成压缩后消息
- 清理过时的缓存引用

恢复消息（getCompactUserSummaryMessage）：
- 包含格式化摘要
- 可选转录路径供详细查阅
- suppressFollowUpQuestions 时直接继续工作

## 关键参数
- PartialCompactDirection: 'from' | 'up_to'  # 部分压缩方向
- transcriptPath?: string  # 完整转录路径
- recentMessagesPreserved?: boolean  # 最近消息是否保留原文
- suppressFollowUpQuestions?: boolean  # 是否抑制后续提问

## 失败模式
- 压缩后 token 计数过时 → postCompactCleanup 重建
- 摘要不够详细导致上下文断裂 → 提示词要求包含完整代码片段
- 恢复路径失败 → 最终暴露错误给用户
