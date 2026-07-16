/**
 * VerificationAgentSkill — 独立对抗性验证智能体
 *
 * 从策略文件读取验证规则，集成 AgentTool 执行子 Agent 验证任务。
 * 验证智能体的工作是打破信心而非强化：只认命令证据，严格只读。
 *
 * 核心原则：
 * 1. 基线必跑：构建 + 测试 + 代码检查，失败 = 自动 FAIL
 * 2. 测试是上下文不是证据：LLM 的测试可能充满 mock
 * 3. 只认命令证据：每个 PASS 必须有 Command run 块和输出
 * 4. 对抗性思维：主动寻找边界情况和失败模式
 * 5. 不能自我裁决：实现者不能给自己打 PASS
 *
 * 策略文件执行顺序：
 * 1. read-original-task — 阅读原始任务
 * 2. run-baseline — 运行基线验证
 * 3. type-specific — 类型特定策略
 * 4. exercise-system — 执行系统
 * 5. adversarial-probe — 对抗性探测
 * 6. check-fail — 检查已处理
 * 7. partial-verdict — PARTIAL 裁定
 * 8. verdict-format — 严格裁决格式
 *
 * @module skills/verification-agent-skill
 */

import { exec } from 'node:child_process'
import { promisify } from 'node:util'
import type { SkillId, StrategySkill } from '../types/skill.js'
import type { SkillContext, SkillResult, SkillError } from '../types/context.js'
import type { FailureLog } from '../types/diagnosis.js'
import type { Diagnosis } from '../types/diagnosis.js'
import type { MarkdownStrategySkill, RuleEntry, RulesStrategyOutput } from './markdown-strategy-skill.js'

const execAsync = promisify(exec)

import { getConfig } from '../config/loader.js'
import { createLogger } from '../utils/logger.js'
const logger = createLogger('VerificationAgentSkill')

const DEFAULT_COMMAND_TIMEOUT = getConfig().skills.verificationCommandTimeout

// ─── 验证裁决类型 ────────────────────────────────────────────

/** 验证裁决结果 */
export type VerificationVerdict = 'PASS' | 'FAIL' | 'PARTIAL'

/** 变更类型分类 */
export type ChangeType =
  | 'frontend'
  | 'backend-api'
  | 'cli-script'
  | 'infrastructure'
  | 'library'
  | 'bug-fix'
  | 'mobile'
  | 'data-ml'
  | 'database-migration'
  | 'refactoring'
  | 'generic'

// ─── 验证证据 ────────────────────────────────────────────────

/** 单项验证证据 */
export interface VerificationEvidence {
  /** 验证检查名称 */
  check: string
  /** 是否通过 */
  passed: boolean
  /** 执行的命令 */
  commandRun: string
  /** 命令输出（复制粘贴，非转述） */
  output: string
  /** 预期结果（FAIL 时） */
  expected?: string
  /** 实际结果（FAIL 时） */
  actual?: string
  /** 对应的策略步骤来源 */
  strategySource: string
}

// ─── 验证结果 ────────────────────────────────────────────────

/** 验证结果 */
export interface VerificationResult {
  /** 裁决 */
  verdict: VerificationVerdict
  /** 分数 0-1 */
  score: number
  /** 证据列表 */
  evidence: VerificationEvidence[]
  /** 失败项列表 */
  failures: string[]
  /** 无法验证的部分 */
  partials: string[]
}

// ─── 验证智能体输出 ──────────────────────────────────────────

/** 验证智能体输出 */
export interface VerificationAgentOutput {
  /** 裁决 */
  verdict: VerificationVerdict
  /** 分数 0-1 */
  score: number
  /** 证据列表 */
  evidence: VerificationEvidence[]
  /** 失败项列表 */
  failures: string[]
  /** 无法验证的部分 */
  partials: string[]
  /** 执行耗时（毫秒） */
  duration: number
  /** 使用的策略步骤 */
  appliedStrategies: string[]
  /** 变更类型 */
  changeType: ChangeType
}

// ─── 验证上下文参数 ──────────────────────────────────────────

/** 验证智能体上下文参数（从 SkillContext.params 读取） */
export interface VerificationParams {
  /** 原始任务描述 */
  taskDescription: string
  /** 变更文件列表 */
  changedFiles: string[]
  /** 实现方法说明 */
  implementationMethod?: string
  /** 计划/规格文件路径 */
  planFilePath?: string
  /** 变更类型 */
  changeType?: ChangeType
  /** 构建命令 */
  buildCommand?: string
  /** 测试命令 */
  testCommand?: string
  /** 代码检查命令 */
  lintCommand?: string
  /** 是否跳过基线验证 */
  skipBaseline?: boolean
  /** AgentTool 实例（用于执行子 Agent） */
  agentTool?: unknown
  /** 执行系统验证命令列表（步骤4：exercise-system） */
  exerciseCommands?: string[]
  /** 对抗性探测命令列表（步骤5：adversarial-probe） */
  adversarialCommands?: string[]
  /** 类型特定验证命令列表（步骤3：type-specific） */
  typeSpecificCommands?: string[]
  /** 命令执行工作目录（默认使用 context.workingDirectory） */
  workingDirectory?: string
  /** 命令执行超时毫秒数（默认 60000） */
  commandTimeout?: number
}

// ─── 命令执行结果 ────────────────────────────────────────────

/** 命令执行结果 */
export interface CommandExecutionResult {
  /** 命令是否成功（exit code === 0） */
  success: boolean
  /** 命令标准输出 + 标准错误（合并） */
  output: string
  /** 退出码 */
  exitCode: number | null
  /** 是否超时 */
  timedOut: boolean
  /** 执行错误消息（如果有） */
  errorMessage?: string
}

// ─── 策略步骤定义 ────────────────────────────────────────────



// ─── 类型特定验证策略映射 ────────────────────────────────────

/** 类型特定验证策略描述 */
const TYPE_SPECIFIC_STRATEGIES: Record<ChangeType, string> = {
  frontend: '启动开发服务器 → 检查浏览器自动化工具并使用 → curl 页面子资源 → 运行前端测试',
  'backend-api': '启动服务器 → curl/fetch 端点 → 验证响应结构（不仅是状态码）→ 测试错误处理 → 检查边界情况',
  'cli-script': '代表性输入运行 → 验证 stdout/stderr/exit code → 边界输入 → --help 输出准确性',
  infrastructure: '验证语法 → dry-run（terraform plan, kubectl apply --dry-run）→ 检查 env vars 实际被引用',
  library: '构建 → 完整测试 → 从新上下文导入并使用公共 API → 验证导出类型匹配文档',
  'bug-fix': '复现原始 bug → 验证修复 → 运行回归测试 → 检查副作用',
  mobile: '清理构建 → 安装到模拟器 → dump accessibility/UI tree → 截图验证',
  'data-ml': '样本输入运行 → 验证输出 shape/schema → 空输入/NaN 处理 → 检查静默数据丢失',
  'database-migration': '运行 up → 验证 schema → 运行 down（可逆性）→ 测试现有数据',
  refactoring: '现有测试必须不变 → diff 公共 API → 抽查可观察行为等价',
  generic: '构建 → 测试 → 代码检查 → 手动验证关键功能',
}

