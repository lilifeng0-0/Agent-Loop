/**
 * 进化效果验证器
 *
 * 核心职责：
 * 1. 自动生成测试任务（基于 Skill 的历史执行记录）
 * 2. 运行 A/B 测试对比新旧版本
 * 3. 返回是否应该采纳新版本
 * 4. 集成到进化管线的 Patch 验证步骤
 *
 * 设计原则：
 * - 自动化：进化后自动触发验证，不需要人工干预
 * - 科学严谨：统计检验必须正确，不能有假阳性
 * - 可配置：验证参数（样本数、显著性水平等）可调整
 *
 * @module ab-test/evolution-validator
 */

import type { SkillVersion } from '../types/version.js'
import type { SkillId } from '../types/skill.js'
import type { ExecutionEvent } from '../types/context.js'
import type { Message } from '../types/message.js'
import type { ABTestConfig, ABTestResult, TestTask, ValidationResult, MetricType } from './types.js'
import { ABTestRunner, type SkillExecutor } from './runner.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('EvolutionValidator')

/**
 * 历史执行记录
 *
 * 用于自动生成测试任务的历史数据。
 */
export interface ExecutionHistoryEntry {
  /** 会话 ID */
  sessionId: string
  /** Skill ID */
  skillId: SkillId
  /** 输入消息 */
  inputMessages: Message[]
  /** 是否成功 */
  success: boolean
  /** 执行事件序列 */
  events: ExecutionEvent[]
  /** 执行时间 */
  timestamp: number
}

/**
 * 历史执行记录提供者接口
 *
 * 抽象历史记录的获取方式，使验证器不依赖具体存储。
 */
export interface HistoryProvider {
  /**
   * 获取指定 Skill 的历史执行记录
   *
   * @param skillId - Skill ID
   * @param limit - 最大返回条数
   * @returns 历史执行记录列表
   */
  getHistory(skillId: SkillId, limit: number): ExecutionHistoryEntry[]
}

/**
 * 内存历史记录提供者
 *
 * 将历史记录存储在内存中，适用于测试和简单场景。
 */
export class InMemoryHistoryProvider implements HistoryProvider {
  private history: Map<SkillId, ExecutionHistoryEntry[]> = new Map()

  /**
   * 添加历史记录
   */
  add(entry: ExecutionHistoryEntry): void {
    const entries = this.history.get(entry.skillId) ?? []
    entries.push(entry)
    this.history.set(entry.skillId, entries)
  }

  /**
   * 获取历史记录
   */
  getHistory(skillId: SkillId, limit: number): ExecutionHistoryEntry[] {
    const entries = this.history.get(skillId) ?? []
    // 返回最近的 limit 条记录
    return entries.slice(-limit)
  }

  /**
   * 清除指定 Skill 的历史记录
   */
  clear(skillId?: SkillId): void {
    if (skillId) {
      this.history.delete(skillId)
    } else {
      this.history.clear()
    }
  }
}

/**
 * 进化验证器配置
 */
export interface EvolutionValidatorConfig {
  /** 每组样本数（默认 30，P1-7 修复：从 3 提升到 30 以确保统计功效） */
  sampleSize: number
  /** 显著性水平（默认 0.05） */
  significanceLevel: number
  /** 评估指标列表 */
  metrics: MetricType[]
  /** 最大历史记录条数（用于生成测试任务，默认 20） */
  maxHistoryEntries: number
  /** 任务超时时间（毫秒，默认 30000） */
  taskTimeout: number
  /** 运行模式（默认 sequential，验证场景更稳定） */
  runMode: 'parallel' | 'sequential'
  /** 最少测试任务数（不足则补充默认任务，默认 3） */
  minTaskCount: number
  /** P1-7 修复：最小样本量校验阈值（低于此值发出警告，默认 30） */
  minSampleSize: number
}

/**
 * 默认验证器配置
 *
 * P1-7 修复：sampleSize 从 3 提升到 30。
 * 3 个样本的 t 检验完全不具备统计功效（power ≈ 0.1），
 * 30 个样本是中心极限定理下正态近似的最低要求。
 */
export const DEFAULT_VALIDATOR_CONFIG: EvolutionValidatorConfig = {
  sampleSize: 30,
  significanceLevel: 0.05,
  metrics: ['success_rate', 'token_efficiency', 'error_rate', 'execution_time'],
  maxHistoryEntries: 20,
  taskTimeout: 30000,
  runMode: 'sequential',
  minTaskCount: 3,
  minSampleSize: 30,
}

