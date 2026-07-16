# **1. 组件定位**

## **1.1 核心职责**

本组件负责管理 WebContainer 沙箱与本地执行的双通道命令执行架构，实现 `hookRunMode` 设置对执行路径的真实控制。

## **1.2 核心输入**

1. **用户设置输入**：用户在 Hooks 设置面板中切换 `hookRunMode`（`sandbox` / `local`），通过 `PUT /api/hooks/run-mode` 持久化
2. **BashTool 执行请求**：Agent Loop 通过 BashTool 发起的 shell 命令执行请求，包含 `command`（命令字符串）和 `timeout`（超时毫秒数）
3. **Hook 命令执行请求**：`CommandHookExecutor` 触发的 Hook 脚本执行请求，包含 `script`（脚本内容）、`cwd`（工作目录）、`env`（环境变量）
4. **进化引擎代码执行请求**：进化引擎 Patch 生成后需要验证执行的代码片段
5. **沙箱管理 API 请求**：前端或外部系统发起的沙箱实例创建、执行、销毁、状态查询请求
6. **文件同步请求**：虚拟文件系统与真实文件系统之间的同步操作请求

## **1.3 核心输出**

1. **命令执行结果**：包含 `stdout`、`stderr`、`exitCode` 的命令执行响应，返回给 BashTool / CommandHookExecutor / 进化引擎
2. **沙箱实例状态**：沙箱实例的创建/就绪/忙碌/错误/销毁状态，通过 API 和 WebSocket 推送给前端
3. **执行路径标记**：每条执行日志中标记实际执行路径（`sandbox` / `local-fallback` / `local`），用于审计和前端展示
4. **文件同步结果**：虚拟文件系统与真实文件系统之间同步操作的成功/失败状态
5. **沙箱错误通知**：沙箱不可用、命令不支持、执行超时等异常情况的错误通知

## **1.4 职责边界**

本组件**不负责**以下事项：

1. **不负责 WebContainer API 的底层实现**：WebContainer 运行时由 `@webcontainer/api` npm 包提供，本组件仅封装调用
2. **不负责 Electron 沙箱的进程级安全策略**：Electron 渲染进程沙箱（`sandbox: true`）的安全边界由 Chromium 层保障
3. **不负责 BashTool 已有的安全检查逻辑**：黑名单、白名单、命令注入检测等安全检查仍由 BashTool 现有逻辑执行，沙箱层不替代这些检查
4. **不负责非 Node.js 生态命令的沙箱化**：git、docker 等原生命令不在 WebContainer 能力范围内，统一回退到本地执行
5. **不负责 MCP 远程工具的执行路由**：MCP 工具调用走独立的 MCP 客户端通道，不经过本组件的执行路由

# **2. 领域术语**

**hookRunMode**
: 用户可配置的命令执行环境选择，取值为 `sandbox`（WebContainer 沙箱执行）或 `local`（本地宿主机执行），通过 `UserSettingsService` 持久化到 `user-settings.json`。

**WebContainer**
: 基于 WebAssembly 的浏览器端 Node.js 运行时，由 `@webcontainer/api` 提供，可在渲染进程中运行 Node.js/npm 命令而无需宿主机权限。
: 备注：仅支持 Node.js 生态命令，不支持 git、docker 等原生命令。

**沙箱实例**
: 一个 WebContainer 运行时实例，拥有独立的虚拟文件系统和进程空间，在 Electron 渲染进程中创建和管理。

**执行路由**
: 根据 `hookRunMode` 和命令类型决定命令在沙箱还是本地执行的决策逻辑。
: 备注：沙箱模式下，不支持的命令自动回退到本地执行（local-fallback）。

**虚拟文件系统**
: WebContainer 内部的文件系统，与宿主机真实文件系统隔离，需要通过文件同步机制保持一致性。

**文件同步**
: 将宿主机真实文件系统的指定目录内容镜像到 WebContainer 虚拟文件系统，或将沙箱中的修改回写到宿主机的操作。

**命令可沙箱化判断**
: 判断一条命令是否可以在 WebContainer 中执行的逻辑，基于命令类型（Node.js/npm/npx 等）和参数特征（无原生二进制依赖等）。

**local-fallback**
: 沙箱模式下，当命令不可沙箱化或沙箱不可用时，自动回退到本地 `child_process.exec()` 执行的降级路径。

**沙箱快速路径**
: `BlastRadiusPermissionSkill` 中 `sandbox-fast-path` 策略的扩展：在沙箱模式下，可沙箱化的命令自动降低权限检查级别（因为沙箱已提供隔离）。

# **3. 角色与边界**

## **3.1 核心角色**

- **终端用户**：通过 Hooks 设置面板切换 `hookRunMode`，选择命令执行环境
- **Agent Loop**：通过 BashTool 发起命令执行请求，接收执行结果
- **进化引擎**：生成代码 Patch 后通过沙箱验证执行，收集执行反馈

