# 沙箱执行系统 — 实现任务列表

## 1. 基础设施层

### 1.1 定义沙箱模块类型

- [ ] 创建 `src/sandbox/types.ts`，定义所有沙箱模块的公共类型和接口
  - 定义 `SandboxInstanceStatus`：`'booting' | 'ready' | 'busy' | 'error' | 'destroyed' | 'none'`
  - 定义 `SandboxInstance`：`instanceId`、`status`、`createdAt`、`commandCount`、`memoryUsage`、`lastSyncAt`
  - 定义 `SandboxStatus`：`status`、`instanceId`、`uptime`、`commandCount`、`memoryUsage`
  - 定义 `ExecutionContext`：`workingDirectory`、`env`、`timeout`、`maxOutputLength`
  - 定义 `ExecutionResult`：`stdout`、`stderr`、`exitCode`、`executionPath`、`fallbackReason`、`duration`
  - 定义 `SandboxExecutionOptions`：`cwd`、`env`、`timeout`
  - 定义 `SandboxExecutionResult`：`stdout`、`stderr`、`exitCode`、`duration`
  - 定义 `FileSyncResult`：`direction`、`totalFiles`、`syncedFiles`、`skippedFiles`、`failedFiles`、`conflictedFiles`、`duration`
  - 定义 `SandboxAuditEntry`：`timestamp`、`command`、`executionPath`、`hookRunMode`、`isSandboxable`、`fallbackReason`、`exitCode`、`duration`
  - 定义 `SandboxConfig`：`bootTimeout`、`maxMemory`、`rebuildDelay`、`maxRebuildAttempts`、`syncExcludePatterns`、`sandboxableCommands`、`maxSyncFileSize`、`statusCacheTtl`
  - 定义 `EvoForgeSandboxAPI`（Preload 暴露的 API 接口）
  - 定义 `SandboxStatusEventData`（WebSocket 事件数据）
- 验收标准：所有类型完整定义，TypeScript 编译通过，无隐式 any
- 依赖任务：无
- 涉及文件：`src/sandbox/types.ts`
- 预估工时：2h

### 1.2 扩展 config.json 沙箱配置节

- [ ] 在 `config.json` 中新增 `sandbox` 配置节，包含所有沙箱相关配置项
  - 新增 `sandbox.bootTimeout`：默认 15000（ms）
  - 新增 `sandbox.maxMemory`：默认 512（MB）
  - 新增 `sandbox.rebuildDelay`：默认 30000（ms）
  - 新增 `sandbox.maxRebuildAttempts`：默认 3
  - 新增 `sandbox.syncExcludePatterns`：`["node_modules", ".git", "dist", "build", ".next", ".cache", "*.log"]`
  - 新增 `sandbox.sandboxableCommands`：`["node", "npm", "npx", "tsc", "vitest"]`
  - 新增 `sandbox.maxSyncFileSize`：默认 10485760（10MB）
  - 新增 `sandbox.statusCacheTtl`：默认 1000（ms）
- [ ] 在 `src/config/loader.ts` 中扩展配置加载逻辑，解析 `sandbox` 配置节并合并默认值
- 验收标准：`config.json` 包含完整 `sandbox` 配置节；配置加载器正确解析并提供类型安全的访问接口；缺失配置项使用默认值填充
- 依赖任务：1.1
- 涉及文件：`config.json`、`src/config/loader.ts`
- 预估工时：2h

### 1.3 启用 Electron 渲染进程沙箱

- [ ] 修改 `electron/main.cjs`，将 `BrowserWindow` 的 `webPreferences.sandbox` 从 `false` 改为 `true`
- [ ] 验证 `electron/preload.cjs` 在 `sandbox: true` 下不依赖 Node.js API（当前仅使用 `contextBridge` 和 `process.versions`，确认兼容）
- [ ] 确认现有 IPC 调用（`window.evoForge.platform`、`window.evoForge.versions`）在沙箱启用后正常工作
- [ ] 确认 `preload.cjs` 中不暴露 `require`、`child_process`、`fs` 等 Node.js 核心 API
- 验收标准：应用启动后 `BrowserWindow` 的 `sandbox` 值为 `true`；preload 不抛出 "require is not defined" 错误；渲染进程正常加载；现有 IPC 功能不受影响
- 依赖任务：无
- 涉及文件：`electron/main.cjs`、`electron/preload.cjs`
- 预估工时：2h

