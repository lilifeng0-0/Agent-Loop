/**
 * Claude Code 工程化核心技能的 WorkflowSkill 配置
 *
 * 从 Claude Code 源码中提炼的 12 个工程化设计模式，
 * 每个技能的 Workflow 步骤对应 SKILL.md 中的执行流程。
 *
 * WorkflowStep 中的 skillId 引用实际存在的 Skill ID：
 * - 基础 Skill：compression, error-recovery, tool-execution, system-prompt, permission, message-postprocess
 * - 新 Skill：blast-radius-permission, hook-governance-layer, tool-runtime-pipeline,
 *             context-hygiene-system, behavior-institutionalization, verification-agent
 *
 * 每个步骤的 skillId 选择原则：
 * - 如果步骤属于某个专用 Skill 的策略流程，使用该专用 Skill 的 ID
 * - 如果步骤是通用操作（如压缩、错误恢复），使用基础 Skill 的 ID
 *
 * @module skills/claude-code-skills
 */

import type { WorkflowConfig } from './workflow-skill.js'
// SkillId 已改为 string 类型，不再需要类型断言

// ─── 1. Agent Lifecycle Management ───────────────────────────

/**
 * 智能体生命周期管理工作流配置
 *
 * 执行流程（对应 SKILL.md）：
 * 1. 分配稳定的智能体 ID
 * 2. 谨慎分叉上下文
 * 3. 按智能体类型修剪继承的上下文
 * 4. 构建智能体特定的应用状态
 * 5. 加载启动资源
 * 6. 创建子智能体上下文
 * 7. 记录转录消息和元数据
 * 8. 确定性清理
 */
export const agentLifecycleManagementConfig: WorkflowConfig = {
  id: 'agent-lifecycle-management',
  description: '管理智能体运行时生命周期：创建、上下文分叉、权限塑造、转录记录、进度流式传输和确定性清理',
  steps: [
    // 策略步骤: strategies/assign-id.md
    { type: 'skill', skillId: 'tool-execution', name: '分配智能体 ID' },
    // 策略步骤: strategies/fork-context.md
    { type: 'skill', skillId: 'tool-execution', name: '分叉上下文' },
    // 策略步骤: strategies/trim-context.md — 上下文裁剪属于 context-hygiene-system
    { type: 'skill', skillId: 'context-hygiene-system', name: '修剪继承上下文' },
    // 策略步骤: strategies/construct-state.md
    { type: 'skill', skillId: 'system-prompt', name: '构建智能体状态' },
    // 策略步骤: strategies/load-startup.md
    { type: 'skill', skillId: 'tool-execution', name: '加载启动资源' },
    // 策略步骤: strategies/create-context.md
    { type: 'skill', skillId: 'system-prompt', name: '创建子智能体上下文' },
    // 策略步骤: strategies/record-transcript.md
    { type: 'skill', skillId: 'message-postprocess', name: '记录转录消息' },
    // 策略步骤: strategies/cleanup.md
    {
      type: 'skill',
      skillId: 'tool-execution',
      name: '确定性清理',
      optional: true,
    },
  ],
  abortOnStepFailure: false,
}

// ─── 2. Behavior Institutionalization ────────────────────────

/**
 * 行为制度化工作流配置
 *
 * 执行流程（对应 SKILL.md）：
 * 1. 从模型的反复失败开始
 * 2. 将每个失败模式重写为 do/don't 规则
 * 3. 将规则分为层次
 * 4. 为破坏性操作附加升级触发器
 * 5. 将诚实转化为操作要求
 * 6. 将风格约束与任务规则分开
 * 7. 定期修剪过时或冲突的规则
 */
export const behaviorInstitutionalizationConfig: WorkflowConfig = {
  id: 'behavior-institutionalization',
  description: '将期望的智能体行为编码为持久的提示策略，使用具体的 do/don\'t 规则、升级触发器和报告标准',
  steps: [
    // 策略步骤: strategies/start-from-failures.md — 识别失败模式
    { type: 'skill', skillId: 'behavior-institutionalization', name: '从反复失败开始' },
    // 策略步骤: strategies/rewrite-rules.md — 重写为 do/don't 规则
    { type: 'skill', skillId: 'behavior-institutionalization', name: '重写为 do/don\'t 规则' },
    // 策略步骤: strategies/split-layers.md — 分层规则
    { type: 'skill', skillId: 'behavior-institutionalization', name: '分层规则' },
    // 策略步骤: strategies/escalation-triggers.md — 升级触发器
    { type: 'skill', skillId: 'behavior-institutionalization', name: '附加升级触发器' },
    // 策略步骤: strategies/honesty-requirement.md — 诚实操作要求
    { type: 'skill', skillId: 'behavior-institutionalization', name: '诚实操作要求' },
    // 策略步骤: strategies/separate-style.md — 分离风格约束
    { type: 'skill', skillId: 'behavior-institutionalization', name: '分离风格约束' },
    // 策略步骤: strategies/prune-rules.md — 修剪过时规则
    {
      type: 'skill',
      skillId: 'behavior-institutionalization',
      name: '修剪过时规则',
      optional: true,
    },
  ],
  abortOnStepFailure: false,
}

