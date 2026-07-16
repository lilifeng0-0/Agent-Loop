# 输出格式化策略

## 来源
- 源码文件：src/skills/message-postprocess.ts
- 关键函数：groupToolCalls(), foldConsecutiveOperations(), detectAndFoldConsecutive()

## 核心逻辑

输出格式化对消息列表进行结构化处理，确保 LLM 输出在呈现给用户前经过统一的格式规范处理。处理流程按以下步骤顺序执行：

### 步骤 1：tool_use + tool_result 分组配对

`groupToolCalls()` 将 `tool_use` 和对应的 `tool_result` 关联配对，确保工具调用和结果在消息流中正确关联。

配对逻辑：
1. 遍历所有消息，建立 `toolUseId → ToolResultContent` 的映射（`resultMap`）
2. 统计成功配对的工具调用数量（`groupedCount`）
3. 消息本身不需要重新排列，只是建立了关联关系
4. 在实际场景中，可能需要将 `tool_result` 移到 `tool_use` 旁边以确保配对可见

### 步骤 2：连续操作折叠

`foldConsecutiveOperations()` 当连续出现多个相同工具的调用时，将它们折叠为一个摘要，避免冗长的重复输出。

折叠条件：
- 仅处理 `assistant` 角色消息中的 `tool_use` 块
- `tool_use` 数量超过 `foldThreshold`（默认 3）时触发折叠
- 非 `tool_use` 块保持原始顺序不变

`detectAndFoldConsecutive()` 检测连续相同工具调用：
1. 遍历 `tool_use` 块列表
2. 计算连续相同 `tool.name` 的调用数量
3. 如果连续数量 > `foldThreshold`：保留第一个调用，添加折叠标记
4. 折叠标记通过 `input` 字段的扩展属性实现：
   - `_folded: true` — 标记为已折叠
   - `_foldedCount: number` — 折叠的调用次数
   - `_foldedNote: string` — 折叠说明（如 "Read 连续调用 5 次，已折叠"）

### Markdown 渲染控制

SKILL.md 定义的格式化参数：

| 参数 | 默认值 | 说明 |
|------|--------|------|
| markdown | true | 是否渲染 Markdown |
| codeHighlight | true | 是否启用代码高亮 |
| lineNumbers | false | 是否显示行号 |
| wrapLines | true | 是否自动换行 |

### 消息重建逻辑

折叠后重建消息内容：
1. 提取消息中的 `tool_use` 块和其它块（text/thinking 等）
2. 对 `tool_use` 块执行折叠检测
3. 重建消息内容：先添加非 `tool_use` 块，再添加折叠后的 `tool_use` 块
4. 保持原始消息的角色、时间戳等元数据不变

## 关键参数
- foldThreshold: number  # 连续相同工具调用的折叠阈值（默认 3）
- markdown: boolean  # 是否渲染 Markdown（默认 true）
- codeHighlight: boolean  # 是否启用代码高亮（默认 true）
- lineNumbers: boolean  # 是否显示行号（默认 false）
- wrapLines: boolean  # 是否自动换行（默认 true）
- maxMessages: number  # 最大消息条数（默认 200）

## 失败模式
- tool_use 无对应 tool_result → 配对失败，不影响消息流
- 折叠后消息结构异常 → 保留原始消息，跳过折叠
- 非助手消息中的 tool_use → 不处理，直接透传
- tool_use 块数量未达折叠阈值 → 不折叠，保持原始内容