### 1.4 扩展 Preload 沙箱 IPC 通道

- [ ] 在 `electron/preload.cjs` 中扩展 `contextBridge.exposeInMainWorld('evoForge', {...})`，新增 `sandbox` 命名空间
  - 暴露 `sandbox.boot()`：返回 `Promise<{ instanceId: string }>`
  - 暴露 `sandbox.execute(command, options)`：返回 `Promise<{ stdout: string; stderr: string; exitCode: number }>`
  - 暴露 `sandbox.destroy()`：返回 `Promise<void>`
  - 暴露 `sandbox.syncFiles(direction, files)`：返回 `Promise<{ synced: number; failed: number }>`
  - 暴露 `sandbox.onStatusChange(callback)`：返回取消监听函数
- [ ] 在 `electron/main.cjs` 中注册对应的 `ipcMain.handle` 处理器
  - `ipcMain.handle('sandbox:boot', ...)` — 转发到渲染进程
  - `ipcMain.handle('sandbox:execute', ...)` — 转发到渲染进程
  - `ipcMain.handle('sandbox:destroy', ...)` — 转发到渲染进程
  - `ipcMain.handle('sandbox:sync', ...)` — 转发到渲染进程
- [ ] 在 `electron/preload.cjs` 中将 `sandbox.*` 方法桥接到 `ipcRenderer.invoke('sandbox:*')` 调用
- 验收标准：渲染进程可通过 `window.evoForge.sandbox.boot()` 等 API 调用沙箱操作；IPC 通道双向通信正常；不暴露任何 Node.js 核心 API
- 依赖任务：1.3
- 涉及文件：`electron/preload.cjs`、`electron/main.cjs`
- 预估工时：3h

## 2. 核心服务层

### 2.1 实现命令可沙箱化判断器

- [ ] 创建 `src/sandbox/sandboxable-judge.ts`，实现 `SandboxableCommandJudge` 类
  - 实现 `isSandboxable(command: string): boolean` 方法
    - 提取命令第一个词，检查是否在 `sandboxableCommands` 白名单中
    - 检查命令是否包含管道（`|`）且管道右侧为非 Node.js 命令
    - 检查命令是否包含 `git`、`docker` 等原生命令关键词
  - 实现 `getSandboxableCommands(): readonly string[]` 方法
  - 从 `config.json` 的 `sandbox.sandboxableCommands` 加载白名单并缓存
  - 预编译正则表达式（管道检测、原生命令检测）
- [ ] 创建 `src/sandbox/index.ts`，导出所有沙箱模块公共接口
- 验收标准：`isSandboxable('npm install')` 返回 `true`；`isSandboxable('git commit')` 返回 `false`；`isSandboxable('npm build | grep error')` 返回 `false`；判断耗时 < 5ms
- 依赖任务：1.1、1.2
- 涉及文件：`src/sandbox/sandboxable-judge.ts`、`src/sandbox/index.ts`
- 预估工时：3h

### 2.2 实现沙箱审计日志记录器

- [ ] 创建 `src/sandbox/sandbox-audit-logger.ts`，实现 `SandboxAuditLogger` 类
  - 实现 `logRoutingDecision(entry: SandboxAuditEntry): void` 方法，记录路由决策审计日志
  - 实现 `logExecutionResult(entry: SandboxAuditEntry): void` 方法，记录执行结果审计日志
  - 审计日志追加写入 `data/sandbox-audit.jsonl`，每行一条 JSON 记录
  - 使用异步持久化，不阻塞执行路径
  - 遵循 `AppError` + `handleError` 统一错误处理模式
- 验收标准：路由决策和执行结果均写入 JSONL 文件；日志格式包含 `timestamp`、`command`、`executionPath`、`hookRunMode`、`isSandboxable`、`fallbackReason`、`exitCode`、`duration` 字段；异步写入不阻塞主流程
- 依赖任务：1.1
- 涉及文件：`src/sandbox/sandbox-audit-logger.ts`
- 预估工时：2h

### 2.3 实现执行路由服务

