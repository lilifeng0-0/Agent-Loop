# **1. 组件定位**

## **1.1 核心职责**

本组件负责为 skill-canvas 系统扩展 MCP 协议支持、Rules/Hooks 系统、CLAUDE.md/DESIGN.md 上下文注入以及 Fork Agent / Checkpoint Writer 机制，实现与 Claude Code 生态兼容的 Agent 增强能力。

## **1.2 核心输入**

1. **MCP 服务器配置**：用户提供的 MCP 服务器连接信息（传输方式、端点地址、认证凭据）
2. **Rules 规则文件**：项目目录下 `.skill-canvas/rules/*.md` 中的规则定义
3. **Hooks 配置**：项目 `hooks.json` 中定义的生命周期钩子
4. **CLAUDE.md 文件**：项目根目录或子目录中的上下文注入文件
5. **DESIGN.md 文件**：项目中的设计上下文文件（仅设计 UI 时加载）
6. **Fork 触发信号**：Agent Loop 运行时检测到的 token 阈值触发信号
7. **用户消息**：通过 WebSocket 发送的用户对话消息

## **1.3 核心输出**

1. **MCP 工具定义**：从 MCP 服务器发现并注册到 ToolRegistry 的工具列表
2. **MCP 资源内容**：从 MCP 服务器读取的资源数据
3. **规则注入内容**：合并后的规则文本，注入到 Agent 的 system prompt 中
4. **Hook 执行结果**：生命周期钩子执行后的决策（允许/拒绝/修改）
5. **上下文注入文本**：CLAUDE.md/DESIGN.md 内容注入到 Agent 上下文中
6. **Checkpoint 产出物**：checkpoint.md、MEMORY.md、notes.md 文件
7. **WebSocket 事件**：MCP 状态、Hook 执行状态、Checkpoint 写入进度等推送事件

## **1.4 职责边界**

1. **不负责** MCP 服务器的实现和部署，仅作为 MCP 客户端连接
2. **不负责** Rules 文件的创建和编辑，仅负责加载、合并和注入
3. **不负责** Hook 脚本的编写，仅负责注册、调度和执行
4. **不负责** CLAUDE.md/DESIGN.md 的内容生成，仅负责发现、加载和条件注入
5. **不负责** LLM 的 KV Cache 实现，仅负责构建前缀对齐的 ForkContext 以支持 KV Cache 共享
6. **不负责** 替代现有的 6 个策略 Skill，而是与它们集成协作

---

# **2. 领域术语**

**MCP（Model Context Protocol）**
: 由 Anthropic 定义的开放协议，用于 LLM 应用与外部工具/资源之间的标准化通信。

**MCP Server**
: 实现 MCP 协议的服务端，提供工具（Tools）、资源（Resources）和 Prompt 模板。

**MCP Client**
: 实现 MCP 协议的客户端，连接 MCP Server 并发现/调用其提供的能力。

**Rules**
: 以 Markdown 文件存储的行为规则，用于指导 Agent 的行为约束和偏好。支持条件匹配和优先级排序。
: 备注：类似 Claude Code 的 `.claude/rules/` 机制。

**Hooks**
: 在 Agent 生命周期特定事件点触发的自定义处理逻辑，支持 command/prompt/http/agent 四种类型。
: 备注：类似 Claude Code 的 Hooks 系统。

**CLAUDE.md**
: 项目级别的上下文注入文件，内容自动注入到 Agent 的 system prompt 中，用于定义项目特定的行为指导。
: 备注：类似 Claude Code 的 CLAUDE.md 机制。

**DESIGN.md**
: 设计上下文文件，仅在 Agent 执行 UI 设计相关任务时加载到上下文中。

**ForkContext**
: Fork Agent 启动时从父 Agent 冻结的完整 LLM 请求前缀快照，包含 system prompt、工具定义、已有消息和权限规则。
: 备注：来自 MiMo Code 的 checkpoint-writer fork agent 特性。

**KV Cache 共享**
: 子 Agent 继承父 Agent 的 KV Cache，避免重新计算已有上下文，降低 token 开销的机制。
: 备注：依赖 LLM Provider 的 cache breakpoint 支持。

**Checkpoint Writer**
: 以 Fork Agent 方式运行的后台 Agent，负责在对话过程中定期写入 checkpoint 文件。

**Watermark Message ID**
: Fork Agent spawn 时刻的消息边界标记，用于区分继承消息和新产生消息。

**Cache Breakpoint**
: 在 LLM 请求中放置的缓存标记，指示 Provider 在该位置缓存计算结果以供复用。

---

# **3. 角色与边界**

## **3.1 核心角色**

- **Agent 用户**：通过 Web UI 与 Agent Loop 交互，发送消息并接收响应
- **项目开发者**：创建和维护 Rules、Hooks、CLAUDE.md、DESIGN.md 等配置文件
- **MCP 服务提供者**：部署和运维 MCP Server，提供工具和资源

## **3.2 外部系统**

- **MCP Server**：提供工具、资源和 Prompt 模板的外部服务，通过 stdio/SSE 传输协议通信
- **LLM Provider（Anthropic/OpenAI）**：提供 LLM 推理服务，支持 KV Cache 和 cache breakpoint
- **文件系统**：存储 Rules、Hooks 配置、CLAUDE.md、DESIGN.md 和 Checkpoint 产出物
- **Web UI**：通过 WebSocket 接收 MCP 状态、Hook 执行状态、Checkpoint 进度等推送事件

## **3.3 交互上下文**

