# 精确重复检测策略

## 来源
- 源码文件：skills/loop-guard/detect.py, skills/loop-guard/history.py
- 关键函数：detect_exact_repeat(), compute_signature()

## 核心逻辑
精确重复检测是四种循环检测模式中优先级最高的模式，直接阻止（deny）而非警告。当同一工具以相同参数被反复调用超过阈值时，判定为无意义的精确循环并阻止执行。

### 签名计算

工具调用签名由 `compute_signature()` 计算，定义在 `history.py`：

```
签名格式："{tool_name}:{md5hex}"
```

计算步骤：
1. 将工具输入参数序列化为确定性 JSON（`json.dumps(tool_input, sort_keys=True, ensure_ascii=False)`）
2. 对 JSON 字符串进行 UTF-8 编码
3. 计算 MD5 摘要，返回 32 字符十六进制字符串
4. 拼接工具名和 MD5 值

`sort_keys=True` 保证字典键顺序不影响签名结果，确保相同参数产生相同签名。

### 检测流程

`detect_exact_repeat()` 的执行步骤：

1. **阈值校验**：若 `threshold < 2`，跳过检测（阈值过低无意义）
2. **构建历史签名计数**：
   - 遍历 `call_history` 中每条历史记录
   - 提取 `name`（工具名）和 `input`（参数字典）
   - 调用 `compute_signature(name, input_data)` 计算签名
   - 在 `history_signatures` 字典中累计每个签名的出现次数
3. **检查待执行调用**：
   - 遍历 `tool_calls` 中每个待执行调用
   - 计算当前调用的签名
   - 总次数 = 历史中相同签名的次数 + 1（当前调用）
   - 若 `total_count >= threshold`，将此调用加入阻止列表
4. **输出结果**：
   - 有阻止项 → `decision: 'deny'`，附带 `blocked_items`（含 toolUseId、reason、suggestion）
   - 无阻止项 → `decision: 'allow'`

### 阻止项详情

每个被阻止的调用包含：
- `toolUseId`：工具调用的唯一标识
- `reason`：阻止原因，格式为 "精确重复检测：工具 '{name}' 以相同参数已连续调用 {history_count} 次，加上当前调用共 {total_count} 次，超过阈值 {threshold}"
- `suggestion`：建议，格式为 "请尝试不同的参数或换用其他工具完成任务。如果确实需要重复调用，请调整 sameCallThreshold 参数。"

### 设计决策

- **直接阻止而非警告**：相同工具+相同参数的重复调用毫无意义，不存在"可能有用"的场景
- **历史计数 + 当前调用**：历史中已出现 N 次，加上当前这次共 N+1 次，确保首次重复不会被误判
- **签名包含参数**：仅工具名相同但参数不同不算精确重复（如 read 不同文件是合法的）

## 关键参数
- tool_calls: list[dict]  # 待执行的工具调用列表，每项含 id、name、input
- call_history: list[dict]  # 历史调用记录列表，每项含 name、input
- threshold: int  # 精确重复阈值（默认 3，范围 2-10），同一签名出现次数达到此值则阻止
- history_signatures: dict[str, int]  # 历史签名到出现次数的映射
- compute_signature(tool_name, tool_input): str  # 签名计算函数，返回 "{tool_name}:{md5hex}"

## 失败模式
- 阈值设置过低（如 2），正常的重试操作被误判为循环 → 建议阈值不低于 3
- 调用历史为空，无法检测 → 放行（首次调用不应被阻止）
- 工具输入参数包含不可序列化的对象 → json.dumps 报错（实际场景中参数均为可序列化类型）
- 历史记录中 name 字段缺失 → 跳过该条记录（`if not name: continue`）
- 仅依赖精确匹配而忽略语义重复 → 换参数不换逻辑的循环由其他模式（no-progress、text-repeat）覆盖
- MD5 碰撞导致不同参数产生相同签名 → 概率极低，实际不影响