- [ ] 创建 `src/sandbox/execution-router.ts`，实现 `ExecutionRouter` 类
  - 实现 `routeCommand(command: string, context: ExecutionContext): Promise<ExecutionResult>` 方法
    - 从 `UserSettingsService` 读取 `hookRunMode`
    - 调用 `SandboxableCommandJudge.isSandboxable()` 判断命令可沙箱化
    - `hookRunMode=local`：直接本地执行（`child_process.exec/execFile`），`executionPath='local'`
    - `hookRunMode=sandbox` + 可沙箱化 + 沙箱可用：调用 `SandboxManager.execute()`，`executionPath='sandbox'`
    - `hookRunMode=sandbox` + 不可沙箱化：本地执行，`executionPath='local-fallback'`，`fallbackReason='command_not_sandboxable'`
    - `hookRunMode=sandbox` + 可沙箱化 + 沙箱不可用：本地执行，`executionPath='local-fallback'`，`fallbackReason='sandbox_unavailable'`
  - 调用 `SandboxAuditLogger.logRoutingDecision()` 记录路由决策
  - 调用 `SandboxAuditLogger.logExecutionResult()` 记录执行结果
  - 记录决策耗时，超过 5ms 输出警告日志
  - 依赖注入 `SandboxableCommandJudge`、`SandboxManager`、`SandboxAuditLogger`、`UserSettingsService`
- 验收标准：`hookRunMode=local` 时所有命令走本地执行；`hookRunMode=sandbox` 时可沙箱化命令路由到沙箱；不可沙箱化命令回退本地并标记 `local-fallback`；沙箱不可用时自动回退；审计日志完整记录路由决策
- 依赖任务：2.1、2.2
- 涉及文件：`src/sandbox/execution-router.ts`
- 预估工时：4h

### 2.4 实现沙箱实例管理服务

- [ ] 创建 `src/sandbox/sandbox-manager.ts`，实现 `SandboxManager` 类
  - 实现 `getOrCreateInstance(): Promise<SandboxInstance>` 方法
    - 实例已存在且状态为 `Ready`：直接复用
    - 实例不存在：创建新实例（调用 IPC `sandbox:boot`），设置 15s 超时
    - 实例状态为 `Error`：尝试重建（销毁旧实例 + 创建新实例）
    - 实例已达上限（1个）：拒绝创建，抛出 `SANDBOX_INSTANCE_LIMIT` 错误
  - 实现 `execute(command: string, options: SandboxExecutionOptions): Promise<SandboxExecutionResult>` 方法
    - 调用 IPC `sandbox:execute` 在 WebContainer 中执行命令
    - 超时控制：使用 `options.timeout` 或默认 120000ms
    - 状态转换：`Ready → Busy → Ready`
  - 实现 `destroy(): Promise<void>` 方法
    - 调用 IPC `sandbox:destroy` 销毁实例
    - 状态转换：`Ready/Busy/Booting → Destroyed`
    - 通过 WebSocket 推送 `sandbox:status` 事件
  - 实现 `getStatus(): SandboxStatus` 方法
    - 返回当前沙箱实例状态（内存缓存，TTL 1s）
  - 实现 `syncFiles(direction, paths?): Promise<FileSyncResult>` 方法
    - 委托给 `FileSyncService`
  - 实现沙箱实例状态机：`None → Booting → Ready → Busy → Ready`，异常路径 `Booting → Error`、`Busy → Error`、`Error → Booting`
  - 实现自动重建逻辑：实例崩溃后 30s 内自动重建，最多尝试 3 次
  - 遵循 `AppError` + `handleError` 统一错误处理模式
- 验收标准：首次沙箱命令触发实例创建；同一会话复用同一实例；会话结束或切换 `local` 模式时销毁实例；崩溃后 30s 内自动重建；实例上限为 1；状态机转换正确
- 依赖任务：1.1、1.4
- 涉及文件：`src/sandbox/sandbox-manager.ts`
- 预估工时：4h

## 3. 集成层

### 3.1 BashTool 沙箱分流集成

- [ ] 修改 `src/tools/bash.ts`，在安全检查通过后、实际执行前插入 `ExecutionRouter` 路由逻辑
  - 在 `execute()` 方法中，安全检查链（黑名单→白名单→命令注入→Shell展开→复杂度）通过后，调用 `ExecutionRouter.routeCommand()` 替代直接 `child_process.exec/execFile`
  - 扩展 `ToolExecutionResult` 接口，新增 `executionPath: 'sandbox' | 'local' | 'local-fallback'` 字段，默认值 `'local'`（向后兼容）
  - 扩展 `ToolExecutionResult` 接口，新增 `fallbackReason` 字段
  - 将 `ExecutionRouter` 的 `ExecutionResult` 转换为 `ToolExecutionResult` 格式
  - 保留 `truncateOutput()` 和 `filterSensitiveEnvOutput()` 后处理逻辑
  - 保留 `requiresConfirmation` 逻辑，沙箱模式不得跳过