```plantuml
@startuml
left to right direction

actor "Agent 用户" as User
actor "项目开发者" as Dev
actor "MCP 服务提供者" as MCPOwner

rectangle "skill-canvas V2 Extensions" as System {
  usecase "MCP Client" as MCP
  usecase "Rules Engine" as Rules
  usecase "Hooks Engine" as Hooks
  usecase "Context Injector" as CI
  usecase "Fork Agent Manager" as Fork
  usecase "Skill Integration" as Skill
}

User --> System : 发送消息/接收响应
Dev --> Rules : 编写规则文件
Dev --> Hooks : 配置生命周期钩子
Dev --> CI : 编写 CLAUDE.md/DESIGN.md
MCPOwner --> MCP : 提供 MCP Server

cloud "LLM Provider" as LLM
cloud "MCP Server" as MCPServer
cloud "Web UI" as UI
storage "文件系统" as FS

System --> LLM : 调用 LLM / KV Cache
System --> MCPServer : 连接/发现/调用
System --> UI : 推送状态事件
System --> FS : 读写配置和产出物
@enduml
```

---

# **4. DFX约束**

## **4.1 性能**

1. MCP 服务器连接建立时间不超过 5 秒
2. Rules 加载和合并时间不超过 500 毫秒（规则文件总量不超过 100KB）
3. Hook 执行（command 类型）超时上限为 30 秒，超时后自动跳过
4. Hook 执行（prompt 类型）超时上限为 60 秒
5. ForkContext 构建时间不超过 1 秒
6. Checkpoint Writer 写入一次完整 checkpoint 不超过 2 分钟
7. CLAUDE.md/DESIGN.md 加载时间不超过 200 毫秒

## **4.2 可靠性**

1. MCP 服务器连接断开后，自动重试 3 次，间隔 5 秒
2. MCP 服务器不可用时，Agent Loop 不阻塞，降级为无 MCP 工具模式继续运行
3. Hook 执行失败不阻塞 Agent Loop 主流程
4. Fork Agent 异常退出时，父 Agent 不受影响，记录错误日志
5. Checkpoint 写入失败时，保留上次成功的 checkpoint 文件

## **4.3 安全性**

1. Hook allow 决策不能绕过 settings.json 中的 deny/ask 规则（安全不变式）
2. MCP 工具调用必须经过 Permission Skill 的权限检查
3. Fork Agent 继承父 Agent 的权限规则集，不能越权执行
4. Rules 文件中的 @include 指令不能引用规则文件自身（防止循环引用）
5. CLAUDE.md/DESIGN.md 内容注入前必须进行大小限制检查（单文件不超过 50KB）

## **4.4 可维护性**

1. MCP 连接状态、Hook 执行结果、Checkpoint 写入进度均通过 WebSocket 推送到 Web UI
2. 所有 Hook 执行结果记录到执行日志
3. Fork Agent 的 spawn 和完成事件记录到执行日志
4. Rules 加载过程记录加载顺序和合并结果

## **4.5 兼容性**

1. MCP 协议版本兼容 2024-11-05 及以上
2. 现有 6 个策略 Skill 的接口不变，V2 扩展通过集成方式接入
3. 现有 WebSocket 事件协议向后兼容，新增事件不影响旧版客户端
4. Rules/Hooks 配置文件不存在时，Agent Loop 正常运行（功能降级）

---

# **5. 核心能力**

## **5.1 MCP 服务器连接管理**

### **5.1.1 业务规则**

1. **REQ-MCP-001**：The system shall 支持通过 stdio 和 SSE 两种传输方式连接 MCP 服务器

   a. 验收条件：[配置 stdio 传输方式并连接 MCP 服务器] → [成功建立连接并发现工具]

2. **REQ-MCP-002**：When 用户配置 MCP 服务器连接信息，the system shall 验证连接参数的完整性（传输方式、端点地址或命令）

   a. 验收条件：[提交缺少端点地址的 SSE 配置] → [返回参数校验错误提示]

3. **REQ-MCP-003**：When MCP 服务器连接断开，the system shall 自动重试连接，最多 3 次，每次间隔 5 秒

   a. 验收条件：[MCP 服务器断开连接] → [系统自动重试 3 次，间隔 5 秒]

4. **REQ-MCP-004**：If MCP 服务器在 3 次重试后仍不可用，the system shall 降级为无 MCP 工具模式，Agent Loop 继续运行

   a. 验收条件：[MCP 服务器持续不可用] → [Agent Loop 正常运行，不阻塞]

5. **REQ-MCP-005**：The system shall 支持同时连接多个 MCP 服务器

   a. 验收条件：[配置 3 个 MCP 服务器] → [全部成功连接并合并工具列表]

6. **REQ-MCP-006**：When MCP 服务器工具名称与内置工具名称冲突，the system shall 为 MCP 工具添加服务器名称前缀

   a. 验收条件：[MCP 服务器提供名为 "read" 的工具] → [注册为 "mcp__{serverName}__read"]

### **5.1.2 交互流程**

```plantuml
@startuml
actor User
participant "Web UI" as UI
participant "MCP Client" as MCP
participant "MCP Server" as Server
participant "Tool Registry" as Registry

User -> UI : 配置 MCP 服务器
UI -> MCP : 连接请求（stdio/SSE）
MCP -> Server : 建立连接
Server --> MCP : 连接确认
MCP -> Server : 发现工具列表
Server --> MCP : 工具定义列表
MCP -> Registry : 注册 MCP 工具
Registry --> MCP : 注册成功
MCP --> UI : 连接状态 + 工具数量
@enduml
```

### **5.1.3 异常场景**

1. **MCP 连接超时**

   a. 触发条件：MCP 服务器在 5 秒内未响应连接请求

   b. 系统行为：标记该服务器为不可用，触发自动重试机制

   c. 用户感知：Web UI 显示 MCP 服务器连接超时提示

2. **MCP 工具注册冲突**

   a. 触发条件：多个 MCP 服务器提供相同名称的工具

   b. 系统行为：为后续注册的工具添加服务器名称前缀

   c. 用户感知：工具列表显示带前缀的工具名称

