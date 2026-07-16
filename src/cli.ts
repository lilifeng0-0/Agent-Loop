/**
 * evo-forge CLI 入口
 *
 * CLI output: intentionally using console.log for user-facing command-line
 * output. This is a CLI tool, not a library module — console.log is the
 * correct output mechanism for terminal user interaction.
 *
 * 提供命令行接口，支持：
 * - evo-forge run "任务描述"  — 运行 Agent Loop
 * - evo-forge evolve <skillId> — 对指定 Skill 运行进化
 * - evo-forge test <skillId>  — 对指定 Skill 运行 A/B 测试
 * - evo-forge list            — 列出所有 Skill 及版本
 * - evo-forge snapshot sync   — 同步项目画像(Snapshot.md)
 * - evo-forge snapshot validate — 校验项目画像与实际状态
 *
 * @module cli
 */

import 'dotenv/config'
import * as path from 'node:path'
import * as fs from 'node:fs/promises'
import { AgentLoop } from './engine/agent-loop.js'
import { SkillLoader } from './engine/skill-loader.js'
import { ToolRegistry } from './tools/registry.js'
import { FeedbackCollector } from './evolution/feedback/feedback-collector.js'
import { EvolutionOrchestrator } from './evolution/evolution-orchestrator.js'
import { VersionManager } from './evolution/version/manager.js'
import { DefaultSkillExecutor } from './ab-test/runner.js'
import { EvolutionValidator, InMemoryHistoryProvider } from './ab-test/evolution-validator.js'
import { ABTestReporter } from './ab-test/reporter.js'
import type { SkillId } from './types/skill.js'
import type { Message } from './types/message.js'
import { createLogger } from './utils/logger.js'
import { SnapshotScanner } from './context/snapshot-scanner.js'
import { generate as snapshotGenerate } from './context/snapshot-generator.js'
import { SnapshotValidator } from './context/snapshot-validator.js'

const logger = createLogger('CLI')

// ─── 命令处理 ─────────────────────────────────────────────

/**
 * 运行 Agent Loop
 *
 * 执行一个任务，使用真实 LLM
 */
async function runCommand(task: string, options: Record<string, string>): Promise<void> {
  console.log(`🚀 运行任务: "${task}"\n`)

  // 初始化组件
  const skillLoader = new SkillLoader(options.skillsDir)
  await skillLoader.loadAll()

  const toolRegistry = new ToolRegistry()
  toolRegistry.registerDefaults()

  // 创建 Agent Loop
  const agentLoop = new AgentLoop({
    modelConfig: {
      model: options.model ?? '',
      maxTokens: parseInt(options.maxTokens ?? '4096', 10),
    },
    workingDirectory: options.workDir ?? process.cwd(),
    maxIterations: parseInt(options.maxIterations ?? '10', 10),

  })

  // 构建用户消息
  const userMessage: Message = {
    role: 'user',
    content: [{ type: 'text', text: task }],
    timestamp: Date.now(),
  }

  // 运行
  const result = await agentLoop.run([userMessage])

  // 输出结果
  console.log('\n📋 执行结果:')
  console.log(`  完成: ${result.completed ? '是' : '否'}`)
  console.log(`  停止原因: ${result.stopReason}`)
  console.log(`  迭代次数: ${result.iterations}`)
  console.log(`  消息数量: ${result.messages.length}`)
  console.log(`  Token 使用: ${result.totalUsage.totalTokens}`)

  // 收集反馈
  const feedbackCollector = new FeedbackCollector()
  const signals = feedbackCollector.collectFromLogs(result.logger.getEvents())

  if (signals.length > 0) {
    console.log(`\n📊 反馈信号: ${signals.length} 个`)
    for (const signal of signals) {
      console.log(`  - [${signal.type}] 置信度: ${signal.confidence.toFixed(2)}`)
    }
  }
}

/**
 * 对指定 Skill 运行进化
 *
 * 执行完整的进化管线：归因→诊断→Patch→验证
 */