// ─── 3. Blast Radius Permission ──────────────────────────────

/**
 * 爆炸半径权限工作流配置
 *
 * 执行流程（对应 SKILL.md）：
 * 1. 收集每个规则源
 * 2. 评估基于规则的拒绝和询问决策
 * 3. 将内容特定的询问规则视为绕过免疫
 * 4. 应用模式行为
 * 5. 在自动模式前剥离危险规则
 * 6. 沙箱快速路径
 * 7. 跟踪分类器来源和原因
 * 8. 建模权限持久化
 */
export const blastRadiusPermissionConfig: WorkflowConfig = {
  id: 'blast-radius-permission',
  description: '设计结合基于规则的允许/询问/拒绝逻辑、安全检查、自动模式分类器和爆炸半径感知用户确认的权限系统',
  steps: [
    // 策略步骤: strategies/gather-rules.md
    { type: 'skill', skillId: 'blast-radius-permission', name: '收集规则源' },
    // 策略步骤: strategies/evaluate-deny-ask.md
    { type: 'skill', skillId: 'blast-radius-permission', name: '评估拒绝/询问决策' },
    // 策略步骤: strategies/bypass-immune.md
    { type: 'skill', skillId: 'blast-radius-permission', name: '绕过免疫检查' },
    // 策略步骤: strategies/apply-mode.md
    { type: 'skill', skillId: 'blast-radius-permission', name: '应用模式行为' },
    // 策略步骤: strategies/strip-dangerous.md
    { type: 'skill', skillId: 'blast-radius-permission', name: '剥离危险规则' },
    // 策略步骤: strategies/sandbox-fast-path.md
    { type: 'skill', skillId: 'blast-radius-permission', name: '沙箱快速路径' },
    // 策略步骤: strategies/track-classifier.md
    { type: 'skill', skillId: 'blast-radius-permission', name: '跟踪分类器来源' },
    // 策略步骤: strategies/persistence.md
    { type: 'skill', skillId: 'blast-radius-permission', name: '权限持久化' },
  ],
  abortOnStepFailure: true,
}

// ─── 4. Context Hygiene System ───────────────────────────────

/**
 * 上下文卫生系统工作流配置
 *
 * 执行流程（对应 SKILL.md）：
 * 1. 内存和技能发现预取
 * 2. 早期应用工具结果预算
 * 3. 按顺序运行 snip、microcompact、context collapse 和 autocompact
 * 4. 从新状态重建任务预算跟踪
 * 5. 保留错误直到恢复路径已尝试
 * 6. 使用结构化恢复步骤
 * 7. 收集工具使用摘要和附件
 * 8. 刷新工具池
 */
export const contextHygieneSystemConfig: WorkflowConfig = {
  id: 'context-hygiene-system',
  description: '通过附件过滤、工具结果预算、压缩传递、上下文折叠和反应性恢复来保持长时间运行的智能体对话健康',
  steps: [
    // 策略步骤: strategies/prefetch.md — 预取
    { type: 'skill', skillId: 'context-hygiene-system', name: '内存和技能发现预取' },
    // 策略步骤: strategies/budget-results.md — 预算控制
    { type: 'skill', skillId: 'context-hygiene-system', name: '应用工具结果预算' },
    // 策略步骤: strategies/compaction-order.md — 压缩管道
    { type: 'skill', skillId: 'context-hygiene-system', name: '有序压缩传递' },
    // 策略步骤: strategies/rebuild-tracking.md — 重建追踪
    { type: 'skill', skillId: 'context-hygiene-system', name: '重建任务预算跟踪' },
    // 策略步骤: strategies/withhold-errors.md + strategies/structured-recovery.md
    {
      type: 'condition',
      name: '是否有未恢复错误',
      predicate: (ctx) => ctx.workflowState.data.error != null,
      ifSteps: [
        // 策略步骤: strategies/structured-recovery.md
        { type: 'skill', skillId: 'context-hygiene-system', name: '结构化恢复' },
      ],
    },
    // 策略步骤: strategies/collect-dedup.md
    { type: 'skill', skillId: 'context-hygiene-system', name: '收集摘要和附件' },
    // 策略步骤: strategies/refresh-tool-pool.md
    {
      type: 'skill',
      skillId: 'context-hygiene-system',
      name: '刷新工具池',
      optional: true,
    },
  ],
  abortOnStepFailure: false,
}

// ─── 5. Hook Governance Layer ────────────────────────────────

/**
 * 钩子治理层工作流配置
 *
 * 执行流程（对应 SKILL.md）：
 * 1. 定义生命周期事件
 * 2. 定义允许的结果字段
 * 3. 解析前置钩子权限结果
 * 4. 规范化后置钩子副作用
 * 5. 将钩子取消和错误视为非致命事件
 * 6. 测量挂钟钩子时间
 */
