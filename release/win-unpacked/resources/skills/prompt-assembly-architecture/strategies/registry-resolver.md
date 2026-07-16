# 注册表解析器

## 来源
- 源码文件：src/constants/systemPromptSections.ts
- 关键函数：systemPromptSection(), DANGEROUS_uncachedSystemPromptSection(), resolveSystemPromptSections()

## 核心逻辑
注册表通过 systemPromptSection() 管理动态部分：

1. **systemPromptSection(id, factory)**：
   - id: 稳定标识符（如 'session_guidance', 'memory'）
   - factory: () => string | null  # 工厂函数，延迟评估
   - 返回注册的部分定义
   - factory 返回 null 时该部分被过滤

2. **DANGEROUS_uncachedSystemPromptSection(id, factory)**：
   - 不参与缓存的部分
   - 用于确实无法缓存的内容

3. **resolveSystemPromptSections(sections)**：
   - 执行所有工厂函数
   - 过滤 null 结果
   - 返回最终的字符串数组

4. **条件启用/禁用**：
   - 工厂函数内使用 feature() / getFeatureValue() 门控
   - 返回 null 自动跳过该部分

## 关键参数
- systemPromptSection(id: string, factory: () => string | null)  # 注册部分
- DANGEROUS_uncachedSystemPromptSection()  # 未缓存部分
- resolveSystemPromptSections()  # 解析所有部分
- id: 稳定标识符  # 如 'session_guidance'

## 失败模式
- 工厂函数异常 → 部分被跳过
- 部分依赖顺序错误 → 注册顺序决定
- id 冲突 → 唯一性保证
