# 节数组

## 来源
- 源码文件：src/constants/prompts.ts
- 关键函数：getSystemPrompt() → Promise<string[]>

## 核心逻辑
getSystemPrompt() 返回 string[] 而非单个字符串：

1. **数组优势**：
   - 每个部分是独立元素，支持过滤和差异比较
   - 测试可以检查单个部分而非整个字符串
   - API 层可以按部分设置缓存范围

2. **连接时机**：
   - buildSystemPromptBlocks() 在 API 层连接
   - splitSysPromptPrefix() 在缓存层分割
   - 中间处理保持数组形式

3. **过滤**：
   - .filter(s => s !== null) 过滤空部分
   - 条件部分返回 null 时自动跳过

4. **prependBullets()**：
   - 辅助函数，将项目列表转换为带前缀的行
   - 支持嵌套列表（子项目缩进）

## 关键参数
- getSystemPrompt(): Promise<string[]>  # 返回数组
- prependBullets(items): string[]  # 列表格式化
- .filter(s => s !== null)  # 空部分过滤
- buildSystemPromptBlocks()  # API 层连接

## 失败模式
- 过早连接为字符串 → 丧失结构信息
- 数组元素为 undefined → .filter 处理
- 部分顺序依赖 → 注册顺序保证
