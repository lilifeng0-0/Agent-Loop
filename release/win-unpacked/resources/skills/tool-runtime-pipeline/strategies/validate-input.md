# 验证输入

## 来源
- 源码文件：src/services/tools/toolExecution.ts
- 关键函数：checkPermissionsAndCallTool(), buildSchemaNotSentHint()

## 核心逻辑
输入验证分两层：
1. **Zod Schema 验证**：tool.inputSchema.safeParse(input)
   - 失败时格式化 Zod 错误（formatZodValidationError）
   - 检查是否为延迟加载工具（buildSchemaNotSentHint）：
     - 若工具 schema 未发送到 API，模型会发出字符串类型的参数
     - 提示模型先调用 ToolSearch 加载工具 schema

2. **工具自定义验证**：tool.validateInput?.(parsedInput, toolUseContext)
   - 返回 { result: false, message, errorCode } 表示验证失败

3. **安全剥离**：从 Bash 输入中移除 `_simulatedSedEdit` 内部字段

4. **输入回填**：tool.backfillObservableInput() 在浅克隆上补充派生字段

## 关键参数
- tool.inputSchema: ZodSchema  # 工具输入模式
- tool.validateInput?: (input, context) => ValidationResult  # 自定义验证
- isDeferredTool(tool): boolean  # 是否为延迟加载工具
- isToolSearchEnabledOptimistic(): boolean  # 工具搜索是否启用
- extractDiscoveredToolNames(messages): Set<string>  # 已发现的工具名

## 失败模式
- Zod 验证失败 → InputValidationError，含 schemaHint 指导模型重新加载
- 自定义验证失败 → 返回工具特定的错误消息和 errorCode
- 延迟工具 schema 未发送 → 追加提示调用 ToolSearch
- `_simulatedSedEdit` 泄漏到模型输入 → 防御性剥离
