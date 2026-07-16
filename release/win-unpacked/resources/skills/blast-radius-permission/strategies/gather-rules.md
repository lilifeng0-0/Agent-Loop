# 收集规则源

## 来源
- 源码文件：src/utils/permissions/permissions.ts, src/utils/permissions/permissionSetup.ts
- 关键函数：getAllowRules(), getDenyRules(), getAskRules(), loadAllPermissionRulesFromDisk()

## 核心逻辑
规则源收集通过 PERMISSION_RULE_SOURCES 常量定义：
```
PERMISSION_RULE_SOURCES = [...SETTING_SOURCES, 'cliArg', 'command', 'session']
```
其中 SETTING_SOURCES = ['userSettings', 'projectSettings', 'localSettings']

规则加载流程：
1. loadAllPermissionRulesFromDisk() 从磁盘加载所有设置文件中的规则
2. 每条规则保留来源元数据（source 字段）
3. getAllowRules/getDenyRules/getAskRules 从各源平铺规则字符串，解析为 PermissionRule 对象
4. CLI --allowed-tools 参数解析为 cliArg 源规则

## 关键参数
- PERMISSION_RULE_SOURCES: readonly PermissionRuleSource[]  # 规则来源列表
- permissionRuleValueFromString(): PermissionRuleValue  # 规则字符串解析
- getSettingsFilePathForSource(): string | undefined  # 设置文件路径
- cliAllowedTools: string[]  # CLI 授权工具参数

## 失败模式
- 设置文件不存在或格式错误 → 降级为空规则集
- CLI 工具规格解析失败 → 跳过该规则
- 规则来源不可持久化（flagSettings, policySettings, command）→ 仅内存生效
