# 功能门控

## 来源
- 源码文件：src/constants/prompts.ts
- 关键函数：feature(), getFeatureValue_CACHED_MAY_BE_STALE()

## 核心逻辑
功能门控如果影响静态前缀哈希，会破坏缓存。源码中的关键约束：

1. **边界后的门控**（安全）：
   - getSessionSpecificGuidanceSection() 中的所有条件
   - isForkSubagentEnabled() → 影响 Agent 工具引导
   - areExplorePlanAgentsEnabled() → 影响 Explore 智能体引导
   - feature('VERIFICATION_AGENT') + tengu_hive_evidence → 影响验证智能体引导
   - feature('EXPERIMENTAL_SKILL_SEARCH') → 影响技能发现引导

2. **边界前的门控**（危险，需谨慎）：
   - process.env.USER_TYPE === 'ant' → 影响 codeStyleSubitems
   - feature('PROACTIVE') / feature('KAIROS') → 完全不同的提示路径

3. **惰性解析**：
   - systemPromptSection() 使用工厂函数延迟评估
   - 工厂函数在 resolveSystemPromptSections() 时执行
   - 避免在模块加载时评估门控

## 关键参数
- feature('FLAG'): boolean  # 功能标志检查
- getFeatureValue_CACHED_MAY_BE_STALE('flag', default)  # 缓存的功能值
- systemPromptSection(id, factory)  # 惰性部分注册
- process.env.USER_TYPE  # 用户类型门控

## 失败模式
- 门控在静态前缀内乘增 → 2^N 哈希变体（PR #24490, #24171）
- 门控评估时机错误 → 缓存失效
- 缓存值过时 → CACHED_MAY_BE_STALE 标记
