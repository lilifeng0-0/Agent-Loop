# 分离风格

## 来源
- 源码文件：src/constants/prompts.ts
- 关键函数：getSimpleToneAndStyleSection()（第430-442行）、getOutputEfficiencySection()（第403-428行）

## 核心逻辑
将风格约束与任务规则分开。源码中风格和任务是独立章节：1) Tone and Style 节：不使用 emoji（除非用户要求）、响应简短简洁、引用代码时包含 file_path:line_number、引用 GitHub 时使用 owner/repo#123 格式、工具调用前不用冒号；2) Output Efficiency 节（外部用户）：直奔主题、先试最简方案、文本输出聚焦于决策/状态/错误、一句话能说清不用三句；3) Output Efficiency 节（ant 用户）：更详细的散文式写作指导，假设用户已离开并丢失上下文，使用完整语法正确的句子，避免语义回溯。风格规则不影响任务执行的正确性判断。

## 关键参数
- emoji 策略: 默认禁用，仅用户要求时使用
- 简洁级别: 外部=极简，ant=清晰散文
- 代码引用格式: file_path:line_number
- GitHub 引用格式: owner/repo#123

## 失败模式
- 风格规则干扰任务执行（如简洁要求导致跳过关键解释）
- ant/外部用户风格混淆
- 工具调用前加冒号导致输出格式不一致
