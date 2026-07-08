# 分类错误

## 来源
- 源码文件：src/services/tools/toolExecution.ts
- 关键函数：classifyToolError()

## 核心逻辑
将工具执行错误分类为遥测安全的字符串。在压缩/外部构建中，`error.constructor.name` 会被混淆为无意义的短标识符（如 "nJT"），因此需要结构化提取：
1. TelemetrySafeError → 使用 telemetryMessage（已审核安全）
2. Node.js fs 错误 → 使用 error.code（ENOENT, EACCES 等）
3. 已知错误类型 → 使用稳定的 .name 属性（ShellError, ImageSizeError 等）
4. 兜底 → "Error"（优于混淆的3字符标识符）

## 关键参数
- error: unknown  # 待分类的错误对象
- TelemetrySafeError.telemetryMessage: 最大200字符
- error.name: 长度>3才视为有效（排除混淆名）
- errnoCode: Node.js 文件系统错误码

## 失败模式
- 混淆构建中 constructor.name 不可用 → 回退到 "Error"
- 非标准错误对象（无 .name/.code）→ 返回 "UnknownError"
- error.name === "Error" 且长度≤3 → 不使用，回退到 "Error"
