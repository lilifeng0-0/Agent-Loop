# 规范化配置

## 来源
- 源码文件：src/services/mcp/config.ts, src/services/mcp/types.ts
- 关键函数：getAllMcpConfigs(), addScopeToServers(), expandEnvVars()

## 核心逻辑
配置规范化处理不同传输类型和配置来源：

1. **传输类型分类**（ScopedMcpServerConfig）：
   - stdio：子进程通信（command + args + env）
   - sse：服务器推送事件（url + headers）
   - http：Streamable HTTP（url + headers）
   - ws：WebSocket（url + headers）
   - sdk：SDK 管理的传输占位符
   - sse-ide / ws-ide：编辑器集成
   - claudeai-proxy：claude.ai 代理

2. **配置范围**（ConfigScope）：
   - project：.mcp.json 文件
   - user：全局用户配置
   - local：本地项目配置
   - dynamic：动态添加（智能体 frontmatter）
   - enterprise：企业管理配置
   - claudeai：claude.ai 连接器

3. **环境变量展开**：expandEnvVars() 处理配置中的 ${VAR} 引用

4. **去重**：dedupPluginMcpServers() / dedupClaudeAiMcpServers() 基于签名去重

## 关键参数
- McpServerConfigSchema()  # 配置验证模式
- addScopeToServers(): Record<string, ScopedMcpServerConfig>  # 添加范围
- expandEnvVars(): {expanded, missingVars}  # 环境变量展开
- getMcpServerSignature(): string | null  # 去重签名
- unwrapCcrProxyUrl(): string  # CCR 代理 URL 解包

## 失败模式
- 配置验证失败 → McpServerConfigSchema 报错
- 环境变量缺失 → missingVars 报告
- 插件与手动配置重复 → 签名去重
