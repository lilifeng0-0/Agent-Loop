# 预取

## 来源
- 源码文件：src/services/compact/timeBasedMCConfig.ts, src/constants/prompts.ts (loadMemoryPrompt)
- 关键函数：timeBasedMCConfig, loadMemoryPrompt()

## 核心逻辑
预取在轮次开始时进行，将 I/O 等待与模型推理重叠：
1. **内存预取**：loadMemoryPrompt() 在系统提示构建时异步加载
   - 作为 systemPromptSection('memory') 注册
   - 在动态区域中执行，不影响缓存

2. **微压缩配置预取**：timeBasedMCConfig.ts 提供基于时间的微压缩配置
   - getCachedMCConfig（CACHED_MICROCOMPACT feature）缓存配置
   - 避免每次压缩重新计算配置

3. **技能发现预取**：getSkillToolCommands() 在系统提示构建时并发执行
   - 与 outputStyleConfig 和 envInfo 并行获取（Promise.all）

## 关键参数
- loadMemoryPrompt(): Promise<string>  # 内存提示词加载
- getCachedMCConfig: 缓存的微压缩配置
- getSkillToolCommands(): Promise<Command[]>  # 技能命令获取
- Promise.all 并行预取

## 失败模式
- 内存提示词加载失败 → 降级为空
- 微压缩配置缓存失效 → 重新计算
- 技能发现超时 → 不阻止主流程