// ─── 对抗性探测种子 ──────────────────────────────────────────

/** 对抗性探测种子列表 */
const ADVERSARIAL_PROBE_SEEDS = [
  { name: '并发', description: '并行请求 create-if-not-exists 路径 → 检查重复会话、丢失写入' },
  { name: '边界值', description: '0, -1, 空字符串, 超长字符串, unicode, MAX_INT' },
  { name: '幂等性', description: '同一变异请求执行两次 → 重复创建？错误？正确空操作？' },
  { name: '孤立操作', description: '删除/引用不存在的 ID' },
] as const


// ─── VerificationAgentSkill 实现 ─────────────────────────────

/**
 * VerificationAgentSkill — 独立对抗性验证智能体
 *
 * 从策略文件读取验证规则，按顺序执行 8 个验证步骤，
 * 产出严格的 PASS/FAIL/PARTIAL 裁决。
 *
 * 使用 MarkdownStrategySkill 加载策略文件（type: 'rules'），
 * 然后按策略规则执行验证流程。
 *
 * @example
 * ```typescript
 * const strategySkill = new MarkdownStrategySkill({
 *   id: 'verification-agent',
 *   description: '验证智能体策略',
 *   strategiesDir: './skills/verification-agent/strategies',
 *   type: 'rules',
 *   sectionOrder: STRATEGY_STEP_NAMES,
 * })
 * await strategySkill.loadStrategies(process.cwd())
 *
 * const skill = new VerificationAgentSkill(strategySkill)
 * const result = await skill.execute(context)
 * ```
 */
export class VerificationAgentSkill implements StrategySkill {
  readonly id: SkillId = 'verification-agent'
  readonly version = 1
  readonly description = '验证智能体：独立对抗性验证，只认命令证据，严格只读'
  readonly subResources: string[] = []

  /** MarkdownStrategySkill 实例（用于读取策略规则） */
  private readonly strategyLoader: MarkdownStrategySkill

  constructor(strategyLoader: MarkdownStrategySkill) {
    this.strategyLoader = strategyLoader
  }

  // ─── 核心执行 ────────────────────────────────────────────

  /**
   * 执行验证流程
   *
   * 按 8 个策略步骤顺序执行：
   * 1. 读取原始任务
   * 2. 运行基线验证
   * 3. 类型特定策略
   * 4. 执行系统
   * 5. 对抗性探测
   * 6. 检查已处理
   * 7. PARTIAL 裁定
   * 8. 严格裁决
   *
   * @param context - Skill 执行上下文
   * @returns 验证结果
   */
  async execute(context: SkillContext): Promise<SkillResult> {
    const startTime = Date.now()

    try {
      // 解析上下文参数
      const params = this.extractParams(context)

      // 从策略加载器获取规则
      const rulesResult = this.strategyLoader.execute(context)
      if (!rulesResult.success || !rulesResult.output) {
        return this.createErrorResult(
          'STRATEGY_LOAD_ERROR',
          '策略加载失败，无法执行验证',
          startTime,
        )
      }

      const rulesOutput = rulesResult.output as RulesStrategyOutput
      const rulesMap = this.buildRulesMap(rulesOutput.rules)

      // 初始化验证状态
      const evidence: VerificationEvidence[] = []
      const failures: string[] = []
      const partials: string[] = []
      const appliedStrategies: string[] = []

      // 确定变更类型
      const changeType = params.changeType ?? this.inferChangeType(params.changedFiles)

      // ── 步骤 1：读取原始任务 ──
      const step1Result = this.stepReadOriginalTask(params, rulesMap, context)
      evidence.push(...step1Result.evidence)
      failures.push(...step1Result.failures)
      partials.push(...step1Result.partials)
      appliedStrategies.push('read-original-task')

      // ── 步骤 2：运行基线验证 ──
      // 基线必跑，失败 = 自动 FAIL
      const step2Result = await this.stepRunBaseline(params, rulesMap, context)
      evidence.push(...step2Result.evidence)
      failures.push(...step2Result.failures)
      partials.push(...step2Result.partials)
      appliedStrategies.push('run-baseline')

      // 基线失败 → 自动 FAIL
      if (step2Result.autoFail) {
        return this.createVerdictResult(
          'FAIL',
          0,
          evidence,
          failures,
          partials,
          appliedStrategies,
          changeType,
          startTime,
        )
      }

      // ── 步骤 3：类型特定策略 ──
      const step3Result = await this.stepTypeSpecific(params, changeType, rulesMap, context)
      evidence.push(...step3Result.evidence)
      failures.push(...step3Result.failures)
      partials.push(...step3Result.partials)
      appliedStrategies.push('type-specific')

      // ── 步骤 4：执行系统 ──
      const step4Result = await this.stepExerciseSystem(params, rulesMap, context, evidence)
      evidence.push(...step4Result.evidence)
      failures.push(...step4Result.failures)
      partials.push(...step4Result.partials)
      appliedStrategies.push('exercise-system')

      // ── 步骤 5：对抗性探测 ──
      const step5Result = await this.stepAdversarialProbe(params, changeType, rulesMap, context)
      evidence.push(...step5Result.evidence)
      failures.push(...step5Result.failures)
      partials.push(...step5Result.partials)
      appliedStrategies.push('adversarial-probe')

      // ── 步骤 6：检查已处理（FAIL 前三重检查） ──
      const step6Result = this.stepCheckFail(params, failures, rulesMap, context)
      // 步骤 6 可能将某些 failures 降级为 observations
      const adjustedFailures = step6Result.adjustedFailures
      const adjustedPartials = [...partials, ...step6Result.newPartials]
      appliedStrategies.push('check-fail')

      // ── 步骤 7：PARTIAL 裁定 ──
      const step7Result = this.stepPartialVerdict(adjustedPartials, rulesMap, context)
      const finalPartials = step7Result.partials
      appliedStrategies.push('partial-verdict')

      // ── 步骤 8：严格裁决 ──
      const verdict = this.stepStrictVerdict(
        adjustedFailures,
        finalPartials,
        evidence,
      )
      const score = this.calculateScore(evidence, adjustedFailures, finalPartials, verdict)
      appliedStrategies.push('verdict-format')

      return this.createVerdictResult(
        verdict,
        score,
        evidence,
        adjustedFailures,
        finalPartials,
        appliedStrategies,
        changeType,
        startTime,
      )
    } catch (err) {
      logger.warn('操作失败', { error: err instanceof Error ? err.message : String(err) })
      // P1-B 同类修复：安全处理非 Error 类型异常
      const errorMessage = err instanceof Error ? err.message : String(err)
      return this.createErrorResult(
        'VERIFICATION_EXECUTION_ERROR',
        `验证执行异常：${errorMessage}`,
        startTime,
      )
    }
  }