## **3.2 外部系统**

- **WebContainer API（`@webcontainer/api`）**：提供浏览器端 Node.js WASM 运行时，本组件通过其 `boot()`、`spawn()`、`fs` 等 API 管理沙箱实例
- **Electron 主进程**：通过 IPC 与渲染进程通信，管理窗口生命周期；`sandbox: true` 后渲染进程受 Chromium 沙箱约束
- **UserSettingsService**：持久化 `hookRunMode` 设置，本组件读取该设置决定执行路由
- **BlastRadiusPermissionSkill**：权限评估系统，沙箱模式下可降低可沙箱化命令的权限检查级别

## **3.3 交互上下文**

```plantuml
@startuml
left to right direction

actor "终端用户" as user
actor "Agent Loop" as agent
actor "进化引擎" as evolution

rectangle "EvoForge 沙箱执行系统" as sandbox {
  usecase "执行路由" as router
  usecase "沙箱管理服务" as sandboxMgr
  usecase "文件同步服务" as fileSync
}

system "WebContainer API" as wc
system "Electron 主进程" as electron
system "UserSettingsService" as settings
system "BlastRadiusPermission" as permission

user --> router : 切换 hookRunMode
agent --> router : BashTool 命令执行请求
evolution --> router : Patch 验证执行请求

router --> sandboxMgr : sandbox 模式路由
router --> wc : spawn() 命令
router --> settings : 读取 hookRunMode
sandboxMgr --> wc : boot() / teardown()
sandboxMgr --> fileSync : 同步文件
fileSync --> wc : fs API 写入/读取

router --> permission : 权限检查
permission --> settings : 读取运行模式

electron --> sandboxMgr : 窗口生命周期
@enduml
```

# **4. DFX约束**

## **4.1 性能**

1. 沙箱实例冷启动时间不得超过 15 秒（从 `boot()` 调用到 `ready` 事件）
2. 沙箱内命令执行延迟相比本地执行增加不得超过 3 倍
3. 文件同步（项目目录 ≤ 1000 文件）完成时间不得超过 10 秒
4. 沙箱实例内存占用不得超过 512MB
5. 执行路由决策（判断命令是否可沙箱化）耗时不得超过 5ms

## **4.2 可靠性**

1. 沙箱不可用时，必须自动回退到本地执行（local-fallback），不得阻塞命令执行
2. 沙箱实例崩溃后，必须在 30 秒内自动重建并恢复文件同步
3. `local` 模式下的行为必须与当前版本完全一致，不得引入任何行为变更
4. 文件同步冲突时，以宿主机真实文件系统为准，沙箱端覆盖

## **4.3 安全性**

1. 沙箱模式下，WebContainer 内执行的代码不得访问宿主机文件系统
2. 启用 Electron 渲染进程沙箱（`sandbox: true`）后，`preload.cjs` 不得暴露 `require`、`child_process` 等 Node.js API
3. 沙箱内命令的权限检查不得被绕过：即使命令在沙箱中执行，BashTool 的黑名单检查仍必须执行
4. 沙箱回退到本地执行时，必须记录审计日志标记为 `local-fallback`，并保留完整的本地执行安全检查
5. 沙箱实例之间的文件系统必须完全隔离

## **4.4 可维护性**

1. 沙箱实例状态必须通过结构化日志记录，包含实例 ID、状态、命令执行计数
2. 执行路由决策必须记录审计日志，包含 `hookRunMode`、命令、实际执行路径、回退原因（如有）
3. 沙箱管理 API 必须提供健康检查端点，返回沙箱实例状态和资源使用情况
4. 沙箱相关错误必须使用 `AppError` 类统一处理，错误码以 `SANDBOX_` 前缀标识

## **4.5 兼容性**

1. `local` 模式下所有行为必须与当前版本完全一致，无任何回归
2. `hookRunMode` 默认值保持 `sandbox`（与现有前端默认值一致），但沙箱不可用时自动回退
3. 现有 `PUT /api/hooks/run-mode` API 接口签名不得变更
4. 现有 `UserSettings.hooks.runMode` 字段类型（`'sandbox' | 'local'`）不得变更
5. 必须支持 Windows 平台（这是选择 WebContainer 而非 CubeSandbox 的原因）

# **5. 核心能力**

## **5.1 Electron 渲染进程沙箱启用**

### **5.1.1 业务规则**

1. **渲染进程沙箱启用规则**：当应用启动时，`BrowserWindow` 的 `webPreferences.sandbox` 必须设置为 `true`
   a. 验收条件：[应用启动创建 BrowserWindow] → [webPreferences.sandbox 值为 true]

2. **Preload 脚本兼容规则**：启用 `sandbox: true` 后，`preload.cjs` 不得使用 `require` 加载 Node.js 模块，仅允许通过 `contextBridge` 暴露纯数据/函数
   a. 验收条件：[sandbox: true 启用后应用启动] → [preload.cjs 不抛出 "require is not defined" 错误，渲染进程正常加载]

