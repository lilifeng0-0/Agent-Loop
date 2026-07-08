# 合并技能

## 来源
- 源码文件：src/tools/SkillTool/SkillTool.ts
- 关键函数：getAllCommands()（第81行起）

## 核心逻辑
小心合并本地技能和 MCP 技能，但过滤掉不是真正技能的普通 MCP 提示。getAllCommands() 的实现：1) 从 AppState 获取 MCP 命令，仅保留 type === 'prompt' && loadedFrom === 'mcp' 的条目（过滤掉普通 MCP 提示，防止模型猜测 mcp__server__prompt 名称通过 SkillTool 调用）；2) 通过 getCommands(getProjectRoot()) 获取本地/捆绑技能；3) 使用 lodash uniqBy([...localCommands, ...mcpSkills], 'name') 去重合并，本地技能优先。MCP 技能保留命名空间（mcp__servername__toolname 格式）以避免冲突。

## 关键参数
- mcp.commands: Command[]  # MCP 服务器提供的命令
- loadedFrom: 'mcp'  # MCP 技能的来源标记
- type: 'prompt'  # 仅保留 prompt 类型
- uniqBy key: 'name'  # 去重键，本地优先

## 失败模式
- 普通 MCP 提示泄漏到技能列表（非技能但可调用）
- 命名冲突：本地和 MCP 技能同名时 MCP 被去重
- MCP 服务器未连接时技能列表不完整
