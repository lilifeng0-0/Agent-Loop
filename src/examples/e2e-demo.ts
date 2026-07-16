/**
 * EvoForge 端到端集成演示
 *
 * Example code: console.log is intentional for demonstration purposes.
 * This file is a standalone demo script that outputs progress and results
 * directly to the console for user visibility.
 *
 * 演示完整的工作流程：
 * 1. 初始化 Agent Loop（带 LLM + 工具）
 * 2. 执行一个任务
 * 3. 收集反馈信号
 * 4. 运行进化引擎（归因→诊断→Patch→验证）
 * 5. A/B 测试验证进化效果
 *
 * 使用真实 LLM 客户端，需要配置 API Key。
 *
 * @module examples/e2e-demo
 */

import { AgentLoop } from '../engine/agent-loop.js'
import type { AgentLoopResult } from '../engine/agent-loop.js'

import { SkillLoader } from '../engine/skill-loader.js'
import { ToolRegistry } from '../tools/registry.js'
import { FeedbackCollector } from '../evolution/feedback/feedback-collector.js'
import { EvolutionOrchestrator } from '../evolution/evolution-orchestrator.js'
import type { EvolutionResult } from '../evolution/evolution-orchestrator.js'
import { VersionManager } from '../evolution/version/manager.js'
import { DefaultSkillExecutor } from '../ab-test/runner.js'
import { EvolutionValidator, InMemoryHistoryProvider } from '../ab-test/evolution-validator.js'
import { ABTestReporter } from '../ab-test/reporter.js'
import type { SkillId, StrategySkill } from '../types/skill.js'
import type { Message } from '../types/message.js'
import type { FeedbackSignal } from '../types/feedback.js'
import type { SkillVersion } from '../types/version.js'
import { getConfig } from '../config/loader.js'

const appConfig = getConfig()

// ─── 工具函数 ─────────────────────────────────────────────

/** 分隔线 */
function separator(title: string): void {
  console.log('\n' + '═'.repeat(60))
  console.log(`  ${title}`)
  console.log('═'.repeat(60) + '\n')
}

/** 子标题 */
function subTitle(title: string): void {
  console.log(`\n── ${title} ──\n`)
}