/**
 * 进化效果验证器
 *
 * 集成到进化管线中，在 Patch 应用后自动验证进化效果。
 * 基于历史执行记录自动生成测试任务，运行 A/B 测试，
 * 并返回是否应该采纳新版本。
 *
 * 使用方式：
 * ```typescript
 * const validator = new EvolutionValidator(executor, historyProvider)
 * const result = await validator.validateEvolution('compression', oldVersion, newVersion)
 * if (result.shouldAdopt) {
 *   // 采纳新版本
 * }
 * ```
 */
export class EvolutionValidator {
  /** A/B 测试运行器 */
  private runner: ABTestRunner
  /** 历史记录提供者 */
  private historyProvider: HistoryProvider
  /** 验证器配置 */
  private config: EvolutionValidatorConfig

  constructor(
    executor: SkillExecutor,
    historyProvider: HistoryProvider,
    config?: Partial<EvolutionValidatorConfig>,
  ) {
    this.runner = new ABTestRunner(executor)
    this.historyProvider = historyProvider
    this.config = { ...DEFAULT_VALIDATOR_CONFIG, ...config }

    // P1-7 修复：最小样本量校验，低于阈值时发出警告
    if (this.config.sampleSize < this.config.minSampleSize) {
      logger.warn(
        `sampleSize=${this.config.sampleSize} 低于最小推荐值 ${this.config.minSampleSize}，` +
        `统计检验可能不具备足够功效，建议至少 ${this.config.minSampleSize} 个样本`
      )
    }
  }

  /**
   * 验证进化效果
   *
   * 对新旧版本运行 A/B 测试，判断是否应该采纳新版本。
   *
   * @param skillId - Skill ID
   * @param oldVersion - 旧版本
   * @param newVersion - 新版本
   * @returns 验证结果
   */
  async validateEvolution(
    skillId: SkillId,
    oldVersion: SkillVersion,
    newVersion: SkillVersion,
  ): Promise<ValidationResult> {
    // 1. 自动生成测试任务
    const taskSet = this.generateTestTasks(skillId)

    // 2. 构建 A/B 测试配置
    const testConfig: ABTestConfig = {
      testId: `evolution-${skillId}-v${oldVersion.version}-v${newVersion.version}`,
      skillId,
      variantA: oldVersion,
      variantB: newVersion,
      taskSet,
      sampleSize: this.config.sampleSize,
      metrics: this.config.metrics,
      significanceLevel: this.config.significanceLevel,
      runMode: this.config.runMode,
    }

    // 3. 运行 A/B 测试
    const testResult = await this.runner.runTest(testConfig)

    // 4. 生成验证摘要
    const summary = this.generateSummary(skillId, oldVersion, newVersion, testResult)

    return {
      skillId,
      oldVersion: oldVersion.version,
      newVersion: newVersion.version,
      shouldAdopt: testResult.recommendation === 'adopt',
      testResult,
      summary,
      validatedAt: Date.now(),
    }
  }

  /**
   * 自动生成测试任务
   *
   * 基于历史执行记录生成测试任务。
   * 如果历史记录不足，补充默认测试任务。
   *
   * @param skillId - Skill ID
   * @returns 测试任务列表
   */
  generateTestTasks(skillId: SkillId): TestTask[] {
    const history = this.historyProvider.getHistory(
      skillId,
      this.config.maxHistoryEntries,
    )

    const tasks: TestTask[] = []

    // 从历史记录中生成测试任务
    for (let i = 0; i < history.length; i++) {
      const entry = history[i]!
      tasks.push({
        taskId: `task-${skillId}-history-${i}`,
        description: `历史任务 #${i + 1}（会话 ${entry.sessionId}）`,
        input: entry.inputMessages,
        expectedOutcome: entry.success ? '成功' : undefined,
        timeout: this.config.taskTimeout,
      })
    }

    // 如果历史记录不足，补充默认测试任务
    if (tasks.length < this.config.minTaskCount) {
      const defaultTasks = this.generateDefaultTasks(
        skillId,
        this.config.minTaskCount - tasks.length,
      )
      tasks.push(...defaultTasks)
    }

    return tasks
  }

