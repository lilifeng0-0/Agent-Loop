# 一、需求与存量功能关系分析

## 1.1 需求功能与存量功能对比

### 1.1.1 已实现功能

| 需求功能 | 存量功能 | 代码位置 | 匹配度 |
|---------|---------|---------|--------|
| hookRunMode 配置持久化 | `UserSettings.hooks.runMode: 'sandbox' \| 'local'` 字段，默认值 `sandbox`，持久化到 `user-settings.json` | `src/server/services/user-settings.ts:53,89` | 100% |
| hookRunMode API 读写 | `GET/PUT /api/hooks/run-mode` 端点，读取和更新运行模式 | `src/server/routes/hooks.ts:170-215` | 100% |
| 前端运行方式选择器 | HooksSection 中 `<select>` 组件，选项"沙箱运行/本地自动运行"，调用 `PUT /api/hooks/run-mode` 持久化 | `web/src/components/settings/HooksSection.tsx:230-258` | 100% |
| 前端 hookRunMode 状态管理 | `useV2Store` 中 `hookRunMode: 'sandbox' \| 'local'` 状态和 `setHookRunMode` action | `web/src/store/useV2Store.ts:115,135,298,316` | 100% |
| 前端执行路径标记展示 | Hook 列表中显示 🛡️ 沙箱 / 💻 本地 标记 | `web/src/components/settings/HooksSection.tsx:316` | 75% |
| BashTool 安全检查（黑名单/白名单/注入检测） | 完整的安全检查链：黑名单→白名单→命令注入→Shell展开→复杂度检查 | `src/tools/bash.ts:42-327,709-776` | 100% |
| CommandHookExecutor 安全检查（白名单/黑名单/可疑标志） | `ALLOWED_HOOK_COMMANDS` 白名单 + `DENIED_COMMAND_PATTERNS` 黑名单 + `isCommandSuspicious()` 内联执行标志检测 | `src/hooks/executors/command-hook.ts:45-190,456-491` | 100% |
| BlastRadiusPermissionSkill sandbox-fast-path 策略 | 策略文件 `sandbox-fast-path` 存在，但未读取 `hookRunMode` 做实际降级 | `src/skills/blast-radius-permission.ts:21,232-239` | 25% |
| Electron BrowserWindow contextIsolation | `contextIsolation: true`, `nodeIntegration: false` 已配置 | `electron/main.cjs:274-275` | 100% |
| Electron Preload contextBridge | `contextBridge.exposeInMainWorld('evoForge', {...})` 已实现，仅暴露 `platform` 和 `versions` | `electron/preload.cjs:10-16` | 75% |
| WebSocket 实时推送基础设施 | `WsServer` 已支持事件注册机制和实时推送 | `src/server/websocket.ts:1-80` | 100% |
| 审计日志基础设施 | BashTool 已有 `AuditLogEntry` + JSONL 持久化 | `src/tools/bash.ts:514-590` | 75% |

### 1.1.2 需要扩展的功能

| 需求功能 | 存量功能 | 差异说明 | 扩展方向 |
|---------|---------|---------|---------|
| BashTool 沙箱分流 | BashTool.execute() 直接使用 `child_process.exec/execFile` 执行命令 | 缺少根据 `hookRunMode` 路由到沙箱执行的逻辑；缺少 `executionPath` 标记字段；缺少可沙箱化判断 | 在安全检查通过后、实际执行前插入执行路由层；`ToolExecutionResult` 增加 `executionPath` 字段；新增 `SandboxableCommandJudge` 判断器 |
| CommandHookExecutor 沙箱分流 | CommandHookExecutor.execute() 直接使用 `child_process.exec` 执行 Hook 脚本 | 缺少根据 `hookRunMode` 路由到沙箱执行的逻辑；缺少沙箱环境变量注入 | 在安全检查通过后插入执行路由层；`buildEnv()` 注入的环境变量需传递到 WebContainer 进程 |
| Electron 渲染进程沙箱启用 | `BrowserWindow` 的 `webPreferences.sandbox` 为 `false` | 需改为 `true` 以启用 Chromium 沙箱保护；preload.cjs 当前使用 `require('electron')` 需确保兼容 | 修改 `sandbox: true`；验证 preload.cjs 不依赖 Node.js API（当前已兼容）；扩展 preload 暴露沙箱 IPC 通道 |
| Preload 沙箱 IPC 通道 | preload.cjs 仅暴露 `platform` 和 `versions` | 需新增 `sandbox` 命名空间，暴露 `boot`/`execute`/`destroy`/`sync`/`onStatusChange` IPC 方法 | 通过 `contextBridge.exposeInMainWorld('evoForge', { sandbox: {...} })` 扩展 |
| BlastRadiusPermissionSkill sandbox-fast-path 实际生效 | 策略文件存在但未读取 `hookRunMode` | 当前 `sandbox-fast-path` 策略仅定义了 `AUTO_MODE_ALLOWLIST`，未根据运行模式降低权限检查级别 | 在 `evaluateToolPermission()` 中读取 `hookRunMode`，当为 `sandbox` 且命令可沙箱化时降低 `recommendation` |
| 前端执行路径标记 | Hook 列表中显示 🛡️/💻 标记，但基于 `hookRunMode` 而非实际执行路径 | 当前标记反映的是配置值，不是实际执行路径（缺少 `local-fallback` 标记） | 从后端执行日志中获取 `executionPath`，前端展示 🛡️ 沙箱 / 💻 本地 / ⚠️ 本地回退 三种标记 |
| 审计日志增加执行路径 | BashTool 审计日志仅记录 `result: allowed/denied/needs_confirmation` | 缺少 `executionPath`、`hookRunMode`、`isSandboxable`、`fallbackReason` 字段 | 扩展 `AuditLogEntry` 类型，在执行路由决策后记录这些字段 |
| WebSocket 沙箱状态推送 | WebSocket 基础设施已存在 | 缺少沙箱状态变更事件类型（`sandbox:status`）和事件数据定义 | 在 `src/server/types.ts` 中新增 `SandboxStatusEventData`，注册 `sandbox:status` 事件处理器 |

### 1.1.3 需要新增的功能或接口