export const hookGovernanceLayerConfig: WorkflowConfig = {
  id: 'hook-governance-layer',
  description: '设计基于钩子的工具运行时治理层，具有前置和后置钩子、权限中介、继续控制和非致命钩子错误',
  steps: [
    // 策略步骤: strategies/define-events.md
    { type: 'skill', skillId: 'hook-governance-layer', name: '定义生命周期事件' },
    // 策略步骤: strategies/define-result-fields.md
    { type: 'skill', skillId: 'hook-governance-layer', name: '定义结果字段' },
    // 策略步骤: strategies/resolve-permission.md
    { type: 'skill', skillId: 'hook-governance-layer', name: '解析前置钩子权限' },
    // 策略步骤: strategies/normalize-effects.md
    { type: 'skill', skillId: 'hook-governance-layer', name: '规范化后置钩子副作用' },
    // 策略步骤: strategies/non-fatal-errors.md
    {
      type: 'skill',
      skillId: 'hook-governance-layer',
      name: '非致命钩子错误处理',
      optional: true,
    },
    // 策略步骤: strategies/measure-time.md
    { type: 'skill', skillId: 'hook-governance-layer', name: '测量钩子时间' },
  ],
  abortOnStepFailure: false,
}

// ─── 6. MCP Integration Plane ────────────────────────────────

/**
 * MCP 集成平面工作流配置
 *
 * 执行流程（对应 SKILL.md）：
 * 1. 规范化服务器配置
 * 2. 构建认证提供者和超时策略
 * 3. 转换远程认证失败
 * 4. 记忆化连接和缓存发现
 * 5. 清理发现期间的 Unicode 和过大描述
 * 6. 运行 MCP 工具调用
 * 7. 处理引导解析
 * 8. 定向恢复
 * 9. 清理
 */
export const mcpIntegrationPlaneConfig: WorkflowConfig = {
  id: 'mcp-integration-plane',
  description: '设计 MCP 集成层，具有多传输连接、认证生命周期处理、工具和资源发现、输出持久化和会话过期恢复',
  steps: [
    // 策略步骤: strategies/normalize-config.md
    { type: 'skill', skillId: 'system-prompt', name: '规范化服务器配置' },
    // 策略步骤: strategies/build-auth.md — 认证构建
    { type: 'skill', skillId: 'blast-radius-permission', name: '构建认证提供者' },
    // 策略步骤: strategies/auth-failures.md
    { type: 'skill', skillId: 'error-recovery', name: '处理认证失败' },
    // 策略步骤: strategies/cache-discovery.md
    { type: 'skill', skillId: 'context-hygiene-system', name: '缓存工具发现' },
    // 策略步骤: strategies/sanitize-discovery.md
    { type: 'skill', skillId: 'message-postprocess', name: '清理发现描述' },
    // 策略步骤: strategies/run-tool-calls.md
    { type: 'skill', skillId: 'tool-runtime-pipeline', name: '运行 MCP 工具调用' },
    // 策略步骤: strategies/elicitation.md — 引导解析
    { type: 'skill', skillId: 'blast-radius-permission', name: '处理引导解析' },
    // 策略步骤: strategies/recovery-paths.md
    {
      type: 'condition',
      name: '是否需要恢复',
      predicate: (ctx) => {
        const status = ctx.workflowState.data.connectionStatus as string | undefined
        return status === 'expired' || status === 'auth-failed' || status === 'not-found'
      },
      ifSteps: [
        { type: 'skill', skillId: 'error-recovery', name: '定向恢复' },
      ],
    },
    // 策略步骤: strategies/cleanup.md
    {
      type: 'skill',
      skillId: 'tool-execution',
      name: 'MCP 清理',
      optional: true,
    },
  ],
  abortOnStepFailure: false,
}

// ─── 7. Multi-Agent Orchestration ────────────────────────────

/**
 * 多智能体编排工作流配置
 *
 * 执行流程（对应 SKILL.md）：
 * 1. 决定哪些工作必须留在主关键路径上
 * 2. 为每种智能体类型编写显式合约
 * 3. 为每个智能体选择上下文策略
 * 4. 范围化权限
 * 5. 预加载正确的技能和 MCP 服务器
 * 6. 记录转录和元数据
 * 7. 定义停止条件
 * 8. 清理
 */
export const multiAgentOrchestrationConfig: WorkflowConfig = {
  id: 'multi-agent-orchestration',
  description: '设计具有角色专业化工作者、范围权限、分叉上下文、技能预加载和显式清理的多智能体系统',
  steps: [
    // 策略步骤: strategies/decide-delegation.md
    { type: 'skill', skillId: 'system-prompt', name: '决定委派策略' },
    // 策略步骤: strategies/write-contracts.md
    { type: 'skill', skillId: 'system-prompt', name: '编写智能体合约' },
    // 策略步骤: strategies/choose-context.md — 上下文策略选择
    { type: 'skill', skillId: 'context-hygiene-system', name: '选择上下文策略' },
    // 策略步骤: strategies/scope-permissions.md — 范围化权限
    { type: 'skill', skillId: 'blast-radius-permission', name: '范围化权限' },
    // 策略步骤: strategies/preload-skills.md
    { type: 'skill', skillId: 'tool-execution', name: '预加载技能和 MCP' },
    // 策略步骤: strategies/record-hierarchy.md
    { type: 'skill', skillId: 'message-postprocess', name: '记录转录和元数据' },
    // 策略步骤: strategies/stop-conditions.md
    {
      type: 'condition',
      name: '检查停止条件',
      predicate: (ctx) => {
        const maxTurns = ctx.workflowState.data.maxTurns as number | undefined
        const currentTurn = ctx.workflowState.data.currentTurn as number | undefined
        return maxTurns != null && currentTurn != null && currentTurn >= maxTurns
      },
      ifSteps: [
        {
          type: 'transform',
          name: '标记应停止',
          transform: (state) => {
            state.data.shouldStop = true
            return state
          },
        },
      ],
    },
    // 策略步骤: strategies/final-cleanup.md
    {
      type: 'skill',
      skillId: 'tool-execution',
      name: '最终清理',
      optional: true,
    },
  ],
  abortOnStepFailure: false,
}

