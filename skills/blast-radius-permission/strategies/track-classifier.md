# 跟踪分类器

## 来源
- 源码文件：src/utils/permissions/permissions.ts, src/utils/permissions/denialTracking.ts
- 关键函数：classifyYoloAction(), createDenialTrackingState(), recordDenial(), recordSuccess(), shouldFallbackToPrompting()

## 核心逻辑
分类器跟踪包含两个维度：

1. **分类器决策跟踪**：
   - classifyYoloAction() 返回分类结果（allow/deny）和置信度
   - setClassifierChecking(toolUseID) / clearClassifierChecking(toolUseID) 管理 UI 状态
   - 错误时导出提示词到 /share 目录（ant 用户）
   - 记录 tengu_auto_mode_decision 事件（decision, confidence, fastPath）

2. **拒绝跟踪**（denialTracking）：
   - createDenialTrackingState() 初始化跟踪状态
   - recordDenial() 记录连续拒绝次数
   - recordSuccess() 重置连续拒绝计数
   - shouldFallbackToPrompting() 检查是否应回退到用户提示
   - DENIAL_LIMITS 定义拒绝阈值
   - 异步子智能体使用 localDenialTracking（setAppState 是 no-op）

## 关键参数
- classifierResult.errorDumpPath: string  # 错误提示词导出路径
- denialState.consecutiveDenials: number  # 连续拒绝计数
- DENIAL_LIMITS  # 拒绝限制配置
- localDenialTracking: DenialTrackingState | undefined  # 本地拒绝跟踪
- inProtectedNamespace: boolean  # 是否在受保护命名空间

## 失败模式
- 分类器 API 调用失败 → 系统失败关闭（fail-closed）
- 连续拒绝超限 → 回退到用户提示
- 异步子智能体的 setAppState 无效 → 使用 localDenialTracking
- 分类器结果过期（30分钟刷新）→ CLASSIFIER_FAIL_CLOSED_REFRESH_MS