3. **沙箱 IPC 通道规则**：渲染进程与主进程之间的通信必须通过 `contextBridge.exposeInMainWorld` 暴露的 API 和 `ipcRenderer.invoke` 进行，不得直接使用 Node.js API
   a. 验收条件：[渲染进程需要调用 Node.js 能力] → [通过 IPC 通道调用，不直接 require Node.js 模块]

4. **禁止项**：不得在 `preload.cjs` 中暴露 `child_process`、`fs`、`require` 等 Node.js 核心 API 到渲染进程
   a. 验收条件：[审查 preload.cjs 的 contextBridge.exposeInMainWorld 调用] → [不包含任何 Node.js 核心 API 的暴露]

### **5.1.2 交互流程**

```plantuml
@startuml
actor "用户" as user
participant "Electron 主进程" as main
participant "BrowserWindow" as window
participant "Preload 脚本" as preload
participant "渲染进程" as renderer

user -> main : 启动应用
main -> window : 创建 BrowserWindow(sandbox: true)
window -> preload : 加载 preload.cjs
preload -> preload : contextBridge.exposeInMainWorld('evoForge', {...})
preload -> renderer : 注入 window.evoForge API
renderer -> renderer : 加载 React 应用
renderer -> main : 通过 IPC 请求沙箱操作
main -> renderer : 返回操作结果
@enduml
```

### **5.1.3 异常场景**

1. **Preload 脚本 require 失败**
   a. 触发条件：`sandbox: true` 后 preload.cjs 中使用了 `require()`
   b. 系统行为：Chromium 阻止 require 调用，抛出 ReferenceError
   c. 用户感知：应用白屏或控制台报错 "require is not defined"

2. **现有 IPC 调用失效**
   a. 触发条件：渲染进程代码依赖了 `window.require` 或其他 Node.js 全局变量
   b. 系统行为：渲染进程抛出 TypeError/ReferenceError
   c. 用户感知：对应功能不可用，控制台报错

## **5.2 WebContainer 沙箱实例管理**

### **5.2.1 业务规则**

1. **沙箱实例创建规则**：当 `hookRunMode` 为 `sandbox` 且首次需要执行沙箱命令时，系统必须创建一个 WebContainer 实例
   a. 验收条件：[hookRunMode=sandbox 且首次沙箱命令到达] → [调用 WebContainer.boot() 创建实例，状态变为 booting]

2. **沙箱实例复用规则**：同一会话期间必须复用同一个 WebContainer 实例，不得为每条命令创建新实例
   a. 验收条件：[同一会话内多次沙箱命令] → [使用同一个 WebContainer 实例执行]

3. **沙箱实例销毁规则**：当会话结束或用户切换 `hookRunMode` 为 `local` 时，必须销毁当前 WebContainer 实例并释放资源
   a. 验收条件：[会话结束或 hookRunMode 切换为 local] → [调用 WebContainer teardown，实例状态变为 destroyed]

4. **沙箱实例重建规则**：当沙箱实例崩溃或进入错误状态时，系统必须自动重建实例
   a. 验收条件：[沙箱实例崩溃或状态为 error] → [自动销毁旧实例并创建新实例，重新执行文件同步]

5. **沙箱实例上限规则**：同时存在的沙箱实例不得超过 1 个（单会话场景）
   a. 验收条件：[尝试创建第二个沙箱实例] → [拒绝创建，返回错误 SANDBOX_INSTANCE_LIMIT]

6. **禁止项**：不得在 `hookRunMode=local` 时创建 WebContainer 实例
   a. 验收条件：[hookRunMode=local 时收到命令] → [不调用 WebContainer.boot()，直接走本地执行]

### **5.2.2 交互流程**

```plantuml
@startuml
actor "执行路由" as router
participant "沙箱管理服务" as mgr
participant "WebContainer API" as wc
participant "文件同步服务" as sync

router -> mgr : 请求沙箱执行
mgr -> mgr : 检查实例状态

alt 实例不存在
  mgr -> wc : boot()
  wc --> mgr : 实例就绪
  mgr -> sync : 同步项目文件
  sync -> wc : fs API 写入文件
  sync --> mgr : 同步完成
else 实例已就绪
  mgr -> mgr : 复用现有实例
end

mgr -> wc : spawn(command)
wc --> mgr : 执行结果
mgr --> router : 返回结果
@enduml
```

### **5.2.3 异常场景**

1. **沙箱冷启动超时**
   a. 触发条件：WebContainer.boot() 超过 15 秒未返回 ready 事件
   b. 系统行为：标记沙箱状态为 error，命令回退到本地执行（local-fallback），记录审计日志
   c. 用户感知：命令正常执行，日志标记为 local-fallback，前端沙箱状态显示"不可用"