- 验收标准：`hookRunMode=local` 时行为与修改前完全一致；`hookRunMode=sandbox` 时可沙箱化命令路由到沙箱执行；安全检查在路由之前执行；`ToolExecutionResult` 包含 `executionPath` 字段
- 依赖任务：2.3
- 涉及文件：`src/tools/bash.ts`
- 预估工时：3h

### 3.2 CommandHookExecutor 沙箱分流集成

- [ ] 修改 `src/hooks/executors/command-hook.ts`，在安全检查通过后插入 `ExecutionRouter` 路由逻辑
  - 在 `execute()` 方法中，安全检查（白名单→黑名单→可疑标志）通过后，调用 `ExecutionRouter.routeCommand()` 替代直接 `execWithTimeout()`
  - 将 `buildEnv()` 注入的环境变量（`EVO_FORGE_EVENT`、`EVO_FORGE_TOOL_NAME`、`EVO_FORGE_SESSION_ID`、`EVO_FORGE_WORKING_DIR`）传递到 `ExecutionContext.env`
  - 将 `ExecutionRouter` 的 `ExecutionResult` 转换为 `HookResult` 格式
  - 保留超时控制和 `isCommandSuspicious()` 检查，沙箱模式不得跳过
- 验收标准：`hookRunMode=local` 时行为与修改前完全一致；`hookRunMode=sandbox` 时可沙箱化 Hook 脚本路由到沙箱执行；环境变量正确注入到沙箱进程；`HookResult` 格式不变
- 依赖任务：2.3
- 涉及文件：`src/hooks/executors/command-hook.ts`
- 预估工时：3h

### 3.3 BlastRadiusPermissionSkill sandbox-fast-path 生效

- [ ] 修改 `src/skills/blast-radius-permission.ts`，使 `sandbox-fast-path` 策略根据 `hookRunMode` 和命令可沙箱化判断降低权限检查级别
  - 在 `sandbox-fast-path` 策略执行时，从 `UserSettingsService` 读取 `hookRunMode`
  - 当 `hookRunMode=sandbox` 且命令可沙箱化（通过 `SandboxableCommandJudge.isSandboxable()` 判断）时，降低 `recommendation` 级别（如从 `ask` 降为 `allow`）
  - 注入 `SandboxableCommandJudge` 实例到策略上下文
  - 确保沙箱快速路径不得绕过 BashTool 的黑名单检查
- 验收标准：`hookRunMode=sandbox` 且命令可沙箱化时，权限检查级别降低；`hookRunMode=local` 时行为不变；黑名单检查不被绕过
- 依赖任务：2.1
- 涉及文件：`src/skills/blast-radius-permission.ts`
- 预估工时：3h

## 4. API 和前端层

### 4.1 实现沙箱管理 REST API 路由

- [ ] 创建 `src/server/routes/sandbox.ts`，实现沙箱管理 REST API
  - `GET /api/sandbox/status`：调用 `SandboxManager.getStatus()`，返回沙箱实例状态
  - `POST /api/sandbox/execute`：调用 `SandboxManager.getOrCreateInstance()` + `SandboxManager.execute()`，在沙箱中执行命令
  - `POST /api/sandbox/destroy`：调用 `SandboxManager.destroy()`，销毁沙箱实例
  - `POST /api/sandbox/sync`：调用 `SandboxManager.syncFiles()`，触发文件同步
  - 所有端点遵循现有 API 鉴权机制（`EVO_FORGE_API_KEY`）
  - 错误响应使用 `AppError` 统一格式，错误码以 `SANDBOX_` 前缀标识
- [ ] 在 `src/server/index.ts` 中注册 `createSandboxRouter`
- 验收标准：四个 API 端点均可正常调用；未认证请求返回 401；沙箱不可用时 `GET /status` 返回 `{ status: 'none' }`；错误响应格式统一
- 依赖任务：2.4
- 涉及文件：`src/server/routes/sandbox.ts`、`src/server/index.ts`
- 预估工时：3h

