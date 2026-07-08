# 渲染适配策略

## 来源
- 源码文件：src/skills/message-postprocess.ts
- 关键函数：foldConsecutiveOperations(), detectAndFoldConsecutive(), trimMessages()

## 核心逻辑

渲染适配策略根据不同的输出环境（终端/IDE/Web）调整消息的呈现方式，确保在各种显示条件下都能提供良好的用户体验。

### 终端宽度适配

SKILL.md 定义的渲染参数：

| 参数 | 默认值 | 说明 |
|------|--------|------|
| terminalWidth | 80 | 终端宽度（字符数） |
| supportsAnsi | true | 是否支持 ANSI 颜色 |
| ideMode | false | 是否为 IDE 模式 |

终端宽度适配规则：
- 代码块宽度不超过 `terminalWidth - 4`（留出边距）
- 长行自动换行（`wrapLines = true`）
- 表格宽度适配终端宽度，超宽列截断
- `terminalWidth = 0` 或未设置时，使用默认值 80

### ANSI 颜色支持

当 `supportsAnsi = true` 时：
- 工具名称使用高亮颜色
- 错误信息使用红色
- 成功信息使用绿色
- 折叠标记使用灰色/暗色

当 `supportsAnsi = false` 时：
- 所有输出使用纯文本
- 不插入任何 ANSI 转义序列
- 适用于日志文件、管道输出等不支持颜色的场景

### IDE 模式切换

当 `ideMode = true` 时，渲染策略切换为 IDE 适配模式：

- **结构化输出**：工具调用和结果以结构化面板展示，而非纯文本
- **代码高亮**：使用 IDE 的语法高亮引擎，而非终端 ANSI 颜色
- **行号显示**：根据 `lineNumbers` 参数决定是否显示行号
- **可折叠区域**：长输出自动折叠，用户可点击展开
- **Markdown 渲染**：使用 IDE 的 Markdown 渲染器，支持更丰富的格式

当 `ideMode = false` 时：
- 使用终端友好的纯文本格式
- ANSI 颜色编码
- 简单的缩进和分隔线

### 连续操作折叠逻辑

`foldConsecutiveOperations()` 实现连续相同工具调用的折叠，是渲染适配的核心功能：

**折叠检测**：
1. 仅处理 `assistant` 角色消息中的 `tool_use` 块
2. 提取消息中的 `tool_use` 块和其它块
3. 如果 `tool_use` 数量 ≤ `foldThreshold`（默认 3），不需要折叠

**折叠执行**（`detectAndFoldConsecutive()`）：
1. 遍历 `tool_use` 块列表
2. 计算连续相同 `tool.name` 的调用数量
3. 连续数量 > `foldThreshold` 时折叠：
   - 保留第一个调用块
   - 在 `input` 字段添加折叠元数据：
     ```
     _folded: true
     _foldedCount: 5
     _foldedNote: "Read 连续调用 5 次，已折叠"
     ```
4. 连续数量 ≤ `foldThreshold` 时不折叠，保留原始块

**消息重建**：
- 非 `tool_use` 块保持原始顺序
- 折叠后的 `tool_use` 块替换原始块列表
- 保持消息的角色、时间戳等元数据不变

### 裁剪标记渲染

当消息被裁剪时，插入的裁剪标记以 `system` 角色呈现：

```
[N 条早期消息已被裁剪]
```

- 使用 system 角色确保不被 LLM 误解为用户或助手消息
- 在 IDE 模式下可渲染为可点击的"查看更多"按钮
- 在终端模式下以灰色文本显示

## 关键参数
- terminalWidth: number  # 终端宽度（默认 80）
- supportsAnsi: boolean  # 是否支持 ANSI 颜色（默认 true）
- ideMode: boolean  # 是否为 IDE 模式（默认 false）
- foldThreshold: number  # 连续相同工具调用的折叠阈值（默认 3）
- markdown: boolean  # 是否渲染 Markdown（默认 true）
- codeHighlight: boolean  # 是否启用代码高亮（默认 true）
- lineNumbers: boolean  # 是否显示行号（默认 false）
- wrapLines: boolean  # 是否自动换行（默认 true）

## 失败模式
- 终端宽度为 0 或极小 → 使用默认值 80，避免除零错误
- ANSI 颜色在不支持的终端中显示 → 输出乱码，用户应设置 supportsAnsi = false
- IDE 模式下结构化输出解析失败 → 降级为纯文本渲染
- 折叠后消息结构异常 → 保留原始消息，跳过折叠
- 裁剪标记被误认为 LLM 消息 → 使用 system 角色确保正确分类