  /**
   * 生成默认测试任务
   *
   * 当历史记录不足时，生成通用的测试任务。
   * 这些任务基于 Skill ID 的常见使用场景。
   *
   * @param skillId - Skill ID
   * @param count - 需要生成的任务数
   * @returns 默认测试任务列表
   */
  private generateDefaultTasks(skillId: SkillId, count: number): TestTask[] {
    const tasks: TestTask[] = []

    // 每个 Skill 的默认测试场景
    const defaultScenarios: Record<SkillId, Array<{ description: string; input: Message[] }>> = {
      compression: [
        {
          description: '压缩短对话',
          input: [createUserMessage('请帮我写一个 Hello World 程序')],
        },
        {
          description: '压缩长对话',
          input: Array.from({ length: 10 }, (_, i) =>
            createUserMessage(`第 ${i + 1} 轮对话：请继续修改代码`),
          ),
        },
        {
          description: '压缩包含代码的对话',
          input: [
            createUserMessage('请帮我写一个排序算法'),
            createAssistantMessage('好的，这是冒泡排序的实现...'),
            createUserMessage('请改用快速排序'),
          ],
        },
      ],
      'error-recovery': [
        {
          description: '工具调用错误恢复',
          input: [createUserMessage('请读取不存在的文件 /tmp/missing.txt')],
        },
        {
          description: '权限拒绝恢复',
          input: [createUserMessage('请删除系统文件')],
        },
        {
          description: '超时恢复',
          input: [createUserMessage('请执行一个长时间运行的任务')],
        },
      ],
      'tool-execution': [
        {
          description: '执行读取文件工具',
          input: [createUserMessage('请读取 package.json 文件')],
        },
        {
          description: '执行搜索工具',
          input: [createUserMessage('请搜索所有 TypeScript 文件')],
        },
        {
          description: '执行写入工具',
          input: [createUserMessage('请创建一个新文件 test.txt')],
        },
      ],
      'system-prompt': [
        {
          description: '生成系统提示词',
          input: [createUserMessage('你好')],
        },
        {
          description: '带工具的系统提示词',
          input: [createUserMessage('请帮我分析代码')],
        },
        {
          description: '多轮对话的系统提示词',
          input: [
            createUserMessage('请帮我写代码'),
            createAssistantMessage('好的，请问什么语言？'),
            createUserMessage('TypeScript'),
          ],
        },
      ],
      permission: [
        {
          description: '安全工具权限检查',
          input: [createUserMessage('请读取配置文件')],
        },
        {
          description: '危险工具权限检查',
          input: [createUserMessage('请执行 rm -rf /tmp/test')],
        },
        {
          description: '写操作权限检查',
          input: [createUserMessage('请修改 src/index.ts')],
        },
      ],
      'message-postprocess': [
        {
          description: '后处理助手消息',
          input: [createUserMessage('请解释这段代码')],
        },
        {
          description: '后处理工具结果',
          input: [
            createUserMessage('请读取文件'),
            createAssistantMessage('好的，我来读取...'),
          ],
        },
        {
          description: '后处理错误消息',
          input: [createUserMessage('请执行无效命令')],
        },
      ],
      // --- Claude Code 工程化核心技能 ---
      'agent-lifecycle-management': [
        {
          description: '创建子智能体',
          input: [createUserMessage('请启动一个子智能体来处理这个任务')],
        },
        {
          description: '分叉上下文并清理',
          input: [createUserMessage('请在子智能体中继续执行')],
        },
      ],
      'behavior-institutionalization': [
        {
          description: '编码行为规则',
          input: [createUserMessage('请将行为准则编码为提示策略')],
        },
        {
          description: '修剪过时规则',
          input: [createUserMessage('请检查并修剪冲突的行为规则')],
        },
      ],
      'blast-radius-permission': [
        {
          description: '爆炸半径权限检查',
          input: [createUserMessage('请执行可能影响多个文件的操作')],
        },
        {
          description: '自动模式权限',
          input: [createUserMessage('请在自动模式下运行')],
        },
      ],
      'context-hygiene-system': [
        {
          description: '上下文卫生维护',
          input: [createUserMessage('请继续长时间运行的任务')],
        },
        {
          description: '从溢出中恢复',
          input: [createUserMessage('请恢复因上下文溢出而中断的任务')],
        },
      ],
      'hook-governance-layer': [
        {
          description: '前置钩子治理',
          input: [createUserMessage('请执行需要钩子检查的操作')],
        },
        {
          description: '后置钩子副作用',
          input: [createUserMessage('请完成操作并运行后置钩子')],
        },
      ],
      'mcp-integration-plane': [
        {
          description: 'MCP 工具调用',
          input: [createUserMessage('请调用 MCP 服务器上的工具')],
        },
        {
          description: 'MCP 认证恢复',
          input: [createUserMessage('请重新连接过期的 MCP 服务器')],
        },
      ],
      'multi-agent-orchestration': [
        {
          description: '多智能体编排',
          input: [createUserMessage('请将任务委派给子智能体')],
        },
        {
          description: '智能体清理',
          input: [createUserMessage('请清理已完成的子智能体资源')],
        },
      ],
      'prompt-assembly-architecture': [
        {
          description: '组装系统提示词',
          input: [createUserMessage('请构建包含动态部分的系统提示词')],
        },
        {
          description: '缓存感知组合',
          input: [createUserMessage('请优化提示词组装以利用缓存')],
        },
      ],
      'prompt-cache-economics': [
        {
          description: '缓存效率优化',
          input: [createUserMessage('请优化提示词以最大化缓存命中率')],
        },
        {
          description: '分叉缓存对齐',
          input: [createUserMessage('请确保子智能体与父级共享缓存')],
        },
      ],
      'skill-workflow-packaging': [
        {
          description: '打包技能工作流',
          input: [createUserMessage('请将此工作流打包为可发现的技能')],
        },
        {
          description: '技能列表预算',
          input: [createUserMessage('请列出可用技能')],
        },
      ],
      'tool-runtime-pipeline': [
        {
          description: '工具运行时管道',
          input: [createUserMessage('请执行工具调用')],
        },
        {
          description: '工具错误分类',
          input: [createUserMessage('请处理工具调用失败')],
        },
      ],
      'verification-agent': [
        {
          description: '验证实现工作',
          input: [createUserMessage('请验证最近的代码更改')],
        },
        {
          description: '对抗性验证',
          input: [createUserMessage('请对实现进行对抗性测试')],
        },
      ],
    }

    const scenarios = defaultScenarios[skillId] ?? [
      {
        description: `默认测试任务 - ${skillId}`,
        input: [createUserMessage(`测试 ${skillId} Skill`)],
      },
    ]

    // 从场景中选择需要的数量
    for (let i = 0; i < Math.min(count, scenarios.length); i++) {
      const scenario = scenarios[i % scenarios.length]!
      tasks.push({
        taskId: `task-${skillId}-default-${i}`,
        description: scenario.description,
        input: scenario.input,
        timeout: this.config.taskTimeout,
      })
    }

    // 如果场景不够，用通用任务补充
    while (tasks.length < count) {
      const idx = tasks.length
      tasks.push({
        taskId: `task-${skillId}-generic-${idx}`,
        description: `通用测试任务 #${idx + 1}`,
        input: [createUserMessage(`通用测试输入 ${idx + 1}`)],
        timeout: this.config.taskTimeout,
      })
    }

    return tasks
  }