3. **MCP 服务器运行中断开**

   a. 触发条件：Agent Loop 运行过程中 MCP 服务器断开

   b. 系统行为：暂停该服务器的工具可用性，触发重连机制

   c. 用户感知：工具调用返回"服务暂时不可用"提示

---

## **5.2 MCP 工具发现和注册**

### **5.2.1 业务规则**

1. **REQ-MCP-010**：When MCP 服务器连接成功，the system shall 自动发现该服务器提供的所有工具

   a. 验收条件：[MCP 服务器连接成功] → [工具列表包含该服务器所有已发布工具]

2. **REQ-MCP-011**：The system shall 将 MCP 工具的 ToolDefinition 转换为 skill-canvas 内部的 ToolDefinition 格式

   a. 验收条件：[MCP 服务器提供 JSON Schema 格式的工具定义] → [转换为 skill-canvas 的 ToolDefinition 结构]

3. **REQ-MCP-012**：When MCP 工具注册到 ToolRegistry，the system shall 将其纳入 Permission Skill 的权限检查范围

   a. 验收条件：[MCP 工具被注册] → [调用该工具时经过 Permission Skill 检查]

4. **REQ-MCP-013**：When MCP 服务器动态新增工具，the system shall 在下一次 Agent Loop 迭代中自动发现并注册

   a. 验收条件：[MCP 服务器新增工具] → [Agent Loop 下一轮迭代中可用该工具]

### **5.2.2 交互流程**

```plantuml
@startuml
participant "MCP Client" as MCP
participant "MCP Server" as Server
participant "Tool Registry" as Registry
participant "Permission Skill" as Perm

MCP -> Server : tools/list
Server --> MCP : Tool[]
MCP -> MCP : 转换为内部 ToolDefinition
MCP -> Registry : register(mcpTool)
Registry --> MCP : 注册成功
MCP -> Perm : 通知新工具可用
Perm --> MCP : 确认纳入权限检查
@enduml
```

### **5.2.3 异常场景**

1. **MCP 工具 Schema 解析失败**

   a. 触发条件：MCP 服务器返回的工具定义不符合 JSON Schema 规范

   b. 系统行为：跳过该工具，记录警告日志

   c. 用户感知：该工具不出现在可用工具列表中

---

## **5.3 MCP 资源访问**

### **5.3.1 业务规则**

1. **REQ-MCP-020**：The system shall 支持通过 MCP 协议读取 MCP 服务器提供的资源

   a. 验收条件：[请求 MCP 资源 URI] → [返回资源内容]

2. **REQ-MCP-021**：When MCP 资源读取失败，the system shall 返回错误信息，不阻塞 Agent Loop

   a. 验收条件：[请求不存在的资源 URI] → [返回错误提示，Agent Loop 继续]

3. **REQ-MCP-022**：The system shall 支持 MCP 资源订阅机制，当资源内容变更时通知 Agent

   a. 验收条件：[订阅 MCP 资源后资源变更] → [Agent 收到变更通知]

### **5.3.2 交互流程**

```plantuml
@startuml
participant "Agent Loop" as AL
participant "MCP Client" as MCP
participant "MCP Server" as Server

AL -> MCP : 读取资源（URI）
MCP -> Server : resources/read（URI）
Server --> MCP : 资源内容
MCP --> AL : 返回资源数据
@enduml
```

### **5.3.3 异常场景**

1. **MCP 资源访问权限不足**

   a. 触发条件：Agent 请求访问受保护的 MCP 资源

   b. 系统行为：返回权限不足错误

   c. 用户感知：Agent 报告"资源访问被拒绝"

---

## **5.4 MCP Prompt 模板**

### **5.4.1 业务规则**

1. **REQ-MCP-030**：The system shall 支持从 MCP 服务器获取 Prompt 模板列表

   a. 验收条件：[调用 prompts/list] → [返回 Prompt 模板列表]

2. **REQ-MCP-031**：When 用户选择 MCP Prompt 模板，the system shall 将模板内容注入到当前对话上下文中

   a. 验收条件：[选择 Prompt 模板] → [模板内容作为用户消息注入]

3. **REQ-MCP-032**：The system shall 支持 MCP Prompt 模板的参数化填充

   a. 验收条件：[选择带参数的 Prompt 模板并提供参数值] → [模板中参数被替换为实际值]

### **5.4.2 交互流程**

```plantuml
@startuml
actor User
participant "Web UI" as UI
participant "MCP Client" as MCP
participant "MCP Server" as Server

User -> UI : 选择 Prompt 模板
UI -> MCP : 获取模板详情
MCP -> Server : prompts/get（name）
Server --> MCP : 模板内容 + 参数定义
MCP --> UI : 显示参数表单
User -> UI : 填写参数
UI -> MCP : 填充模板
MCP --> UI : 注入到对话
@enduml
```

### **5.4.3 异常场景**

1. **Prompt 模板参数缺失**

   a. 触发条件：必填参数未提供

   b. 系统行为：提示用户填写必填参数

   c. 用户感知：Web UI 显示参数缺失提示

---

## **5.5 Rules 系统**

### **5.5.1 业务规则**

1. **REQ-RULES-001**：The system shall 支持从 `.skill-canvas/rules/` 目录加载 Markdown 格式的规则文件

   a. 验收条件：[在 .skill-canvas/rules/ 目录放置规则文件] → [Agent 启动时自动加载]

2. **REQ-RULES-002**：The system shall 按照以下优先级顺序加载规则：Managed → User → Project → Local，越靠近 CWD 优先级越高

   a. 验收条件：[同一规则在不同层级有不同定义] → [使用最靠近 CWD 的定义]

3. **REQ-RULES-003**：When 规则文件包含 YAML frontmatter 中的 `paths` 字段，the system shall 仅在当前工作目录匹配 paths glob 模式时加载该规则

   a. 验收条件：[规则 paths 为 "src/**/*.ts"，当前操作文件为 src/foo.ts] → [加载该规则]

   b. 验收条件：[规则 paths 为 "src/**/*.ts"，当前操作文件为 test/bar.ts] → [不加载该规则]

