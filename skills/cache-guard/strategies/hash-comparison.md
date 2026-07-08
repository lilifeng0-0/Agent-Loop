# SHA-256 哈希比较策略

## 来源
- 源码文件：skills/cache-guard/enforce.py, skills/cache-guard/cache_store.py
- 关键函数：compute_hash(), read_cache(), write_cache(), enforce()

## 核心逻辑
哈希比较是缓存经济学守卫的核心判定机制，通过 SHA-256 哈希的字节级比较来保证系统提示词在对话生命周期内的缓存稳定性。

### 执行流程

1. **首轮记录（turnIndex === 0）**：
   - 调用 `compute_hash(system_prompt)` 计算当前系统提示词的 SHA-256 哈希
   - 构建缓存数据字典，包含：
     - `prompt_hash`：SHA-256 哈希值（64 字符十六进制字符串）
     - `created_at`：创建日期（仅精确到日，格式 `%Y-%m-%d`）
     - `turn_count`：轮次计数（首轮为 0）
     - `cached_prompt_prefix`：前 1000 字符前缀（用于快速预览）
     - `cached_prompt`：完整系统提示词（modify 时用于回滚）
   - 调用 `write_cache(session_id, cache_data)` 写入缓存文件 `~/.skill-canvas/cache/prompt-store/{sessionId}.json`
   - 返回 `decision: 'pass'`，附带缓存元信息

2. **非首轮比较（turnIndex > 0）**：
   - 调用 `read_cache(session_id)` 读取缓存数据
   - **缓存丢失处理**：若缓存文件不存在或格式错误，重新建立缓存并放行，但附带警告（"缓存文件丢失，已重新建立缓存"）
   - 调用 `compute_hash(system_prompt)` 计算当前哈希
   - 从缓存中取出 `cached_hash`（即 `cache_data["prompt_hash"]`）
   - **哈希相同** → 更新轮次计数，返回 `decision: 'pass'`
   - **哈希不同** → 进入变更原因检查（交由 dynamic-boundary 和 compaction-exception 策略处理）

### 哈希计算细节

`compute_hash()` 实现于 `cache_store.py`：
- 对输入文本进行 UTF-8 编码
- 计算 SHA-256 摘要
- 返回 64 字符十六进制字符串

选择 SHA-256 而非简单哈希的原因：
- Python 内置 `hash()` 有进程随机化，不适合做跨进程稳定缓存键
- SHA-256 确定性保证：相同输入永远产生相同输出
- 碰撞概率极低，适合字节级缓存稳定性校验

### 缓存文件管理

- 缓存路径：`~/.skill-canvas/cache/prompt-store/{sessionId}.json`
- session_id 做安全处理：`/`、`\`、`..` 均替换为 `_`，防止路径遍历
- 时间戳只精确到日期：与 Hermes Agent 一致，保证跨轮缓存比较的一致性
- 缓存文件按 sessionId 隔离，不同会话互不干扰

## 关键参数
- systemPrompt: str  # 当前轮次的系统提示词全文
- sessionId: str  # 会话唯一标识符，用于缓存文件隔离
- turnIndex: int  # 当前轮次索引，0 表示首轮
- prompt_hash: str  # SHA-256 哈希值（64 字符十六进制）
- cached_hash: str  # 缓存中存储的哈希值，用于与当前哈希比较
- created_at: str  # 缓存创建日期（%Y-%m-%d 格式）
- turn_count: int  # 缓存记录的轮次计数
- cached_prompt_prefix: str  # 系统提示词前 1000 字符（快速预览）
- cached_prompt: str  # 完整系统提示词（modify 时用于回滚）

## 失败模式
- 缓存文件损坏或丢失，导致非首轮无法比较 → 重新建立缓存并放行，但丧失历史校验能力
- 时间戳精度过高（如精确到秒），导致同一对话内缓存不一致 → 强制使用日期级精度
- session_id 包含路径遍历字符 → 安全替换为下划线
- 系统提示词编码不一致（如 BOM 差异）导致相同内容产生不同哈希 → UTF-8 编码标准化
- 并发写入缓存文件导致数据损坏 → 按 sessionId 隔离降低风险
- 首轮缓存写入失败（磁盘满、权限不足）→ 后续轮次均走缓存丢失路径