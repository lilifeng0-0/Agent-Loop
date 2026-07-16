---
id: compose-worktree
version: 1
type: prompt
label: Git Worktree 隔离
description: 使用 Git worktree 创建隔离工作区，避免主分支污染
category: strategy
icon: git-branch
strategiesDir: strategies
phase: tool-execution
orderInPhase: 7
---

# Git Worktree 隔离 Skill

## 概述

隔离式开发。使用 Git worktree 创建独立的工作目录，在不影响主分支的情况下进行开发——1.创建 worktree 2.在隔离环境中工作 3.完成后合并回主分支 4.清理 worktree。Worktree 的价值在于物理隔离：主分支始终处于可工作状态，任何实验性改动都不会污染主工作区。

## 执行流程

### 1. 评估是否需要 Worktree

在开始工作前，判断是否需要创建 worktree：

**需要 worktree 的场景**：
- 实验性改动（可能需要多次尝试）
- 长时间开发任务（期间主分支可能有其他提交）
- 需要同时在不同分支上工作
- 改动范围较大，可能影响主分支稳定性

**不需要 worktree 的场景**：
- 只读操作（查看代码、搜索）
- 单文件小修改（一行配置变更）
- 紧急 hotfix（需要立即合入主分支）

### 2. 创建 Worktree

```bash
# 基于当前分支创建 worktree
git worktree add ../feature-xxx feature-xxx

# 基于新分支创建 worktree
git worktree add -b feature-xxx ../feature-xxx main

# 验证 worktree 创建成功
git worktree list
```

创建后确认：
- [ ] Worktree 目录已创建
- [ ] 分支名称正确
- [ ] 基于正确的起始分支
- [ ] 主工作区不受影响

### 3. 在隔离环境中工作

在 worktree 目录中执行所有开发操作：

```bash
cd ../feature-xxx
# 所有开发操作在此目录中进行
```

工作规范：
- 所有文件修改在 worktree 中进行
- 所有测试在 worktree 中运行
- 提交到 worktree 对应的分支
- 主工作区保持干净可工作状态

### 4. 合并回主分支

开发完成并验证通过后：

```bash
# 回到主工作区
cd ../main-repo

# 合并 worktree 分支
git merge feature-xxx

# 或创建 PR
gh pr create --head feature-xxx --base main
```

合并前检查：
- [ ] 所有测试通过
- [ ] 代码审查完成
- [ ] 无合并冲突
- [ ] 主分支是最新状态

### 5. 清理 Worktree

合并完成后，及时清理 worktree：

```bash
# 删除 worktree
git worktree remove ../feature-xxx

# 删除分支（如已合并）
git branch -d feature-xxx

# 验证清理完成
git worktree list
```

清理检查：
- [ ] Worktree 目录已删除
- [ ] 临时分支已删除
- [ ] `git worktree list` 无残留条目
- [ ] 主工作区状态正常

## 铁律/规则

### ✅ 必须做

- 在 worktree 中进行所有开发操作
- 合并前在 worktree 中运行完整测试
- 合并后立即清理 worktree
- 定期检查并清理遗留的 worktree

### ❌ 禁止做

- 禁止直接在主分支修改（除非是紧急 hotfix）
- 禁止忘记清理 worktree
- 禁止在 worktree 中修改主分支的文件
- 禁止创建 worktree 后不记录（导致遗忘）

## 反模式

### 反模式 1："就改一行不需要 worktree"

**合理化借口**："只是改一个配置值，用不着创建 worktree。"
**问题**：小改动也可能破坏主分支。一行配置错误可能导致整个项目无法构建，而主分支被污染后回退成本更高。
**正确做法**：除非是紧急 hotfix，否则一律使用 worktree 隔离。

### 反模式 2：Worktree 堆积不清理

**合理化借口**："留着以后可能还用得到。"
**问题**：未清理的 worktree 占用磁盘空间、积累过时代码、混淆分支状态。时间越久越难判断哪些 worktree 还需要。
**正确做法**：合并后立即清理。需要时再创建，Git worktree 创建成本很低。

### 反模式 3：在 Worktree 中修改共享文件

**合理化借口**："这个配置文件两边都需要改。"
**问题**：在 worktree 中修改主分支也依赖的文件，可能导致合并冲突或主分支行为异常。
**正确做法**：共享文件的修改应在主分支进行，然后同步到 worktree。

### 反模式 4：忘记同步主分支更新

**合理化借口**："我的功能还没做完，不需要同步主分支。"
**问题**：长时间不同步主分支，合并时冲突量巨大，甚至可能基于过时的代码开发。
**正确做法**：定期将主分支的更新合并到 worktree 分支（至少每天一次）。