### 4.2 实现渲染进程 WebContainer 服务

- [ ] 创建 `web/src/services/webcontainer-service.ts`，实现 `WebContainerService` 类
  - 实现 `boot(): Promise<{ instanceId: string }>` 方法：调用 `WebContainer.boot()` 创建实例，等待 `ready` 事件
  - 实现 `spawn(command: string, args: string[], options): Promise<WebContainerProcess>` 方法：在 WebContainer 中执行命令
  - 实现 `teardown(): Promise<void>` 方法：销毁 WebContainer 实例
  - 实现 `readFile(path: string): Promise<string>` 方法：读取虚拟文件系统中的文件
  - 实现 `writeFile(path: string, content: string): Promise<void>` 方法：写入文件到虚拟文件系统
  - 实现 `readdir(path: string): Promise<string[]>` 方法：列出虚拟文件系统目录
  - 通过 `window.evoForge.sandbox.*` IPC 桥接与主进程通信
  - 处理 WebContainer 生命周期事件（`ready`、`error`、`destroyed`）
- 验收标准：`boot()` 成功创建 WebContainer 实例并返回 `instanceId`；`spawn()` 可在沙箱中执行 Node.js 命令；`teardown()` 正确销毁实例；IPC 桥接正常工作
- 依赖任务：1.4
- 涉及文件：`web/src/services/webcontainer-service.ts`
- 预估工时：4h

### 4.3 实现前端沙箱状态指示器组件

- [ ] 创建 `web/src/components/settings/SandboxStatusIndicator.tsx`，实现沙箱状态指示器组件
  - 显示沙箱实例当前状态：就绪（🟢）、启动中（🟡）、不可用（🔴）、未知（⚪）
  - 显示沙箱实例信息：运行时间、累计执行命令数、内存占用
  - `hookRunMode=local` 时不显示该组件
  - 沙箱不可用时显示警告提示："沙箱不可用，命令将在本地执行"
  - 使用 inline style 对象 + design tokens，不使用 Tailwind CSS
- [ ] 修改 `web/src/components/settings/HooksSection.tsx`，集成 `SandboxStatusIndicator`
  - 在 `hookRunMode=sandbox` 时渲染 `SandboxStatusIndicator`
  - 执行路径标记从基于配置值改为基于实际执行路径：🛡️ 沙箱 / 💻 本地 / ⚠️ 本地回退
- [ ] 修改 `web/src/store/useV2Store.ts`，新增沙箱状态管理
  - 新增 `sandboxStatus` 状态字段
  - 新增 `setSandboxStatus` action
  - 新增 `fetchSandboxStatus` action（调用 `GET /api/sandbox/status`）
- 验收标准：`hookRunMode=sandbox` 时显示沙箱状态指示器；状态实时更新；`hookRunMode=local` 时不显示；执行路径标记正确展示三种状态
- 依赖任务：4.1
- 涉及文件：`web/src/components/settings/SandboxStatusIndicator.tsx`、`web/src/components/settings/HooksSection.tsx`、`web/src/store/useV2Store.ts`
- 预估工时：3h

### 4.4 实现 WebSocket 沙箱状态推送

- [ ] 修改 `src/server/types.ts`，新增 `SandboxStatusEventData` WebSocket 事件类型
  - 定义事件类型 `sandbox:status`
  - 定义事件数据结构：`type`、`status`（`SandboxStatus`）、`timestamp`
- [ ] 修改 `src/server/websocket.ts`，注册 `sandbox:status` 事件处理器
  - 在 `SandboxManager` 状态变更时触发 WebSocket 推送
  - 推送时机：实例创建完成、状态变更、实例销毁、错误发生
- [ ] 修改 `web/src/services/ws-client.ts`，处理 `sandbox:status` WebSocket 事件
  - 监听 `sandbox:status` 事件，更新前端 `sandboxStatus` 状态
  - WebSocket 断连时降级为轮询 `GET /api/sandbox/status`（间隔 5s）
- 验收标准：沙箱状态变更时前端实时更新；WebSocket 断连时自动降级为轮询；事件数据格式正确
- 依赖任务：2.4
- 涉及文件：`src/server/types.ts`、`src/server/websocket.ts`、`web/src/services/ws-client.ts`
- 预估工时：2h

