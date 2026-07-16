# 清点成分

## 来源
- 源码文件：src/constants/prompts.ts
- 关键函数：getSystemPrompt(), getSimpleIntroSection(), getSimpleSystemSection(), getSimpleDoingTasksSection(), getActionsSection(), getOutputEfficiencySection(), getSimpleToneAndStyleSection()

## 核心逻辑
提示成分按稳定性分类：

**稳定成分**（跨会话不变）：
1. **身份框架**（getSimpleIntroSection）：智能体角色和基本能力
2. **系统规则**（getSimpleSystemSection）：权限模式、系统提醒、钩子反馈
3. **行为规则**（getSimpleDoingTasksSection）：
   - 代码风格：不添加未请求的改进、不过度设计、默认不写注释（ant）
   - 任务执行：先阅读再修改、避免创建不必要文件
   - 安全约束：OWASP Top 10 防护
4. **行动谨慎**（getActionsSection）：不可逆操作需确认、blast radius 控制
5. **输出效率**（getOutputEfficiencySection）：简洁直接、避免填充
6. **语气风格**（getSimpleToneAndStyleSection）：无 emoji、简洁、引用格式

**易变成分**（每轮可能变化）：
- 语言偏好、环境详情、技能发现、MCP 指令、内存

## 关键参数
- CYBER_RISK_INSTRUCTION  # 网络风险指令
- FRONTIER_MODEL_NAME  # 前沿模型名
- CLAUDE_4_5_OR_4_6_MODEL_IDS  # 模型 ID
- process.env.USER_TYPE === 'ant'  # ant 特定规则
- getOutputStyleConfig()  # 输出风格配置

## 失败模式
- 稳定成分误分类为易变 → 缓存命中率下降
- ant 特定规则泄漏到外部构建 → feature gate 隔离
- 行为规则冲突 → 优先级排序