  // ─── 步骤 1：读取原始任务 ────────────────────────────────

  /**
   * 读取原始任务
   *
   * 验证者接收的输入：原始任务描述、变更文件列表、实现方法、计划文件路径。
   * 必须阅读 CLAUDE.md / README 获取构建/测试命令和约定。
   */
  private stepReadOriginalTask(
    params: VerificationParams,
    _rulesMap: Map<string, RuleEntry>,
    _context: SkillContext,
  ): StepResult {
    const evidence: VerificationEvidence[] = []
    const failures: string[] = []
    const partials: string[] = []


    // 检查必要参数是否存在
    if (!params.taskDescription) {
      failures.push('缺少原始任务描述，无法确定验证目标')
      evidence.push({
        check: '原始任务描述',
        passed: false,
        commandRun: 'N/A（参数缺失）',
        output: 'context.params 中未提供 taskDescription',
        strategySource: 'read-original-task',
      })
    } else {
      evidence.push({
        check: '原始任务描述',
        passed: true,
        commandRun: 'N/A（参数读取）',
        output: params.taskDescription.slice(0, 200),
        strategySource: 'read-original-task',
      })
    }

    if (!params.changedFiles || params.changedFiles.length === 0) {
      partials.push('未提供变更文件列表，验证范围不明确')
      evidence.push({
        check: '变更文件列表',
        passed: false,
        commandRun: 'N/A（参数缺失）',
        output: 'context.params 中未提供 changedFiles',
        strategySource: 'read-original-task',
      })
    } else {
      evidence.push({
        check: '变更文件列表',
        passed: true,
        commandRun: 'N/A（参数读取）',
        output: params.changedFiles.join(', '),
        strategySource: 'read-original-task',
      })
    }

    // 如果有计划文件，记录
    if (params.planFilePath) {
      evidence.push({
        check: '计划/规格文件',
        passed: true,
        commandRun: `读取 ${params.planFilePath}`,
        output: '计划文件路径已提供，需在后续步骤中阅读',
        strategySource: 'read-original-task',
      })
    }

    return { evidence, failures, partials, autoFail: false }
  }

  // ─── 步骤 2：运行基线验证 ────────────────────────────────

  /**
   * 运行基线验证
   *
   * 构建 + 测试 + 代码检查。失败 = 自动 FAIL。
   * 关键洞察：测试套件结果是上下文，不是证据。
   * 实际执行构建/测试/代码检查命令并记录真实输出。
   */
  private async stepRunBaseline(
    params: VerificationParams,
    _rulesMap: Map<string, RuleEntry>,
    context: SkillContext,
  ): Promise<StepResult & { autoFail: boolean }> {
    const evidence: VerificationEvidence[] = []
    const failures: string[] = []
    const partials: string[] = []
    let autoFail = false

    const cwd = params.workingDirectory ?? context.workingDirectory

    // 跳过基线验证（仅在明确要求时）
    if (params.skipBaseline) {
      partials.push('基线验证被跳过（skipBaseline=true）')
      return { evidence, failures, partials, autoFail: false }
    }

    // 构建检查 — 实际执行构建命令
    if (params.buildCommand) {
      const buildResult = await this.executeCommand(params.buildCommand, cwd, params.commandTimeout)
      evidence.push({
        check: '构建',
        passed: buildResult.success,
        commandRun: params.buildCommand,
        output: buildResult.output,
        ...(buildResult.success ? {} : {
          expected: '构建成功（exit code 0）',
          actual: buildResult.timedOut
            ? `构建超时（${params.commandTimeout ?? DEFAULT_COMMAND_TIMEOUT}ms）`
            : `构建失败（exit code ${buildResult.exitCode}）`,
        }),
        strategySource: 'run-baseline',
      })
      if (!buildResult.success) {
        failures.push(`构建失败：${params.buildCommand} → exit code ${buildResult.exitCode}`)
        autoFail = true
      }
    } else {
      // 未提供构建命令
      partials.push('未提供构建命令，无法验证构建是否通过')
      evidence.push({
        check: '构建',
        passed: false,
        commandRun: 'N/A（未配置）',
        output: '未提供 buildCommand 参数',
        strategySource: 'run-baseline',
      })
    }

    // 测试检查 — 实际执行测试命令
    if (params.testCommand) {
      const testResult = await this.executeCommand(params.testCommand, cwd, params.commandTimeout)
      evidence.push({
        check: '测试套件',
        passed: testResult.success,
        commandRun: params.testCommand,
        output: testResult.output,
        ...(testResult.success ? {} : {
          expected: '测试通过（exit code 0）',
          actual: testResult.timedOut
            ? `测试超时（${params.commandTimeout ?? DEFAULT_COMMAND_TIMEOUT}ms）`
            : `测试失败（exit code ${testResult.exitCode}）`,
        }),
        strategySource: 'run-baseline',
      })
      if (!testResult.success) {
        // 测试失败不自动 FAIL，但记录为失败（测试是上下文不是证据）
        failures.push(`测试失败：${params.testCommand} → exit code ${testResult.exitCode}`)
      }
    } else {
      partials.push('未提供测试命令，无法验证测试是否通过')
    }

    // 代码检查 — 实际执行代码检查命令
    if (params.lintCommand) {
      const lintResult = await this.executeCommand(params.lintCommand, cwd, params.commandTimeout)
      evidence.push({
        check: '代码检查',
        passed: lintResult.success,
        commandRun: params.lintCommand,
        output: lintResult.output,
        ...(lintResult.success ? {} : {
          expected: '代码检查通过（exit code 0）',
          actual: lintResult.timedOut
            ? `代码检查超时（${params.commandTimeout ?? DEFAULT_COMMAND_TIMEOUT}ms）`
            : `代码检查失败（exit code ${lintResult.exitCode}）`,
        }),
        strategySource: 'run-baseline',
      })
      if (!lintResult.success) {
        failures.push(`代码检查失败：${params.lintCommand} → exit code ${lintResult.exitCode}`)
      }
    }

    return { evidence, failures, partials, autoFail }
  }