4. **REQ-RULES-004**：The system shall 将加载的规则内容注入到 Agent 的 system prompt 的用户上下文部分

   a. 验收条件：[规则文件内容为 "禁止删除文件"] → [system prompt 中包含 "禁止删除文件" 文本]

5. **REQ-RULES-005**：The system shall 支持 @include 指令在规则文件中引用其他文件

   a. 验收条件：[规则文件 A 包含 @include B] → [加载时将 B 的内容内联到 A 中]

6. **REQ-RULES-006**：If 规则文件的 @include 指令形成循环引用，the system shall 检测到循环并跳过后续引用，记录警告日志

   a. 验收条件：[A @include B，B @include A] → [加载 A 和 B 的内容各一次，记录循环引用警告]

7. **REQ-RULES-007**：When Agent Loop 每轮迭代开始时，the system shall 重新加载规则文件以获取最新配置

   a. 验收条件：[在 Agent 运行期间修改规则文件] → [下一轮迭代使用新规则]

8. **REQ-RULES-008**：If 规则文件不存在或目录为空，the system shall 正常运行，不注入任何规则内容

   a. 验收条件：[.skill-canvas/rules/ 目录不存在] → [Agent Loop 正常运行]

### **5.5.2 交互流程**

```plantuml
@startuml
participant "Agent Loop" as AL
participant "Rules Engine" as RE
participant "文件系统" as FS

AL -> RE : 请求加载规则
RE -> FS : 扫描 .skill-canvas/rules/
FS --> RE : 规则文件列表
RE -> RE : 解析 YAML frontmatter
RE -> RE : 过滤 paths 匹配
RE -> RE : 处理 @include 指令
RE -> RE : 按优先级合并
RE --> AL : 合并后的规则文本
AL -> AL : 注入到 system prompt
@enduml
```

### **5.5.3 异常场景**

1. **规则文件格式错误**

   a. 触发条件：规则文件的 YAML frontmatter 语法不正确

   b. 系统行为：跳过该规则文件，记录警告日志

   c. 用户感知：该规则不生效，日志中记录解析错误

2. **@include 引用的文件不存在**

   a. 触发条件：@include 指令引用的文件路径不存在

   b. 系统行为：跳过该引用，记录警告日志

   c. 用户感知：引用内容为空，日志中记录文件不存在警告

3. **规则文件过大**

   a. 触发条件：单个规则文件超过 50KB

   b. 系统行为：截断该规则内容，记录警告日志

   c. 用户感知：规则内容被截断，日志中记录大小超限警告

---

## **5.6 Hooks 系统**

### **5.6.1 业务规则**

1. **REQ-HOOKS-001**：The system shall 支持以下生命周期事件：PreToolUse、PostToolUse、SessionStart、SessionEnd、UserPromptSubmit、AgentResponseComplete、ErrorOccurred

   a. 验收条件：[配置 PreToolUse hook] → [工具调用前触发该 hook]

2. **REQ-HOOKS-002**：The system shall 支持 4 种 Hook 类型：command（shell 命令）、prompt（LLM 评估）、http（HTTP POST）、agent（验证型）

   a. 验收条件：[配置 command 类型 hook] → [触发时执行 shell 命令]

   b. 验收条件：[配置 prompt 类型 hook] → [触发时调用 LLM 评估]

   c. 验收条件：[配置 http 类型 hook] → [触发时发送 HTTP POST 请求]

   d. 验收条件：[配置 agent 类型 hook] → [触发时启动验证型子 Agent]

3. **REQ-HOOKS-003**：When PreToolUse hook 返回 deny，the system shall 阻止该工具调用执行

   a. 验收条件：[PreToolUse hook 返回 deny] → [工具调用被阻止，Agent 收到拒绝消息]

4. **REQ-HOOKS-004**：When PreToolUse hook 返回 allow，the system shall 允许该工具调用执行，但 allow 决策不能绕过 settings.json 中的 deny/ask 规则

   a. 验收条件：[Hook allow 但 settings.json deny] → [工具调用被阻止]

   b. 验收条件：[Hook allow 且 settings.json 无 deny] → [工具调用被允许]

5. **REQ-HOOKS-005**：When PostToolUse hook 执行，the system shall 提供工具调用的输入参数和执行结果作为 hook 上下文

   a. 验收条件：[PostToolUse hook 配置] → [hook 接收到工具名称、参数和结果]

6. **REQ-HOOKS-006**：When SessionStart 事件触发，the system shall 在 Agent Loop 首次迭代之前执行所有注册的 SessionStart hook

   a. 验收条件：[配置 SessionStart hook] → [Agent Loop 首次迭代前执行]

7. **REQ-HOOKS-007**：The system shall 支持 async 和 asyncRewake 两种后台执行模式，后台 hook 不阻塞 Agent Loop 主流程

   a. 验收条件：[hook 配置为 async 模式] → [hook 在后台执行，Agent Loop 不等待]

8. **REQ-HOOKS-008**：If hook 执行超时（command 类型 30 秒，prompt 类型 60 秒），the system shall 跳过该 hook，记录超时日志，Agent Loop 继续运行

   a. 验收条件：[command hook 执行超过 30 秒] → [跳过该 hook，Agent Loop 继续]

9. **REQ-HOOKS-009**：If hook 执行失败（非超时），the system shall 记录错误日志，Agent Loop 继续运行

   a. 验收条件：[hook 脚本返回非零退出码] → [记录错误日志，Agent Loop 继续]

10. **REQ-HOOKS-010**：The system shall 从项目根目录的 `hooks.json` 文件加载 Hook 配置

    a. 验收条件：[在项目根目录放置 hooks.json] → [Agent 启动时自动加载 hook 配置]