async function evolveCommand(skillId: string, options: Record<string, string>): Promise<void> {
  const validIds: SkillId[] = [
    'compression', 'error-recovery', 'tool-execution',
    'system-prompt', 'permission', 'message-postprocess',
  ]

  if (!validIds.includes(skillId as SkillId)) {
    console.error(`❌ 无效的 Skill ID: "${skillId}"`)
    console.log(`有效的 Skill ID: ${validIds.join(', ')}`)
    process.exit(1)
  }

  console.log(`🧬 对 Skill "${skillId}" 运行进化\n`)

  // 初始化
  const skillLoader = new SkillLoader(options.skillsDir)
  await skillLoader.loadAll()

  // 模拟反馈信号（实际场景从执行日志中收集）
  const feedbackCollector = new FeedbackCollector()

  // 添加模拟的负反馈
  feedbackCollector.addExplicit({
    type: 'excessive-retries',
    source: 'explicit',
    signal: 'excessive-retries',
    confidence: 0.8,
    relatedSkillIds: [skillId as SkillId],
    context: {
      sessionId: 'cli-session',
      turnIndex: 1,
      evidence: 'CLI 触发的进化：检测到 Skill 执行效率问题',
    },
  })

  const signals = feedbackCollector.getAll()
  console.log(`📊 反馈信号: ${signals.length} 个`)

  // 创建进化引擎
  const mode = (options.mode ?? 'rule') as 'rule' | 'llm' | 'hybrid'
  const orchestrator = new EvolutionOrchestrator({
    mode,
    learningRate: parseFloat(options.learningRate ?? '0.3'),
  })

  console.log(`🔧 进化模式: ${mode}`)

  // 运行进化
  const result = await orchestrator.evolve(
    skillId as SkillId,
    signals,
    [], // 无执行日志（CLI 模式）
    skillLoader,
  )

  // 输出结果
  console.log('\n📋 进化结果:')
  console.log(`  触发进化: ${result.evolved ? '是' : '否'}`)
  console.log(`  归因结果: ${result.attributions.length} 个`)
  console.log(`  诊断结果: ${result.diagnoses.length} 个`)
  console.log(`  Patch 数量: ${result.patches.length} 个`)
  console.log(`  验证结果: ${result.validations.length} 个`)

  if (result.attributions.length > 0) {
    console.log('\n📊 归因分类:')
    for (const attr of result.attributions) {
      console.log(`  - ${attr.type} (置信度: ${attr.confidence.toFixed(2)})`)
      console.log(`    ${attr.reasoning.slice(0, 60)}...`)
    }
  }

  if (result.diagnoses.length > 0) {
    console.log('\n🔍 诊断:')
    for (const diag of result.diagnoses) {
      console.log(`  - [${diag.category}] 严重程度: ${diag.severity}/5`)
      console.log(`    ${diag.suggestedFix.slice(0, 60)}...`)
    }
  }

  if (result.patches.length > 0) {
    console.log('\n🔧 Patch:')
    for (const patch of result.patches) {
      console.log(`  - ${patch.type} (幅度: ${patch.editMagnitude.toFixed(2)})`)
      for (const change of patch.changes) {
        console.log(`    ${change.operation} @ ${change.path.slice(0, 40)}`)
      }
    }
  }

  if (result.validations.length > 0) {
    console.log('\n✅ 验证:')
    for (const v of result.validations) {
      console.log(`  - ${v.passed ? '通过' : '未通过'} (分数: ${v.score.toFixed(2)})`)
    }
  }
}

/**
 * 对指定 Skill 运行 A/B 测试
 */
async function testCommand(skillId: string, options: Record<string, string>): Promise<void> {
  const validIds: SkillId[] = [
    'compression', 'error-recovery', 'tool-execution',
    'system-prompt', 'permission', 'message-postprocess',
  ]

  if (!validIds.includes(skillId as SkillId)) {
    console.error(`❌ 无效的 Skill ID: "${skillId}"`)
    console.log(`有效的 Skill ID: ${validIds.join(', ')}`)
    process.exit(1)
  }

  console.log(`🧪 对 Skill "${skillId}" 运行 A/B 测试\n`)

  // 初始化
  const skillLoader = new SkillLoader(options.skillsDir)
  await skillLoader.loadAll()

  const allSkills: import('./types/skill.js').StrategySkill[] = []
  const skillMap = skillLoader.list()
  for (const [, skill] of skillMap) {
    allSkills.push(skill)
  }

  const executor = new DefaultSkillExecutor(allSkills)
  const historyProvider = new InMemoryHistoryProvider()

  // 添加模拟历史
  historyProvider.add({
    sessionId: 'test-session-1',
    skillId: skillId as SkillId,
    inputMessages: [{
      role: 'user',
      content: [{ type: 'text', text: 'A/B 测试任务 1' }],
      timestamp: Date.now(),
    }],
    success: true,
    events: [],
    timestamp: Date.now(),
  })

  const validator = new EvolutionValidator(executor, historyProvider, {
    sampleSize: 2,
    significanceLevel: parseFloat(options.alpha ?? '0.1'),
    metrics: ['success_rate', 'execution_time'],
    runMode: 'sequential',
    minTaskCount: 2,
    taskTimeout: 5000,
    maxHistoryEntries: 10,
  })

  // 创建版本
  const oldVersion = {
    skillId: skillId as SkillId,
    version: 1,
    createdAt: Date.now() - 1000,
    metrics: { successRate: 0.6, avgDuration: 500, avgTokenCost: 1000, sampleSize: 10, lastUpdated: Date.now() },
    status: 'active' as const,
    crossBackendStatus: 'unverified' as const,
  }
  const newVersion = {
    skillId: skillId as SkillId,
    version: 2,
    parentVersion: 1,
    createdAt: Date.now(),
    metrics: { successRate: 0.8, avgDuration: 450, avgTokenCost: 900, sampleSize: 10, lastUpdated: Date.now() },
    status: 'active' as const,
    crossBackendStatus: 'unverified' as const,
  }

  const result = await validator.validateEvolution(skillId as SkillId, oldVersion, newVersion)

  console.log(`\n📋 测试结果:`)
  console.log(`  是否采纳新版本: ${result.shouldAdopt ? '✅ 是' : '❌ 否'}`)

  // 生成报告
  const reporter = new ABTestReporter()
  const format = options.format ?? 'markdown'
  const report = reporter.generateReport(result.testResult, format as 'markdown' | 'json')
  console.log(`\n${report}`)
}