// ─── 8. Prompt Assembly Architecture ─────────────────────────

/**
 * 提示词组装架构工作流配置
 *
 * 执行流程（对应 SKILL.md）：
 * 1. 清点每个提示成分并分类
 * 2. 将稳定内容保持在静态区域
 * 3. 将易变内容移入动态区域
 * 4. 添加显式边界标记
 * 5. 通过注册表管理动态部分
 * 6. 将功能门放在边界之后
 * 7. 将提示部分作为数组返回
 * 8. 为部分分配稳定 ID
 */
export const promptAssemblyArchitectureConfig: WorkflowConfig = {
  id: 'prompt-assembly-architecture',
  description: '设计具有静态和动态提示边界、节注册表、缓存感知组合和功能门控覆盖的提示组装系统',
  steps: [
    // 策略步骤: strategies/inventory-ingredients.md
    { type: 'skill', skillId: 'system-prompt', name: '清点提示成分' },
    // 策略步骤: strategies/static-zone.md
    { type: 'skill', skillId: 'system-prompt', name: '构建静态区域' },
    // 策略步骤: strategies/dynamic-zone.md
    { type: 'skill', skillId: 'system-prompt', name: '构建动态区域' },
    // 策略步骤: strategies/boundary-marker.md
    { type: 'skill', skillId: 'system-prompt', name: '添加边界标记' },
    // 策略步骤: strategies/registry-resolver.md
    { type: 'skill', skillId: 'system-prompt', name: '注册表管理动态部分' },
    // 策略步骤: strategies/feature-gate.md — 功能门控
    { type: 'skill', skillId: 'blast-radius-permission', name: '功能门控覆盖' },
    // 策略步骤: strategies/section-array.md
    { type: 'skill', skillId: 'message-postprocess', name: '返回节数组' },
    // 策略步骤: strategies/stable-ids.md
    { type: 'skill', skillId: 'system-prompt', name: '分配稳定 ID' },
  ],
  abortOnStepFailure: true,
}

// ─── 9. Prompt Cache Economics ───────────────────────────────

/**
 * 提示词缓存经济学工作流配置
 *
 * 执行流程（对应 SKILL.md）：
 * 1. 列出参与缓存键的每个因素
 * 2. 按稳定性分类提示内容
 * 3. 使用显式边界分割静态和动态内容
 * 4. 为缓存安全重用设计摘要和压缩
 * 5. 对技能列表和工具描述设置硬预算
 * 6. 将晚期变化的数据移入未缓存的尾部
 * 7. 使分叉与父请求完全对齐
 * 8. 保持摘要草稿本一次性使用
 */
export const promptCacheEconomicsConfig: WorkflowConfig = {
  id: 'prompt-cache-economics',
  description: '优化提示系统以实现缓存效率、稳定前缀、分叉安全重用、紧凑摘要和指令预算',
  steps: [
    // 策略步骤: strategies/list-cache-factors.md
    { type: 'skill', skillId: 'system-prompt', name: '列出缓存键因素' },
    // 策略步骤: strategies/classify-stability.md — 稳定性分类
    { type: 'skill', skillId: 'context-hygiene-system', name: '按稳定性分类内容' },
    // 策略步骤: strategies/split-boundary.md
    { type: 'skill', skillId: 'system-prompt', name: '分割静态/动态边界' },
    // 策略步骤: strategies/cache-safe-reuse.md — 缓存安全重用
    { type: 'skill', skillId: 'context-hygiene-system', name: '缓存安全重用设计' },
    // 策略步骤: strategies/hard-budgets.md — 硬预算
    { type: 'skill', skillId: 'context-hygiene-system', name: '设置硬预算' },
    // 策略步骤: strategies/late-data.md
    { type: 'skill', skillId: 'system-prompt', name: '晚期数据移入尾部' },
    // 策略步骤: strategies/fork-alignment.md — 分叉对齐
    { type: 'skill', skillId: 'blast-radius-permission', name: '分叉与父请求对齐' },
    // 策略步骤: strategies/disposable-scratchpad.md
    {
      type: 'skill',
      skillId: 'context-hygiene-system',
      name: '一次性摘要草稿本',
      optional: true,
    },
  ],
  abortOnStepFailure: true,
}

// ─── 10. Skill Workflow Packaging ────────────────────────────

