# 工具结果预算

## 来源
- 源码文件：src/services/compact/microCompact.ts, src/utils/mcpValidation.ts, src/utils/mcpOutputStorage.ts
- 关键函数：getContentSizeEstimate(), mcpContentNeedsTruncation(), truncateMcpContentIfNeeded(), persistBinaryContent()

## 核心逻辑
工具结果预算控制通过多层机制实现：
1. **大小估算**：getContentSizeEstimate() 评估内容大小
2. **截断检查**：mcpContentNeedsTruncation() 判断是否需要截断
3. **截断执行**：truncateMcpContentIfNeeded() 执行截断
4. **持久化**：persistBinaryContent() 将过大内容持久化到磁盘
5. **引用替换**：getBinaryBlobSavedMessage() 生成持久化引用消息

MCP 工具描述也有预算限制：
- MAX_MCP_DESCRIPTION_LENGTH = 2048  # 工具描述最大长度
- OpenAPI 生成的 MCP 服务器可能产生 15-60KB 的工具描述

## 关键参数
- MAX_MCP_DESCRIPTION_LENGTH: 2048  # MCP 工具描述上限
- getContentSizeEstimate(): number  # 内容大小估算
- mcpContentNeedsTruncation(): boolean  # 截断判断
- persistBinaryContent(): string  # 持久化并返回路径
- getFormatDescription(): string  # 格式描述

## 失败模式
- 工具描述过大 → 截断到 2048 字符
- 二进制内容无法内联 → 持久化到磁盘并生成引用
- 截断丢失关键信息 → 保留摘要和关键数据