2. **沙箱实例崩溃**
   a. 触发条件：WebContainer 运行时抛出未捕获异常或进程退出
   b. 系统行为：标记沙箱状态为 error，30 秒内自动重建实例，期间命令回退到本地执行
   c. 用户感知：短暂回退到本地执行后沙箱自动恢复

3. **沙箱内存超限**
   a. 触发条件：WebContainer 实例内存占用超过 512MB
   b. 系统行为：销毁当前实例，拒绝新命令的沙箱执行，回退到本地执行
   c. 用户感知：命令正常执行但标记为 local-fallback，前端显示沙箱内存超限警告

## **5.3 命令执行路由**

### **5.3.1 业务规则**

1. **执行路由决策规则**：当命令到达执行路由时，必须根据 `hookRunMode` 和命令可沙箱化判断结果决定执行路径
   a. 验收条件：[hookRunMode=sandbox 且命令可沙箱化] → [路由到 WebContainer 执行]
   b. 验收条件：[hookRunMode=sandbox 且命令不可沙箱化] → [回退到本地执行，标记 local-fallback]
   c. 验收条件：[hookRunMode=local] → [直接本地执行，不经过沙箱]

2. **命令可沙箱化判断规则**：系统必须根据命令类型判断是否可在 WebContainer 中执行
   a. 验收条件：[命令为 node、npm、npx 且无原生二进制依赖] → [判定为可沙箱化]
   b. 验收条件：[命令为 git、docker、系统命令] → [判定为不可沙箱化]
   c. 验收条件：[命令包含管道到非 Node.js 命令（如 `npm build | grep error`）] → [判定为不可沙箱化]

3. **可沙箱化命令白名单规则**：可沙箱化的命令前缀必须通过配置文件定义，支持扩展
   a. 验收条件：[配置文件中定义了 sandboxableCommands: ['node', 'npm', 'npx', 'tsc', 'vitest']] → [这些前缀的命令被判定为可沙箱化]

4. **安全检查前置规则**：无论命令路由到沙箱还是本地执行，BashTool 的黑名单检查必须在路由之前执行
   a. 验收条件：[危险命令（如 rm -rf）到达执行路由] → [先被 BashTool 黑名单拒绝，不进入路由逻辑]

5. **回退审计规则**：当沙箱模式下命令回退到本地执行时，必须记录回退原因
   a. 验收条件：[命令因不可沙箱化回退到本地] → [审计日志包含 reason: 'command_not_sandboxable']
   b. 验收条件：[命令因沙箱不可用回退到本地] → [审计日志包含 reason: 'sandbox_unavailable']

6. **禁止项**：不得跳过安全检查直接路由到沙箱执行
   a. 验收条件：[任何命令到达执行路由] → [必须先通过 BashTool 安全检查]

### **5.3.2 交互流程**

```plantuml
@startuml
actor "BashTool" as bash
participant "执行路由" as router
participant "可沙箱化判断" as judge
participant "沙箱管理服务" as sandbox
participant "本地执行" as local

bash -> router : 命令执行请求
router -> router : 读取 hookRunMode

alt hookRunMode = local
  router -> local : child_process.exec()
  local --> router : 执行结果
else hookRunMode = sandbox
  router -> judge : 判断命令是否可沙箱化
  
  alt 可沙箱化
    router -> sandbox : WebContainer.spawn()
    sandbox --> router : 执行结果
  else 不可沙箱化
    router -> local : child_process.exec() (local-fallback)
    local --> router : 执行结果
    note right of router : 记录 local-fallback 审计日志
  end
end

router --> bash : 统一执行结果
@enduml
```

### **5.3.3 异常场景**

1. **沙箱执行命令失败**
   a. 触发条件：WebContainer.spawn() 返回非零退出码
   b. 系统行为：返回沙箱执行结果（包含错误输出），不回退到本地执行
   c. 用户感知：看到沙箱执行的错误输出，标记为 sandbox 执行路径

2. **沙箱执行超时**
   a. 触发条件：沙箱内命令执行超过指定 timeout
   b. 系统行为：终止沙箱内进程，返回超时错误
   c. 用户感知：错误提示"命令执行超时"，标记为 sandbox 执行路径

3. **路由配置读取失败**
   a. 触发条件：UserSettingsService 读取 hookRunMode 失败
   b. 系统行为：使用默认值 `sandbox`，记录警告日志
   c. 用户感知：无感知，使用默认沙箱模式

## **5.4 BashTool 沙箱分流**

### **5.4.1 业务规则**

1. **BashTool 执行分流规则**：当 BashTool.execute() 被调用时，必须根据当前 `hookRunMode` 决定执行路径
   a. 验收条件：[hookRunMode=sandbox 且命令可沙箱化] → [BashTool 调用沙箱执行服务]
   b. 验收条件：[hookRunMode=local 或命令不可沙箱化] → [BashTool 使用现有 child_process.exec/execFile 逻辑]