**沙箱管理模块（`src/sandbox/`）**：
- `SandboxManager` — 沙箱实例生命周期管理（创建/复用/销毁/重建）
- `SandboxableCommandJudge` — 命令可沙箱化判断器（基于白名单 + 参数特征）
- `ExecutionRouter` — 执行路由决策服务（读取 hookRunMode + 可沙箱化判断 → 路由到沙箱/本地）
- `FileSyncService` — 虚拟文件系统同步服务（host-to-sandbox / sandbox-to-host）
- `SandboxAuditLogger` — 沙箱执行审计日志记录器

**沙箱 API 路由（`src/server/routes/sandbox.ts`）**：
- `GET /api/sandbox/status` — 沙箱实例状态查询
- `POST /api/sandbox/execute` — 沙箱命令执行
- `POST /api/sandbox/destroy` — 沙箱实例销毁
- `POST /api/sandbox/sync` — 文件同步触发

**渲染进程 WebContainer 集成（`web/src/services/`）**：
- `WebContainerService` — WebContainer 实例管理（boot/spawn/fs/teardown）
- IPC 桥接 — 通过 `window.evoForge.sandbox.*` 调用与主进程通信

**主进程 IPC Handler（`electron/main.cjs` 扩展）**：
- `ipcMain.handle('sandbox:boot')` — 创建 WebContainer 实例
- `ipcMain.handle('sandbox:execute')` — 在 WebContainer 中执行命令
- `ipcMain.handle('sandbox:destroy')` — 销毁 WebContainer 实例
- `ipcMain.handle('sandbox:sync')` — 触发文件同步

**前端沙箱状态组件（`web/src/components/settings/`）**：
- `SandboxStatusIndicator` — 沙箱状态指示器（就绪/启动中/不可用）

**配置扩展（`config.json`）**：
- `sandbox.bootTimeout` — 沙箱冷启动超时（默认 15000ms）
- `sandbox.maxMemory` — 沙箱最大内存（默认 512MB）
- `sandbox.syncExcludePatterns` — 文件同步排除模式
- `sandbox.sandboxableCommands` — 可沙箱化命令白名单

## 1.2 存量功能详细分析

### 1.2.1 BashTool 执行流程

**接口契约**：
- 入参：`input: { command: string, timeout?: number }`, `context: ToolExecutionContext`
- 出参：`ToolExecutionResult { success, output, isError, duration, requiresConfirmation? }`
- 异常：无显式异常抛出，所有错误通过 `success: false` 的返回值表达

**业务规则**：
1. 安全检查链（按顺序）：黑名单→白名单→命令注入→Shell展开→复杂度
2. 通过安全检查后，根据 `needsShell(command)` 决定使用 `exec()` 还是 `execFile()`
3. 输出截断：`truncateOutput(output, context.maxOutputLength)`
4. 敏感信息过滤：`filterSensitiveEnvOutput(output, command)` 对 env/printenv 输出遮蔽

**扩展点**：
- 安全检查通过后、实际执行前是插入执行路由的最佳位置
- `ToolExecutionResult` 接口需要扩展 `executionPath` 字段

**约束**：
- `concurrentSafe = false`，同一时间只能执行一个命令
- Windows 平台所有命令都通过 shell 执行（`needsShell()` 返回 `true`）

### 1.2.2 CommandHookExecutor 执行流程

**接口契约**：
- 入参：`hook: HookConfig`, `context: HookExecutionContext`, `timeout?: number`
- 出参：`HookResult { decision, duration, timedOut, error?, modifiedContent? }`
- 异常：无显式异常抛出，超时和执行错误通过 `HookResult` 的 `timedOut`/`error` 字段表达

**业务规则**：
1. 安全检查：白名单（`ALLOWED_HOOK_COMMANDS`）→ 黑名单（`DENIED_COMMAND_PATTERNS`）→ 内联执行标志（`isCommandSuspicious()`）
2. 通过安全检查后，使用 `exec()` 执行，带超时控制和 SIGKILL 后备
3. 环境变量注入：`EVO_FORGE_EVENT`、`EVO_FORGE_TOOL_NAME`、`EVO_FORGE_SESSION_ID`、`EVO_FORGE_WORKING_DIR`
4. 输出解析：stdout 首行为决策关键词，第二行为原因或修改内容

**扩展点**：
- 安全检查通过后、`execWithTimeout()` 调用前是插入执行路由的最佳位置
- `buildEnv()` 注入的环境变量需要传递到 WebContainer 进程环境

**约束**：
- Hook 执行超时默认 30 秒（`hooks.commandTimeout`）
- SIGTERM 后 5 秒宽限期再 SIGKILL（`SIGKILL_GRACE_PERIOD_MS`）

### 1.2.3 UserSettingsService

**接口契约**：
- `getSettings(): UserSettings` — 获取全部设置（带缓存）
- `updateSection(section: string, values: Record<string, unknown>): UserSettings` — 更新指定分组

**业务规则**：
1. `hooks.runMode` 取值为 `'sandbox' | 'local'`，默认 `'sandbox'`
2. 持久化到 `user-settings.json`，内存缓存避免频繁磁盘 I/O
3. 支持嵌套路径更新（如 `"hooks.global"`）

**约束**：
- 缓存机制：首次读取后缓存，更新时写文件并更新缓存
- 向后兼容：支持从旧版扁平结构迁移

### 1.2.4 Electron 主进程架构

**接口契约**：
- `BrowserWindow` 配置：`contextIsolation: true`, `nodeIntegration: false`, `sandbox: false`
- Preload 暴露：`window.evoForge.platform`, `window.evoForge.versions`
- 后端启动：通过 `spawn(process.execPath, [tsxPath, entry])` 以子进程方式启动

**业务规则**：
1. 后端作为独立子进程运行，通过 HTTP 健康检查等待就绪
2. 前端 URL 根据开发/生产模式决定（Vite dev server 或后端托管静态文件）
3. 窗口关闭时停止后端进程

**扩展点**：
- `sandbox: false` 需改为 `true`（核心变更）
- Preload 需扩展 `window.evoForge.sandbox` 命名空间
- 主进程需新增 `ipcMain.handle` 处理沙箱相关 IPC 调用

