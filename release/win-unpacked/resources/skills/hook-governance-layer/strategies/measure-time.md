# 测量时间

## 来源
- 源码文件：src/services/tools/toolHooks.ts, src/services/tools/toolExecution.ts
- 关键常量：HOOK_TIMING_DISPLAY_THRESHOLD_MS, SLOW_PHASE_LOG_THRESHOLD_MS

## 核心逻辑
钩子时间测量使用挂钟时间，两个关键阈值：

1. **HOOK_TIMING_DISPLAY_THRESHOLD_MS = 500**：
   - 超过此阈值的钩子计时显示内联摘要
   - 仅在 ant 用户环境中显示

2. **SLOW_PHASE_LOG_THRESHOLD_MS = 2000**：
   - 超过此阈值的阶段记录调试日志
   - 适用于 PreToolUse 钩子阶段和权限决策阶段
   - auto 模式下权限决策可能等待分类器（side_query），需要可观测性

3. **统计存储**：
   - getStatsStore()?.observe('pre_tool_hook_duration_ms', duration) 记录指标
   - 每个钩子的 command 和 durationMs 记录在 preToolHookInfos 数组中

## 关键参数
- HOOK_TIMING_DISPLAY_THRESHOLD_MS: 500  # 显示阈值
- SLOW_PHASE_LOG_THRESHOLD_MS: 2000  # 日志阈值
- preToolHookStart = Date.now()  # 钩子开始时间
- preToolHookDurationMs = Date.now() - preToolHookStart  # 钩子持续时间
- getStatsStore()?.observe()  # 统计记录

## 失败模式
- 钩子执行缓慢但无诊断信息 → SLOW_PHASE_LOG_THRESHOLD 触发日志
- 权限决策等待分类器时间过长 → auto 模式下记录
- 统计存储不可用 → 降级为日志记录