/**
 * 列出所有 Skill 及版本
 */
async function listCommand(options: Record<string, string>): Promise<void> {
  console.log('📋 Skill 列表\n')

  const skillLoader = new SkillLoader(options.skillsDir)
  await skillLoader.loadAll()

  const skillMap = skillLoader.list()
  const versionManager = new VersionManager()

  for (const [id, skill] of skillMap) {
    console.log(`┌─ ${id} ─────────────────────`)
    console.log(`│ 版本: v${skill.version}`)
    console.log(`│ 描述: ${skill.description.slice(0, 50)}...`)
    console.log(`│ 子资源: ${skill.subResources.length} 个`)

    // 尝试获取版本管理信息
    try {
      const activeVersion = await versionManager.getActiveVersion(id)
      if (activeVersion) {
        console.log(`│ 活跃版本: v${activeVersion.version} (${activeVersion.status})`)
        console.log(`│ 成功率: ${(activeVersion.metrics.successRate * 100).toFixed(1)}%`)
      } else {
        console.log('│ 活跃版本: 无（首次运行）')
      }
    } catch {
      console.log('│ 活跃版本: 无（首次运行）')
    }

    console.log('└────────────────────────────\n')
  }

  console.log(`总计: ${skillMap.size} 个 Skill`)
}

/**
 * Snapshot 同步与校验命令
 *
 * 支持子命令：
 * - sync: 扫描项目并生成/更新 Snapshot.md
 * - validate: 校验 Snapshot.md 与项目实际状态是否一致
 */
async function snapshotCommand(subCommand: string | undefined): Promise<void> {
  const projectRoot = process.cwd()

  switch (subCommand) {
    case 'sync': {
      console.log('🔄 正在同步项目画像...\n')

      try {
        // 1. 创建 SnapshotScanner 实例并扫描
        const scanner = new SnapshotScanner(projectRoot)
        const scanResult = await scanner.scan()

        // 2. 读取现有 Snapshot.md（如果存在）
        const snapshotPath = path.join(projectRoot, 'Snapshot.md')
        let existingContent: string | undefined
        try {
          existingContent = await fs.readFile(snapshotPath, 'utf-8')
        } catch {
          // 文件不存在，首次生成
          existingContent = undefined
        }

        // 3. 调用 SnapshotGenerator.generate() 生成新内容
        const result = snapshotGenerate(scanResult, existingContent)

        // 4. 写入文件
        await fs.writeFile(snapshotPath, result.content, 'utf-8')

        // 5. 输出结果摘要
        console.log('✓ 项目画像已同步')
        console.log(`  - 技能: ${scanResult.skills.length} 个`)
        console.log(`  - 路由: ${scanResult.routes.length} 个`)
        console.log(`  - 组件: ${scanResult.components.length} 个`)
        console.log(`  - Store: ${scanResult.stores.length} 个`)
        console.log(`  - 自动生成区域: ${result.autoGeneratedLines} 行`)
        console.log(`  - 动态区域: ${result.dynamicLines} 行`)

        if (result.isFirstGeneration) {
          console.log('\n💡 首次生成，动态区域为默认模板，可手动编辑')
        }
      } catch (error) {
        console.error('❌ 同步项目画像失败:', error instanceof Error ? error.message : String(error))
        process.exit(1)
      }
      break
    }

    case 'validate': {
      console.log('🔍 正在校验项目画像...\n')

      try {
        // 1. 创建 SnapshotValidator 实例
        const validator = new SnapshotValidator(projectRoot)

        // 2. 调用 validate() 获取校验结果
        const result = await validator.validate()

        // 3. 输出校验报告
        console.log('项目画像校验结果:')
        console.log(`  - 总检查项: ${result.summary.totalChecks}`)
        console.log(`  - 通过: ${result.summary.passed}`)
        console.log(`  - 失败: ${result.summary.failed}`)

        if (result.discrepancies.length > 0) {
          console.log('')
          console.log('❌ 偏差列表:')

          // 按类别分组输出
          const byCategory = new Map<string, typeof result.discrepancies>()
          for (const d of result.discrepancies) {
            const list = byCategory.get(d.category) ?? []
            list.push(d)
            byCategory.set(d.category, list)
          }

          for (const [category, items] of byCategory) {
            for (const item of items) {
              const severity = item.severity === 'error' ? '❌' : '⚠️'
              console.log(`  ${severity} [${category}] ${item.message}`)
              if (item.expected) {
                console.log(`     期望: ${item.expected}`)
              }
              if (item.actual) {
                console.log(`     实际: ${item.actual}`)
              }
            }
          }

          // 4. 如果有 error 级别偏差，以非零退出码退出
          if (!result.valid) {
            process.exit(1)
          }
        } else {
          console.log('\n✅ 项目画像与实际状态完全一致')
        }
      } catch (error) {
        console.error('❌ 校验项目画像失败:', error instanceof Error ? error.message : String(error))
        process.exit(1)
      }
      break
    }

    default:
      console.error('用法: evo-forge snapshot <sync|validate>')
      process.exit(1)
  }
}