**约束**：
- `sandbox: true` 后，preload 中不得使用 `require('child_process')` 等 Node.js API
- 主进程作为 IPC 中继，不直接操作 WebContainer（WebContainer 运行在渲染进程）

### 1.2.5 BlastRadiusPermissionSkill

**接口契约**：
- 实现 `StrategySkill` 接口，`id: 'blast-radius-permission'`
- 策略执行顺序：gather-rules → evaluate-deny-ask → bypass-immune → apply-mode → strip-dangerous → sandbox-fast-path → track-classifier → persistence

**业务规则**：
1. 工具风险配置映射（`TOOL_RISK_PROFILES`）：低/中/高三级风险
2. `sandbox-fast-path` 策略定义了 `AUTO_MODE_ALLOWLIST`，但未读取 `hookRunMode`
3. 权限模式：`strict` / `default` / `auto` / `plan` / `dontAsk` / `bypassPermissions` / `acceptEdits`

**扩展点**：
- `sandbox-fast-path` 策略执行时需读取 `hookRunMode`，当为 `sandbox` 且命令可沙箱化时降低 `recommendation`
- 需要注入 `SandboxableCommandJudge` 实例以判断命令是否可沙箱化

**约束**：
- 安全不变式：Hook allow 不能绕过 settings.json 的 deny 规则
- 沙箱快速路径不得绕过 BashTool 的黑名单检查

# 二、增量设计方案

## 2.1 实现模型

### 2.1.1 上下文视图

```plantuml
@startuml
left to right direction

actor "终端用户" as user
actor "Agent Loop" as agent
actor "进化引擎" as evolution

rectangle "EvoForge 沙箱执行系统" {
  rectangle "后端 (Express + IPC)" {
    usecase "执行路由\n(ExecutionRouter)" as router
    usecase "沙箱管理服务\n(SandboxManager)" as sandboxMgr
    usecase "文件同步服务\n(FileSyncService)" as fileSync
    usecase "沙箱 API 路由\n(/api/sandbox/*)" as api
    usecase "沙箱审计日志\n(SandboxAuditLogger)" as audit
  }

  rectangle "Electron 主进程" {
    usecase "IPC Handler\n(sandbox:*)" as ipcMain
  }

  rectangle "渲染进程 (React)" {
    usecase "WebContainer 服务\n(WebContainerService)" as wcService
    usecase "沙箱状态指示器\n(SandboxStatusIndicator)" as indicator
  }
}

system "WebContainer API\n(@webcontainer/api)" as wcApi
system "UserSettingsService\n(user-settings.json)" as settings
system "BashTool\n(child_process)" as bashTool
system "CommandHookExecutor\n(child_process)" as cmdHook
system "BlastRadiusPermission\n(sandbox-fast-path)" as permission
system "WebSocket 服务\n(WsServer)" as ws

user --> api : 切换 hookRunMode
agent --> bashTool : 命令执行请求
evolution --> router : Patch 验证执行请求

bashTool --> router : 安全检查通过后路由
cmdHook --> router : 安全检查通过后路由
router --> sandboxMgr : sandbox 模式路由
router --> bashTool : local 模式路由
router --> settings : 读取 hookRunMode
router --> audit : 记录路由决策

sandboxMgr --> ipcMain : IPC: sandbox:execute
ipcMain --> wcService : ipcRenderer.invoke
wcService --> wcApi : boot()/spawn()/fs
wcService --> ipcMain : 执行结果
ipcMain --> sandboxMgr : 返回结果

sandboxMgr --> fileSync : 同步文件
fileSync --> ipcMain : IPC: sandbox:sync
ipcMain --> wcService : fs API 读写
sandboxMgr --> ws : 推送沙箱状态变更

router --> permission : 权限检查
permission --> settings : 读取运行模式

api --> sandboxMgr : 管理操作
@enduml
```

**通信协议说明**：

| 通信链路 | 协议 | 调用频率 | 说明 |
|---------|------|---------|------|
| 后端 ↔ 主进程 | Electron IPC (`ipcMain.handle`) | 每次沙箱命令执行 | 主进程作为 IPC 中继，转发沙箱操作到渲染进程 |
| 主进程 ↔ 渲染进程 | Electron IPC (`ipcRenderer.invoke`) | 每次沙箱命令执行 | 渲染进程运行 WebContainer，执行实际命令 |
| 渲染进程 ↔ WebContainer | `@webcontainer/api` | 每次沙箱命令执行 | 直接调用 WebContainer API |
| 后端 → 前端 | WebSocket (`sandbox:status`) | 沙箱状态变更时 | 实时推送沙箱实例状态 |
| 前端 → 后端 | REST API (`/api/sandbox/*`) | 用户操作触发 | 沙箱管理 API |

### 2.1.2 服务/组件总体架构

```plantuml
@startuml
package "后端 (src/sandbox/)" {
  component [ExecutionRouter] as router {
    [routeCommand()]
    [isSandboxable()]
  }
  component [SandboxManager] as mgr {
    [boot()]
    [execute()]
    [destroy()]
    [rebuild()]
    [getStatus()]
  }
  component [FileSyncService] as sync {
    [syncHostToSandbox()]
    [syncSandboxToHost()]
  }
  component [SandboxableCommandJudge] as judge {
    [isSandboxable()]
    [getSandboxableCommands()]
  }
  component [SandboxAuditLogger] as audit {
    [logRoutingDecision()]
    [logExecutionResult()]
  }
}

package "后端 API (src/server/routes/)" {
  component [SandboxRouter] as api {
    [GET /status]
    [POST /execute]
    [POST /destroy]
    [POST /sync]
  }
}

package "Electron 主进程 (electron/main.cjs)" {
  component [IPCHandler] as ipc {
    [sandbox:boot]
    [sandbox:execute]
    [sandbox:destroy]
    [sandbox:sync]
    [sandbox:onStatusChange]
  }
}

package "渲染进程 (web/src/services/)" {
  component [WebContainerService] as wcService {
    [boot()]
    [spawn()]
    [teardown()]
    [readFile()]
    [writeFile()]
  }
}

package "现有模块" {
  component [BashTool] as bash
  component [CommandHookExecutor] as cmdHook
  component [UserSettingsService] as settings
  component [BlastRadiusPermissionSkill] as perm
}

router --> judge : 判断命令可沙箱化
router --> mgr : sandbox 模式路由
router --> settings : 读取 hookRunMode
router --> audit : 记录路由决策
mgr --> ipc : IPC 调用
mgr --> sync : 文件同步
mgr --> audit : 记录沙箱事件
api --> mgr : 管理操作
ipc --> wcService : 转发到渲染进程
bash --> router : 安全检查通过后路由
cmdHook --> router : 安全检查通过后路由
perm --> judge : 读取可沙箱化判断
perm --> settings : 读取 hookRunMode
@enduml
```