/**
 * 技能工作流打包工作流配置
 *
 * 执行流程（对应 SKILL.md）：
 * 1. 定义命令身份
 * 2. 对列表文本设置硬限制
 * 3. 使技能调用成为阻塞要求
 * 4. 小心合并本地技能和 MCP 技能
 * 5. 在行内和分叉执行之间选择
 * 6. 对于分叉技能准备上下文和进度
 * 7. 跟踪使用和发现来源
 * 8. 防止重复调用
 */
export const skillWorkflowPackagingConfig: WorkflowConfig = {
  id: 'skill-workflow-packaging',
  description: '将可重用工作流打包为可发现的技能，具有命令元数据、调用合约、字符预算列表和分叉执行',
  steps: [
    // 策略步骤: strategies/define-identity.md
    { type: 'skill', skillId: 'system-prompt', name: '定义命令身份' },
    // 策略步骤: strategies/listing-budget.md — 列表预算
    { type: 'skill', skillId: 'context-hygiene-system', name: '设置列表预算' },
    // 策略步骤: strategies/blocking-invocation.md — 阻塞式调用
    { type: 'skill', skillId: 'blast-radius-permission', name: '阻塞式技能调用' },
    // 策略步骤: strategies/merge-skills.md
    { type: 'skill', skillId: 'system-prompt', name: '合并本地和 MCP 技能' },
    // 策略步骤: strategies/execution-mode.md
    {
      type: 'condition',
      name: '选择执行模式',
      predicate: (ctx) => {
        const complexity = ctx.workflowState.data.workflowComplexity as string | undefined
        return complexity === 'high'
      },
      ifSteps: [
        // 策略步骤: strategies/forked-execution.md
        { type: 'skill', skillId: 'tool-runtime-pipeline', name: '分叉执行' },
      ],
      elseSteps: [
        { type: 'skill', skillId: 'tool-runtime-pipeline', name: '行内执行' },
      ],
    },
    // 策略步骤: strategies/track-usage.md
    { type: 'skill', skillId: 'message-postprocess', name: '跟踪使用和来源' },
    // 策略步骤: strategies/prevent-duplicates.md
    {
      type: 'condition',
      name: '防止重复调用',
      predicate: (ctx) => {
        const alreadyLoaded = ctx.workflowState.data.skillAlreadyLoaded as boolean | undefined
        return alreadyLoaded === true
      },
      ifSteps: [
        {
          type: 'transform',
          name: '跳过重复加载',
          transform: (state) => {
            state.data.skippedDuplicate = true
            return state
          },
        },
      ],
    },
  ],
  abortOnStepFailure: false,
}

// ─── 11. Tool Runtime Pipeline ───────────────────────────────

/**
 * 工具运行时管道工作流配置
 *
 * 执行流程（对应 SKILL.md）：
 * 1. 解析工具身份
 * 2. 验证输入
 * 3. 运行 PreToolUse 钩子
 * 4. 将钩子输出与基础权限系统合并
 * 5. 执行工具
 * 6. 规范化工具输出
 * 7. 运行 PostToolUse 钩子
 * 8. 分类错误
 */
export const toolRuntimePipelineConfig: WorkflowConfig = {
  id: 'tool-runtime-pipeline',
  description: '工具调用完整运行时管道：解析→验证→前置钩子→权限→执行→后置钩子→错误分类',
  steps: [
    // 策略步骤: strategies/resolve-tool.md
    { type: 'skill', skillId: 'tool-runtime-pipeline', name: '解析工具身份' },
    // 策略步骤: strategies/validate-input.md
    { type: 'skill', skillId: 'tool-runtime-pipeline', name: '验证输入' },
    // 策略步骤: strategies/pre-hooks.md — 前置钩子
    { type: 'skill', skillId: 'hook-governance-layer', name: '运行前置钩子' },
    // 策略步骤: strategies/resolve-permission.md — 权限解析
    { type: 'skill', skillId: 'blast-radius-permission', name: '合并钩子权限' },
    // 策略步骤: strategies/execute-tool.md
    { type: 'skill', skillId: 'tool-runtime-pipeline', name: '执行工具' },
    // 策略步骤: strategies/normalize-output.md
    { type: 'skill', skillId: 'tool-runtime-pipeline', name: '规范化输出' },
    // 策略步骤: strategies/post-hooks.md — 后置钩子
    {
      type: 'skill',
      skillId: 'hook-governance-layer',
      name: '运行后置钩子',
      optional: true,
    },
    // 策略步骤: strategies/classify-errors.md
    {
      type: 'condition',
      name: '是否有错误需要分类',
      predicate: (ctx) => ctx.workflowState.data.error != null,
      ifSteps: [
        { type: 'skill', skillId: 'tool-runtime-pipeline', name: '分类错误' },
      ],
    },
  ],
  abortOnStepFailure: false,
}

// ─── 12. Verification Agent ──────────────────────────────────

/**
 * 验证智能体工作流配置
 *
 * 执行流程（对应 SKILL.md）：
 * 1. 阅读原始任务和更改的文件
 * 2. 运行通用基线
 * 3. 选择类型特定策略
 * 4. 直接运行真实系统
 * 5. 运行对抗性探测
 * 6. 在声明 FAIL 前检查
 * 7. 仅对环境限制使用 PARTIAL
 * 8. 以裁定格式结束
 */