### **5.6.2 交互流程**

```plantuml
@startuml
participant "Agent Loop" as AL
participant "Hooks Engine" as HE
participant "Hook 执行器" as Exec
participant "Permission Skill" as Perm

AL -> HE : 触发 PreToolUse 事件
HE -> Exec : 执行 hook（command/prompt/http/agent）
Exec --> HE : 返回决策（allow/deny/modify）
HE -> Perm : 检查安全不变式
Perm --> HE : 最终决策
HE --> AL : 允许/拒绝工具调用
@enduml
```

### **5.6.3 异常场景**

1. **Hook 配置文件格式错误**

   a. 触发条件：hooks.json 语法不正确

   b. 系统行为：跳过所有 hook，记录错误日志

   c. 用户感知：所有 hook 不生效

2. **Hook 安全不变式违反**

   a. 触发条件：Hook 返回 allow，但 settings.json 中该工具为 deny

   b. 系统行为：以 settings.json 的 deny 为准，阻止工具调用

   c. 用户感知：工具调用被拒绝，提示"权限策略禁止"

3. **HTTP Hook 目标不可达**

   a. 触发条件：http 类型 hook 的目标地址无法访问

   b. 系统行为：跳过该 hook，记录连接错误日志

   c. 用户感知：hook 不生效，日志中记录连接失败

---

## **5.7 CLAUDE.md / DESIGN.md 支持**

### **5.7.1 业务规则**

1. **REQ-CTX-001**：The system shall 从项目根目录加载 CLAUDE.md 文件，并将其内容注入到 Agent 的 system prompt 中

   a. 验收条件：[项目根目录存在 CLAUDE.md] → [system prompt 中包含 CLAUDE.md 内容]

2. **REQ-CTX-002**：The system shall 支持在 CLAUDE.md 中使用可选的 YAML frontmatter

   a. 验收条件：[CLAUDE.md 包含 YAML frontmatter] → [正确解析 frontmatter 和正文内容]

3. **REQ-CTX-003**：When CLAUDE.md 内容注入到 Agent 上下文，the system shall 使用 system-reminder 前置方式注入到用户消息中

   a. 验收条件：[CLAUDE.md 内容为 "项目使用 TypeScript"] → [用户消息前包含 system-reminder 包裹的 "项目使用 TypeScript"]

4. **REQ-CTX-004**：The system shall 仅在 Agent 执行 UI 设计相关任务时加载 DESIGN.md 文件

   a. 验收条件：[用户消息涉及 UI 设计] → [加载 DESIGN.md 内容到上下文]

   b. 验收条件：[用户消息不涉及 UI 设计] → [不加载 DESIGN.md 内容]

5. **REQ-CTX-005**：When Agent Loop 检测到用户消息包含 UI 设计关键词（如 "设计"、"UI"、"界面"、"页面"、"组件"），the system shall 加载 DESIGN.md

   a. 验收条件：[用户消息为 "设计一个登录页面"] → [加载 DESIGN.md]

6. **REQ-CTX-006**：The system shall 支持从子目录加载 CLAUDE.md，子目录 CLAUDE.md 仅在操作该子目录下的文件时生效

   a. 验收条件：[操作 src/components/ 下的文件] → [加载 src/components/CLAUDE.md（如果存在）]

7. **REQ-CTX-007**：If CLAUDE.md 文件不存在，the system shall 正常运行，不注入任何额外上下文

   a. 验收条件：[项目根目录无 CLAUDE.md] → [Agent Loop 正常运行]

8. **REQ-CTX-008**：If CLAUDE.md 或 DESIGN.md 单个文件超过 50KB，the system shall 截断内容并记录警告日志

   a. 验收条件：[CLAUDE.md 文件大小为 80KB] → [截断至 50KB，记录警告]

### **5.7.2 交互流程**

```plantuml
@startuml
participant "Agent Loop" as AL
participant "Context Injector" as CI
participant "文件系统" as FS

AL -> CI : 请求加载上下文
CI -> FS : 读取 CLAUDE.md
FS --> CI : CLAUDE.md 内容
CI -> CI : 解析 YAML frontmatter
CI -> CI : 检查文件大小限制
CI --> AL : CLAUDE.md 内容

alt 用户消息涉及 UI 设计
    AL -> CI : 请求加载 DESIGN.md
    CI -> FS : 读取 DESIGN.md
    FS --> CI : DESIGN.md 内容
    CI --> AL : DESIGN.md 内容
end

AL -> AL : 注入到 system prompt / 用户消息
@enduml
```

### **5.7.3 异常场景**

1. **CLAUDE.md 编码错误**

   a. 触发条件：CLAUDE.md 文件编码非 UTF-8

   b. 系统行为：尝试以 UTF-8 解码，乱码部分截断

   c. 用户感知：部分内容显示异常

2. **DESIGN.md 条件加载误判**

   a. 触发条件：用户消息中包含 "设计" 但实际不是 UI 设计任务

   b. 系统行为：加载 DESIGN.md（保守策略，宁可多加载）

   c. 用户感知：Agent 上下文中包含设计相关内容

---

## **5.8 ForkContext 定义和构建**

### **5.8.1 业务规则**

1. **REQ-FORK-001**：The system shall 在 Fork Agent spawn 时构建 ForkContext，包含以下字段：system（父 Agent 的 system prompt 快照）、tools（父 Agent 的 tool schema）、parentPermission（父 Agent 的权限规则集）、inheritedMessages（继承的消息快照）、watermarkMsgID（spawn 时刻边界标记）、model（模型标识）

   a. 验收条件：[触发 Fork Agent spawn] → [ForkContext 包含上述所有字段]

2. **REQ-FORK-002**：The system shall 保证 ForkContext 中的 system + tools + inheritedMessages 三部分与父 Agent 的 LLM 请求前缀完全一致（前缀对齐）

   a. 验收条件：[比较 ForkContext 和父 Agent 的 LLM 请求前缀] → [三者完全一致]