## 5. 文件同步层

### 5.1 实现文件同步服务

- [ ] 创建 `src/sandbox/file-sync-service.ts`，实现 `FileSyncService` 类
  - 实现 `syncHostToSandbox(paths?: string[]): Promise<FileSyncResult>` 方法
    - 扫描项目工作目录，排除 `syncExcludePatterns` 中的目录
    - 跳过超过 `maxSyncFileSize` 的大文件
    - 通过 IPC `sandbox:sync` 将文件内容写入 WebContainer 虚拟文件系统
    - 增量同步：基于文件修改时间戳（mtime）判断是否需要同步
    - 并行写入多个文件（批量传递文件列表，减少 IPC 调用次数）
  - 实现 `syncSandboxToHost(paths?: string[]): Promise<FileSyncResult>` 方法
    - 通过 IPC 读取 WebContainer 虚拟文件系统中的变更文件
    - 写入宿主机文件系统前验证目标路径在项目工作目录内（防止路径遍历）
    - 冲突检测：宿主机和沙箱同一文件都被修改时，以宿主机版本为准
    - 记录冲突文件列表
  - `hookRunMode=local` 时不执行任何文件同步操作
  - 遵循 `AppError` + `handleError` 统一错误处理模式
- 验收标准：宿主机到沙箱同步：项目文件出现在 WebContainer 虚拟文件系统中；沙箱到宿主机回写：沙箱修改的文件同步到宿主机；增量同步仅传输变更文件；排除规则正确生效；冲突以宿主机版本为准
- 依赖任务：2.4、4.2
- 涉及文件：`src/sandbox/file-sync-service.ts`
- 预估工时：4h

## 6. 进化引擎集成

### 6.1 进化引擎沙箱集成

- [ ] 修改进化引擎相关代码，集成 `ExecutionRouter` 进行 Patch 验证执行
  - 进化引擎 Patch 验证优先通过 `ExecutionRouter.routeCommand()` 在沙箱中执行
  - 进化引擎的沙箱执行不受 `hookRunMode` 影响，始终优先尝试沙箱执行（因为进化生成的代码风险更高）
  - 沙箱不可用时回退到本地执行，标记 `local-fallback`
  - 进化反馈（`FeedbackSignal`）包含 `executionPath` 标记
  - 进化引擎不得绕过执行路由直接调用 WebContainer API
- 验收标准：进化引擎 Patch 验证优先在沙箱中执行；`hookRunMode=local` 时进化引擎仍尝试沙箱执行；沙箱不可用时自动回退本地；反馈包含执行路径标记
- 依赖任务：2.3
- 涉及文件：`src/evolution/evolution-orchestrator.ts`、`src/evolution/patch/` 相关文件
- 预估工时：3h

## 7. 测试与验证

### 7.1 沙箱核心模块单元测试

- [ ] 创建 `tests/sandbox/sandboxable-judge.test.ts`，测试 `SandboxableCommandJudge`
  - 测试可沙箱化命令判断：`node`、`npm`、`npx`、`tsc`、`vitest` 前缀命令返回 `true`
  - 测试不可沙箱化命令判断：`git`、`docker`、系统命令返回 `false`
  - 测试管道命令判断：`npm build | grep error` 返回 `false`
  - 测试白名单扩展：自定义 `sandboxableCommands` 配置生效
  - 测试判断耗时 < 5ms
- [ ] 创建 `tests/sandbox/sandbox-audit-logger.test.ts`，测试 `SandboxAuditLogger`
  - 测试审计日志正确写入 JSONL 文件
  - 测试日志格式包含所有必要字段
  - 测试异步写入不阻塞主流程
- [ ] 创建 `tests/sandbox/execution-router.test.ts`，测试 `ExecutionRouter`
  - 测试 `hookRunMode=local` 时所有命令走本地执行
  - 测试 `hookRunMode=sandbox` + 可沙箱化命令路由到沙箱
  - 测试 `hookRunMode=sandbox` + 不可沙箱化命令回退本地
  - 测试沙箱不可用时自动回退
  - 测试审计日志记录完整
- [ ] 创建 `tests/sandbox/sandbox-manager.test.ts`，测试 `SandboxManager`
  - 测试实例创建和复用
  - 测试实例销毁
  - 测试崩溃后自动重建
  - 测试实例上限限制
  - 测试状态机转换
