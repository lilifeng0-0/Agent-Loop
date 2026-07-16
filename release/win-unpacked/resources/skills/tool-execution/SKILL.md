# Tool Execution Skill

## ID
tool-execution

## Version
1

## Description
管理工具调用的执行流程，包括参数验证、超时控制和结果处理。

## Strategy

### 参数验证
1. 检查必需参数是否提供
2. 检查参数类型是否符合 schema
3. 检查参数值是否在合法范围内
4. 对文件路径进行安全检查

### 超时控制
- defaultTimeout: 30000    # 默认超时（毫秒）
- toolTimeouts:            # 按工具设置超时
  - read_file: 10000
  - write_file: 15000
  - execute_command: 60000
  - search: 30000

### 结果截断
- maxResultLength: 50000   # 工具结果最大长度
- truncationMarker: "\n...[truncated]...\n"
- preserveHead: 100        # 截断时保留头部行数
- preserveTail: 100        # 截断时保留尾部行数

### 并发控制
- maxConcurrent: 1         # 最大并发工具调用数
- priorityQueue: true      # 是否使用优先级队列

## Sub-Resources
- strategies/validation.md
- strategies/timeout.md
- strategies/truncation.md
- strategies/concurrency.md