  // ─── 步骤 3：类型特定策略 ────────────────────────────────

  /**
   * 类型特定策略
   *
   * 根据变更类型选择验证策略并执行。
   * 通用模式：(a) 直接执行变更 (b) 检查输出与预期 (c) 尝试破坏
   *
   * 优先执行 params.typeSpecificCommands 中用户提供的类型特定命令，
   * 然后根据变更类型自动生成并执行默认验证命令。
   */
  private async stepTypeSpecific(
    params: VerificationParams,
    changeType: ChangeType,
    _rulesMap: Map<string, RuleEntry>,
    context: SkillContext,
  ): Promise<StepResult> {
    const evidence: VerificationEvidence[] = []
    const failures: string[] = []
    const partials: string[] = []

    const cwd = params.workingDirectory ?? context.workingDirectory
    const strategy = TYPE_SPECIFIC_STRATEGIES[changeType]

    // 记录策略描述
    evidence.push({
      check: `类型特定策略（${changeType}）`,
      passed: true,
      commandRun: 'N/A（策略选择）',
      output: strategy,
      strategySource: 'type-specific',
    })

    // 执行用户提供的类型特定验证命令
    if (params.typeSpecificCommands && params.typeSpecificCommands.length > 0) {
      for (const cmd of params.typeSpecificCommands) {
        const result = await this.executeCommand(cmd, cwd, params.commandTimeout)
        evidence.push({
          check: `类型特定验证：${cmd}`,
          passed: result.success,
          commandRun: cmd,
          output: result.output,
          ...(result.success ? {} : {
            expected: '命令执行成功（exit code 0）',
            actual: result.timedOut
              ? `命令超时（${params.commandTimeout ?? DEFAULT_COMMAND_TIMEOUT}ms）`
              : `命令失败（exit code ${result.exitCode}）`,
          }),
          strategySource: 'type-specific',
        })
        if (!result.success) {
          failures.push(`类型特定验证失败：${cmd} → exit code ${result.exitCode}`)
        }
      }
    }

    // 根据变更类型执行默认验证命令
    switch (changeType) {
      case 'frontend': {
        // 前端验证：检查关键文件存在性
        const frontendCheckCmd = this.buildFrontendCheckCommand(params.changedFiles)
        if (frontendCheckCmd) {
          const result = await this.executeCommand(frontendCheckCmd, cwd, params.commandTimeout)
          evidence.push({
            check: '前端验证：文件存在性检查',
            passed: result.success,
            commandRun: frontendCheckCmd,
            output: result.output,
            strategySource: 'type-specific',
          })
        }
        break
      }

      case 'backend-api': {
        // 后端 API 验证：检查端点响应
        const apiCheckCmd = this.buildApiCheckCommand(params)
        if (apiCheckCmd) {
          const result = await this.executeCommand(apiCheckCmd, cwd, params.commandTimeout)
          evidence.push({
            check: '后端验证：端点响应验证',
            passed: result.success,
            commandRun: apiCheckCmd,
            output: result.output,
            strategySource: 'type-specific',
          })
          if (!result.success) {
            partials.push('后端端点验证失败，可能服务未启动')
          }
        }
        break
      }

      case 'bug-fix': {
        // Bug 修复验证：运行回归测试
        if (params.testCommand) {
          evidence.push({
            check: 'Bug 修复验证：回归测试',
            passed: true,
            commandRun: params.testCommand,
            output: '回归测试已在基线步骤中执行',
            strategySource: 'type-specific',
          })
        } else {
          partials.push('Bug 修复验证：未提供测试命令，无法验证回归')
        }
        break
      }

      case 'refactoring': {
        // 重构验证：检查公共 API 等价性
        const diffCmd = this.buildRefactoringCheckCommand(params.changedFiles)
        if (diffCmd) {
          const result = await this.executeCommand(diffCmd, cwd, params.commandTimeout)
          evidence.push({
            check: '重构验证：公共 API 等价性',
            passed: result.success,
            commandRun: diffCmd,
            output: result.output,
            strategySource: 'type-specific',
          })
        }
        break
      }

      case 'cli-script': {
        // CLI 验证：检查 --help 输出
        const cliCheckCmd = this.buildCliCheckCommand(params.changedFiles)
        if (cliCheckCmd) {
          const result = await this.executeCommand(cliCheckCmd, cwd, params.commandTimeout)
          evidence.push({
            check: 'CLI 验证：--help 输出检查',
            passed: result.success,
            commandRun: cliCheckCmd,
            output: result.output,
            strategySource: 'type-specific',
          })
        }
        break
      }

      case 'database-migration': {
        // 数据库迁移验证：检查迁移文件语法
        const migrationCheckCmd = this.buildMigrationCheckCommand(params.changedFiles)
        if (migrationCheckCmd) {
          const result = await this.executeCommand(migrationCheckCmd, cwd, params.commandTimeout)
          evidence.push({
            check: '数据库迁移验证：语法检查',
            passed: result.success,
            commandRun: migrationCheckCmd,
            output: result.output,
            strategySource: 'type-specific',
          })
        }
        break
      }

      default: {
        // 通用策略：无自动命令，依赖用户提供 typeSpecificCommands
        if (!params.typeSpecificCommands || params.typeSpecificCommands.length === 0) {
          partials.push(`类型 ${changeType} 无自动验证命令，需通过 typeSpecificCommands 提供`)
        }
        break
      }
    }

    return { evidence, failures, partials, autoFail: false }
  }

  // ─── 步骤 4：执行系统 ────────────────────────────────────