2. **安全检查保留规则**：BashTool 的所有安全检查（黑名单、白名单、命令注入检测、Shell 展开检测、复杂度检查）必须在分流之前执行，不得因沙箱模式而跳过
   a. 验收条件：[sandbox 模式下执行 npm install] → [仍先通过黑名单、白名单、注入检测等安全检查]

3. **执行结果格式统一规则**：无论沙箱还是本地执行，BashTool 返回的 `ToolExecutionResult` 格式必须一致
   a. 验收条件：[沙箱执行结果] → [包含 success、output、isError、duration 字段，格式与本地执行一致]

4. **执行路径标记规则**：BashTool 的执行结果必须包含执行路径标记
   a. 验收条件：[沙箱执行] → [结果包含 executionPath: 'sandbox']
   b. 验收条件：[本地执行] → [结果包含 executionPath: 'local']
   c. 验收条件：[回退本地执行] → [结果包含 executionPath: 'local-fallback']

5. **禁止项**：沙箱模式下不得跳过 BashTool 的 `requiresConfirmation` 逻辑
   a. 验收条件：[sandbox 模式下执行非白名单命令] → [仍返回 requiresConfirmation: true]

### **5.4.2 交互流程**

```plantuml
@startuml
actor "Agent Loop" as agent
participant "BashTool" as bash
participant "安全检查" as security
participant "执行路由" as router
participant "沙箱执行" as sandbox
participant "本地执行" as local

agent -> bash : execute(command, context)
bash -> security : 黑名单/白名单/注入检测
security --> bash : 检查通过

bash -> router : 请求执行(command, hookRunMode)

alt sandbox 模式 + 可沙箱化
  router -> sandbox : WebContainer.spawn()
  sandbox --> router : 结果(executionPath: 'sandbox')
else local 模式 或 不可沙箱化
  router -> local : child_process.exec()
  local --> router : 结果(executionPath: 'local' 或 'local-fallback')
end

router --> bash : 执行结果
bash --> agent : ToolExecutionResult
@enduml
```

### **5.4.3 异常场景**

1. **沙箱服务不可用**
   a. 触发条件：BashTool 调用沙箱执行服务时服务未启动或连接失败
   b. 系统行为：回退到本地执行，标记 local-fallback，记录审计日志
   c. 用户感知：命令正常执行，日志标记为 local-fallback

2. **沙箱命令输出截断**
   a. 触发条件：沙箱执行输出超过 maxOutputLength
   b. 系统行为：与本地执行一致，调用 truncateOutput 截断
   c. 用户感知：输出被截断，提示"[输出已截断]"

## **5.5 Hook 命令执行沙箱分流**

### **5.5.1 业务规则**

1. **CommandHookExecutor 分流规则**：当 `CommandHookExecutor.execute()` 被调用时，必须根据当前 `hookRunMode` 决定 Hook 脚本的执行路径
   a. 验收条件：[hookRunMode=sandbox 且 Hook 脚本可沙箱化] → [在 WebContainer 中执行 Hook 脚本]
   b. 验收条件：[hookRunMode=local 或 Hook 脚本不可沙箱化] → [使用现有 child_process.exec 逻辑]

2. **Hook 白名单兼容规则**：沙箱模式下，`CommandHookExecutor` 的 `ALLOWED_HOOK_COMMANDS` 白名单检查仍必须执行，不得跳过
   a. 验收条件：[sandbox 模式下 Hook 脚本不在白名单中] → [返回 decision: 'none'，error 包含拒绝原因]

3. **Hook 决策格式统一规则**：无论沙箱还是本地执行，`CommandHookExecutor` 返回的 `HookResult` 格式必须一致
   a. 验收条件：[沙箱执行 Hook] → [返回 HookResult 包含 decision、duration、timedOut 字段，格式与本地执行一致]

4. **Hook 环境变量注入规则**：沙箱执行 Hook 时，必须将 `EVO_FORGE_EVENT`、`EVO_FORGE_TOOL_NAME`、`EVO_FORGE_SESSION_ID`、`EVO_FORGE_WORKING_DIR` 环境变量注入到 WebContainer 进程
   a. 验收条件：[沙箱执行 Hook] → [WebContainer 进程可通过 process.env 读取上述环境变量]

5. **禁止项**：不得因沙箱模式而跳过 `isCommandSuspicious()` 检查
   a. 验收条件：[sandbox 模式下 Hook 脚本包含 -e/-c/--eval 等内联执行标志] → [仍被拒绝]

### **5.5.2 交互流程**

```plantuml
@startuml
actor "HookExecutor" as hookExec
participant "CommandHookExecutor" as cmdHook
participant "安全检查" as security
participant "执行路由" as router
participant "沙箱执行" as sandbox
participant "本地执行" as local

hookExec -> cmdHook : execute(hook, context)
cmdHook -> security : 白名单/黑名单/可疑标志检查
security --> cmdHook : 检查通过

cmdHook -> router : 请求执行(script, hookRunMode)

alt sandbox 模式 + 可沙箱化
  router -> sandbox : WebContainer.spawn(script, env)
  sandbox --> router : HookResult
else local 模式 或 不可沙箱化
  router -> local : child_process.exec(script, env)
  local --> router : HookResult
end

router --> cmdHook : HookResult
cmdHook --> hookExec : HookResult
@enduml
```