  /**
   * 生成验证摘要
   *
   * @param skillId - Skill ID
   * @param oldVersion - 旧版本
   * @param newVersion - 新版本
   * @param testResult - 测试结果
   * @returns 摘要文本
   */
  private generateSummary(
    skillId: SkillId,
    oldVersion: SkillVersion,
    newVersion: SkillVersion,
    testResult: ABTestResult,
  ): string {
    const { variantAResults, variantBResults, recommendation, confidence } = testResult
    const totalA = variantAResults.successes + variantAResults.failures
    const totalB = variantBResults.successes + variantBResults.failures
    const successRateA = totalA > 0 ? (variantAResults.successes / totalA * 100).toFixed(1) : '0.0'
    const successRateB = totalB > 0 ? (variantBResults.successes / totalB * 100).toFixed(1) : '0.0'

    const recommendationText: Record<string, string> = {
      adopt: '✅ 建议采纳新版本',
      reject: '❌ 建议拒绝新版本',
      inconclusive: '⚠️ 结果不明确，需要更多数据',
    }

    return [
      `Skill "${skillId}" 进化验证：v${oldVersion.version} → v${newVersion.version}`,
      ``,
      `对照组 (v${oldVersion.version})：成功率 ${successRateA}%，平均耗时 ${variantAResults.avgExecutionTime.toFixed(0)}ms，平均 Token ${variantAResults.avgTokenUsage.toFixed(0)}`,
      `实验组 (v${newVersion.version})：成功率 ${successRateB}%，平均耗时 ${variantBResults.avgExecutionTime.toFixed(0)}ms，平均 Token ${variantBResults.avgTokenUsage.toFixed(0)}`,
      ``,
      `统计显著性：p=${testResult.statisticalSignificance.pValue.toFixed(4)}，Cohen's d=${testResult.statisticalSignificance.effectSize.toFixed(3)}`,
      `置信度：${(confidence * 100).toFixed(1)}%`,
      ``,
      recommendationText[recommendation] ?? recommendation,
    ].join('\n')
  }
}

// ─── 辅助函数 ─────────────────────────────────────────────

/**
 * 创建用户消息
 */
function createUserMessage(text: string): Message {
  return {
    role: 'user',
    content: [{ type: 'text', text }],
    timestamp: Date.now(),
  }
}

/**
 * 创建助手消息
 */
function createAssistantMessage(text: string): Message {
  return {
    role: 'assistant',
    content: [{ type: 'text', text }],
    timestamp: Date.now(),
  }
}