// ─── 参数解析 ─────────────────────────────────────────────

/**
 * 解析命令行参数
 *
 * 支持格式: --key value
 */
function parseArgs(args: string[]): {
  command: string
  positional: string[]
  options: Record<string, string>
} {
  const positional: string[] = []
  const options: Record<string, string> = {}

  let i = 0
  while (i < args.length) {
    const arg = args[i]!
    if (arg.startsWith('--')) {
      const key = arg.slice(2)
      const value = args[i + 1]
      if (value && !value.startsWith('--')) {
        options[key] = value
        i += 2
      } else {
        options[key] = 'true'
        i++
      }
    } else {
      positional.push(arg)
      i++
    }
  }

  const command = positional[0] ?? ''
  return { command, positional: positional.slice(1), options }
}

/**
 * 打印帮助信息
 */
function printHelp(): void {
  console.log(`
evo-forge — 画布工作流 + Skill 离线进化系统

用法:
  evo-forge <command> [options]

命令:
  run <任务描述>      运行 Agent Loop 执行任务
  evolve <skillId>    对指定 Skill 运行进化
  test <skillId>      对指定 Skill 运行 A/B 测试
  list                列出所有 Skill 及版本
  snapshot <sync|validate>  同步或校验项目画像(Snapshot.md)

选项:
  --model <model>           LLM 模型名称（必填）
  --maxTokens <number>      最大 token 数 (默认: 4096)
  --maxIterations <number>  最大迭代次数 (默认: 10)
  --workDir <path>          工作目录 (默认: 当前目录)
  --skillsDir <path>        skills/ 目录路径
  --mode <mode>             进化模式: rule/llm/hybrid (默认: rule)
  --learningRate <number>   文本学习率 (默认: 0.3)
  --alpha <number>          显著性水平 (默认: 0.1)
  --format <format>         报告格式: markdown/json (默认: markdown)

示例:
  evo-forge run "请帮我列出所有 TypeScript 文件"
  evo-forge evolve error-recovery --mode rule
  evo-forge test compression --alpha 0.05
  evo-forge list
  evo-forge snapshot sync
  evo-forge snapshot validate
`)
}

// ─── 主入口 ───────────────────────────────────────────────

async function main(): Promise<void> {
  const args = process.argv.slice(2)

  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
    printHelp()
    process.exit(0)
  }

  const { command, positional, options } = parseArgs(args)

  try {
    switch (command) {
      case 'run': {
        const task = positional.join(' ')
        if (!task) {
          console.error('❌ 请提供任务描述')
          console.log('用法: evo-forge run "任务描述"')
          process.exit(1)
        }
        await runCommand(task, options)
        break
      }

      case 'evolve': {
        const skillId = positional[0]
        if (!skillId) {
          console.error('❌ 请提供 Skill ID')
          console.log('用法: evo-forge evolve <skillId>')
          process.exit(1)
        }
        await evolveCommand(skillId, options)
        break
      }

      case 'test': {
        const skillId = positional[0]
        if (!skillId) {
          console.error('❌ 请提供 Skill ID')
          console.log('用法: evo-forge test <skillId>')
          process.exit(1)
        }
        await testCommand(skillId, options)
        break
      }

      case 'list': {
        await listCommand(options)
        break
      }

      case 'snapshot': {
        const subCommand = positional[0]
        await snapshotCommand(subCommand)
        break
      }

      default:
        console.error(`❌ 未知命令: "${command}"`)
        printHelp()
        process.exit(1)
    }
  } catch (error) {
    logger.error('执行出错', { error: error instanceof Error ? error.message : String(error) })
    process.exit(1)
  }
}

main().catch((error) => logger.error('未捕获异常', { error: error instanceof Error ? error.message : String(error) }))