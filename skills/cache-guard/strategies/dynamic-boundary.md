# 动态边界分割策略

## 来源
- 源码文件：skills/cache-guard/enforce.py
- 关键函数：_split_by_boundary(), enforce()
- 外部参考：learn-claude-code/s10_system_prompt（CC 的 SYSTEM_PROMPT_DYNAMIC_BOUNDARY 分隔机制）

## 核心逻辑
动态边界分割策略通过 `SYSTEM_PROMPT_DYNAMIC_BOUNDARY` 标记将系统提示词分为静态前缀和动态尾部两个区域，仅当静态前缀保持不变时允许动态尾部的变化，从而在保证缓存命中率的同时间隔动态内容。

### 边界标记机制

`SYSTEM_PROMPT_DYNAMIC_BOUNDARY` 是一个显式文本标记，嵌入在系统提示词中：
- 标记**之前**的内容为**静态前缀**：受缓存保护，任何变化都会触发回滚
- 标记**之后**的内容为**动态尾部**：允许在对话中变化，不影响缓存前缀

### 分割逻辑

`_split_by_boundary()` 实现于 `enforce.py`：

```
输入：系统提示词全文
1. 检查文本中是否包含 DYNAMIC_BOUNDARY_MARKER
2. 如果包含：
   - 定位标记首次出现的位置（使用 str.index）
   - 静态前缀 = 标记之前的文本（不含标记）
   - 动态尾部 = 标记位置开始的文本（含标记本身）
   - 返回 (静态前缀, 动态尾部)
3. 如果不包含：
   - 静态前缀 = 全文
   - 动态尾部 = 空字符串
   - 返回 (全文, "")
```

### 变更判定流程

当哈希比较发现系统提示词发生变化（非压缩触发），且 `allowDynamicTail` 配置开启时：

1. 分割当前系统提示词：`current_prefix, _ = _split_by_boundary(system_prompt)`
2. 分割缓存系统提示词：`cached_prefix, _ = _split_by_boundary(cached_prompt)`
3. 分别计算两个静态前缀的 SHA-256 哈希
4. **静态前缀哈希相同** → 仅动态尾部变化，允许（`decision: 'pass'`），更新缓存
5. **静态前缀哈希不同** → 静态区域被修改，阻止（`decision: 'modify'`），回滚到缓存版本

### 与 CC 源码的对应关系

Claude Code 的 `getSystemPrompt()` 返回 `string[]`（每个元素是一个 section），由 `SYSTEM_PROMPT_DYNAMIC_BOUNDARY` 分隔静态和动态部分：
- 静态 section 合并成一个 global cache block
- 动态 section 不使用 global cache（`cacheScope: null`）
- `mcp_instructions` 是唯一的易失性 section，因为 MCP server 可以在轮次间连接和断开

cache-guard 的动态边界策略复用了这一设计理念，在脚本层面强制执行边界约束。

### 配置交互

- `allowDynamicTail: true`（默认）：启用动态边界检查，仅保护静态前缀
- `allowDynamicTail: false`：禁用动态边界，整个系统提示词视为静态区域
- `strictMode: true`（默认）：严格模式下，动态边界检查被跳过，任何变更都被阻止
- `strictMode: false`：宽松模式下，才进入动态边界检查分支

## 关键参数
- DYNAMIC_BOUNDARY_MARKER: str  # 边界标记常量，值为 "SYSTEM_PROMPT_DYNAMIC_BOUNDARY"
- allowDynamicTail: bool  # 配置字段，是否允许动态尾部变化（默认 true）
- strictMode: bool  # 配置字段，严格模式开关（默认 true）
- current_prefix: str  # 当前系统提示词的静态前缀部分
- cached_prefix: str  # 缓存系统提示词的静态前缀部分

## 失败模式
- 未在系统提示词中放置边界标记，导致动态内容污染缓存前缀 → 整个提示词被视为静态区域
- 边界标记放置位置不当，将本应受保护的静态内容误划入动态区域 → 静态内容变化不被检测
- strictMode 关闭但未正确识别动态边界，漏放非法变更 → 静态前缀哈希比较作为兜底
- 边界标记多次出现 → 仅使用首次出现的位置（str.index 语义）
- 动态尾部变化过于频繁，导致缓存频繁更新 → 可接受的代价，因静态前缀缓存不受影响
- 边界标记被意外包含在用户内容中 → 误分割系统提示词，需确保标记的唯一性