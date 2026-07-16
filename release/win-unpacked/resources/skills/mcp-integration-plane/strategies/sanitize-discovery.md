# 清理发现数据

## 来源
- 源码文件：src/services/mcp/client.ts
- 关键函数：fetchToolsForClient(), normalizeNameForMCP(), recursivelySanitizeUnicode()

## 核心逻辑
发现数据的清理和规范化：

1. **Unicode 清理**：
   - recursivelySanitizeUnicode() 递归清理工具描述中的问题字符
   - 防止编码问题导致的 API 错误

2. **描述修剪**：
   - MAX_MCP_DESCRIPTION_LENGTH = 2048 字符
   - OpenAPI 生成的 MCP 服务器可能产生 15-60KB 的工具描述
   - 修剪后保留描述意图，减少 p95 尾部

3. **工具注释保留**：
   - readOnly 提示：工具不修改状态
   - destructive 提示：工具可能造成破坏性操作
   - 注释在工具发现时附加，不影响工具调用

4. **名称规范化**：
   - normalizeNameForMCP() 规范化服务器名称
   - buildMcpToolName() 构建工具全限定名（mcp__server__tool）
   - 处理名称冲突和特殊字符

## 关键参数
- MAX_MCP_DESCRIPTION_LENGTH: 2048  # 描述上限
- recursivelySanitizeUnicode()  # Unicode 清理
- normalizeNameForMCP(): string  # 名称规范化
- buildMcpToolName(): string  # 工具名构建
- ListToolsResultSchema  # 工具列表验证

## 失败模式
- Unicode 字符导致 API 错误 → 递归清理
- 描述过长浪费 token → 修剪到 2048
- 工具名冲突 → normalizeNameForMCP 处理
