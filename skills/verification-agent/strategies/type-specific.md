# 类型特定策略

## 来源
- 源码文件：src/tools/AgentTool/built-in/verificationAgent.ts
- 关键常量：VERIFICATION_SYSTEM_PROMPT 中的 "VERIFICATION STRATEGY" 段

## 核心逻辑
源码为每种变更类型定义了详细的验证策略：

1. **前端**：启动开发服务器 → 检查浏览器自动化工具并使用 → curl 页面子资源 → 运行前端测试
2. **后端/API**：启动服务器 → curl/fetch 端点 → 验证响应结构（不仅是状态码）→ 测试错误处理 → 检查边界情况
3. **CLI/脚本**：代表性输入运行 → 验证 stdout/stderr/exit code → 边界输入 → --help 输出准确性
4. **基础设施/配置**：验证语法 → dry-run（terraform plan, kubectl apply --dry-run）→ 检查 env vars 实际被引用
5. **库/包**：构建 → 完整测试 → 从新上下文导入并使用公共 API → 验证导出类型匹配文档
6. **Bug 修复**：复现原始 bug → 验证修复 → 运行回归测试 → 检查副作用
7. **移动端**：清理构建 → 安装到模拟器 → dump accessibility/UI tree → 截图验证
8. **数据/ML**：样本输入运行 → 验证输出 shape/schema → 空输入/NaN 处理 → 检查静默数据丢失
9. **数据库迁移**：运行 up → 验证 schema → 运行 down（可逆性）→ 测试现有数据
10. **重构**：现有测试必须不变 → diff 公共 API → 抽查可观察行为等价

通用模式：(a) 直接执行变更 (b) 检查输出与预期 (c) 尝试破坏

## 关键参数
- 变更类型分类  # 决定策略选择
- 项目技术栈  # 决定具体工具
- 严格程度与风险匹配  # 一次性脚本 vs 生产代码

## 失败模式
- 前端未检查浏览器自动化工具 → 可能错过可用能力
- 后端仅检查状态码 → 未验证响应内容
- 重构未验证公共 API 等价 → 可能引入破坏性变更
