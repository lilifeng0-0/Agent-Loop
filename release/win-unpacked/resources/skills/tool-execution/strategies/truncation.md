# 结果截断策略

## 来源
- 源码文件：src/skills/tool-execution.ts
- 关键函数：executeSingleTool(), loadParams()

## 核心逻辑
结果截断策略限制工具返回内容的最大长度，防止单个工具结果撑爆上下文窗口。截断在 `executeSingleTool()` 中执行，紧接在 ToolRegistry 返回结果之后。

### 截断流程

1. **获取执行结果**：`execResult.output` 为工具返回的原始字符串
2. **长度判断**：如果 `resultContent.length > this.maxResultLength`，触发截断
3. **截断算法**：
   - 计算头部保留长度：`Math.floor(this.maxResultLength * 0.4)`（40%）
   - 计算尾部保留长度：`Math.floor(this.maxResultLength * 0.4)`（40%）
   - 截断标记：`'\n...[truncated]...\n'`
   - 组装结果：`head + truncationMarker + tail`
4. **写入结果**：截断后的内容替换原始 `resultContent`

### 截断比例设计

保留头部和尾部各 40%（合计 80%），中间 20% 被截断标记替代。这种设计的考量：
- **头部**：通常包含文件/命令输出的开头信息（文件头、命令标题等）
- **尾部**：通常包含最终结果、错误信息、总结等关键内容
- **中间**：通常是重复性内容或可推断的中间过程

### 配置覆盖

`maxResultLength` 可通过 `context.params.maxResultLength` 在运行时覆盖。`loadParams()` 检查该参数，若为 number 类型则更新 `this.maxResultLength`。

### 与 compression Skill 的 budget 策略的关系

两者都执行截断操作，但触发时机和目的不同：
- **本策略**（tool-execution/truncation）：在工具执行后立即截断，限制单个工具结果的绝对长度（50000 字符）
- **budget 策略**（compression/budget）：在上下文压缩阶段截断，限制工具结果在上下文中的累积大小（30000 字符阈值）

参考实现（Claude Code）：
- 每个工具有 `maxResultSizeChars` 字段
- 超过阈值的结果持久化到磁盘，上下文中只保留 `<persisted-output>` 标记 + 2000 字符预览
- FileRead 特殊处理：设为 `Infinity`，防止读取文件后持久化导致无限循环

参考实现（Hermes Agent）：
- 终端工具默认 50KB 截断，ANSI strip 和 secret redaction 在截断前执行
- `transform_terminal_output` hook 在默认截断前运行，允许插件重写原始输出

## 关键参数
- maxResultLength: number  # 工具结果最大字符数，默认 50000
- truncationMarker: string  # 截断标记，默认 '\n...[truncated]...\n'
- preserveHead: number  # 截断时保留头部比例 0.4（40%）
- preserveTail: number  # 截断时保留尾部比例 0.4（40%）
- context.params.maxResultLength: number  # 运行时可覆盖的最大长度

## 失败模式
- 工具结果恰好略超 maxResultLength → 截断后实际长度可能大于 maxResultLength（因为保留了头尾各 40% + 标记）
- maxResultLength 被设置为极小值 → 大部分工具结果被截断，丢失关键信息
- maxResultLength 被设置为极大值 → 截断策略形同虚设，大结果可能撑爆上下文
- 截断恰好切断了关键信息（如 JSON 结构的中间部分）→ LLM 可能误解截断后的内容
- 多字节字符截断 → `String.slice()` 按字符截断，不会切断 UTF-16 代理对，但可能在不自然的位置截断