**模块职责说明**：

| 模块 | 职责 | 文件位置 |
|------|------|---------|
| `ExecutionRouter` | 根据 `hookRunMode` 和命令可沙箱化判断结果决定执行路径 | `src/sandbox/execution-router.ts` |
| `SandboxManager` | 沙箱实例生命周期管理（创建/复用/销毁/重建），状态机管理 | `src/sandbox/sandbox-manager.ts` |
| `SandboxableCommandJudge` | 基于白名单和参数特征判断命令是否可在 WebContainer 中执行 | `src/sandbox/sandboxable-judge.ts` |
| `FileSyncService` | 虚拟文件系统与宿主机文件系统的双向同步 | `src/sandbox/file-sync-service.ts` |
| `SandboxAuditLogger` | 沙箱执行审计日志记录，包含路由决策和执行结果 | `src/sandbox/sandbox-audit-logger.ts` |
| `SandboxRouter` | 沙箱管理 REST API 路由 | `src/server/routes/sandbox.ts` |
| `WebContainerService` | 渲染进程中 WebContainer 实例的封装和管理 | `web/src/services/webcontainer-service.ts` |

### 2.1.3 实现设计文档

#### 沙箱实例状态机

```plantuml
@startuml
[*] --> None : 初始状态

None --> Booting : hookRunMode=sandbox\n首次沙箱命令到达
Booting --> Ready : WebContainer.boot() 成功\n+ 文件同步完成
Booting --> Error : boot() 超时(15s)\n或 boot() 抛出异常

Ready --> Busy : spawn(command) 调用
Busy --> Ready : 命令执行完成
Busy --> Error : 实例崩溃/内存超限

Error --> Booting : 自动重建\n(30s 内)
Error --> Destroyed : 重建失败\n或用户切换 local 模式

Ready --> Destroyed : 会话结束\n或 hookRunMode 切换为 local
Booting --> Destroyed : hookRunMode 切换为 local

Destroyed --> None : 资源释放完成
None --> [*]
@enduml
```

**状态转换触发条件和处理策略**：

| 转换 | 触发条件 | 处理策略 |
|------|---------|---------|
| None → Booting | `hookRunMode=sandbox` 且首次需要沙箱执行 | 调用 IPC `sandbox:boot`，设置 15s 超时 |
| Booting → Ready | WebContainer `ready` 事件 | 触发文件同步，推送 `sandbox:status` WebSocket 事件 |
| Booting → Error | boot 超时或异常 | 命令回退到本地执行（local-fallback），推送状态 |
| Ready → Busy | 命令到达且路由到沙箱 | 调用 IPC `sandbox:execute` |
| Busy → Ready | 命令执行完成 | 推送执行结果，更新 commandCount |
| Busy → Error | 实例崩溃 | 标记为 Error，30s 内自动重建，期间命令回退 |
| Error → Booting | 自动重建触发 | 销毁旧实例，创建新实例，重新执行文件同步 |
| Ready/Booting → Destroyed | 会话结束或模式切换为 local | 调用 IPC `sandbox:destroy`，释放资源 |

#### 命令执行路由流程

```plantuml
@startuml
start
:接收命令执行请求;
:读取 hookRunMode\n(from UserSettingsService);

if (hookRunMode = local?) then (是)
  :executionPath = 'local';
  :child_process.exec/execFile();
else (否 - sandbox 模式)
  :判断命令是否可沙箱化\n(SandboxableCommandJudge);
  
  if (命令可沙箱化?) then (是)
    :检查沙箱实例状态;
    
    if (沙箱可用?) then (是)
      :executionPath = 'sandbox';
      :IPC → WebContainer.spawn();
    else (否 - 沙箱不可用)
      :executionPath = 'local-fallback';
      :fallbackReason = 'sandbox_unavailable';
      :child_process.exec/execFile();
    endif
  else (否 - 命令不可沙箱化)
    :executionPath = 'local-fallback';
    :fallbackReason = 'command_not_sandboxable';
    :child_process.exec/execFile();
  endif
endif

:记录审计日志\n(SandboxAuditLogger);
:返回统一执行结果;
stop
@enduml
```

#### 文件同步流程

```plantuml
@startuml
start

partition "宿主机 → 沙箱（初始同步）" {
  :扫描项目目录\n(排除 node_modules/.git/dist/build);
  :读取文件列表和内容;
  :IPC → WebContainer.fs.writeFile();
  :记录同步结果\n(totalFiles/syncedFiles/failedFiles);
}

partition "沙箱 → 宿主机（回写）" {
  :IPC → WebContainer.fs.readdir()\n获取变更文件列表;
  :IPC → WebContainer.fs.readFile()\n读取变更文件内容;
  :写入宿主机文件系统;
  :冲突检测\n(以宿主机版本为准);
  :记录同步结果;
}

stop
@enduml
```

## 2.2 接口设计

### 2.2.1 总体设计

接口分类依据：按调用方和通信协议分组。

| 接口分组 | 通信协议 | 稳定性 | 说明 |
|---------|---------|--------|------|
| 沙箱管理 REST API | HTTP REST | 稳定 | 前端/外部系统调用 |
| 沙箱 IPC 通道 | Electron IPC | 稳定 | 后端 ↔ 主进程 ↔ 渲染进程 |
| 执行路由服务接口 | TypeScript 函数调用 | 稳定 | BashTool/CommandHookExecutor 内部调用 |
| WebSocket 事件 | WebSocket | 稳定 | 沙箱状态实时推送 |
| WebContainer 服务接口 | TypeScript 函数调用 | 稳定 | 渲染进程内部调用 |