3. **REQ-FORK-003**：The system shall 在 ForkContext 构建时验证 tools 不变量：子 Agent 的 tool schema 与父 Agent 完全一致

   a. 验收条件：[ForkContext 构建完成] → [子 Agent 的工具定义与父 Agent 相同]

4. **REQ-FORK-004**：The system shall 使用父 Agent 的 parentPermission 过滤 LLM 可见工具列表，确保子 Agent 不越权

   a. 验收条件：[父 Agent 拒绝某工具] → [子 Agent 也无法使用该工具]

5. **REQ-FORK-005**：When ForkContext 构建完成，the system shall 在 system prompt 末尾和最后两条消息放置 cache breakpoint 标记

   a. 验收条件：[ForkContext 构建] → [cache breakpoint 正确放置]

### **5.8.2 交互流程**

```plantuml
@startuml
participant "Agent Loop（父）" as Parent
participant "ForkContext Builder" as FCB
participant "Fork Agent" as Child

Parent -> FCB : 触发 Fork
FCB -> FCB : 快照 system prompt
FCB -> FCB : 快照 tool schema
FCB -> FCB : 快照权限规则集
FCB -> FCB : 快照消息列表
FCB -> FCB : 生成 watermarkMsgID
FCB -> FCB : 放置 cache breakpoint
FCB --> Child : ForkContext
Child -> Child : 继承 KV Cache
Child -> Child : 开始执行
@enduml
```

### **5.8.3 异常场景**

1. **ForkContext 构建时父 Agent 状态变更**

   a. 触发条件：ForkContext 构建过程中父 Agent 的消息列表发生变化

   b. 系统行为：使用构建开始时刻的快照，确保一致性

   c. 用户感知：无感知，Fork Agent 基于一致的快照运行

2. **工具不变量验证失败**

   a. 触发条件：ForkContext 中的工具定义与父 Agent 不一致

   b. 系统行为：中止 Fork，记录错误日志

   c. 用户感知：Checkpoint 未写入，日志中记录不变量验证失败

---

## **5.9 Checkpoint Writer Agent**

### **5.9.1 业务规则**

1. **REQ-FORK-010**：When Agent Loop 检测到对话 token 数量超过可配置阈值，the system shall 触发 Checkpoint Writer

   a. 验收条件：[对话 token 数超过阈值] → [自动启动 Checkpoint Writer]

2. **REQ-FORK-011**：The system shall 以 Fork Agent 方式运行 Checkpoint Writer，子 Agent 在独立 session 中后台执行

   a. 验收条件：[Checkpoint Writer 启动] → [在子 session 中后台运行，不阻塞父 Agent]

3. **REQ-FORK-012**：The Checkpoint Writer shall 产出以下文件：checkpoint.md（11 个 section）、MEMORY.md（4 个 section）、notes.md（临时笔记）

   a. 验收条件：[Checkpoint Writer 完成] → [生成 checkpoint.md、MEMORY.md、notes.md]

4. **REQ-FORK-013**：The Checkpoint Writer shall 将产出文件写入父 session 的工作目录

   a. 验收条件：[Checkpoint Writer 完成] → [父 session 工作目录中出现产出文件]

5. **REQ-FORK-014**：The Checkpoint Writer shall 不设置 toolAllowlist，保证与父 Agent 的 tool schema 一致以支持 KV Cache 共享

   a. 验收条件：[Checkpoint Writer 的工具列表] → [与父 Agent 完全一致]

6. **REQ-FORK-015**：While Checkpoint Writer 正在运行，the system shall 通过 WebSocket 推送写入进度到 Web UI

   a. 验收条件：[Checkpoint Writer 运行中] → [Web UI 显示写入进度]

7. **REQ-FORK-016**：If Checkpoint Writer 执行异常退出，the system shall 记录错误日志，父 Agent 不受影响

   a. 验收条件：[Checkpoint Writer 崩溃] → [父 Agent 继续正常运行]

8. **REQ-FORK-017**：If Checkpoint Writer 写入产出文件失败，the system shall 保留上次成功的 checkpoint 文件

   a. 验收条件：[写入失败] → [上次成功的 checkpoint.md 保持不变]

### **5.9.2 交互流程**

```plantuml
@startuml
participant "Agent Loop（父）" as Parent
participant "Fork Agent Manager" as FAM
participant "Checkpoint Writer" as CW
participant "文件系统" as FS
participant "Web UI" as UI

Parent -> FAM : token 超阈值，触发 checkpoint
FAM -> FAM : 构建 ForkContext
FAM -> CW : spawn（background: true）
CW -> CW : 继承 KV Cache
CW -> CW : 生成 checkpoint.md
CW -> CW : 生成 MEMORY.md
CW -> CW : 生成 notes.md
CW -> FS : 写入产出文件
FS --> CW : 写入成功
CW --> FAM : 完成通知
FAM -> UI : 推送完成事件（WebSocket）
FAM --> Parent : Checkpoint 已更新
@enduml
```

### **5.9.3 异常场景**

1. **Checkpoint Writer 写入文件权限不足**

   a. 触发条件：工作目录无写入权限

   b. 系统行为：记录写入失败日志，保留上次 checkpoint

   c. 用户感知：Web UI 显示 checkpoint 写入失败提示

2. **Checkpoint Writer 执行超时**

   a. 触发条件：Checkpoint Writer 执行超过 2 分钟

   b. 系统行为：终止 Checkpoint Writer，记录超时日志

   c. 用户感知：Web UI 显示 checkpoint 写入超时提示

---

## **5.10 子 Session 隔离**

### **5.10.1 业务规则**

