# 定义命令身份

## 来源
- 源码文件：src/tools/SkillTool/prompt.ts
- 关键函数：formatCommandDescription()、getCommandDescription()

## 核心逻辑
定义命令身份：名称、描述、whenToUse 和显示名称。源码中的身份构建：1) getCommandDescription() 组合 description + whenToUse（如 "PDF工具 - 生成PDF文档"），超过 MAX_LISTING_DESC_CHARS(250) 时截断加省略号；2) formatCommandDescription() 格式化为 "- name: description" 列表项；3) 插件技能使用 userFacingName（通过 getCommandName() 获取），可能与 cmd.name 不同（插件命名空间）；4) 输入模式定义 skill（必填，技能名）和 args（可选，参数）。

## 关键参数
- MAX_LISTING_DESC_CHARS: 250  # 描述截断上限
- skill: string  # 技能名称（必填）
- args: string  # 可选参数
- userFacingName: string  # 插件技能的显示名称

## 失败模式
- whenToUse 过长导致列表超出预算
- 插件技能显示名称与内部名称不一致导致混淆
- 描述过于通用（营销文案）而非高信号触发语言
