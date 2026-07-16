# Message Postprocess Skill

## ID
message-postprocess

## Version
1

## Description
管理消息的后处理流程，包括输出格式化、内容过滤和流式渲染控制。

## Strategy

### 流式管道
1. SSE 解析：解析服务端推送的事件流
2. 内容块累积：将流式内容块累积为完整内容
3. Yield 控制：按内容块类型决定何时 yield
4. 渲染适配：根据终端/IDE 适配渲染方式

### 格式化规则
- markdown: true           # 是否渲染 Markdown
- codeHighlight: true      # 是否启用代码高亮
- lineNumbers: false       # 是否显示行号
- wrapLines: true          # 是否自动换行

### 过滤规则
- filterSensitive: true    # 是否过滤敏感信息
- sensitivePatterns:       # 敏感信息正则
  - api_key_pattern: "sk-[a-zA-Z0-9]{32,}"
  - token_pattern: "ghp_[a-zA-Z0-9]{36}"
  - password_pattern: "password[=:]\s*\S+"
- replacementText: "[REDACTED]"

### 流式控制
- sseBufferSize: 4096      # SSE 缓冲区大小
- yieldOnCompleteBlock: true  # 完整内容块时 yield
- yieldInterval: 50        # yield 间隔（毫秒）
- maxBufferBeforeYield: 1024  # yield 前最大缓冲

### 渲染适配
- terminalWidth: 80        # 终端宽度
- supportsAnsi: true       # 是否支持 ANSI 颜色
- ideMode: false           # 是否为 IDE 模式

## Sub-Resources
- strategies/formatting.md
- strategies/filtering.md
- strategies/streaming.md
- strategies/rendering.md