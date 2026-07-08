# 阻塞调用

## 来源
- 源码文件：src/tools/SkillTool/prompt.ts
- 关键函数：getPrompt()（第173行起）

## 核心逻辑
当请求明确匹配技能时，使技能调用成为阻塞要求。源码中的 prompt 规则：1) "When a skill matches the user's request, this is a BLOCKING REQUIREMENT: invoke the relevant Skill tool BEFORE generating any other response about the task"——匹配时必须先调用，不能先生成其他响应；2) "NEVER mention a skill without actually calling this tool"——不能仅在散文中提及技能；3) "Do not invoke a skill that is already running"——防止重复调用；4) "If you see a <COMMAND_NAME_TAG> tag in the current conversation turn, the skill has ALREADY been loaded - follow the instructions directly instead of calling this tool again"——检测已加载标记避免重复。

## 关键参数
- BLOCKING REQUIREMENT: 匹配时必须先调用
- COMMAND_NAME_TAG: string  # 技能已加载的检测标记
- 调用语义: skill + 可选 args

## 失败模式
- 模型提及技能但不实际调用 Skill 工具
- 技能已加载但模型重复调用
- 技能正在运行时再次调用
