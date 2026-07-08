# 引导处理

## 来源
- 源码文件：src/services/mcp/client.ts, src/services/mcp/elicitationHandler.ts
- 关键函数：runElicitationHooks(), runElicitationResultHooks(), ElicitRequestSchema

## 核心逻辑
MCP 引导（Elicitation）处理用户交互式认证或确认流程：

1. **引导请求**（ElicitRequestSchema）：
   - 服务器发送引导请求（如 OAuth 认证 URL）
   - ElicitRequestURLParams 包含引导 URL 和参数

2. **引导钩子**：
   - runElicitationHooks() 执行引导前钩子
   - runElicitationResultHooks() 执行引导结果钩子
   - 钩子可以自动解析引导或修改引导参数

3. **引导等待状态**（ElicitationWaitingState）：
   - 跟踪引导的等待状态
   - 超时管理
   - 用户取消处理

4. **工具调用重试**：
   - 引导完成后重试工具调用
   - 仅在引导成功时重试

## 关键参数
- ElicitRequestSchema  # 引导请求模式
- ElicitResult  # 引导结果
- ElicitationWaitingState  # 等待状态
- runElicitationHooks()  # 引导钩子
- runElicitationResultHooks()  # 结果钩子

## 失败模式
- 引导超时 → 返回错误给调用者
- 用户取消引导 → 中止工具调用
- 钩子自动解析失败 → 回退到用户交互