export const verificationAgentConfig: WorkflowConfig = {
  id: 'verification-agent',
  description: '使用命令支持的证据、严格的只读边界和显式的 PASS/FAIL/PARTIAL 裁定独立验证实现工作',
  steps: [
    // 策略步骤: strategies/read-original-task.md
    { type: 'skill', skillId: 'verification-agent', name: '阅读原始任务' },
    // 策略步骤: strategies/run-baseline.md
    { type: 'skill', skillId: 'verification-agent', name: '运行通用基线' },
    // 策略步骤: strategies/type-specific.md
    {
      type: 'condition',
      name: '选择类型特定策略',
      predicate: (ctx) => {
        const taskType = ctx.workflowState.data.taskType as string | undefined
        return taskType != null && taskType !== 'generic'
      },
      ifSteps: [
        { type: 'skill', skillId: 'verification-agent', name: '类型特定策略' },
      ],
    },
    // 策略步骤: strategies/exercise-system.md
    { type: 'skill', skillId: 'verification-agent', name: '运行真实系统' },
    // 策略步骤: strategies/adversarial-probe.md
    { type: 'skill', skillId: 'verification-agent', name: '对抗性探测' },
    // 策略步骤: strategies/check-fail.md
    {
      type: 'condition',
      name: '检查 FAIL 声明',
      predicate: (ctx) => {
        const hasFailure = ctx.workflowState.data.hasFailure as boolean | undefined
        return hasFailure === true
      },
      ifSteps: [
        { type: 'skill', skillId: 'verification-agent', name: '验证失败是否真实' },
      ],
    },
    // 策略步骤: strategies/partial-verdict.md
    {
      type: 'condition',
      name: '是否环境限制',
      predicate: (ctx) => {
        const envLimited = ctx.workflowState.data.environmentLimited as boolean | undefined
        return envLimited === true
      },
      ifSteps: [
        {
          type: 'transform',
          name: '标记 PARTIAL',
          transform: (state) => {
            state.data.verdict = 'PARTIAL'
            return state
          },
        },
      ],
    },
    // 策略步骤: strategies/verdict-format.md
    {
      type: 'transform',
      name: '生成裁定格式',
      transform: (state) => {
        if (!state.data.verdict) {
          state.data.verdict = 'PASS'
        }
        return state
      },
    },
  ],
  abortOnStepFailure: false,
}

// ─── 13-27. Compose Skills ────────────────────────────────────

/**
 * 需求探索工作流配置
 *
 * 执行流程：
 * 1. 需求澄清
 * 2. 方案探索
 * 3. 设计审批
 */
export const composeBrainstormConfig: WorkflowConfig = {
  id: 'compose-brainstorm',
  description: '在实现前强制完成需求探索和设计审批，避免过早编码',
  steps: [
    { type: 'skill', skillId: 'compose-brainstorm', name: '需求澄清' },
    { type: 'skill', skillId: 'compose-brainstorm', name: '方案探索' },
    { type: 'skill', skillId: 'compose-brainstorm', name: '设计审批' },
  ],
  abortOnStepFailure: false,
}

/**
 * 计划制定工作流配置
 *
 * 执行流程：
 * 1. 分析需求
 * 2. 制定步骤
 * 3. 标注依赖
 */
export const composePlanConfig: WorkflowConfig = {
  id: 'compose-plan',
  description: '制定结构化执行计划，明确步骤和依赖关系',
  steps: [
    { type: 'skill', skillId: 'compose-plan', name: '分析需求' },
    { type: 'skill', skillId: 'compose-plan', name: '制定步骤' },
    { type: 'skill', skillId: 'compose-plan', name: '标注依赖' },
  ],
  abortOnStepFailure: false,
}

/**
 * 执行实施工作流配置
 *
 * 执行流程：
 * 1. 执行当前步骤
 * 2. 更新进度
 * 3. 对照计划检查
 */
export const composeExecuteConfig: WorkflowConfig = {
  id: 'compose-execute',
  description: '按计划逐步执行，持续跟踪进度和偏差',
  steps: [
    { type: 'skill', skillId: 'compose-execute', name: '执行当前步骤' },
    { type: 'skill', skillId: 'compose-execute', name: '更新进度' },
    { type: 'skill', skillId: 'compose-execute', name: '对照计划检查' },
  ],
  abortOnStepFailure: false,
}

/**
 * 子代理委派工作流配置
 *
 * 执行流程：
 * 1. 分配任务给子代理
 * 2. 子代理执行
 * 3. 子代理自审
 * 4. 主代理审查
 */
export const composeSubagentConfig: WorkflowConfig = {
  id: 'compose-subagent',
  description: '委派任务给子代理，子代理自审后主代理审查',
  steps: [
    { type: 'skill', skillId: 'compose-subagent', name: '分配任务给子代理' },
    { type: 'skill', skillId: 'compose-subagent', name: '子代理执行' },
    { type: 'skill', skillId: 'compose-subagent', name: '子代理自审' },
    { type: 'skill', skillId: 'compose-subagent', name: '主代理审查' },
  ],
  abortOnStepFailure: false,
}