1. **REQ-FORK-020**：The system shall 为每个 Fork Agent 创建独立的子 session，与父 session 隔离

   a. 验收条件：[Fork Agent 运行] → [在独立 session 中执行，不影响父 session 状态]

2. **REQ-FORK-021**：While Fork Agent 在子 session 中运行，the system shall 保证父 Agent 的消息流不受子 Agent 影响

   a. 验收条件：[Fork Agent 写入文件] → [父 Agent 的消息列表不变]

3. **REQ-FORK-022**：The system shall 通过 watermarkMsgID 标记 Fork Agent spawn 时刻的消息边界，区分继承消息和新产生消息

   a. 验收条件：[Fork Agent 产生新消息] → [新消息的 ID 大于 watermarkMsgID]

4. **REQ-FORK-023**：When Fork Agent 完成，the system shall 清理子 session 资源

   a. 验收条件：[Fork Agent 完成] → [子 session 资源被释放]

### **5.10.2 交互流程**

```plantuml
@startuml
participant "父 Session" as PS
participant "Fork Agent Manager" as FAM
participant "子 Session" as CS

PS -> FAM : 请求 Fork
FAM -> CS : 创建子 session
FAM -> FAM : 设置 watermarkMsgID
CS -> CS : Fork Agent 运行
CS -> CS : 新消息 ID > watermarkMsgID
CS --> FAM : 完成
FAM -> CS : 清理子 session 资源
@enduml
```

### **5.10.3 异常场景**

1. **子 Session 资源泄漏**

   a. 触发条件：Fork Agent 异常退出，子 session 未被清理

   b. 系统行为：定时扫描并清理孤儿 session

   c. 用户感知：无感知，资源最终被回收

---

## **5.11 Skill 与 Rules 的集成**

### **5.11.1 业务规则**

1. **REQ-SKILL-001**：The system shall 将 Rules 加载的合并结果传递给 System Prompt Skill，作为 system prompt 组装的一部分

   a. 验收条件：[Rules 加载完成] → [System Prompt Skill 接收到规则文本]

2. **REQ-SKILL-002**：When System Prompt Skill 组装 system prompt，the system shall 将 Rules 内容注入到用户上下文部分

   a. 验收条件：[System Prompt Skill 执行] → [system prompt 中包含规则内容]

3. **REQ-SKILL-003**：The system shall 将 CLAUDE.md 内容传递给 System Prompt Skill，作为 system prompt 组装的一部分

   a. 验收条件：[CLAUDE.md 加载完成] → [System Prompt Skill 接收到 CLAUDE.md 内容]

### **5.11.2 交互流程**

```plantuml
@startuml
participant "Agent Loop" as AL
participant "Rules Engine" as RE
participant "Context Injector" as CI
participant "System Prompt Skill" as SPS

AL -> RE : 加载规则
RE --> AL : 规则文本
AL -> CI : 加载 CLAUDE.md
CI --> AL : CLAUDE.md 内容
AL -> SPS : 组装 system prompt（含规则 + CLAUDE.md）
SPS --> AL : 完整 system prompt
@enduml
```

### **5.11.3 异常场景**

1. **Rules 内容与 System Prompt Skill 冲突**

   a. 触发条件：Rules 中的规则与 system prompt 基础模板矛盾

   b. 系统行为：Rules 内容追加到用户上下文部分，不覆盖基础模板

   c. 用户感知：Agent 同时遵循基础模板和规则（如有矛盾，以规则为准）

---

## **5.12 Skill 与 Hooks 的集成**

### **5.12.1 业务规则**

1. **REQ-SKILL-010**：The system shall 在 Tool Execution Skill 执行工具前触发 PreToolUse hook

   a. 验收条件：[Tool Execution Skill 准备执行工具] → [先执行 PreToolUse hook]

2. **REQ-SKILL-011**：The system shall 在 Tool Execution Skill 执行工具后触发 PostToolUse hook

   a. 验收条件：[Tool Execution Skill 完成工具执行] → [执行 PostToolUse hook]

3. **REQ-SKILL-012**：The system shall 在 Permission Skill 执行权限检查后，将 Hook 的决策结果与 Permission Skill 的决策结果合并，以更严格的决策为准

   a. 验收条件：[Permission Skill allow 且 Hook deny] → [最终决策为 deny]

   b. 验收条件：[Permission Skill deny 且 Hook allow] → [最终决策为 deny]

   c. 验收条件：[Permission Skill allow 且 Hook allow] → [最终决策为 allow]

4. **REQ-SKILL-013**：The system shall 在 Agent Loop 首次迭代前触发 SessionStart hook

   a. 验收条件：[Agent Loop 首次迭代] → [先执行 SessionStart hook]

5. **REQ-SKILL-014**：The system shall 在 Agent Loop 正常结束时触发 SessionEnd hook

   a. 验收条件：[Agent Loop 正常完成] → [执行 SessionEnd hook]

### **5.12.2 交互流程**

```plantuml
@startuml
participant "Agent Loop" as AL
participant "Hooks Engine" as HE
participant "Permission Skill" as Perm
participant "Tool Execution Skill" as TES

AL -> HE : PreToolUse 事件
HE --> AL : Hook 决策
AL -> Perm : 权限检查
Perm --> AL : 权限决策
AL -> AL : 合并决策（取更严格）
AL -> TES : 执行工具（如允许）
TES --> AL : 工具结果
AL -> HE : PostToolUse 事件
@enduml
```

### **5.12.3 异常场景**

1. **Hook 与 Permission Skill 决策冲突**

   a. 触发条件：Hook allow 但 Permission Skill deny

   b. 系统行为：以 deny 为准

   c. 用户感知：工具调用被拒绝

---

## **5.13 Skill 与 MCP 的集成**

### **5.13.1 业务规则**

1. **REQ-SKILL-020**：The system shall 将 MCP 工具注册到 ToolRegistry，使 Tool Execution Skill 能够执行 MCP 工具

   a. 验收条件：[MCP 工具注册到 ToolRegistry] → [Tool Execution Skill 可调用 MCP 工具]