### **5.5.3 异常场景**

1. **沙箱 Hook 执行超时**
   a. 触发条件：沙箱内 Hook 脚本执行超过 `commandTimeout`
   b. 系统行为：终止沙箱内进程，返回 `{ decision: 'none', timedOut: true }`
   c. 用户感知：Hook 日志显示超时，决策为 none

2. **沙箱 Hook 输出解析失败**
   a. 触发条件：沙箱执行的 stdout 输出格式不符合决策解析约定
   b. 系统行为：与本地执行一致，返回 `{ decision: 'none' }`
   c. 用户感知：Hook 决策为 none，不影响 Agent Loop

## **5.6 进化引擎沙箱集成**

### **5.6.1 业务规则**

1. **进化 Patch 验证沙箱规则**：当进化引擎生成 Patch 后需要验证执行时，必须优先在沙箱中执行验证代码
   a. 验收条件：[hookRunMode=sandbox 且 Patch 验证代码可沙箱化] → [在 WebContainer 中执行 Patch 验证]

2. **进化反馈沙箱标记规则**：进化引擎收集的执行反馈必须包含执行路径标记
   a. 验收条件：[沙箱执行的 Patch 验证] → [FeedbackSignal 包含 executionPath: 'sandbox']
   b. 验收条件：[本地执行的 Patch 验证] → [FeedbackSignal 包含 executionPath: 'local']

3. **进化引擎独立模式规则**：进化引擎的沙箱执行不受 `hookRunMode` 影响，始终优先尝试沙箱执行（因为进化生成的代码风险更高）
   a. 验收条件：[hookRunMode=local 但进化引擎 Patch 验证] → [仍尝试沙箱执行，沙箱不可用时回退本地]

4. **禁止项**：进化引擎不得绕过执行路由直接调用 WebContainer API
   a. 验收条件：[进化引擎需要执行代码] → [通过执行路由服务调用，不直接调用 WebContainer]

### **5.6.2 交互流程**

```plantuml
@startuml
actor "进化引擎" as evolution
participant "执行路由" as router
participant "沙箱执行" as sandbox
participant "本地执行" as local
participant "反馈收集" as feedback

evolution -> router : Patch 验证执行请求
router -> router : 判断可沙箱化

alt 可沙箱化
  router -> sandbox : WebContainer.spawn()
  sandbox --> router : 执行结果(executionPath: 'sandbox')
else 不可沙箱化或沙箱不可用
  router -> local : child_process.exec()
  local --> router : 执行结果(executionPath: 'local')
end

router --> evolution : 执行结果
evolution -> feedback : 收集反馈(含 executionPath)
@enduml
```

### **5.6.3 异常场景**

1. **沙箱 Patch 验证失败**
   a. 触发条件：沙箱中 Patch 验证代码执行返回非零退出码
   b. 系统行为：将失败结果传递给进化引擎的归因分类器，不自动回退本地重试
   c. 用户感知：进化面板显示 Patch 验证失败

2. **沙箱不可用时进化引擎回退**
   a. 触发条件：进化引擎请求沙箱执行但沙箱不可用
   b. 系统行为：回退到本地执行，标记 local-fallback，记录审计日志
   c. 用户感知：进化正常进行，日志标记为 local-fallback

## **5.7 沙箱管理 API**

### **5.7.1 业务规则**

1. **沙箱状态查询规则**：系统必须提供 `GET /api/sandbox/status` API 返回当前沙箱实例状态
   a. 验收条件：[调用 GET /api/sandbox/status] → [返回 { status: 'ready'|'booting'|'error'|'destroyed', instanceId, uptime, commandCount, memoryUsage }] 

2. **沙箱命令执行规则**：系统必须提供 `POST /api/sandbox/execute` API 在沙箱中执行命令
   a. 验收条件：[调用 POST /api/sandbox/execute { command, timeout }] → [返回 { stdout, stderr, exitCode, executionPath, duration }]

3. **沙箱销毁规则**：系统必须提供 `POST /api/sandbox/destroy` API 主动销毁沙箱实例
   a. 验收条件：[调用 POST /api/sandbox/destroy] → [沙箱实例被销毁，状态变为 destroyed，资源释放]

4. **沙箱文件同步触发规则**：系统必须提供 `POST /api/sandbox/sync` API 触发文件同步
   a. 验收条件：[调用 POST /api/sandbox/sync { direction: 'host-to-sandbox'|'sandbox-to-host', paths }] → [执行文件同步，返回同步结果]

5. **API 鉴权规则**：沙箱管理 API 必须遵循现有的 API 鉴权机制（`EVO_FORGE_API_KEY`）
   a. 验收条件：[未提供有效 API Key 调用沙箱 API] → [返回 401 Unauthorized]

