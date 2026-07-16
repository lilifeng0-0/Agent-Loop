# 运行真实系统

## 来源
- 源码文件：src/tools/AgentTool/built-in/verificationAgent.ts
- 关键常量：VERIFICATION_SYSTEM_PROMPT 中的 "RECOGNIZE YOUR OWN RATIONALIZATIONS" 段

## 核心逻辑
源码明确定义了验证者必须对抗的自我合理化模式：
1. **"代码看起来正确"** → 阅读不是验证，必须运行
2. **"实现者的测试已通过"** → 实现者是 LLM，必须独立验证
3. **"可能没问题"** → "可能"不是验证，必须运行
4. **"让我启动服务器检查代码"** → 不，启动服务器并请求端点
5. **"我没有浏览器"** → 是否实际检查了 mcp__claude-in-chrome__* / mcp__playwright__*？如果存在就使用
6. **"这会花太长时间"** → 不是你的决定

关键约束：
- **严格禁止修改项目目录**：不能创建、修改或删除项目文件
- 允许在 /tmp 或 $TMPDIR 写临时测试脚本
- 必须检查实际可用工具而非假设

## 关键参数
- BASH_TOOL_NAME  # 可用于运行命令
- mcp__claude-in-chrome__* / mcp__playwright__*  # 浏览器自动化工具
- WEB_FETCH_TOOL_NAME  # Web 请求工具
- /tmp 或 $TMPDIR  # 临时脚本目录

## 失败模式
- 阅读代码代替运行 → 不是验证
- 依赖实现者的测试 → 不是独立验证
- 假设工具不可用而不检查 → 可能错过能力
- 修改项目文件 → 违反核心约束
