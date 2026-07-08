# 分叉上下文

## 来源
- 源码文件：src/tools/AgentTool/forkSubagent.ts
- 关键函数：buildForkedMessages()、isInForkChild()

## 核心逻辑
分叉子智能体继承父完整对话上下文。buildForkedMessages() 为缓存共享构建字节一致的 API 请求前缀：1) 克隆父 assistant 消息保留所有内容块；2) 为每个 tool_use 块生成相同占位符 tool_result（FORK_PLACEHOLDER_RESULT）；3) 追加分叉指令文本块。仅最终文本块因智能体而异，最大化缓存命中。isInForkChild() 通过检测 FORK_BOILERPLATE_TAG 防止递归分叉。buildWorktreeNotice() 为隔离工作树注入路径翻译提示。

## 关键参数
- FORK_PLACEHOLDER_RESULT: 'Fork started — processing in background'  # 所有分叉子智能体共享的占位符
- FORK_BOILERPLATE_TAG: string  # 递归分叉检测标记
- FORK_DIRECTIVE_PREFIX: string  # 指令前缀

## 失败模式
- 递归分叉：fork 子智能体保留 Agent 工具但必须拒绝再次分叉
- 缓存未命中：占位符文本不一致导致前缀不匹配
- 工作树路径混淆：继承的上下文路径指向父目录而非 worktree