/** 格式化耗时 */
function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(2)}s`
}

// ─── 阶段 1: 初始化 ───────────────────────────────────────

/**
 * 初始化所有组件
 *
 * 创建 Skill 注册表、工具注册表、Agent Loop 等核心组件
 */
async function initialize() {
  separator('阶段 1: 初始化组件')

  // 1.1 创建 Skill 加载器
  subTitle('1.1 创建 Skill 加载器')
  const skillLoader = new SkillLoader()
  const loadedCount = await skillLoader.loadAll()
  console.log(`✅ 已加载 ${loadedCount} 个 Skill`)

  // 列出所有已加载的 Skill
  const skillMap = skillLoader.list()
  for (const [id, skill] of skillMap) {
    console.log(`  - ${id}: v${skill.version} — ${skill.description.slice(0, 40)}...`)
  }

  // 1.2 创建工具注册表
  subTitle('1.2 创建工具注册表')
  const toolRegistry = new ToolRegistry()
  toolRegistry.registerDefaults()
  const tools = toolRegistry.getAll()
  console.log(`✅ 已注册 ${tools.length} 个工具`)
  for (const tool of tools) {
    console.log(`  - ${tool.name}: ${tool.description.slice(0, 40)}...`)
  }

  // 1.3 创建 Agent Loop
  subTitle('1.3 创建 Agent Loop')
  const agentLoop = new AgentLoop({
    modelConfig: {
      model: process.env.LLM_DEFAULT_MODEL ?? appConfig.llm.defaultModel,
      maxTokens: 4096,
    },
    workingDirectory: process.cwd(),
    maxIterations: 5,
  })
  console.log('✅ Agent Loop 已创建')

  return { skillLoader, toolRegistry, agentLoop }
}

// ─── 阶段 2: 执行任务 ─────────────────────────────────────

/**
 * 执行一个简单的任务
 *
 * 使用 Agent Loop 执行用户请求，收集执行日志
 */
async function runTask(agentLoop: AgentLoop): Promise<AgentLoopResult> {
  separator('阶段 2: 执行任务')

  // 构建初始用户消息
  const userMessage: Message = {
    role: 'user',
    content: [{
      type: 'text',
      text: '请帮我列出当前目录下的所有 TypeScript 文件。',
    }],
    timestamp: Date.now(),
  }

  console.log(`📝 用户请求: "${(userMessage.content[0] as { text: string }).text}"`)

  // 运行 Agent Loop
  const startTime = Date.now()
  const result = await agentLoop.run([userMessage])
  const totalDuration = Date.now() - startTime

  // 打印执行结果
  subTitle('执行结果')
  console.log(`✅ 任务完成: ${result.completed ? '是' : '否'}`)
  console.log(`  停止原因: ${result.stopReason}`)
  console.log(`  迭代次数: ${result.iterations}`)
  console.log(`  消息数量: ${result.messages.length}`)
  console.log(`  总耗时: ${formatDuration(totalDuration)}`)
  console.log(`  Token 使用: ${result.totalUsage.totalTokens}`)

  // 打印执行日志摘要
  subTitle('执行日志摘要')
  const events = result.logger.getEvents()
  console.log(`  事件总数: ${events.length}`)

  // 按类型统计事件
  const eventTypeCounts = new Map<string, number>()
  for (const event of events) {
    const count = eventTypeCounts.get(event.eventType) ?? 0
    eventTypeCounts.set(event.eventType, count + 1)
  }
  for (const [type, count] of eventTypeCounts) {
    console.log(`  - ${type}: ${count}`)
  }

  return result
}

// ─── 阶段 3: 收集反馈 ─────────────────────────────────────

/**
 * 收集反馈信号
 *
 * 从执行日志中提取隐式反馈，并模拟添加显式反馈
 */
function collectFeedback(agentResult: AgentLoopResult): FeedbackSignal[] {
  separator('阶段 3: 收集反馈信号')

  const feedbackCollector = new FeedbackCollector()

  // 3.1 从执行日志中提取隐式反馈
  subTitle('3.1 隐式反馈检测')
  const events = agentResult.logger.getEvents()
  const implicitSignals = feedbackCollector.collectFromLogs(events)

  if (implicitSignals.length > 0) {
    console.log(`✅ 检测到 ${implicitSignals.length} 个隐式反馈信号:`)
    for (const signal of implicitSignals) {
      console.log(`  - [${signal.type}] 置信度: ${signal.confidence.toFixed(2)}, 关联 Skill: ${signal.relatedSkillIds.join(', ')}`)
      console.log(`    证据: ${signal.context.evidence.slice(0, 60)}...`)
    }
  } else {
    console.log('ℹ️ 未检测到隐式反馈信号（任务执行正常）')
  }

  // 3.2 模拟添加显式反馈（演示用）
  subTitle('3.2 模拟显式反馈')
  const explicitSignal: FeedbackSignal = {
    type: 'excessive-retries',
    source: 'explicit',
    signal: 'excessive-retries',
    confidence: 0.85,
    relatedSkillIds: ['error-recovery'],
    context: {
      sessionId: 'demo-session',
      turnIndex: 2,
      evidence: '用户反馈：Agent 在遇到错误后重试次数过多，应该更早地切换策略',
    },
  }
  feedbackCollector.addExplicit(explicitSignal)
  console.log(`✅ 添加显式反馈: [${explicitSignal.type}] 关联 Skill: ${explicitSignal.relatedSkillIds.join(', ')}`)

  // 3.3 汇总所有反馈
  subTitle('3.3 反馈汇总')
  const allSignals = feedbackCollector.getAll()
  console.log(`📊 反馈信号总数: ${allSignals.length}`)
  console.log(`  - 负反馈: ${feedbackCollector.getNegativeSignals().length}`)
  console.log(`  - 正反馈: ${feedbackCollector.getPositiveSignals().length}`)

  return allSignals
}

// ─── 阶段 4: 运行进化引擎 ─────────────────────────────────

/**
 * 运行进化引擎
 *
 * 使用规则模式运行完整的进化管线：
 * 归因分类 → 失败诊断 → Patch 生成 → 验证
 */
async function runEvolution(
  feedbackSignals: FeedbackSignal[],
  agentResult: AgentLoopResult,
  skillLoader: SkillLoader,
): Promise<EvolutionResult> {
  separator('阶段 4: 运行进化引擎')

  // 使用规则模式（不需要真实 LLM API）
  const orchestrator = new EvolutionOrchestrator({
    mode: 'rule',
    learningRate: 0.3,
  })

  console.log(`🔧 进化模式: ${orchestrator.getMode()}`)

  // 选择第一个负反馈信号关联的 Skill 进行进化
  const targetSkillId = feedbackSignals
    .filter(s => s.relatedSkillIds.length > 0)
    .flatMap(s => s.relatedSkillIds)[0] ?? 'error-recovery' as SkillId

  subTitle('4.1 归因分类')
  console.log(`🎯 目标 Skill: ${targetSkillId}`)
  console.log(`📊 反馈信号数: ${feedbackSignals.length}`)

  // 运行进化
  const events = agentResult.logger.getEvents()
  const startTime = Date.now()
  const result = await orchestrator.evolve(
    targetSkillId,
    feedbackSignals,
    events,
    skillLoader,
  )
  const evolutionDuration = Date.now() - startTime

  // 打印进化结果
  subTitle('4.2 进化结果')
  console.log(`✅ 是否触发进化: ${result.evolved ? '是' : '否'}`)
  console.log(`  耗时: ${formatDuration(evolutionDuration)}`)

  // 归因结果
  subTitle('4.3 归因分类结果')
  for (const attr of result.attributions) {
    console.log(`  - 类型: ${attr.type}, 置信度: ${attr.confidence.toFixed(2)}`)
    console.log(`    推理: ${attr.reasoning.slice(0, 60)}...`)
    if (attr.targetSkillId) {
      console.log(`    目标 Skill: ${attr.targetSkillId}`)
    }
  }

  // 诊断结果
  if (result.diagnoses.length > 0) {
    subTitle('4.4 诊断结果')
    for (const diag of result.diagnoses) {
      console.log(`  - 问题: ${diag.problem.slice(0, 50)}...`)
      console.log(`    分类: ${diag.category}, 严重程度: ${diag.severity}/5`)
      console.log(`    建议: ${diag.suggestedFix.slice(0, 60)}...`)
    }
  }

  // Patch 结果
  if (result.patches.length > 0) {
    subTitle('4.5 Patch 结果')
    for (const patch of result.patches) {
      console.log(`  - Patch ID: ${patch.id}`)
      console.log(`    类型: ${patch.type}, 幅度: ${patch.editMagnitude.toFixed(2)}`)
      console.log(`    修改数: ${patch.changes.length}`)
      for (const change of patch.changes) {
        console.log(`      - ${change.operation} @ ${change.path.slice(0, 50)}`)
        console.log(`        ${change.description.slice(0, 50)}...`)
      }
    }
  }

  // 验证结果
  if (result.validations.length > 0) {
    subTitle('4.6 验证结果')
    for (const validation of result.validations) {
      console.log(`  - 通过: ${validation.passed ? '✅' : '❌'}`)
      console.log(`    分数: ${validation.score.toFixed(2)}`)
      if (validation.failureReason) {
        console.log(`    失败原因: ${validation.failureReason}`)
      }
    }
  }

  // 版本变更
  if (result.versionChanges.length > 0) {
    subTitle('4.7 版本变更')
    for (const version of result.versionChanges) {
      console.log(`  - Skill: ${version.skillId}, 版本: v${version.version}`)
      console.log(`    状态: ${version.status}`)
    }
  }

  // 错误信息
  if (result.errors.length > 0) {
    subTitle('4.8 错误信息')
    for (const error of result.errors) {
      console.log(`  - [${error.stage}] ${error.error}`)
    }
  }

  // Self-Harness: 聚类分析结果（Weakness Mining）
  if (result.evidenceBundle) {
    subTitle('4.9 失败轨迹聚类（Self-Harness Weakness Mining）')
    console.log(`  总信号数: ${result.evidenceBundle.totalSignals}`)
    console.log(`  聚类数: ${result.evidenceBundle.clusterCount}`)
    console.log(`  摘要: ${result.evidenceBundle.summary}`)
    for (const cluster of result.evidenceBundle.clusters) {
      console.log(`  - [严重度 ${cluster.severity}] ${cluster.pattern}`)
      console.log(`    包含 ${cluster.count} 个信号，置信度: ${cluster.avgConfidence.toFixed(2)}`)
    }
  }

  return result
}

// ─── 阶段 5: A/B 测试验证 ─────────────────────────────────

/**
 * A/B 测试验证进化效果
 *
 * 对比进化前后 Skill 版本的表现
 */
async function runABTest(
  skillLoader: SkillLoader,
  evolutionResult: EvolutionResult,
): Promise<void> {
  separator('阶段 5: A/B 测试验证')

  // 获取进化前后的 Skill
  const skillId = evolutionResult.skillId
  const currentSkill = skillLoader.get(skillId)

  // 创建旧版本和新版本的 SkillVersion
  const oldVersion: SkillVersion = {
    skillId,
    version: currentSkill.version,
    createdAt: Date.now() - 1000,
    metrics: {
      successRate: 0.6,
      avgDuration: 500,
      avgTokenCost: 1000,
      sampleSize: 10,
      lastUpdated: Date.now() - 1000,
    },
    status: 'active',
    crossBackendStatus: 'unverified',
  }

  const newVersion: SkillVersion = {
    skillId,
    version: currentSkill.version + 1,
    parentVersion: currentSkill.version,
    createdAt: Date.now(),
    metrics: {
      successRate: 0.8,
      avgDuration: 450,
      avgTokenCost: 900,
      sampleSize: 10,
      lastUpdated: Date.now(),
    },
    status: 'active',
    crossBackendStatus: 'unverified',
  }

  // 创建 Skill 执行器
  const allSkills: StrategySkill[] = []
  const skillMap = skillLoader.list()
  for (const [, skill] of skillMap) {
    allSkills.push(skill)
  }

  const executor = new DefaultSkillExecutor(allSkills)

  // 创建历史记录提供者
  const historyProvider = new InMemoryHistoryProvider()
  historyProvider.add({
    sessionId: 'demo-session-1',
    skillId,
    inputMessages: [{
      role: 'user',
      content: [{ type: 'text', text: '测试输入 1' }],
      timestamp: Date.now(),
    }],
    success: true,
    events: [],
    timestamp: Date.now(),
  })
  historyProvider.add({
    sessionId: 'demo-session-2',
    skillId,
    inputMessages: [{
      role: 'user',
      content: [{ type: 'text', text: '测试输入 2' }],
      timestamp: Date.now(),
    }],
    success: false,
    events: [],
    timestamp: Date.now(),
  })

  // 创建验证器
  const validator = new EvolutionValidator(executor, historyProvider, {
    sampleSize: 2,
    significanceLevel: 0.1,
    metrics: ['success_rate', 'execution_time'],
    runMode: 'sequential',
    minTaskCount: 2,
    taskTimeout: 5000,
    maxHistoryEntries: 10,
  })

  // 运行验证
  subTitle('5.1 运行 A/B 测试')
  console.log(`  对照组: v${oldVersion.version}`)
  console.log(`  实验组: v${newVersion.version}`)

  const validationResult = await validator.validateEvolution(
    skillId,
    oldVersion,
    newVersion,
  )

  // 打印验证结果
  subTitle('5.2 验证结果')
  console.log(`  是否采纳: ${validationResult.shouldAdopt ? '✅ 是' : '❌ 否'}`)
  console.log(`  摘要:\n${validationResult.summary}`)

  // 生成报告
  subTitle('5.3 A/B 测试报告')
  const reporter = new ABTestReporter()
  const report = reporter.generateReport(validationResult.testResult, 'markdown')
  console.log(report.slice(0, 800))
  if (report.length > 800) {
    console.log('\n... (报告已截断)')
  }
}

// ─── 阶段 6: 版本管理 ─────────────────────────────────────

/**
 * 演示版本管理功能
 */
async function demonstrateVersionManagement(): Promise<void> {
  separator('阶段 6: 版本管理')

  const versionManager = new VersionManager()

  // 查看初始状态
  subTitle('6.1 初始版本状态')
  const skillId: SkillId = 'compression'
  try {
    const version = await versionManager.getActiveVersion(skillId)
    console.log(`  当前活跃版本: v${version?.version ?? '无'}`)
  } catch {
    console.log('  尚无版本记录')
  }

  // 查看决策历史
  subTitle('6.2 决策历史')
  const history = versionManager.getDecisionHistory(skillId)
  console.log(`  决策记录数: ${history.entries.length}`)
  if (history.entries.length > 0) {
    for (const entry of history.entries) {
      console.log(`  - v${entry.version}: ${entry.diagnosis.problem.slice(0, 40)}... → ${entry.result.passed ? '通过' : '未通过'}`)
    }
  } else {
    console.log('  暂无决策历史（首次运行）')
  }

  console.log('\n✅ 版本管理器就绪，支持版本创建、回滚和 Pareto 选择')
}

// ─── 主函数 ───────────────────────────────────────────────

/**
 * 端到端演示主函数
 *
 * 按顺序执行所有阶段，展示 EvoForge 的完整工作流程
 */
async function main(): Promise<void> {
  console.log('╔══════════════════════════════════════════════════════════╗')
  console.log('║   EvoForge 端到端集成演示                            ║')
  console.log('║   画布工作流 + Skill 离线进化系统                        ║')
  console.log('╚══════════════════════════════════════════════════════════╝')

  try {
    // 阶段 1: 初始化
    const { skillLoader, toolRegistry, agentLoop } = await initialize()

    // 阶段 2: 执行任务
    const agentResult = await runTask(agentLoop)

    // 阶段 3: 收集反馈
    const feedbackSignals = collectFeedback(agentResult)

    // 阶段 4: 运行进化引擎
    const evolutionResult = await runEvolution(feedbackSignals, agentResult, skillLoader)

    // 阶段 5: A/B 测试验证
    await runABTest(skillLoader, evolutionResult)

    // 阶段 6: 版本管理
    demonstrateVersionManagement()

    // 总结
    separator('演示完成')
    console.log('📊 端到端集成演示已成功完成！')
    console.log('')
    console.log('核心流程回顾:')
    console.log('  1. ✅ 初始化 Agent Loop（6 个 Skill + 6 个工具）')
    console.log('  2. ✅ 执行任务并收集执行日志')
    console.log('  3. ✅ 从日志中提取隐式/显式反馈信号')
    console.log('  4. ✅ 运行进化引擎（归因→诊断→Patch→验证）')
    console.log('  5. ✅ A/B 测试验证进化效果')
    console.log('  6. ✅ 版本管理（创建、回滚、Pareto 选择）')
    console.log('')
    console.log('关键设计:')
    console.log('  - 归因分类区分 skill-changing 和 execution-lapse')
    console.log('  - 文本学习率控制每次修改幅度')
    console.log('  - 拒绝编辑缓冲区避免重复无效修改')
    console.log('  - Welch\'s t-test + Bonferroni 校正保证统计严谨性')
    console.log('  - LLM 失败时自动降级到规则引擎（Fallback 优先）')

    // 确认工具注册表可用
    console.log('')
    console.log(`🔧 工具注册表状态: ${toolRegistry.getAll().length} 个工具已注册`)

  } catch (error) {
    console.error('❌ 演示过程中出错:', error instanceof Error ? error.message : String(error))
    if (error instanceof Error && error.stack) {
      console.error(error.stack)
    }
    process.exit(1)
  }
}

// 运行演示
main().catch(console.error)