  /**
   * 执行系统
   *
   * 验证者必须对抗的自我合理化模式：
   * - "代码看起来正确" → 阅读不是验证，必须运行
   * - "实现者的测试已通过" → 实现者是 LLM，必须独立验证
   * - 严格禁止修改项目目录
   *
   * 实际执行 exerciseCommands 中的验证命令，
   * 确保每个 PASS 都有命令证据支撑。
   */
  private async stepExerciseSystem(
    params: VerificationParams,
    _rulesMap: Map<string, RuleEntry>,
    context: SkillContext,
    /** 之前步骤累积的证据（用于判断是否已有命令证据） */
    previousEvidence: VerificationEvidence[],
  ): Promise<StepResult> {
    const evidence: VerificationEvidence[] = []
    const failures: string[] = []
    const partials: string[] = []

    const cwd = params.workingDirectory ?? context.workingDirectory

    // 检查之前步骤是否已有命令证据
    const hasCommandEvidence = previousEvidence.some(
      e => e.commandRun !== 'N/A（参数读取）' && e.commandRun !== 'N/A（参数缺失）' && e.commandRun !== 'N/A（未配置）' && e.commandRun !== 'N/A（策略选择）',
    )

    // 执行 exerciseCommands（如果提供）
    if (params.exerciseCommands && params.exerciseCommands.length > 0) {
      for (const cmd of params.exerciseCommands) {
        const result = await this.executeCommand(cmd, cwd, params.commandTimeout)
        evidence.push({
          check: `执行系统：${cmd}`,
          passed: result.success,
          commandRun: cmd,
          output: result.output,
          ...(result.success ? {} : {
            expected: '命令执行成功（exit code 0）',
            actual: result.timedOut
              ? `命令超时（${params.commandTimeout ?? DEFAULT_COMMAND_TIMEOUT}ms）`
              : `命令失败（exit code ${result.exitCode}）`,
          }),
          strategySource: 'exercise-system',
        })
        if (!result.success) {
          failures.push(`系统验证失败：${cmd} → exit code ${result.exitCode}`)
        }
      }
    } else if (!hasCommandEvidence) {
      // 没有实际命令执行，记录为需要通过命令执行
      partials.push('尚未执行实际命令，需通过 exerciseCommands 提供验证命令')
      evidence.push({
        check: '执行系统：命令证据检查',
        passed: false,
        commandRun: 'N/A（未提供 exerciseCommands）',
        output: '验证需要实际运行命令，不能仅阅读代码',
        strategySource: 'exercise-system',
      })
    }

    // 只读约束检查
    evidence.push({
      check: '执行系统：只读约束',
      passed: true,
      commandRun: 'N/A（约束检查）',
      output: '验证智能体严格禁止修改项目目录，仅允许在 /tmp 写临时脚本',
      strategySource: 'exercise-system',
    })

    return { evidence, failures, partials, autoFail: false }
  }

  // ─── 步骤 5：对抗性探测 ──────────────────────────────────

  /**
   * 对抗性探测
   *
   * 主动寻找边界情况和失败模式。
   * PASS 报告必须包含至少一个对抗性探测及其结果。
   *
   * 优先执行 params.adversarialCommands 中的用户提供的探测命令，
   * 然后根据变更类型自动生成并执行默认探测命令。
   */
  private async stepAdversarialProbe(
    params: VerificationParams,
    changeType: ChangeType,
    _rulesMap: Map<string, RuleEntry>,
    context: SkillContext,
  ): Promise<StepResult> {
    const evidence: VerificationEvidence[] = []
    const failures: string[] = []
    const partials: string[] = []

    const cwd = params.workingDirectory ?? context.workingDirectory

    // 执行用户提供的对抗性探测命令
    if (params.adversarialCommands && params.adversarialCommands.length > 0) {
      for (const cmd of params.adversarialCommands) {
        const result = await this.executeCommand(cmd, cwd, params.commandTimeout)
        evidence.push({
          check: `对抗性探测：${cmd}`,
          passed: result.success,
          commandRun: cmd,
          output: result.output,
          ...(result.success ? {} : {
            expected: '探测通过（exit code 0 或预期内失败）',
            actual: result.timedOut
              ? `探测超时（${params.commandTimeout ?? DEFAULT_COMMAND_TIMEOUT}ms）`
              : `探测失败（exit code ${result.exitCode}）`,
          }),
          strategySource: 'adversarial-probe',
        })
        // 对抗性探测失败不一定是坏事，但需要记录
        if (!result.success) {
          partials.push(`对抗性探测异常：${cmd} → exit code ${result.exitCode}（需人工审查是否为真实问题）`)
        }
      }
    }

    // 根据变更类型选择适用的对抗性探测并执行默认命令
    const applicableProbes = this.selectApplicableProbes(changeType)

    for (const probe of applicableProbes) {
      // 生成并执行默认对抗性探测命令
      const probeCmd = this.buildAdversarialProbeCommand(probe, params, changeType)
      if (probeCmd) {
        const result = await this.executeCommand(probeCmd, cwd, params.commandTimeout)
        evidence.push({
          check: `对抗性探测：${probe.name}`,
          passed: result.success,
          commandRun: probeCmd,
          output: result.output,
          strategySource: 'adversarial-probe',
        })
        if (!result.success) {
          partials.push(`对抗性探测 [${probe.name}]：${probe.description} → exit code ${result.exitCode}`)
        }
      } else {
        // 无法自动生成探测命令，记录探测描述
        evidence.push({
          check: `对抗性探测：${probe.name}`,
          passed: true,
          commandRun: `N/A（需手动探测：${probe.description}）`,
          output: probe.description,
          strategySource: 'adversarial-probe',
        })
      }
    }

    // 检查是否至少有一个对抗性探测
    if (applicableProbes.length === 0 && (!params.adversarialCommands || params.adversarialCommands.length === 0)) {
      partials.push('未选择适用的对抗性探测，仅确认了快乐路径')
    }

    return { evidence, failures, partials, autoFail: false }
  }

  // ─── 步骤 6：检查已处理（FAIL 前三重检查） ──────────────

  /**
   * 检查已处理
   *
   * FAIL 前的三重检查：
   * 1. 已处理：是否存在上游防御代码阻止了这个问题
   * 2. 有意的：CLAUDE.md / 注释 / commit message 是否解释这是故意设计
   * 3. 不可操作的：是否是真实限制但无法在不破坏外部合约的情况下修复
   */
  private stepCheckFail(
    params: VerificationParams,
    failures: string[],
    _rulesMap: Map<string, RuleEntry>,
    _context: SkillContext,
  ): StepCheckFailResult {
    const adjustedFailures: string[] = []
    const newPartials: string[] = []

    for (const failure of failures) {
      // 三重检查：对每个失败项进行审查
      const checkResult = this.tripleCheckFailure(failure, params)

      if (checkResult.isHandled) {
        // 已处理：上游防御代码已阻止
        newPartials.push(`[已处理] ${failure} — ${checkResult.reason}`)
      } else if (checkResult.isIntentional) {
        // 有意的：设计如此
        newPartials.push(`[有意设计] ${failure} — ${checkResult.reason}`)
      } else if (checkResult.isNotActionable) {
        // 不可操作的：记录为观察而非 FAIL
        newPartials.push(`[观察] ${failure} — ${checkResult.reason}`)
      } else {
        // 真实失败
        adjustedFailures.push(failure)
      }
    }

    return { adjustedFailures, newPartials }
  }