接口变更策略：
- REST API 遵循语义化版本，新增字段不破坏现有消费者
- IPC 通道新增方法不影响现有方法
- 内部 TypeScript 接口通过依赖注入解耦，便于测试

### 2.2.2 接口清单

#### ExecutionRouter

```typescript
interface ExecutionRouter {
  /**
   * 路由命令执行
   * 
   * 根据 hookRunMode 和命令可沙箱化判断结果决定执行路径。
   * 安全检查必须在调用此方法之前完成。
   *
   * @param command - 待执行的命令
   * @param context - 执行上下文（工作目录、环境变量等）
   * @returns 执行结果，包含 executionPath 标记
   */
  routeCommand(
    command: string,
    context: ExecutionContext,
  ): Promise<ExecutionResult>
}

interface ExecutionContext {
  /** 工作目录 */
  workingDirectory: string
  /** 环境变量 */
  env?: Record<string, string>
  /** 超时时间（毫秒） */
  timeout?: number
  /** 最大输出长度 */
  maxOutputLength?: number
}

interface ExecutionResult {
  /** 标准输出 */
  stdout: string
  /** 标准错误 */
  stderr: string
  /** 退出码 */
  exitCode: number
  /** 实际执行路径 */
  executionPath: 'sandbox' | 'local' | 'local-fallback'
  /** 回退原因（仅 local-fallback 时有值） */
  fallbackReason: 'command_not_sandboxable' | 'sandbox_unavailable' | 'sandbox_error' | null
  /** 执行耗时（毫秒） */
  duration: number
}
```

**业务说明**：`ExecutionRouter` 是沙箱分流的核心入口，BashTool 和 CommandHookExecutor 在安全检查通过后调用此接口。

**前置条件**：命令已通过 BashTool/CommandHookExecutor 的安全检查（黑名单、白名单、注入检测等）。

**后置条件**：审计日志已记录路由决策和执行结果。

**异常映射**：

| 异常场景 | 错误码 | HTTP 状态码 | 处理策略 |
|---------|--------|------------|---------|
| 沙箱不可用 | `SANDBOX_UNAVAILABLE` | N/A（内部） | 回退到本地执行 |
| 沙箱启动超时 | `SANDBOX_BOOT_TIMEOUT` | N/A（内部） | 回退到本地执行 |
| 沙箱执行超时 | `SANDBOX_EXECUTION_TIMEOUT` | N/A（内部） | 返回超时错误 |
| 沙箱实例已达上限 | `SANDBOX_INSTANCE_LIMIT` | 409 | 拒绝创建 |

#### SandboxManager

```typescript
interface SandboxManager {
  /**
   * 获取或创建沙箱实例
   * 
   * 如果实例已存在且状态为 Ready，直接复用。
   * 如果实例不存在，创建新实例并执行文件同步。
   * 如果实例状态为 Error，尝试重建。
   *
   * @returns 沙箱实例状态
   */
  getOrCreateInstance(): Promise<SandboxInstance>

  /**
   * 在沙箱中执行命令
   *
   * @param command - 待执行的命令
   * @param options - 执行选项
   * @returns 执行结果
   */
  execute(
    command: string,
    options: SandboxExecutionOptions,
  ): Promise<SandboxExecutionResult>

  /**
   * 销毁沙箱实例
   */
  destroy(): Promise<void>

  /**
   * 获取沙箱实例状态
   */
  getStatus(): SandboxStatus

  /**
   * 触发文件同步
   *
   * @param direction - 同步方向
   * @param paths - 指定同步路径（可选，默认同步整个项目目录）
   * @returns 同步结果
   */
  syncFiles(
    direction: 'host-to-sandbox' | 'sandbox-to-host',
    paths?: string[],
  ): Promise<FileSyncResult>
}

interface SandboxInstance {
  /** 实例 ID（UUID v4） */
  instanceId: string
  /** 实例状态 */
  status: 'booting' | 'ready' | 'busy' | 'error' | 'destroyed'
  /** 创建时间 */
  createdAt: string
  /** 累计执行命令数 */
  commandCount: number
  /** 内存占用（MB） */
  memoryUsage: number
  /** 最近一次文件同步时间 */
  lastSyncAt: string | null
}

interface SandboxExecutionOptions {
  /** 工作目录 */
  cwd: string
  /** 环境变量 */
  env?: Record<string, string>
  /** 超时时间（毫秒） */
  timeout?: number
}

interface SandboxExecutionResult {
  /** 标准输出 */
  stdout: string
  /** 标准错误 */
  stderr: string
  /** 退出码 */
  exitCode: number
  /** 执行耗时（毫秒） */
  duration: number
}

interface SandboxStatus {
  /** 实例状态 */
  status: 'booting' | 'ready' | 'busy' | 'error' | 'destroyed' | 'none'
  /** 实例 ID */
  instanceId: string | null
  /** 运行时间（毫秒） */
  uptime: number
  /** 累计执行命令数 */
  commandCount: number
  /** 内存占用（MB） */
  memoryUsage: number
}

interface FileSyncResult {
  /** 同步方向 */
  direction: 'host-to-sandbox' | 'sandbox-to-host'
  /** 涉及文件总数 */
  totalFiles: number
  /** 成功同步文件数 */
  syncedFiles: number
  /** 跳过文件数 */
  skippedFiles: number
  /** 失败文件数 */
  failedFiles: number
  /** 冲突文件数 */
  conflictedFiles: number
  /** 同步耗时（毫秒） */
  duration: number
}
```

#### SandboxableCommandJudge

```typescript
interface SandboxableCommandJudge {
  /**
   * 判断命令是否可在 WebContainer 中执行
   *
   * 判断规则：
   * 1. 命令前缀在 sandboxableCommands 白名单中
   * 2. 命令不包含管道到非 Node.js 命令
   * 3. 命令不包含原生二进制依赖
   *
   * @param command - 待判断的命令
   * @returns 是否可沙箱化
   */
  isSandboxable(command: string): boolean

  /**
   * 获取当前可沙箱化命令白名单
   */
  getSandboxableCommands(): readonly string[]
}
```

**业务说明**：默认白名单为 `['node', 'npm', 'npx', 'tsc', 'vitest']`，可通过 `config.json` 的 `sandbox.sandboxableCommands` 扩展。

