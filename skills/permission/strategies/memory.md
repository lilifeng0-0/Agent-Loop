# 用户决策记忆机制

## 来源
- 源码文件：src/skills/permission.ts
- 关键函数：PermissionSkill.checkPermission(), PermissionSkill.recordDecision(), PermissionSkill.isMemoryValid(), PermissionSkill.cleanExpiredMemory()

## 核心逻辑
用户决策记忆机制缓存用户对工具调用的权限选择，避免重复弹出确认对话框。记忆在权限检查管线中优先于所有规则检查（deny list、allowList、confirmList），实现"一次确认，后续自动"的体验。

### 记忆优先级

记忆检查在权限检查流程中的位置：
1. **记忆检查**（最先执行）— 如果有有效记忆，直接返回记忆中的决策
2. deny list 检查
3. 危险命令模式检查
4. allowList 检查
5. confirmList 检查
6. 默认拒绝

记忆优先于规则检查意味着：如果用户之前对某工具选择了 `allow`，即使该工具在 confirmList 中，后续调用也会自动允许。但如果用户选择了 `deny`，后续调用也会自动拒绝。

### MemoryEntry 数据结构

```typescript
interface MemoryEntry {
  toolName: string       // 工具名称（作为 Map 的 key）
  decision: PermissionDecision  // 用户决策：'allow' | 'confirm' | 'deny'
  timestamp: number      // 记忆时间（Date.now()）
}
```

记忆存储使用 `Map<string, MemoryEntry>` 数据结构，key 为工具名称，value 为记忆条目。

### 记忆有效期检查

`isMemoryValid(entry)` 判断记忆是否仍在有效期内：
- 当前时间 `Date.now()` 减去记忆时间 `entry.timestamp`
- 差值小于 `memoryDuration`（默认 3600000ms = 1 小时）→ 有效
- 差值大于等于 `memoryDuration` → 过期，不使用

过期的记忆不会被自动删除（需要 `cleanExpiredMemory()` 主动清理），但在权限检查时会被视为无效，不会影响决策。

### LRU 淘汰策略

当记忆条目数达到 `maxMemoryEntries`（默认 100）上限时，`recordDecision()` 执行淘汰：
1. 遍历所有记忆条目，找到 `timestamp` 最小（最旧）的条目
2. 删除该条目
3. 插入新条目

这是简化版的 LRU 策略：基于时间戳淘汰最旧条目，而非基于访问频率。时间复杂度 O(n)（遍历查找最旧条目），对于 maxMemoryEntries=100 的规模完全可接受。

### 过期记忆清理

`cleanExpiredMemory()` 主动清理所有过期记忆：
1. 遍历所有记忆条目
2. 当前时间减去记忆时间 >= memoryDuration → 删除
3. 返回删除数量

此方法不是自动调用的，需要外部定期触发（如每轮 Agent Loop 迭代开始时）。

### 记忆加载

记忆条目可以从 `context.params.memoryEntries` 数组加载（非安全敏感参数，仍从 params 读取），用于会话恢复或跨轮次持久化。

## 关键参数
- rememberDecisions: boolean  # 是否启用记忆机制（默认 true），从 context.params 读取
- memoryDuration: number  # 记忆有效期（毫秒，默认 3600000 = 1 小时），从 context.params 读取
- maxMemoryEntries: number  # 最大记忆条目数（默认 100），从 context.params 读取
- memory: Map<string, MemoryEntry>  # 记忆存储
- context.params.memoryEntries: MemoryEntry[]  # 外部注入的记忆条目

## 失败模式
- 记忆被恶意注入（用户通过 params.memoryEntries 注入 allow 决策绕过确认）→ 记忆仅存储工具级别的决策，不存储命令内容级别的决策，Bash 工具的危险命令仍会被模式检查拦截
- 记忆过期但未清理 → 内存泄漏（maxMemoryEntries 上限控制了最坏情况）
- maxMemoryEntries 设置过小 → 频繁淘汰，用户体验下降（反复确认）
- maxMemoryEntries 设置过大 → 内存占用增加（每条 MemoryEntry 约 100 字节，10000 条约 1MB）
- rememberDecisions = false → 记忆机制完全禁用，每次都走规则检查