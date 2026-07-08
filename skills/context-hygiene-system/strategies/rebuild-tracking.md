# 重建跟踪

## 来源
- 源码文件：src/services/compact/postCompactCleanup.ts, src/services/compact/compact.ts
- 关键函数：postCompactCleanup(), compact()

## 核心逻辑
压缩成功后，必须从新状态重建所有跟踪数据：
1. **token 计数重建**：从压缩后的上下文重新计算 token 使用量
2. **任务预算跟踪**：确保预算连续跨压缩边界
3. **轮次跟踪更新**：不能使用压缩前的过时计数
4. **压缩后消息生成**：SystemCompactBoundaryMessage 标记压缩边界
5. **缓存断点检测清理**：cleanupAgentTracking() 清理过时的跟踪数据

压缩边界消息（compact_boundary）在 isRecordableMessage() 中被识别为可记录类型。

## 关键参数
- SystemCompactBoundaryMessage: 压缩边界消息类型
- postCompactCleanup(): 压缩后清理函数
- cleanupAgentTracking(): 缓存跟踪清理
- token 计数重建逻辑

## 失败模式
- token 计数过时 → 从压缩后上下文重新计算
- 任务预算断裂 → 确保连续跨压缩边界
- 轮次跟踪使用旧数据 → 强制重建