**判断逻辑**：
1. 提取命令第一个词，检查是否在白名单中
2. 检查命令是否包含管道（`|`）且管道右侧为非 Node.js 命令
3. 检查命令是否包含 git、docker 等原生命令

#### 沙箱管理 REST API

**`GET /api/sandbox/status`**

```typescript
// 响应
{
  status: 'booting' | 'ready' | 'busy' | 'error' | 'destroyed' | 'none'
  instanceId: string | null
  uptime: number
  commandCount: number
  memoryUsage: number
}
```

**前置条件**：无。

**后置条件**：无副作用。

**异常映射**：沙箱 API 不可用时返回 `{ status: 'none' }`。

---

**`POST /api/sandbox/execute`**

```typescript
// 请求
{
  command: string       // 待执行的命令
  timeout?: number      // 超时时间（毫秒），默认 120000
}

// 响应
{
  stdout: string
  stderr: string
  exitCode: number
  executionPath: 'sandbox' | 'local' | 'local-fallback'
  duration: number
}
```

**前置条件**：沙箱实例已创建（若未创建则自动创建）。

**后置条件**：沙箱 `commandCount` 递增。

**异常映射**：

| 场景 | HTTP 状态码 | 错误码 |
|------|------------|--------|
| 沙箱不可用，回退本地 | 200 | N/A（`executionPath: 'local-fallback'`） |
| 命令执行超时 | 504 | `SANDBOX_EXECUTION_TIMEOUT` |
| 未认证 | 401 | `UNAUTHORIZED` |

---

**`POST /api/sandbox/destroy`**

```typescript
// 响应
{
  success: boolean
}
```

**前置条件**：沙箱实例存在。

**后置条件**：沙箱实例被销毁，资源释放，WebSocket 推送 `sandbox:status` 事件。

---

**`POST /api/sandbox/sync`**

```typescript
// 请求
{
  direction: 'host-to-sandbox' | 'sandbox-to-host'
  paths?: string[]      // 指定同步路径，默认整个项目目录
}

// 响应
{
  direction: string
  totalFiles: number
  syncedFiles: number
  skippedFiles: number
  failedFiles: number
  conflictedFiles: number
  duration: number
}
```

**前置条件**：沙箱实例状态为 `ready`。

**后置条件**：文件同步完成，`lastSyncAt` 更新。

#### 沙箱 IPC 通道

```typescript
// Preload 暴露的 API
interface EvoForgeSandboxAPI {
  /** 创建/获取 WebContainer 实例 */
  boot(): Promise<{ instanceId: string }>
  /** 在 WebContainer 中执行命令 */
  execute(command: string, options: {
    cwd?: string
    env?: Record<string, string>
    timeout?: number
  }): Promise<{ stdout: string; stderr: string; exitCode: number }>
  /** 销毁 WebContainer 实例 */
  destroy(): Promise<void>
  /** 同步文件到 WebContainer */
  syncFiles(direction: 'host-to-sandbox' | 'sandbox-to-host', files: Array<{
    path: string
    content: string
  }>): Promise<{ synced: number; failed: number }>
  /** 监听沙箱状态变更 */
  onStatusChange(callback: (status: SandboxStatus) => void): () => void
}

// contextBridge 扩展
declare global {
  interface Window {
    evoForge: {
      platform: string
      versions: { node: string; electron: string; chrome: string }
      sandbox: EvoForgeSandboxAPI
    }
  }
}
```

**主进程 IPC Handler**：

```typescript
// electron/main.cjs 中注册
ipcMain.handle('sandbox:boot', async () => { ... })
ipcMain.handle('sandbox:execute', async (_, command, options) => { ... })
ipcMain.handle('sandbox:destroy', async () => { ... })
ipcMain.handle('sandbox:sync', async (_, direction, files) => { ... })
```

**调用示例**（后端 SandboxManager 通过 IPC 调用）：

```typescript
// 后端不直接调用 ipcMain，而是通过 HTTP 请求转发到主进程
// 实际流程：后端 SandboxManager → HTTP POST /api/sandbox/execute
//         → Express 路由 → 调用渲染进程中的 WebContainer
// 注意：由于后端和主进程在同一 Electron 应用中，
//       后端作为子进程通过 HTTP 与前端通信，
//       沙箱执行请求通过 HTTP API 到达前端渲染进程
```

#### WebSocket 事件

```typescript
// 沙箱状态变更事件
interface SandboxStatusEventData {
  /** 事件类型 */
  type: 'sandbox:status'
  /** 沙箱状态 */
  status: SandboxStatus
  /** 时间戳 */
  timestamp: string
}
```

## 2.3 数据模型

### 2.3.1 设计目标

1. **支持的业务场景**：
   - 沙箱实例生命周期管理（创建/复用/销毁/重建）
   - 执行路由决策（hookRunMode + 可沙箱化判断 → 执行路径）
   - 文件双向同步（host-to-sandbox / sandbox-to-host）
   - 审计日志记录（路由决策 + 执行结果）
   - 前端状态展示（沙箱状态 + 执行路径标记）

2. **性能目标**：
   - 执行路由决策耗时 < 5ms
   - 沙箱实例状态查询无磁盘 I/O（内存缓存）
   - 审计日志异步持久化，不阻塞执行路径

3. **兼容策略**：
   - `ToolExecutionResult` 扩展 `executionPath` 字段，默认 `'local'`（向后兼容）
   - `AuditLogEntry` 扩展沙箱字段，现有字段不变
   - `UserSettings.hooks.runMode` 类型不变

### 2.3.2 模型实现