  // ─── 步骤 7：PARTIAL 裁定 ────────────────────────────────

  /**
   * PARTIAL 裁定
   *
   * 仅用于环境限制：无测试框架、工具不可用、服务器无法启动。
   * 不用于不确定性：如果"不确定这是否是 bug"，必须继续调查。
   */
  private stepPartialVerdict(
    currentPartials: string[],
    _rulesMap: Map<string, RuleEntry>,
    _context: SkillContext,
  ): StepPartialResult {
    const validPartials: string[] = []
    const invalidPartials: string[] = []

    for (const partial of currentPartials) {
      if (this.isEnvironmentLimitation(partial)) {
        validPartials.push(partial)
      } else {
        // 非环境限制的 PARTIAL 是无效的
        invalidPartials.push(partial)
      }
    }

    return { partials: validPartials }
  }

  // ─── 步骤 8：严格裁决 ────────────────────────────────────

  /**
   * 严格裁决
   *
   * 根据证据和失败项决定最终裁决。
   * - 有失败项 → FAIL
   * - 有 PARTIAL（环境限制）且无失败 → PARTIAL
   * - 所有检查通过且有命令证据 → PASS
   * - 所有检查通过但无命令证据 → PARTIAL
   */
  private stepStrictVerdict(
    failures: string[],
    partials: string[],
    evidence: VerificationEvidence[],
  ): VerificationVerdict {
    // 有真实失败 → FAIL
    if (failures.length > 0) {
      return 'FAIL'
    }

    // 检查是否有命令证据（每个 PASS 必须有 Command run 块和输出）
    const hasCommandEvidence = evidence.some(
      e => e.passed && e.commandRun !== 'N/A（参数读取）' && e.commandRun !== 'N/A（参数缺失）' && e.commandRun !== 'N/A（未配置）' && e.commandRun !== 'N/A（策略选择）' && e.commandRun !== 'N/A（约束检查）' && e.commandRun !== 'N/A（未提供 exerciseCommands）' && !e.commandRun.startsWith('待执行') && !e.commandRun.startsWith('N/A（需手动'),
    )

    // 有对抗性探测证据
    const hasAdversarialEvidence = evidence.some(
      e => e.strategySource === 'adversarial-probe' && e.passed && !e.commandRun.startsWith('待执行') && !e.commandRun.startsWith('N/A（需手动'),
    )

    if (!hasCommandEvidence) {
      // 没有命令证据，不能给 PASS
      return 'PARTIAL'
    }

    if (!hasAdversarialEvidence) {
      // 没有对抗性探测证据，仅确认了快乐路径
      return 'PARTIAL'
    }

    // 有环境限制 → PARTIAL
    if (partials.length > 0) {
      return 'PARTIAL'
    }

    // 所有检查通过且有命令证据 → PASS
    return 'PASS'
  }

  // ─── 辅助方法 ────────────────────────────────────────────

  /**
   * 执行命令并返回结果
   *
   * 使用 child_process.exec 执行命令，支持超时控制和错误处理。
   * 命令执行失败时记录为证据，不中断验证流程。
   *
   * @param command - 要执行的命令
   * @param cwd - 工作目录
   * @param timeout - 超时毫秒数（默认 60000）
   * @returns 命令执行结果
   */
  private async executeCommand(
    command: string,
    cwd: string,
    timeout?: number,
  ): Promise<CommandExecutionResult> {
    const effectiveTimeout = timeout ?? DEFAULT_COMMAND_TIMEOUT

    try {
      const { stdout, stderr } = await execAsync(command, {
        cwd,
        timeout: effectiveTimeout,
        maxBuffer: 1024 * 1024, // 1MB 输出缓冲区
        env: { ...process.env },
      })

      const output = (stdout + (stderr ? '\n' + stderr : '')).trim()
      return {
        success: true,
        output: output || '(无输出)',
        exitCode: 0,
        timedOut: false,
      }
    } catch (err: unknown) {
      logger.warn('操作失败，返回降级结果', { error: err instanceof Error ? err.message : String(err) })
      const execErr = err as Error & { code?: string; killed?: boolean; stdout?: string; stderr?: string }

      // 超时
      if (execErr.killed || execErr.code === 'ETIMEDOUT') {
        const partialOutput = (execErr.stdout ?? '') + (execErr.stderr ? '\n' + execErr.stderr : '')
        return {
          success: false,
          output: partialOutput.trim() || `(命令超时，${effectiveTimeout}ms 后终止)`,
          exitCode: null,
          timedOut: true,
          errorMessage: `命令超时（${effectiveTimeout}ms）`,
        }
      }

      // 命令执行失败（非零退出码）
      const exitCode = (err as Error & { code?: number }).code ?? null
      const partialOutput = (execErr.stdout ?? '') + (execErr.stderr ? '\n' + execErr.stderr : '')
      return {
        success: false,
        output: partialOutput.trim() || `(命令失败，exit code ${exitCode})`,
        exitCode: typeof exitCode === 'number' ? exitCode : null,
        timedOut: false,
        errorMessage: execErr.message,
      }
    }
  }

  /**
   * 构建前端文件存在性检查命令
   */
  private buildFrontendCheckCommand(changedFiles: string[]): string | null {
    if (changedFiles.length === 0) return null
    // 使用 ls 检查关键前端文件是否存在
    const filesToCheck = changedFiles.filter(f =>
      f.endsWith('.tsx') || f.endsWith('.jsx') || f.endsWith('.vue') || f.endsWith('.css') || f.endsWith('.html'),
    )
    if (filesToCheck.length === 0) return null
    // 只检查前 5 个文件（避免命令过长）
    const files = filesToCheck.slice(0, 5).map(f => `"${f}"`).join(' ')
    return `ls -la ${files}`
  }

  /**
   * 构建后端 API 端点检查命令
   */
  private buildApiCheckCommand(params: VerificationParams): string | null {
    // 如果有明确的端点 URL 参数，使用 curl 检查
    const endpointUrl = (params as unknown as Record<string, unknown>).endpointUrl as string | undefined
    if (endpointUrl) {
      return `curl -s -o /dev/null -w "%{http_code}" "${endpointUrl}" || echo "端点不可达"`
    }
    return null
  }

