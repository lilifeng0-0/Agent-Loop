# 保留错误

## 来源
- 源码文件：src/services/compact/compact.ts, src/services/api/promptCacheBreakDetection.ts
- 关键函数：compact(), cleanupAgentTracking()

## 核心逻辑
中间错误不应立即暴露给用户，应先尝试恢复路径：
1. **错误暂存**：检测到 prompt-too-long、媒体溢出、max-output 等错误时暂存
2. **恢复尝试**：按阶梯尝试恢复（context-collapse 排水 → 反应性压缩）
3. **最终暴露**：仅当所有恢复路径失败后才暴露错误

提示缓存断点检测（promptCacheBreakDetection.ts）：
- cleanupAgentTracking() 清理过时的缓存跟踪
- 检测缓存键是否因压缩而失效
- 避免使用过时的缓存数据

## 关键参数
- 错误类型：prompt-too-long / 媒体溢出 / max-output
- 恢复阶梯：context-collapse → 反应性压缩
- cleanupAgentTracking(): 缓存跟踪清理
- 错误暂存状态

## 失败模式
- 过早暴露中间错误 → 用户看到不必要的失败
- 恢复路径未尝试完就放弃 → 可能遗漏有效恢复
- 缓存断点未检测 → 使用过时数据
