# 稳定 ID

## 来源
- 源码文件：src/constants/systemPromptSections.ts
- 关键函数：systemPromptSection(id, factory) 中的 id 参数

## 核心逻辑
每个动态部分通过 systemPromptSection() 注册时分配稳定 ID：

1. **ID 用途**：
   - 跟踪缓存未命中的原因（哪个部分变化了）
   - 部分级差异比较
   - 回归跟踪（哪个部分的变更导致了行为变化）

2. **已注册的 ID**：
   - 'session_guidance' → 会话特定引导
   - 'memory' → 用户记忆
   - 'ant_model_override' → ant 模型覆盖
   - 其他动态部分的 ID

3. **ID 稳定性规则**：
   - 内容变更时 ID 不变（除非语义根本变化）
   - 新部分获得新 ID，不重用已删除的 ID
   - ID 在版本间保持稳定

## 关键参数
- systemPromptSection(id: string, factory)  # id 是稳定标识符
- 'session_guidance', 'memory', 'ant_model_override'  # 已注册 ID
- 缓存未命中跟踪  # 使用 ID 定位原因

## 失败模式
- ID 不稳定 → 缓存未命中跟踪失效
- ID 重用 → 语义混淆
- 未注册的部分 → 无 ID 跟踪