/**
 * 代码审查工作流配置
 *
 * 执行流程：
 * 1. 正确性检查
 * 2. 安全性检查
 * 3. 性能检查
 * 4. 可维护性检查
 */
export const composeReviewConfig: WorkflowConfig = {
  id: 'compose-review',
  description: '多维度代码审查：正确性、安全性、性能、可维护性',
  steps: [
    { type: 'skill', skillId: 'compose-review', name: '正确性检查' },
    { type: 'skill', skillId: 'compose-review', name: '安全性检查' },
    { type: 'skill', skillId: 'compose-review', name: '性能检查' },
    { type: 'skill', skillId: 'compose-review', name: '可维护性检查' },
  ],
  abortOnStepFailure: false,
}

/**
 * 调试排障工作流配置
 *
 * 执行流程：
 * 1. 根因调查
 * 2. 模式分析
 * 3. 假设验证
 * 4. 修复实施
 */
export const composeDebugConfig: WorkflowConfig = {
  id: 'compose-debug',
  description: '系统化调试排障：根因调查→模式分析→假设验证→修复实施',
  steps: [
    { type: 'skill', skillId: 'compose-debug', name: '根因调查' },
    { type: 'skill', skillId: 'compose-debug', name: '模式分析' },
    { type: 'skill', skillId: 'compose-debug', name: '假设验证' },
    { type: 'skill', skillId: 'compose-debug', name: '修复实施' },
  ],
  abortOnStepFailure: false,
}

/**
 * TDD 工作流配置
 *
 * 执行流程：
 * 1. 写失败测试（RED）
 * 2. 最小实现（GREEN）
 * 3. 重构（REFACTOR）
 */
export const composeTddConfig: WorkflowConfig = {
  id: 'compose-tdd',
  description: '测试驱动开发循环：RED→GREEN→REFACTOR',
  steps: [
    { type: 'skill', skillId: 'compose-tdd', name: '写失败测试（RED）' },
    { type: 'skill', skillId: 'compose-tdd', name: '最小实现（GREEN）' },
    { type: 'skill', skillId: 'compose-tdd', name: '重构（REFACTOR）' },
  ],
  abortOnStepFailure: false,
}

/**
 * 验证确认工作流配置
 *
 * 执行流程：
 * 1. 运行验证
 * 2. 收集证据
 * 3. 验证未通过→修复后重新验证
 */
export const composeVerifyConfig: WorkflowConfig = {
  id: 'compose-verify',
  description: '运行验证并收集证据，未通过则修复后重新验证',
  steps: [
    { type: 'skill', skillId: 'compose-verify', name: '运行验证' },
    { type: 'skill', skillId: 'compose-verify', name: '收集证据' },
    {
      type: 'condition',
      name: '验证未通过→修复后重新验证',
      predicate: (ctx) => {
        const passed = ctx.workflowState.data.verificationPassed as boolean | undefined
        return passed === false
      },
      ifSteps: [
        { type: 'skill', skillId: 'compose-verify', name: '修复后重新验证' },
      ],
    },
  ],
  abortOnStepFailure: false,
}

/**
 * Worktree 隔离工作流配置
 *
 * 执行流程：
 * 1. 创建 worktree
 * 2. 在隔离环境中工作
 * 3. 合并回主分支
 * 4. 清理 worktree(optional)
 */
export const composeWorktreeConfig: WorkflowConfig = {
  id: 'compose-worktree',
  description: '在 Git worktree 隔离环境中工作，完成后合并回主分支',
  steps: [
    { type: 'skill', skillId: 'compose-worktree', name: '创建 worktree' },
    { type: 'skill', skillId: 'compose-worktree', name: '在隔离环境中工作' },
    { type: 'skill', skillId: 'compose-worktree', name: '合并回主分支' },
    {
      type: 'skill',
      skillId: 'compose-worktree',
      name: '清理 worktree',
      optional: true,
    },
  ],
  abortOnStepFailure: false,
}

/**
 * 合并集成工作流配置
 *
 * 执行流程：
 * 1. 检查所有变更
 * 2. 运行完整测试
 * 3. 创建 PR 描述
 * 4. 合并后清理分支(optional)
 */
export const composeMergeConfig: WorkflowConfig = {
  id: 'compose-merge',
  description: '合并前检查变更、运行测试、创建 PR，合并后清理分支',
  steps: [
    { type: 'skill', skillId: 'compose-merge', name: '检查所有变更' },
    { type: 'skill', skillId: 'compose-merge', name: '运行完整测试' },
    { type: 'skill', skillId: 'compose-merge', name: '创建 PR 描述' },
    {
      type: 'skill',
      skillId: 'compose-merge',
      name: '合并后清理分支',
      optional: true,
    },
  ],
  abortOnStepFailure: false,
}

/**
 * 报告总结工作流配置
 *
 * 执行流程：
 * 1. 变更摘要
 * 2. 验证结果
 * 3. 已知限制
 * 4. 后续建议(optional)
 */
