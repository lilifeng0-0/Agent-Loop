# 边界标记

## 来源
- 源码文件：src/constants/prompts.ts
- 关键常量：SYSTEM_PROMPT_DYNAMIC_BOUNDARY

## 核心逻辑
边界标记 `__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__` 分隔静态（跨组织可缓存）和动态内容：

1. **边界前**（静态区域）：可使用 scope: 'global' 缓存
   - 身份框架、行为规则、安全策略
   - 跨会话稳定的内容

2. **边界后**（动态区域）：每轮可能变化
   - 语言偏好、环境详情、技能发现、MCP 指令
   - 内存、草稿本、token 预算

3. **缓存分割**：
   - src/utils/api.ts (splitSysPromptPrefix) 使用此标记分割
   - src/services/api/claude.ts (buildSystemPromptBlocks) 使用此标记构建

## 关键参数
- SYSTEM_PROMPT_DYNAMIC_BOUNDARY: '__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__'
- scope: 'global'  # 静态区域缓存范围
- splitSysPromptPrefix()  # 缓存层分割函数
- buildSystemPromptBlocks()  # API 层构建函数

## 失败模式
- 边界位置错误 → 缓存前缀哈希碎片化
- 动态内容误放边界前 → 缓存失效
- 边界标记被修改 → 所有缓存失效
