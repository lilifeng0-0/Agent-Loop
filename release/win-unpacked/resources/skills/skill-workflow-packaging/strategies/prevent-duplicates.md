# 防止重复

## 来源
- 源码文件：src/tools/SkillTool/SkillTool.ts、src/tools/SkillTool/prompt.ts
- 关键函数：validateInput()、getPrompt()

## 核心逻辑
当技能已加载或已在运行时防止重复调用。源码中的防护机制：1) prompt 规则："Do not invoke a skill that is already running"——防止运行中重复；2) COMMAND_NAME_TAG 检测："If you see a <COMMAND_NAME_TAG> tag in the current conversation turn, the skill has ALREADY been loaded - follow the instructions directly instead of calling this tool again"——检测已加载标记；3) validateInput() 检查：空技能名拒绝（errorCode:1）、未知技能拒绝（errorCode:2）、disableModelInvocation 拒绝（errorCode:4）、非 prompt 类型拒绝（errorCode:5）；4) 远程技能需先通过 DiscoverSkills 发现（errorCode:6）。

## 关键参数
- COMMAND_NAME_TAG: string  # 技能已加载检测标记
- errorCode: 1-6  # 不同验证失败类型
- disableModelInvocation: boolean  # 禁止模型调用标记

## 失败模式
- 模型忽略 COMMAND_NAME_TAG 重复调用
- 技能正在运行时再次调用导致状态不一致
- 远程技能未发现就调用导致失败
