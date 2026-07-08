# 敏感信息过滤策略

## 来源
- 源码文件：src/skills/message-postprocess.ts
- 关键函数：filterSensitiveInfo(), applySensitiveFilter(), loadParams()

## 核心逻辑

敏感信息过滤在消息后处理流程中执行，对消息内容中的敏感信息进行正则匹配和替换，防止 API 密钥、GitHub Token、密码等敏感数据泄露到输出中。

### 过滤流程

`filterSensitiveInfo()` 对消息列表逐条处理：

1. 检查 `filterSensitive` 开关是否启用（默认 true）
2. 遍历每条消息的每个内容块
3. 根据内容块类型选择过滤策略：
   - `text` 块：过滤 `block.text`
   - `tool_result` 块：过滤 `block.content`
   - `thinking` 块：过滤 `block.text`
   - 其他类型（`tool_use`、`image` 等）：不处理，直接透传
4. 对比过滤前后文本是否变化，统计过滤次数
5. 返回过滤后的消息列表和统计信息

### 正则表达式匹配规则

`sensitivePatterns` 定义了三类敏感信息的正则表达式：

| 模式名称 | 正则表达式 | 匹配目标 | 标志 |
|----------|-----------|---------|------|
| API key | `sk-[a-zA-Z0-9]{32,}` | OpenAI/Anthropic API 密钥 | `g`（全局） |
| GitHub token | `ghp_[a-zA-Z0-9]{36}` | GitHub Personal Access Token | `g`（全局） |
| Password | `password[=:]\s*\S+` | 密码赋值语句 | `gi`（全局+不区分大小写） |

### 替换文本策略

所有匹配到的敏感信息统一替换为 `[REDACTED]`：

```
原始：My API key is sk-abc123def456ghi789jkl012mno345pqr
替换：My API key is [REDACTED]

原始：password=MySecretPass123
替换：[REDACTED]
```

### 正则 lastIndex 重置

由于 `sensitivePatterns` 使用 `g` 标志（全局匹配），正则对象会维护 `lastIndex` 状态。`applySensitiveFilter()` 在每次匹配前必须重置 `lastIndex = 0`，避免状态残留导致匹配失败：

```
1. pattern.lastIndex = 0     # 重置
2. pattern.test(result)      # 检测是否匹配
3. pattern.lastIndex = 0     # 再次重置（test 会修改 lastIndex）
4. result.replace(pattern, replacementText)  # 执行替换
```

### 过滤统计

`PostprocessStats.filteredSensitive` 记录被过滤的内容块数量：
- 每个内容块（text/tool_result/thinking）中只要有一次替换发生，计数 +1
- 不是按匹配次数计数，而是按被影响的内容块数量计数

### 配置覆盖

`loadParams()` 支持从 `context.params` 中覆盖过滤配置：
- `filterSensitive`：覆盖是否启用过滤（boolean）
- `replacementText`：覆盖替换文本（string）

## 关键参数
- filterSensitive: boolean  # 是否过滤敏感信息（默认 true）
- replacementText: string  # 替换文本（默认 `[REDACTED]`）
- sensitivePatterns: RegExp[]  # 敏感信息正则列表（3 个模式）
- stats.filteredSensitive: number  # 过滤的敏感信息数（按内容块计数）

## 失败模式
- filterSensitive = false → 跳过过滤，直接返回原始消息
- 正则匹配异常 → 不影响其他模式的匹配，继续处理
- 替换文本为空字符串 → 敏感信息被删除而非替换，可能导致语义不完整
- 内容块类型不在处理范围内 → 不处理，直接透传（如 image 块）
- 正则 lastIndex 未重置 → 可能导致间歇性匹配失败（已通过双重重置修复）