```plantuml
@startuml
class SandboxInstance {
  instanceId: string
  status: SandboxStatus
  createdAt: string
  commandCount: number
  memoryUsage: number
  lastSyncAt: string | null
}

class ExecutionRoutingDecision {
  hookRunMode: "sandbox" | "local"
  command: string
  isSandboxable: boolean
  executionPath: "sandbox" | "local" | "local-fallback"
  fallbackReason: string | null
  timestamp: string
}

class FileSyncRecord {
  direction: "host-to-sandbox" | "sandbox-to-host"
  totalFiles: number
  syncedFiles: number
  skippedFiles: number
  failedFiles: number
  conflictedFiles: number
  duration: number
  timestamp: string
}

class SandboxAuditEntry {
  timestamp: string
  command: string
  executionPath: string
  hookRunMode: string
  isSandboxable: boolean
  fallbackReason: string | null
  exitCode: number
  duration: number
}

class SandboxConfig {
  bootTimeout: number
  maxMemory: number
  syncExcludePatterns: string[]
  sandboxableCommands: string[]
  rebuildDelay: number
  maxRebuildAttempts: number
}

SandboxInstance "1" -- "0..*" ExecutionRoutingDecision : tracks
SandboxInstance "1" -- "0..*" FileSyncRecord : records
ExecutionRoutingDecision "1" -- "0..1" SandboxAuditEntry : produces
SandboxConfig "1" -- "1" SandboxInstance : configures
@enduml
```

**对象创建和销毁策略**：

| 对象 | 创建时机 | 销毁时机 | 持久化 |
|------|---------|---------|--------|
| `SandboxInstance` | 首次沙箱命令到达时 | 会话结束或模式切换时 | 内存（不持久化） |
| `ExecutionRoutingDecision` | 每次命令路由决策时 | 随审计日志归档 | JSONL 文件 |
| `FileSyncRecord` | 每次文件同步完成时 | 随审计日志归档 | JSONL 文件 |
| `SandboxAuditEntry` | 每次命令执行完成时 | 日志轮转时 | JSONL 文件 |
| `SandboxConfig` | 应用启动时从 config.json 加载 | 应用退出时 | config.json |

**持久化策略**：

- `SandboxInstance`：纯内存对象，不持久化（沙箱实例随会话生命周期）
- `SandboxAuditEntry`：追加写入 `data/sandbox-audit.jsonl`，与 BashTool 审计日志格式一致
- `SandboxConfig`：存储在 `config.json` 的 `sandbox` 字段中

## 2.4 错误处理策略

### 2.4.1 错误码定义

所有沙箱相关错误使用 `AppError` 类，错误码以 `SANDBOX_` 前缀标识：

| 错误码 | HTTP 状态码 | 说明 | 处理策略 |
|--------|------------|------|---------|
| `SANDBOX_UNAVAILABLE` | 503 | 沙箱实例不可用 | 回退到本地执行 |
| `SANDBOX_BOOT_TIMEOUT` | 504 | 沙箱冷启动超时 | 回退到本地执行 |
| `SANDBOX_EXECUTION_TIMEOUT` | 504 | 沙箱命令执行超时 | 返回超时错误 |
| `SANDBOX_INSTANCE_LIMIT` | 409 | 沙箱实例已达上限 | 拒绝创建 |
| `SANDBOX_MEMORY_EXCEEDED` | 507 | 沙箱内存超限 | 销毁实例，回退本地 |
| `SANDBOX_SYNC_FAILED` | 500 | 文件同步失败 | 记录失败文件，继续同步其他文件 |
| `SANDBOX_DESTROYED` | 410 | 沙箱实例已销毁 | 自动重建或回退本地 |
| `SANDBOX_COMMAND_NOT_SUPPORTED` | 400 | 命令不支持沙箱执行 | 回退到本地执行 |

### 2.4.2 降级策略

```
沙箱不可用 → local-fallback（自动回退，记录审计日志）
沙箱启动超时 → local-fallback（标记 SANDBOX_BOOT_TIMEOUT）
沙箱执行超时 → 返回超时错误（不回退本地重试）
沙箱内存超限 → 销毁实例 + local-fallback
沙箱崩溃 → 30s 内自动重建，期间 local-fallback
```

### 2.4.3 审计日志格式

```typescript
interface SandboxAuditEntry {
  /** 执行时间（ISO 8601） */
  timestamp: string
  /** 执行的命令 */
  command: string
  /** 实际执行路径 */
  executionPath: 'sandbox' | 'local' | 'local-fallback'
  /** 当时的运行模式 */
  hookRunMode: 'sandbox' | 'local'
  /** 命令是否可沙箱化 */
  isSandboxable: boolean
  /** 回退原因 */
  fallbackReason: 'command_not_sandboxable' | 'sandbox_unavailable' | 'sandbox_error' | null
  /** 命令退出码 */
  exitCode: number
  /** 执行耗时（毫秒） */
  duration: number
}
```

持久化到 `data/sandbox-audit.jsonl`，每行一条 JSON 记录。

## 2.5 性能优化策略

### 2.5.1 执行路由决策优化

- **白名单缓存**：`SandboxableCommandJudge` 的白名单在启动时加载并缓存，运行时直接查表
- **正则预编译**：命令可沙箱化判断中的正则表达式在模块加载时预编译
- **决策耗时监控**：`ExecutionRouter.routeCommand()` 记录决策耗时，超过 5ms 时输出警告日志

### 2.5.2 沙箱实例管理优化

- **实例复用**：同一会话复用同一个 WebContainer 实例，避免重复 boot
- **懒初始化**：沙箱实例在首次需要时才创建，不随应用启动
- **预启动**（可选）：当 `hookRunMode` 切换为 `sandbox` 时，可预启动沙箱实例

### 2.5.3 文件同步优化

- **增量同步**：基于文件修改时间戳（mtime）判断是否需要同步，仅传输变更文件
- **排除规则**：默认排除 `node_modules`、`.git`、`dist`、`build`、`.next` 等大型目录
- **大文件跳过**：单个文件超过 10MB 时跳过同步，记录警告日志
- **并行写入**：文件同步时并行调用 WebContainer fs API 写入多个文件

### 2.5.4 IPC 通信优化

- **批量操作**：文件同步时批量传递文件列表，减少 IPC 调用次数
- **结果缓存**：沙箱状态查询结果缓存 1 秒，避免频繁 IPC 调用

## 2.6 安全设计

### 2.6.1 安全不变式

1. **安全检查前置**：BashTool 的黑名单/白名单/注入检测必须在执行路由之前执行，沙箱模式不跳过任何安全检查
2. **沙箱隔离**：WebContainer 内执行的代码不得访问宿主机文件系统
3. **Preload 最小权限**：`sandbox: true` 后 preload 不得暴露 `require`、`child_process`、`fs` 等 Node.js API
4. **回退审计**：沙箱回退到本地执行时必须记录审计日志，保留完整的安全检查
5. **沙箱实例隔离**：不同沙箱实例的文件系统完全隔离（当前为单实例，但设计预留隔离性）

