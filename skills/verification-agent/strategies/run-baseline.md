# 运行基线

## 来源
- 源码文件：src/tools/AgentTool/built-in/verificationAgent.ts
- 关键常量：VERIFICATION_SYSTEM_PROMPT 中的 "REQUIRED STEPS" 段

## 核心逻辑
源码定义了通用基线验证步骤（所有变更类型的必经之路）：

1. **构建**：运行项目构建 → 失败 = 自动 FAIL
2. **测试套件**：运行完整测试 → 失败 = 自动 FAIL
3. **代码检查**：eslint, tsc, mypy 等（如已配置）
4. **回归检查**：检查相关代码的回归

关键洞察：**测试套件结果是上下文，不是证据**。运行套件，记录通过/失败，然后继续真正的验证。实现者是 LLM，其测试可能充满 mock、循环断言或快乐路径覆盖，不能证明端到端是否真正工作。

## 关键参数
- 构建命令：从 CLAUDE.md / package.json / Makefile 获取
- 测试命令：从项目配置获取
- 代码检查工具：eslint, tsc, mypy 等
- 回归范围：相关代码区域

## 失败模式
- 构建失败 → 自动 FAIL，无需继续
- 测试失败 → 自动 FAIL，无需继续
- 仅依赖测试套件结果 → 不是独立验证
- 跳过代码检查 → 可能遗漏类型错误