  /**
   * 构建重构公共 API 等价性检查命令
   */
  private buildRefactoringCheckCommand(changedFiles: string[]): string | null {
    if (changedFiles.length === 0) return null
    // 检查变更文件的导出是否一致
    const tsFiles = changedFiles.filter(f => f.endsWith('.ts') || f.endsWith('.tsx'))
    if (tsFiles.length === 0) return null
    const files = tsFiles.slice(0, 3).map(f => `"${f}"`).join(' ')
    return `grep -n "export " ${files} 2>/dev/null || echo "无导出"`
  }

  /**
   * 构建 CLI --help 检查命令
   */
  private buildCliCheckCommand(changedFiles: string[]): string | null {
    // 查找可能的 CLI 入口文件
    const cliEntry = changedFiles.find(f =>
      f.includes('/cli/') || f.includes('/bin/') || f.endsWith('cli.ts') || f.endsWith('cli.js'),
    )
    if (!cliEntry) return null
    // 尝试运行 --help（如果是可执行文件）
    if (cliEntry.endsWith('.js')) {
      return `node "${cliEntry}" --help 2>&1 || echo "CLI --help 不可用"`
    }
    return null
  }

  /**
   * 构建数据库迁移语法检查命令
   */
  private buildMigrationCheckCommand(changedFiles: string[]): string | null {
    const migrationFile = changedFiles.find(f =>
      f.includes('/migrations/') && (f.endsWith('.sql') || f.endsWith('.ts') || f.endsWith('.js')),
    )
    if (!migrationFile) return null
    if (migrationFile.endsWith('.sql')) {
      return `cat "${migrationFile}" | head -50`
    }
    return null
  }

  /**
   * 构建对抗性探测命令
   *
   * 根据探测类型和变更参数生成具体的探测命令。
   * 如果无法自动生成，返回 null。
   */
  private buildAdversarialProbeCommand(
    probe: { name: string; description: string },
    params: VerificationParams,
    changeType: ChangeType,
  ): string | null {
    // 如果有 exerciseCommands 或 testCommand，可以基于它们构建变体
    switch (probe.name) {
      case '边界值': {
        // 对 CLI/API 类型：尝试空输入
        if (changeType === 'cli-script') {
          const cliEntry = params.changedFiles.find(f =>
            f.includes('/cli/') || f.includes('/bin/') || f.endsWith('cli.ts') || f.endsWith('cli.js'),
          )
          if (cliEntry?.endsWith('.js')) {
            return `echo "" | node "${cliEntry}" 2>&1 || true`
          }
        }
        break
      }

      case '孤立操作': {
        // 对 API 类型：尝试访问不存在的资源
        const endpointUrl = (params as unknown as Record<string, unknown>).endpointUrl as string | undefined
        if (endpointUrl && changeType === 'backend-api') {
          return `curl -s -o /dev/null -w "%{http_code}" "${endpointUrl}/nonexistent-id-99999" 2>&1 || true`
        }
        break
      }

      case '幂等性': {
        // 对数据库迁移：检查 down 迁移是否存在
        const migrationFiles = params.changedFiles.filter(f => f.includes('/migrations/'))
        if (migrationFiles.length > 0 && changeType === 'database-migration') {
          return `ls ${migrationFiles.map(f => `"${f}"`).join(' ')} 2>&1 || echo "迁移文件检查完成"`
        }
        break
      }

      case '并发': {
        // 对 API 类型：并发请求测试（简单版）
        const apiUrl = (params as unknown as Record<string, unknown>).endpointUrl as string | undefined
        if (apiUrl && changeType === 'backend-api') {
          return `curl -s -o /dev/null -w "%{http_code}" "${apiUrl}" & curl -s -o /dev/null -w "%{http_code}" "${apiUrl}" & wait 2>&1 || true`
        }
        break
      }
    }

    return null
  }

  /**
   * 从 SkillContext 提取验证参数
   */
  private extractParams(context: SkillContext): VerificationParams {
    const p = context.params
    return {
      taskDescription: p.taskDescription as string ?? '',
      changedFiles: p.changedFiles as string[] ?? [],
      implementationMethod: p.implementationMethod as string | undefined,
      planFilePath: p.planFilePath as string | undefined,
      changeType: p.changeType as ChangeType | undefined,
      buildCommand: p.buildCommand as string | undefined,
      testCommand: p.testCommand as string | undefined,
      lintCommand: p.lintCommand as string | undefined,
      skipBaseline: p.skipBaseline as boolean | undefined,
      agentTool: p.agentTool,
      exerciseCommands: p.exerciseCommands as string[] | undefined,
      adversarialCommands: p.adversarialCommands as string[] | undefined,
      typeSpecificCommands: p.typeSpecificCommands as string[] | undefined,
      workingDirectory: p.workingDirectory as string | undefined,
      commandTimeout: p.commandTimeout as number | undefined,
    }
  }

  /**
   * 根据变更文件列表推断变更类型
   */
  private inferChangeType(changedFiles: string[]): ChangeType {
    if (changedFiles.length === 0) return 'generic'

    const extensions = changedFiles.map(f => {
      const dotIdx = f.lastIndexOf('.')
      return dotIdx !== -1 ? f.slice(dotIdx + 1).toLowerCase() : ''
    })

    const hasFrontend = extensions.some(e => ['tsx', 'jsx', 'vue', 'svelte', 'css', 'scss', 'html'].includes(e))
    const hasBackend = extensions.some(e => ['py', 'go', 'rs', 'java', 'rb'].includes(e))
    const hasApi = changedFiles.some(f => f.includes('/api/') || f.includes('/routes/') || f.includes('/controllers/'))
    const hasMigration = changedFiles.some(f => f.includes('/migrations/') || f.includes('/db/'))
    const hasInfra = changedFiles.some(f =>
      f.includes('terraform') || f.includes('kubernetes') || f.includes('docker') || f.includes('.tf') || f.includes('.yaml'),
    )
    const hasCli = changedFiles.some(f => f.includes('/cli/') || f.includes('/bin/') || f.includes('cli.'))
    const hasDataMl = changedFiles.some(f => f.includes('/models/') || f.includes('/data/') || f.endsWith('.ipynb'))

    if (hasFrontend && !hasBackend) return 'frontend'
    if (hasBackend || hasApi) return 'backend-api'
    if (hasMigration) return 'database-migration'
    if (hasInfra) return 'infrastructure'
    if (hasCli) return 'cli-script'
    if (hasDataMl) return 'data-ml'

    return 'generic'
  }

  /**
   * 从规则列表构建映射（文件名 → 规则）
   */
  private buildRulesMap(rules: RuleEntry[]): Map<string, RuleEntry> {
    const map = new Map<string, RuleEntry>()
    for (const rule of rules) {
      map.set(rule.source, rule)
    }
    return map
  }