### 2.6.2 Electron 沙箱启用

- `BrowserWindow` 的 `webPreferences.sandbox` 从 `false` 改为 `true`
- 验证 `preload.cjs` 不依赖 Node.js API（当前仅使用 `contextBridge` 和 `process.versions`，已兼容）
- 新增 `window.evoForge.sandbox` API 通过 `contextBridge` 暴露，不暴露任何 Node.js 能力

### 2.6.3 命令执行安全

- 可沙箱化命令白名单独立于 BashTool 的安全白名单，两者不互相替代
- 沙箱内命令执行仍受 BashTool 安全检查约束
- `local-fallback` 路径保留完整的本地执行安全检查
- 沙箱快速路径（`sandbox-fast-path`）仅降低权限检查级别，不跳过安全检查

### 2.6.4 文件同步安全

- 宿主机到沙箱同步：仅读取项目工作目录内的文件
- 沙箱到宿主机回写：写入前验证目标路径在项目工作目录内（防止路径遍历）
- 同步冲突时以宿主机版本为准（防止沙箱内恶意修改覆盖宿主机文件）

## 2.7 部署与配置

### 2.7.1 新增配置项

在 `config.json` 中新增 `sandbox` 配置节：

```json
{
  "sandbox": {
    "bootTimeout": 15000,
    "maxMemory": 512,
    "rebuildDelay": 30000,
    "maxRebuildAttempts": 3,
    "syncExcludePatterns": [
      "node_modules",
      ".git",
      "dist",
      "build",
      ".next",
      ".cache",
      "*.log"
    ],
    "sandboxableCommands": [
      "node",
      "npm",
      "npx",
      "tsc",
      "vitest"
    ],
    "maxSyncFileSize": 10485760,
    "statusCacheTtl": 1000
  }
}
```

| 配置项 | 类型 | 默认值 | 说明 |
|--------|------|--------|------|
| `bootTimeout` | number | 15000 | 沙箱冷启动超时（毫秒） |
| `maxMemory` | number | 512 | 沙箱最大内存（MB） |
| `rebuildDelay` | number | 30000 | 沙箱崩溃后重建延迟（毫秒） |
| `maxRebuildAttempts` | number | 3 | 沙箱最大重建尝试次数 |
| `syncExcludePatterns` | string[] | 见上 | 文件同步排除模式 |
| `sandboxableCommands` | string[] | 见上 | 可沙箱化命令白名单 |
| `maxSyncFileSize` | number | 10485760 | 单文件同步大小上限（10MB） |
| `statusCacheTtl` | number | 1000 | 沙箱状态缓存 TTL（毫秒） |

### 2.7.2 新增依赖

| 依赖 | 版本 | 用途 |
|------|------|------|
| `@webcontainer/api` | ^1.3 | WebContainer 核心 API（渲染进程使用） |

### 2.7.3 新增文件清单

| 文件路径 | 说明 |
|---------|------|
| `src/sandbox/execution-router.ts` | 执行路由服务 |
| `src/sandbox/sandbox-manager.ts` | 沙箱实例管理 |
| `src/sandbox/sandboxable-judge.ts` | 命令可沙箱化判断器 |
| `src/sandbox/file-sync-service.ts` | 文件同步服务 |
| `src/sandbox/sandbox-audit-logger.ts` | 沙箱审计日志 |
| `src/sandbox/types.ts` | 沙箱模块类型定义 |
| `src/sandbox/index.ts` | 沙箱模块入口 |
| `src/server/routes/sandbox.ts` | 沙箱管理 REST API 路由 |
| `web/src/services/webcontainer-service.ts` | 渲染进程 WebContainer 服务 |
| `web/src/components/settings/SandboxStatusIndicator.tsx` | 沙箱状态指示器组件 |

### 2.7.4 需修改的文件清单

| 文件路径 | 修改内容 |
|---------|---------|
| `electron/main.cjs` | `sandbox: false` → `sandbox: true`；新增 `ipcMain.handle('sandbox:*')` |
| `electron/preload.cjs` | 扩展 `contextBridge.exposeInMainWorld`，新增 `sandbox` 命名空间 |
| `src/tools/bash.ts` | `execute()` 方法在安全检查后插入 `ExecutionRouter.routeCommand()`；`ToolExecutionResult` 增加 `executionPath` 字段 |
| `src/hooks/executors/command-hook.ts` | `execute()` 方法在安全检查后插入 `ExecutionRouter.routeCommand()`；`buildEnv()` 注入的环境变量需传递到沙箱 |
| `src/skills/blast-radius-permission.ts` | `sandbox-fast-path` 策略执行时读取 `hookRunMode`，可沙箱化命令降低权限级别 |
| `src/server/index.ts` | 注册 `createSandboxRouter` |
| `src/server/types.ts` | 新增 `SandboxStatusEventData` WebSocket 事件类型 |
| `src/server/websocket.ts` | 注册 `sandbox:status` 事件处理器 |
| `web/src/store/useV2Store.ts` | 新增 `sandboxStatus` 状态和 `setSandboxStatus` action |
| `web/src/components/settings/HooksSection.tsx` | 集成 `SandboxStatusIndicator`；执行路径标记从配置值改为实际值 |
| `config.json` | 新增 `sandbox` 配置节 |
| `user-settings.json` | 无变更（`hooks.runMode` 字段已存在） |

### 2.7.5 部署步骤

1. **安装依赖**：`npm install @webcontainer/api`
2. **配置更新**：在 `config.json` 中添加 `sandbox` 配置节
3. **后端部署**：新增 `src/sandbox/` 模块和 `src/server/routes/sandbox.ts` 路由
4. **Electron 部署**：修改 `main.cjs` 启用 `sandbox: true`，扩展 `preload.cjs`
5. **前端部署**：新增 `WebContainerService` 和 `SandboxStatusIndicator`
6. **集成测试**：验证 `local` 模式行为无回归，`sandbox` 模式命令正确路由