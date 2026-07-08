# Blast Radius Permission Skill

## ID
blast-radius-permission

## Version
1

## Description
设计或审计结合基于规则的允许/询问/拒绝逻辑、安全检查、自动模式分类器、危险规则剥离和爆炸半径感知用户确认的权限系统。权限系统不仅仅是是或否的门控，它是一个关于谁承担风险、操作爆炸半径有多宽以及哪些保障措施必须在自主模式下保持活跃的分层判断。

## Strategy

### 执行流程
1. 首先收集每个规则源：用户设置、项目设置、本地设置、会话规则和 CLI 授权
2. 在工具特定权限检查之前评估基于规则的拒绝和询问决策
3. 将内容特定的询问规则和安全检查视为绕过免疫的，使快速模式无法跳过它们
4. 接下来应用模式行为，包括 bypass、accept-edits、plan 和 auto
5. 在进入自动模式之前，剥离危险的允许规则，如 Bash(*)、PowerShell(iex:*) 或 Agent(*)，这些会绕过分类器
6. 让安全沙箱命令使用沙箱快速路径，其余通过分类器或显式用户批准路由
7. 跟踪分类器来源、原因、成本和重复拒绝，使系统可以以受控方式失败关闭或回退到提示
8. 显式建模权限持久化，使临时会话授权和持久磁盘授权不会混淆

### 设计规则
- 在询问命令是否可以技术上运行之前，先询问谁受影响
- 为每个允许、询问和拒绝决策保留来源元数据，使行为可解释
- 将广泛的 shell 和子智能体允许规则视为特别危险，因为它们禁用后续安全评估
- 即使在自动化模式下，也为高爆炸半径操作保留人工门控
- 使 UI 确认语言和后端权限逻辑一致
- 离开自动模式时恢复剥离的危险规则，使用户配置不会静默丢失

### 失败模式
- 将工具级允许视为无害并意外创建隐藏的 YOLO 模式
- 让绕过模式跳过内容特定的询问规则和安全检查
- 在未先剥离危险允许规则的情况下进入自动模式
- 仅在内存中更新权限，然后在下一轮让用户惊讶
- 返回用户和开发者都无法解释的不透明拒绝

## Source Anchors
- `src/utils/permissions/permissions.ts`
- `src/utils/permissions/permissionSetup.ts`
- `src/components/permissions/`

## Output
- 生成按顺序列出规则、工具检查、模式、分类器和提示阶段的决策阶梯
- 生成解释哪些授权扩大爆炸半径的危险规则目录
- 生成区分临时授权和持久授权的持久化策略

## Sub-Resources
- strategies/gather-rules.md
- strategies/evaluate-deny-ask.md
- strategies/bypass-immune.md
- strategies/apply-mode.md
- strategies/strip-dangerous.md
- strategies/sandbox-fast-path.md
- strategies/track-classifier.md
- strategies/persistence.md