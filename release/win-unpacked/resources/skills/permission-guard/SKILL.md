---
id: permission-guard
version: 1
type: script
script: evaluate.py
runtime: python3
timeout: 10000
phase: security
orderInPhase: 1
category: strategy
label: 权限评估守卫
description: 多层权限评估引擎，实现三层安全模型（hardline/dangerous/smart-approval）和爆炸半径感知评估
icon: lock-shield
fields:
  - key: mode
    label: 权限模式
    type: select
    defaultValue: default
    options:
      - label: 默认
        value: default
      - label: 自动
        value: auto
      - label: 严格
        value: strict
    description: 权限评估模式，auto 模式下自动审批低风险操作
  - key: enableBlastRadius
    label: 爆炸半径评估
    type: toggle
    defaultValue: true
    description: 开启后对写操作评估影响范围
---

# 权限评估守卫（Permission Guard）

## 概述

多层权限评估引擎，实现三层安全模型和爆炸半径感知评估。

### 三层安全模型

| 层级 | 名称 | 说明 |
|------|------|------|
| L0 | settings.json deny | 不可绕过的硬拒绝，来自用户/项目配置 |
| L1 | allow_list 直接放行 | 白名单工具直接通过 |
| L2 | Hardline 无条件阻止 | 即使 YOLO 模式也不放行的危险命令 |
| L3 | 危险路径条件审批 | 敏感路径下的写操作需确认 |
| L4 | 爆炸半径评估 | 基于操作影响范围的风险分级 |

### 爆炸半径分级

| 级别 | 说明 | 示例 |
|------|------|------|
| none | 无影响 | read/glob/grep |
| low | 低影响 | bash(查看命令) |
| medium | 中等影响 | write/edit(普通文件) |
| high | 高影响 | bash(安装命令) |
| critical | 严重影响 | bash(删除命令)、write(密钥文件) |

## 输入格式

从 stdin 读取 JSON，包含待评估的工具调用列表：

```json
{
  "toolCalls": [
    {
      "id": "toolu_01",
      "name": "bash",
      "input": { "command": "rm -rf /tmp/test" }
    }
  ],
  "securityParams": {
    "denyList": ["dangerous_tool"],
    "allowList": ["read", "glob"]
  },
  "mode": "default",
  "enableBlastRadius": true
}
```

## 输出格式

与 `blast-radius-permission` 兼容的 PermissionSkillOutput：

```json
{
  "allowed": ["toolUseId1"],
  "confirmRequired": ["toolUseId2"],
  "denied": ["toolUseId3"]
}
```

## 规则配置

可配置规则位于 `rules.yaml`，包含：
- hardline_patterns：危险命令正则列表
- dangerous_paths：危险路径正则列表
- idempotent_tools：幂等工具列表
- critical_extensions：关键文件扩展名列表