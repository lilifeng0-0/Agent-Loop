# 无进展检测策略

## 来源
- 源码文件：skills/loop-guard/detect.py, skills/loop-guard/history.py
- 关键函数：detect_no_progress()
- 常量：IDEMPOTENT_TOOLS

## 核心逻辑
无进展检测仅对幂等工具（read, glob, grep, list）生效，比较最近 N 次同一工具的返回结果。当结果完全相同时，说明继续调用不会获得新信息，判定为无进展循环并阻止执行。

### 幂等工具列表

`IDEMPOTENT_TOOLS` 定义在 `history.py`：

```python
IDEMPOTENT_TOOLS = ["read", "glob", "grep", "list"]
```

这些工具的共同特征：
- 对相同输入总是返回相同结果（纯读取、无副作用）
- 重复调用不会改变系统状态
- 返回相同结果意味着没有获得新信息

写操作工具（write, edit, bash 等）不在其中，因为即使结果相同也可能有副作用（如确认写入成功），不构成循环。

### 检测流程

`detect_no_progress()` 的执行步骤：

1. **阈值校验**：若 `threshold < 2`，跳过检测
2. **收集幂等工具历史结果**：
   - 遍历 `call_history` 中每条历史记录
   - 仅处理 `name in IDEMPOTENT_TOOLS` 的记录
   - 按 `name` 分组，将 `result` 转为字符串后追加到对应列表
   - 构建 `tool_results: dict[str, list[str]]`（工具名 → 结果列表）
3. **检查待执行的幂等工具调用**：
   - 遍历 `tool_calls` 中每个待执行调用
   - 跳过非幂等工具（`if name not in IDEMPOTENT_TOOLS: continue`）
   - 获取该工具的历史结果列表
   - 若历史结果数量不足 `threshold - 1`，跳过（无法判断无进展）
   - 取最近 `threshold - 1` 次结果：`recent_results = results[-(threshold - 1):]`
   - 检查是否全部相同：`len(set(recent_results)) == 1`
   - 若全部相同，将此调用加入阻止列表
4. **输出结果**：
   - 有阻止项 → `decision: 'deny'`，附带 `blocked_items`
   - 无阻止项 → `decision: 'allow'`

### 阻止项详情

每个被阻止的调用包含：
- `toolUseId`：工具调用的唯一标识
- `reason`：阻止原因，格式为 "无进展检测：幂等工具 '{name}' 最近 {count} 次返回结果完全相同，加上当前调用共 {count+1} 次，超过阈值 {threshold}"
- `suggestion`：建议，格式为 "该工具已连续返回相同结果，继续调用不会获得新信息。请尝试其他工具或调整查询参数。"

### 结果比较方式

- 使用 `str(result)` 将结果转为字符串后比较
- 使用 `set()` 去重，`len(set) == 1` 表示所有结果相同
- 精确匹配：要求结果完全相同，不做模糊比较

### 设计决策

- **仅检测幂等工具**：写操作即使结果相同也不构成循环（可能有副作用）
- **直接阻止而非警告**：幂等工具返回相同结果意味着零信息增量，继续调用毫无意义
- **取最近 N-1 次结果**：加上当前调用共 N 次，与阈值比较
- **结果不足时跳过**：历史结果少于 threshold-1 时无法判断，放行

## 关键参数
- tool_calls: list[dict]  # 待执行的工具调用列表，每项含 id、name
- call_history: list[dict]  # 历史调用记录列表，每项含 name、result
- threshold: int  # 无进展阈值（默认 3，范围 2-5），相同结果次数达到此值则阻止
- IDEMPOTENT_TOOLS: list[str]  # 幂等工具名称列表，["read", "glob", "grep", "list"]
- tool_results: dict[str, list[str]]  # 工具名到历史结果列表的映射
- recent_results: list[str]  # 最近 threshold-1 次的结果列表

## 失败模式
- 对非幂等工具做无进展检测，误阻止合法的重复写入操作 → 严格限制 IDEMPOTENT_TOOLS 列表
- 结果比较使用精确匹配，格式差异（如时间戳）导致相同语义的结果被判为不同 → 可接受的精度损失
- 阈值设置过低（如 2），正常的信息确认操作被误判 → 建议阈值不低于 3
- 历史结果中 result 字段缺失 → `str("")` 转换后参与比较，空结果相同可能误判
- 幂等工具列表不完整，新增的读取类工具未被纳入 → 需随工具生态更新 IDEMPOTENT_TOOLS
- 大文件读取结果过长，字符串比较性能差 → 实际场景中结果已由上游截断