2. **REQ-SKILL-021**：The system shall 将 MCP 工具的 ToolDefinition 传递给 Agent Loop 的 getAvailableTools 方法

   a. 验收条件：[MCP 工具注册] → [LLM 调用时工具列表包含 MCP 工具]

3. **REQ-SKILL-022**：When MCP 工具被调用，the system shall 通过 MCP Client 将调用请求转发到对应的 MCP Server

   a. 验收条件：[Agent 调用 MCP 工具] → [请求转发到 MCP Server 执行]

4. **REQ-SKILL-023**：The system shall 将 MCP 工具纳入 Permission Skill 的权限检查范围

   a. 验收条件：[Agent 调用 MCP 工具] → [经过 Permission Skill 检查]

5. **REQ-SKILL-024**：The system shall 将 MCP 服务器连接状态通过 WebSocket 推送到 Web UI

   a. 验收条件：[MCP 服务器连接状态变更] → [Web UI 收到状态更新事件]

### **5.13.2 交互流程**

```plantuml
@startuml
participant "Agent Loop" as AL
participant "MCP Client" as MCP
participant "Tool Registry" as TR
participant "Tool Execution Skill" as TES
participant "Permission Skill" as Perm
participant "MCP Server" as Server

MCP -> TR : 注册 MCP 工具
AL -> TR : getAvailableTools()
TR --> AL : 工具列表（含 MCP 工具）
AL -> Perm : 权限检查
Perm --> AL : 允许
AL -> TES : 执行 MCP 工具
TES -> MCP : 调用 MCP 工具
MCP -> Server : 执行工具
Server --> MCP : 工具结果
MCP --> TES : 返回结果
TES --> AL : 工具执行完成
@enduml
```

### **5.13.3 异常场景**

1. **MCP 工具调用时服务器不可用**

   a. 触发条件：MCP Server 在工具调用时断开

   b. 系统行为：返回工具调用失败结果，触发 Error Recovery Skill

   c. 用户感知：Agent 报告"MCP 工具调用失败"

---

# **6. 数据约束**

## **6.1 MCP 服务器配置**

1. **transportType**：传输方式，取值为 "stdio" 或 "sse"，必填
2. **endpoint**：SSE 模式下的服务器端点 URL，格式为合法 HTTP(S) URL，SSE 模式必填
3. **command**：stdio 模式下的启动命令，stdio 模式必填
4. **args**：stdio 模式下的命令参数列表，可选
5. **env**：环境变量映射，键值均为字符串，可选
6. **headers**：SSE 模式下的请求头，键值均为字符串，可选
7. **serverName**：服务器唯一标识，字符串，必填，不可包含双下划线 `__`

## **6.2 Rules 规则文件**

1. **文件格式**：Markdown 文件，扩展名为 `.md`
2. **YAML frontmatter**：可选，位于文件开头，用 `---` 分隔
3. **paths**：frontmatter 中的字段，值为 glob 模式字符串或字符串数组，用于条件匹配
4. **@include 路径**：相对于当前规则文件的路径，不可引用自身
5. **文件大小上限**：单个文件不超过 50KB
6. **加载层级**：Managed → User → Project → Local，每层级可有多个文件

## **6.3 Hooks 配置**

1. **配置文件路径**：项目根目录 `hooks.json`
2. **event**：生命周期事件名称，取值为 PreToolUse / PostToolUse / SessionStart / SessionEnd / UserPromptSubmit / AgentResponseComplete / ErrorOccurred
3. **type**：Hook 类型，取值为 command / prompt / http / agent
4. **command 配置**：包含 `script`（shell 命令字符串）和可选 `timeout`（毫秒数，默认 30000）
5. **prompt 配置**：包含 `prompt`（LLM 评估提示词）和可选 `timeout`（毫秒数，默认 60000）
6. **http 配置**：包含 `url`（HTTP 端点）和可选 `headers`、`timeout`（毫秒数，默认 30000）
7. **agent 配置**：包含 `instruction`（验证指令）和可选 `timeout`（毫秒数，默认 60000）
8. **executionMode**：可选，取值为 sync（默认）/ async / asyncRewake

## **6.4 CLAUDE.md / DESIGN.md**

1. **文件格式**：Markdown 文件
2. **YAML frontmatter**：可选，位于文件开头，用 `---` 分隔
3. **文件大小上限**：单个文件不超过 50KB
4. **加载位置**：项目根目录及子目录
5. **DESIGN.md 触发关键词**：设计、UI、界面、页面、组件、layout、component、frontend

## **6.5 ForkContext**

1. **system**：字符串数组，父 Agent 的 system prompt 快照，不可为空
2. **tools**：工具定义映射，键为工具名称，值为工具 Schema，不可为空
3. **parentPermission**：权限规则集，包含 allow/deny/ask 规则列表
4. **inheritedMessages**：消息数组，继承自父 Agent 的消息快照
5. **watermarkMsgID**：消息 ID，标记 spawn 时刻边界
6. **model**：模型标识，包含 providerID 和 modelID，均不可为空

## **6.6 Checkpoint 产出物**

1. **checkpoint.md**：包含 11 个 section，记录对话完整状态
2. **MEMORY.md**：包含 4 个 section，记录持久化记忆
3. **notes.md**：临时笔记文件，格式不限
4. **文件位置**：父 session 工作目录下
5. **编码格式**：UTF-8

## **6.7 Checkpoint 触发配置**

1. **tokenThreshold**：触发 Checkpoint Writer 的 token 数阈值，默认为 50000
2. **enabled**：是否启用 Checkpoint Writer，布尔值，默认为 true
3. **interval**：两次 Checkpoint 之间的最小间隔（毫秒），默认为 300000（5 分钟）