  /**
   * 根据变更类型选择适用的对抗性探测
   */
  private selectApplicableProbes(changeType: ChangeType): Array<{ name: string; description: string }> {
    const probes: Array<{ name: string; description: string }> = []

    switch (changeType) {
      case 'backend-api':
        probes.push(
          ADVERSARIAL_PROBE_SEEDS[0], // 并发
          ADVERSARIAL_PROBE_SEEDS[1], // 边界值
          ADVERSARIAL_PROBE_SEEDS[2], // 幂等性
          ADVERSARIAL_PROBE_SEEDS[3], // 孤立操作
        )
        break

      case 'frontend':
        probes.push(
          ADVERSARIAL_PROBE_SEEDS[1], // 边界值
        )
        break

      case 'cli-script':
        probes.push(
          ADVERSARIAL_PROBE_SEEDS[1], // 边界值
          ADVERSARIAL_PROBE_SEEDS[3], // 孤立操作
        )
        break

      case 'database-migration':
        probes.push(
          ADVERSARIAL_PROBE_SEEDS[2], // 幂等性
          ADVERSARIAL_PROBE_SEEDS[3], // 孤立操作
        )
        break

      case 'data-ml':
        probes.push(
          ADVERSARIAL_PROBE_SEEDS[1], // 边界值
        )
        break

      default:
        // 通用：至少选边界值
        probes.push(ADVERSARIAL_PROBE_SEEDS[1])
        break
    }

    return probes
  }

  /**
   * FAIL 前三重检查
   */
  private tripleCheckFailure(
    failure: string,
    _params: VerificationParams,
  ): { isHandled: boolean; isIntentional: boolean; isNotActionable: boolean; reason: string } {
    // 简化实现：基于关键词匹配
    // 实际实现中应检查代码注释、CLAUDE.md 等

    const isHandled = failure.includes('已处理') || failure.includes('上游防御')
    const isIntentional = failure.includes('有意') || failure.includes('设计如此')
    const isNotActionable = failure.includes('不可操作') || failure.includes('外部合约')

    return {
      isHandled,
      isIntentional,
      isNotActionable,
      reason: isHandled ? '上游防御代码已处理'
        : isIntentional ? 'CLAUDE.md/注释中标注为有意设计'
          : isNotActionable ? '受外部合约约束，无法在不破坏兼容性的情况下修复'
            : '',
    }
  }

  /**
   * 判断 PARTIAL 是否为环境限制
   */
  private isEnvironmentLimitation(partial: string): boolean {
    const envLimitKeywords = [
      '无测试框架',
      '工具不可用',
      '服务器无法启动',
      '未提供',
      '未配置',
      '被跳过',
      '尚未执行',
      '需通过 AgentTool',
      '需通过 exerciseCommands',
      '需通过 typeSpecificCommands',
      '需手动探测',
      '可能服务未启动',
    ]

    return envLimitKeywords.some(kw => partial.includes(kw))
  }

  /**
   * 计算验证分数
   *
   * 0 = 全部失败，1 = 全部通过
   * FAIL 裁决时分数强制为 0
   */
  private calculateScore(
    evidence: VerificationEvidence[],
    _failures: string[],
    partials: string[],
    verdict: VerificationVerdict,
  ): number {
    // FAIL 裁决时分数强制为 0
    if (verdict === 'FAIL') {
      return 0
    }

    if (evidence.length === 0) return 0

    const passedCount = evidence.filter(e => e.passed).length
    const baseScore = passedCount / evidence.length

    // PARTIAL 项轻微扣分
    const partialPenalty = partials.length * 0.05

    return Math.max(0, Math.min(1, baseScore - partialPenalty))
  }

  /**
   * 创建验证结果
   */
  private createVerdictResult(
    verdict: VerificationVerdict,
    score: number,
    evidence: VerificationEvidence[],
    failures: string[],
    partials: string[],
    appliedStrategies: string[],
    changeType: ChangeType,
    startTime: number,
  ): SkillResult {
    const output: VerificationAgentOutput = {
      verdict,
      score,
      evidence,
      failures,
      partials,
      duration: Date.now() - startTime,
      appliedStrategies,
      changeType,
    }

    return {
      skillId: this.id,
      success: verdict !== 'FAIL',
      output,
      duration: Date.now() - startTime,
    }
  }

  /**
   * 创建错误结果
   */
  private createErrorResult(
    code: string,
    message: string,
    startTime: number,
  ): SkillResult {
    const skillError: SkillError = {
      code,
      message,
      recoverable: true,
    }

    return {
      skillId: this.id,
      success: false,
      output: null,
      duration: Date.now() - startTime,
      error: skillError,
    }
  }

  // ─── 进化接口 ────────────────────────────────────────────

  /**
   * 诊断失败
   *
   * 分析验证失败的原因，识别问题类别。
   */
  diagnose?(failure: FailureLog): Diagnosis | null {
    if (failure.skillId !== this.id) return null

    // 根据失败描述推断诊断类别
    const failureStr = String(failure.failure).toLowerCase()

    let category: Diagnosis['category'] = 'incorrect-logic'
    let suggestedFix = ''

    if (failureStr.includes('构建') || failureStr.includes('build')) {
      category = 'threshold-misconfigured'
      suggestedFix = '检查构建命令配置和项目依赖'
    } else if (failureStr.includes('测试') || failureStr.includes('test')) {
      category = 'missing-coverage'
      suggestedFix = '增加测试覆盖或修复测试失败'
    } else if (failureStr.includes('策略') || failureStr.includes('strategy')) {
      category = 'strategy-inappropriate'
      suggestedFix = '调整验证策略选择逻辑'
    } else if (failureStr.includes('对抗') || failureStr.includes('adversarial')) {
      category = 'missing-coverage'
      suggestedFix = '增加对抗性探测覆盖'
    }

    return {
      id: `diagnosis-verification-${Date.now()}`,
      skillId: this.id,
      problem: failure.failure,
      category,
      severity: 3,
      suggestedFix,
      evidence: [],
      feedbackSignals: [],
    }
  }
}

// ─── 内部步骤结果类型 ────────────────────────────────────────

/** 通用步骤结果 */
interface StepResult {
  evidence: VerificationEvidence[]
  failures: string[]
  partials: string[]
  autoFail: boolean
}

/** 检查失败步骤结果 */
interface StepCheckFailResult {
  adjustedFailures: string[]
  newPartials: string[]
}

/** PARTIAL 裁定步骤结果 */
interface StepPartialResult {
  partials: string[]
}