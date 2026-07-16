# 静态区域

## 来源
- 源码文件：src/constants/prompts.ts
- 关键函数：getSimpleIntroSection(), getSimpleSystemSection(), getSimpleDoingTasksSection(), getActionsSection(), getOutputEfficiencySection(), getSimpleToneAndStyleSection()

## 核心逻辑
静态区域包含边界前的所有跨会话稳定内容：

1. **身份框架**（getSimpleIntroSection）：
   - "You are an interactive agent that helps users with software engineering tasks"
   - CYBER_RISK_INSTRUCTION 网络风险指令
   - URL 安全约束

2. **系统规则**（getSimpleSystemSection）：
   - 权限模式说明
   - 系统提醒标签说明
   - 钩子反馈处理
   - 自动压缩通知

3. **行为规则**（getSimpleDoingTasksSection）：
   - 代码风格子项（ant 特定：默认不写注释、验证完成状态）
   - 任务执行规则
   - 安全约束

4. **行动谨慎**（getActionsSection）：
   - 不可逆操作需确认
   - blast radius 控制
   - 授权范围匹配

5. **输出效率**（getOutputEfficiencySection）：
   - ant：流畅散文、完整句子、避免术语
   - 外部：简洁直接、避免填充

6. **语气风格**（getSimpleToneAndStyleSection）：
   - 无 emoji、简洁、file_path:line_number 引用格式

## 关键参数
- scope: 'global'  # 静态区域缓存范围
- shouldUseGlobalCacheScope()  # 全局缓存范围判断
- CYBER_RISK_INSTRUCTION  # 网络风险指令
- process.env.USER_TYPE  # ant 特定规则门控

## 失败模式
- 静态区域读取运行时状态 → 缓存失效
- ant 规则泄漏到外部 → feature gate 隔离
- 行为规则过于严格 → 限制智能体能力