6. **禁止项**：沙箱管理 API 不得暴露 WebContainer 的底层 API（如直接文件系统操作）
   a. 验收条件：[审查沙箱 API 路由] → [不包含 /api/sandbox/fs/* 等底层文件系统 API]

### **5.7.2 交互流程**

```plantuml
@startuml
actor "前端" as frontend
participant "沙箱 API 路由" as api
participant "沙箱管理服务" as mgr
participant "WebContainer API" as wc

frontend -> api : GET /api/sandbox/status
api -> mgr : 查询状态
mgr --> api : 状态信息
api --> frontend : { status, instanceId, ... }

frontend -> api : POST /api/sandbox/execute { command }
api -> mgr : 执行命令
mgr -> wc : spawn(command)
wc --> mgr : 执行结果
mgr --> api : 结果
api --> frontend : { stdout, stderr, exitCode, ... }

frontend -> api : POST /api/sandbox/destroy
api -> mgr : 销毁实例
mgr -> wc : teardown()
wc --> mgr : 销毁完成
mgr --> api : 销毁确认
api --> frontend : { success: true }
@enduml
```

### **5.7.3 异常场景**

1. **沙箱未初始化时调用执行 API**
   a. 触发条件：沙箱实例不存在时调用 `POST /api/sandbox/execute`
   b. 系统行为：自动创建沙箱实例后执行命令
   c. 用户感知：首次执行延迟增加（冷启动），命令正常执行

2. **沙箱 API 超时**
   a. 触发条件：沙箱命令执行超过 API 超时限制
   b. 系统行为：返回 504 Gateway Timeout，沙箱内进程被终止
   c. 用户感知：API 返回超时错误

## **5.8 虚拟文件系统同步**

### **5.8.1 业务规则**

1. **宿主机到沙箱同步规则**：当沙箱实例创建后，必须将项目工作目录的文件同步到 WebContainer 虚拟文件系统
   a. 验收条件：[沙箱实例创建完成] → [项目工作目录的文件出现在 WebContainer 虚拟文件系统中]

2. **沙箱到宿主机回写规则**：当沙箱内命令修改了文件，必须将修改回写到宿主机真实文件系统
   a. 验收条件：[沙箱内执行 `npm install` 修改了 package.json] → [宿主机上的 package.json 同步更新]

3. **同步范围规则**：文件同步必须排除 `node_modules`、`.git`、`dist`、`build` 等大型目录，仅同步源代码和配置文件
   a. 验收条件：[触发文件同步] → [node_modules、.git 等目录不被同步]

4. **同步冲突解决规则**：当宿主机和沙箱中同一文件都被修改时，以宿主机版本为准
   a. 验收条件：[宿主机和沙箱中同一文件都被修改] → [沙箱端文件被宿主机版本覆盖]

5. **增量同步规则**：文件同步必须支持增量更新，仅传输变更的文件
   a. 验收条件：[第二次同步时仅有一个文件变更] → [仅传输该变更文件，不传输全部文件]

6. **禁止项**：不得在 `hookRunMode=local` 时执行文件同步
   a. 验收条件：[hookRunMode=local] → [不触发任何文件同步操作]

### **5.8.2 交互流程**

```plantuml
@startuml
actor "沙箱管理服务" as mgr
participant "文件同步服务" as sync
participant "宿主机文件系统" as host
participant "WebContainer FS" as wc

== 宿主机 → 沙箱（初始同步） ==
mgr -> sync : 触发 host-to-sandbox 同步
sync -> host : 扫描项目目录（排除 node_modules 等）
host --> sync : 文件列表 + 内容
sync -> wc : fs API 写入文件
wc --> sync : 写入完成
sync --> mgr : 同步结果

== 沙箱 → 宿主机（回写） ==
mgr -> sync : 触发 sandbox-to-host 同步
sync -> wc : 读取变更文件列表
wc --> sync : 变更文件 + 内容
sync -> host : 写入宿主机文件系统
host --> sync : 写入完成
sync --> mgr : 同步结果
@enduml
```

### **5.8.3 异常场景**

1. **文件同步写入失败**
   a. 触发条件：WebContainer fs API 写入文件失败（如磁盘空间不足）
   b. 系统行为：记录同步失败的文件列表，继续同步其他文件，不阻塞沙箱启动
   c. 用户感知：沙箱状态显示"部分文件同步失败"，相关命令可能因文件缺失而失败

2. **回写冲突**
   a. 触发条件：沙箱修改的文件在宿主机也被修改
   b. 系统行为：以宿主机版本为准，沙箱端覆盖，记录冲突日志
   c. 用户感知：沙箱内的修改被宿主机版本覆盖

3. **大文件同步超时**
   a. 触发条件：单个文件超过 10MB 导致同步超时
   b. 系统行为：跳过该文件，记录警告日志
   c. 用户感知：该文件在沙箱中不可用

## **5.9 前端 UI 沙箱状态展示**

### **5.9.1 业务规则**

1. **沙箱状态指示规则**：当 `hookRunMode=sandbox` 时，Hooks 设置面板必须显示当前沙箱实例状态
   a. 验收条件：[hookRunMode=sandbox] → [Hooks 面板显示沙箱状态指示器（就绪/启动中/不可用）]

2. **执行路径标记展示规则**：Hook 执行日志必须展示每条命令的实际执行路径
   a. 验收条件：[查看 Hook 执行日志] → [每条日志显示 🛡️ 沙箱 / 💻 本地 / ⚠️ 本地回退 标记]

3. **沙箱不可用提示规则**：当沙箱不可用时，`hookRunMode` 选择器旁必须显示警告提示
   a. 验收条件：[沙箱状态为 error 或 destroyed] → [运行方式选择器旁显示"沙箱不可用，命令将在本地执行"警告]

4. **沙箱状态实时更新规则**：沙箱状态变化必须通过 WebSocket 实时推送到前端
   a. 验收条件：[沙箱从 booting 变为 ready] → [前端状态指示器实时更新为"就绪"]

5. **禁止项**：不得在 `hookRunMode=local` 时显示沙箱状态指示器
   a. 验收条件：[hookRunMode=local] → [不显示沙箱状态指示器]

### **5.9.2 交互流程**

```plantuml
@startuml
actor "用户" as user
participant "Hooks 设置面板" as panel
participant "沙箱状态 API" as api
participant "WebSocket" as ws

user -> panel : 切换到 sandbox 模式
panel -> api : GET /api/sandbox/status
api --> panel : { status: 'ready' }
panel -> panel : 显示沙箱状态指示器

ws -> panel : 沙箱状态变更事件
panel -> panel : 更新状态指示器

user -> panel : 查看执行日志
panel -> panel : 显示执行路径标记（🛡️/💻/⚠️）
@enduml
```

### **5.9.3 异常场景**

1. **沙箱状态 API 不可用**
   a. 触发条件：前端调用 `GET /api/sandbox/status` 失败
   b. 系统行为：显示"沙箱状态未知"，不影响命令执行
   c. 用户感知：状态指示器显示"未知"

2. **WebSocket 断连**
   a. 触发条件：沙箱状态 WebSocket 推送断连
   b. 系统行为：前端通过轮询 API 获取状态（降级策略）
   c. 用户感知：状态更新有短暂延迟

# **6. 数据约束**

## **6.1 沙箱实例**

1. **instanceId**：沙箱实例的唯一标识，UUID v4 格式，由系统自动生成
2. **status**：沙箱实例状态，取值为 `booting` | `ready` | `busy` | `error` | `destroyed`，必须与 WebContainer 生命周期一致
3. **createdAt**：实例创建时间，ISO 8601 格式，精确到毫秒
4. **commandCount**：实例累计执行的命令数，非负整数
5. **memoryUsage**：实例当前内存占用，单位 MB，非负浮点数，不得超过 512
6. **lastSyncAt**：最近一次文件同步完成时间，ISO 8601 格式，可为 null（未同步过）

## **6.2 执行路由决策**

1. **hookRunMode**：执行模式，取值为 `sandbox` | `local`，必须与 `UserSettings.hooks.runMode` 一致
2. **command**：待执行的命令字符串，不得为空
3. **isSandboxable**：命令是否可沙箱化，布尔值，由可沙箱化命令白名单判断
4. **executionPath**：实际执行路径，取值为 `sandbox` | `local` | `local-fallback`
5. **fallbackReason**：回退原因，取值为 `command_not_sandboxable` | `sandbox_unavailable` | `sandbox_error` | null（未回退时为 null）

## **6.3 文件同步记录**

1. **direction**：同步方向，取值为 `host-to-sandbox` | `sandbox-to-host`
2. **totalFiles**：同步涉及的文件总数，非负整数
3. **syncedFiles**：成功同步的文件数，非负整数，不得大于 totalFiles
4. **skippedFiles**：跳过的文件数（因排除规则或大小限制），非负整数
5. **failedFiles**：同步失败的文件数，非负整数
6. **conflictedFiles**：冲突文件数（仅 sandbox-to-host 方向），非负整数
7. **duration**：同步耗时，单位毫秒，非负整数

## **6.4 沙箱执行审计日志**

1. **timestamp**：执行时间，ISO 8601 格式，精确到毫秒
2. **command**：执行的命令，不得为空
3. **executionPath**：实际执行路径，取值为 `sandbox` | `local` | `local-fallback`
4. **hookRunMode**：当时的运行模式，取值为 `sandbox` | `local`
5. **isSandboxable**：命令是否可沙箱化，布尔值
6. **fallbackReason**：回退原因（如有），取值同执行路由决策的 fallbackReason
7. **exitCode**：命令退出码，整数
8. **duration**：执行耗时，单位毫秒，非负整数