- 验收标准：所有测试通过；测试覆盖核心业务逻辑路径；使用 Node.js 原生测试运行器
- 依赖任务：2.1、2.2、2.3、2.4
- 涉及文件：`tests/sandbox/sandboxable-judge.test.ts`、`tests/sandbox/sandbox-audit-logger.test.ts`、`tests/sandbox/execution-router.test.ts`、`tests/sandbox/sandbox-manager.test.ts`
- 预估工时：4h

### 7.2 沙箱执行流程集成测试

- [ ] 创建 `tests/sandbox/bash-sandbox-integration.test.ts`，测试 BashTool 沙箱分流集成
  - 测试 `hookRunMode=local` 时 BashTool 行为与修改前完全一致
  - 测试 `hookRunMode=sandbox` 时可沙箱化命令通过沙箱执行
  - 测试安全检查在路由之前执行
  - 测试 `ToolExecutionResult` 包含 `executionPath` 字段
- [ ] 创建 `tests/sandbox/command-hook-sandbox-integration.test.ts`，测试 CommandHookExecutor 沙箱分流集成
  - 测试 `hookRunMode=local` 时 Hook 执行行为不变
  - 测试 `hookRunMode=sandbox` 时可沙箱化 Hook 脚本通过沙箱执行
  - 测试环境变量正确注入到沙箱进程
- [ ] 创建 `tests/sandbox/file-sync-integration.test.ts`，测试文件同步集成
  - 测试宿主机到沙箱同步
  - 测试沙箱到宿主机回写
  - 测试增量同步
  - 测试冲突解决（以宿主机版本为准）
- 验收标准：所有集成测试通过；`local` 模式行为无回归；`sandbox` 模式命令正确路由
- 依赖任务：3.1、3.2、5.1
- 涉及文件：`tests/sandbox/bash-sandbox-integration.test.ts`、`tests/sandbox/command-hook-sandbox-integration.test.ts`、`tests/sandbox/file-sync-integration.test.ts`
- 预估工时：4h

### 7.3 端到端验证与回归测试

- [ ] 验证 `local` 模式下所有行为与当前版本完全一致，无任何回归
  - BashTool 命令执行流程不变
  - CommandHookExecutor Hook 执行流程不变
  - 进化引擎执行流程不变
  - 前端 UI 行为不变
- [ ] 验证 `sandbox` 模式下命令执行路由正确
  - 可沙箱化命令在 WebContainer 中执行
  - 不可沙箱化命令回退到本地执行
  - 沙箱不可用时自动回退
  - 审计日志完整记录
- [ ] 验证沙箱实例生命周期管理
  - 冷启动时间 < 15s
  - 崩溃后 30s 内自动重建
  - 内存占用 < 512MB
  - 会话结束或模式切换时正确销毁
- [ ] 验证文件同步功能
  - 项目目录 ≤ 1000 文件时同步完成时间 < 10s
  - 排除规则正确生效
  - 冲突解决正确
- [ ] 验证前端沙箱状态展示
  - 状态指示器正确显示
  - WebSocket 实时推送正常
  - 执行路径标记正确
- 验收标准：`local` 模式零回归；`sandbox` 模式所有功能正常；性能指标满足 DFX 约束
- 依赖任务：7.1、7.2
- 涉及文件：无新增文件（验证性任务）
- 预估工时：3h

## 8. 部署与配置

### 8.1 沙箱模块部署与依赖安装

- [ ] 安装 `@webcontainer/api` 依赖：`npm install @webcontainer/api`
- [ ] 确认 `config.json` 中 `sandbox` 配置节完整
- [ ] 确认 `src/sandbox/` 模块在 `src/index.ts` 中正确导出
- [ ] 确认 `src/server/routes/sandbox.ts` 在服务器启动时正确注册
- [ ] 确认 `electron/main.cjs` 中 `sandbox: true` 和 IPC Handler 正确配置
- [ ] 确认 `electron/preload.cjs` 中 `sandbox` 命名空间正确暴露
- [ ] 运行 `typecheck && lint` 确认编译和代码质量检查通过
- 验收标准：`npm run build` 成功；`npm run typecheck` 通过；应用正常启动；沙箱功能可用
- 依赖任务：7.3
- 涉及文件：`package.json`、`src/index.ts`、`src/server/index.ts`
- 预估工时：2h