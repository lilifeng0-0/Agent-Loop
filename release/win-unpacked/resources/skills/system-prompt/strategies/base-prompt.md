# 系统提示词基础构建

## 来源
- 源码文件：src/skills/system-prompt.ts
- 关键函数：SystemPromptSkill.execute(), assemblePrompt(), loadStrategies(), mergePromptSections(), buildSections()

## 核心逻辑

系统提示词采用**静态区 + 动态区**两层架构，中间以 `BOUNDARY_MARKER` 分隔。静态区内容在会话期间稳定不变（可被上游缓存），动态区内容随上下文变化而重建。

### 静态区组装顺序（BOUNDARY 之前，可缓存）

1. **Intro**（`section-intro.md`）— Agent 的基本身份和能力描述，定义"你是谁"
2. **System**（`section-system.md`）— 系统级行为规则，定义核心约束和操作边界
3. **Doing Tasks**（`section-doing-tasks.md`）— 任务执行指导，定义如何推进和完成任务
4. **Actions**（`section-actions.md`）— 行动谨慎性规则，定义何时需要确认或谨慎操作
5. **Using Tools**（`section-using-tools.md`）— 工具使用指导，定义工具调用的规范和最佳实践
6. **Tone & Style**（`section-tone-style.md`）— 语气与风格，定义回复的语言风格和格式偏好
7. **Output Efficiency**（`section-output-efficiency.md`）— 输出效率，定义回复的简洁性和信息密度

### Provider 特定策略覆盖机制

系统提示词支持按 LLM Provider 自动切换策略目录：

```
PROVIDER_STRATEGY_DIRS = {
  anthropic: 'skills/system-prompt/strategies/anthropic',
  openai:    'skills/system-prompt/strategies/gpt',
  deepseek:  'skills/system-prompt/strategies/deepseek',
  gemini:    'skills/system-prompt/strategies/gemini',
  default:   'skills/prompt-assembly-architecture/strategies',
}
```

覆盖逻辑：
1. 先加载默认目录（`DEFAULT_STRATEGIES_DIR`）的所有策略文件
2. 再加载 Provider 特定目录的策略文件
3. Provider 特定策略**覆盖**默认策略的同名 section（按 section name 匹配）
4. 未被覆盖的 section 保留默认内容
5. 如果 Provider 对应的目录不存在，静默回退到默认策略

### 合并流程

`mergePromptSections()` 执行策略合并：
- 构建 Provider 段落的 `name → PromptSection` 映射
- 遍历默认段落列表，如果 Provider 有同名段落则替换
- 返回合并后的段落列表，保持原始组装顺序

### 拼接规则

`assemblePrompt()` 按 Claude Code 的组装顺序拼接：
- 静态区各 section 之间以 `\n\n` 分隔
- 静态区与动态区之间插入 `BOUNDARY_MARKER`
- 空内容 section 跳过（不插入空段落）
- 最终从 prompt 中移除 `BOUNDARY_MARKER`（它是内部标记，不应出现在实际提示词中）

### 回退机制

当策略文件未加载且无 `baseDir` 时，使用默认提示词回退：
- 基础角色指引（"你是一个智能助手"）
- 工具调用强制指导（必须通过 function calling 机制调用工具）
- 任务完成规则（不编造结果）
- 工具调用后行为规则（防止循环调用）
- 从 `context.tools` 读取工具列表并追加
- 从 `context.params.availableSkills` 读取技能列表并追加

## 关键参数
- STATIC_SECTION_FILES: readonly string[]  # 静态区策略文件列表（7 个 section）
- DYNAMIC_SECTION_FILES: readonly string[]  # 动态区策略文件列表（5 个 section）
- SECTION_KEY_MAP: Record<string, string>  # 策略文件名 → sections 对象中的 key 映射
- PROVIDER_STRATEGY_DIRS: Record<string, string>  # Provider → 策略目录映射
- DEFAULT_STRATEGIES_DIR: string  # 默认策略目录路径
- BOUNDARY_MARKER: string  # 静态/动态边界标记（`__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__`）
- maxPromptLength: number  # 系统提示词最大长度（默认 16000）

## 失败模式
- 策略文件未加载且无 baseDir → 使用默认提示词回退，LLM 获得基本角色指引
- Provider 策略目录不存在 → 静默回退到默认策略，记录 warn 日志
- Provider 切换但 execute 是同步方法 → 仅记录警告，实际切换应在初始化阶段完成
- 策略文件格式错误 → MarkdownStrategySkill 抛出异常，SystemPromptSkill 返回 SkillError