export const composeReportConfig: WorkflowConfig = {
  id: 'compose-report',
  description: '生成任务报告：变更摘要、验证结果、已知限制、后续建议',
  steps: [
    { type: 'skill', skillId: 'compose-report', name: '变更摘要' },
    { type: 'skill', skillId: 'compose-report', name: '验证结果' },
    { type: 'skill', skillId: 'compose-report', name: '已知限制' },
    {
      type: 'skill',
      skillId: 'compose-report',
      name: '后续建议',
      optional: true,
    },
  ],
  abortOnStepFailure: false,
}

/**
 * 审查反馈处理工作流配置
 *
 * 执行流程：
 * 1. 逐条处理反馈
 * 2. 提供修复证据
 * 3. 评估有效建议
 */
export const composeFeedbackConfig: WorkflowConfig = {
  id: 'compose-feedback',
  description: '接收代码审查反馈，反阿谀奉承，诚实评估',
  steps: [
    { type: 'skill', skillId: 'compose-feedback', name: '逐条处理反馈' },
    { type: 'skill', skillId: 'compose-feedback', name: '提供修复证据' },
    { type: 'skill', skillId: 'compose-feedback', name: '评估有效建议' },
  ],
  abortOnStepFailure: false,
}

/**
 * 用户交互工作流配置
 *
 * 执行流程：
 * 1. 识别需要用户决策的问题
 * 2. 构建结构化提问
 * 3. 处理用户回答
 */
export const composeAskConfig: WorkflowConfig = {
  id: 'compose-ask',
  description: '通过 question 工具与用户交互，获取决策和澄清',
  steps: [
    { type: 'skill', skillId: 'compose-ask', name: '识别需要用户决策的问题' },
    { type: 'skill', skillId: 'compose-ask', name: '构建结构化提问' },
    { type: 'skill', skillId: 'compose-ask', name: '处理用户回答' },
  ],
  abortOnStepFailure: false,
}

/**
 * 并行子代理工作流配置
 *
 * 执行流程：
 * 1. 识别可并行任务
 * 2. 分配独立上下文
 * 3. 收集合并结果
 */
export const composeParallelConfig: WorkflowConfig = {
  id: 'compose-parallel',
  description: '并行调度多个子代理，各自独立执行任务',
  steps: [
    { type: 'skill', skillId: 'compose-parallel', name: '识别可并行任务' },
    { type: 'skill', skillId: 'compose-parallel', name: '分配独立上下文' },
    { type: 'skill', skillId: 'compose-parallel', name: '收集合并结果' },
  ],
  abortOnStepFailure: false,
}

/**
 * 创建新 Skill 工作流配置
 *
 * 执行流程：
 * 1. 识别重复模式
 * 2. 提取通用步骤
 * 3. 参数化可变部分
 * 4. 编写 SKILL.md
 * 5. 注册到 SkillRegistry
 */
export const composeNewSkillConfig: WorkflowConfig = {
  id: 'compose-new-skill',
  description: '从重复工作流中提取并创建新的可复用 Skill',
  steps: [
    { type: 'skill', skillId: 'compose-new-skill', name: '识别重复模式' },
    { type: 'skill', skillId: 'compose-new-skill', name: '提取通用步骤' },
    { type: 'skill', skillId: 'compose-new-skill', name: '参数化可变部分' },
    { type: 'skill', skillId: 'compose-new-skill', name: '编写 SKILL.md' },
    { type: 'skill', skillId: 'compose-new-skill', name: '注册到 SkillRegistry' },
  ],
  abortOnStepFailure: false,
}

// ─── 汇总导出 ────────────────────────────────────────────────

/**
 * 所有 Claude Code 工程化核心技能及 Compose Skill 的 WorkflowConfig 集合
 *
 * 键名为技能 ID（kebab-case 转换为 camelCase），值为对应的 WorkflowConfig。
 */
export const claudeCodeSkillConfigs: Record<string, WorkflowConfig> = {
  agentLifecycleManagement: agentLifecycleManagementConfig,
  behaviorInstitutionalization: behaviorInstitutionalizationConfig,
  blastRadiusPermission: blastRadiusPermissionConfig,
  contextHygieneSystem: contextHygieneSystemConfig,
  hookGovernanceLayer: hookGovernanceLayerConfig,
  mcpIntegrationPlane: mcpIntegrationPlaneConfig,
  multiAgentOrchestration: multiAgentOrchestrationConfig,
  promptAssemblyArchitecture: promptAssemblyArchitectureConfig,
  promptCacheEconomics: promptCacheEconomicsConfig,
  skillWorkflowPackaging: skillWorkflowPackagingConfig,
  toolRuntimePipeline: toolRuntimePipelineConfig,
  verificationAgent: verificationAgentConfig,
  composeBrainstorm: composeBrainstormConfig,
  composePlan: composePlanConfig,
  composeExecute: composeExecuteConfig,
  composeSubagent: composeSubagentConfig,
  composeReview: composeReviewConfig,
  composeDebug: composeDebugConfig,
  composeTdd: composeTddConfig,
  composeVerify: composeVerifyConfig,
  composeWorktree: composeWorktreeConfig,
  composeMerge: composeMergeConfig,
  composeReport: composeReportConfig,
  composeFeedback: composeFeedbackConfig,
  composeAsk: composeAskConfig,
  composeParallel: composeParallelConfig,
  composeNewSkill: composeNewSkillConfig,
}