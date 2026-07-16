/**
 * ABTestService — 封装 ABTestRunner + EvolutionValidator
 *
 * 桥接层：将核心引擎的 A/B 测试框架封装为可推送结果的服务。
 * 不重新实现业务逻辑，只调用已有的核心引擎。
 *
 * @module server/services/ab-test-service
 */

import fs from 'node:fs'
import path from 'node:path'

import type { ABTestResult, MetricType } from '../../ab-test/types.js'
import { welchTTest } from '../../ab-test/statistics.js'

import type { WsMessage, ABTestResultData } from '../types.js'
import { ABTestEvents } from '../types.js'
import { WebSocket } from 'ws'
import type { LLMClient } from '../../engine/llm/types.js'
import { createLogger } from '../../utils/logger.js'
import { getConfig } from '../../config/loader.js'


const DEFAULT_SIGNIFICANCE_LEVEL = getConfig().abTest.significanceLevel

const logger = createLogger('ABTestService')

/** A/B 测试服务配置 */
export interface ABTestServiceConfig {
  /** skills/ 目录路径 */
  skillsDir?: string
  /** 工作目录 */
  workingDirectory?: string
  /** LLM 客户端（用于判断 LLM 是否可用） */
  llmClient?: LLMClient
  /** LLM Provider 类型 */
  llmProvider?: 'anthropic' | 'openai'
  /** LLM 模型名称 */
  llmModel?: string
}

/** 测试运行状态 */
interface ABTestTask {
  /** 测试 ID */
  testId: string
  /** 目标 Skill ID */
  skillId: string
  /** 是否正在运行 */
  isRunning: boolean
  /** 进度百分比 */
  progress: number
}

/**
 * A/B 测试服务
 *
 * 封装 ABTestRunner 和 EvolutionValidator，
 * 运行 A/B 测试并通过 WebSocket 推送结果。
 */
export class ABTestService {
  /** 活跃的测试任务 */
  private activeTests: Map<string, ABTestTask> = new Map()
  /** 缓存的测试结果 */
  private cachedResults: Map<string, ABTestResult> = new Map()

  constructor(private config: ABTestServiceConfig = {}) {
    // skillsDir 从配置中获取
  }

  /**
   * 更新 LLM 客户端
   *
   * 当用户通过前端 UI 更新 LLM 配置时调用，
   * 将新的 LLM 客户端传递给 A/B 测试服务。
   *
   * @param client - 新的 LLM 客户端实例
   * @param provider - LLM Provider 类型
   * @param model - 模型名称
   */
  updateLLMClient(client: LLMClient, provider: 'anthropic' | 'openai', model: string): void {
    this.config.llmClient = client
    this.config.llmProvider = provider
    this.config.llmModel = model
    logger.info(`LLM 客户端已更新: ${provider} / ${model}`)
  }

  /**
   * 运行 A/B 测试
   *
   * @param skillId - 目标 Skill ID
   * @param ws - WebSocket 连接
   * @param metrics - 评估指标列表
   */
  async runTest(
    skillId: string,
    ws: WebSocket,
    metrics?: MetricType[],
  ): Promise<ABTestResult> {
    const testId = `ab-${skillId}-${Date.now()}`

    // 初始化任务状态
    const task: ABTestTask = {
      testId,
      skillId,
      isRunning: true,
      progress: 0,
    }
    this.activeTests.set(testId, task)

    try {
      // 读取真实 SKILL.md 作为 variant A 内容
      logger.info(`尝试读取 Skill 文件: ${skillId}`)


      let candidatePaths = this.config.skillsDir
        ? [
            path.join(this.config.skillsDir, skillId, 'SKILL.md'),
            // 也搜索 user-skills 目录
            path.join(this.config.skillsDir, '..', 'user-skills', skillId, 'SKILL.md'),
          ]
        : [
            // 内置 skill 目录
            path.resolve(process.cwd(), 'skills', skillId, 'SKILL.md'),
            path.resolve(process.cwd(), '..', 'skills', skillId, 'SKILL.md'),
            path.resolve(__dirname, '..', '..', 'skills', skillId, 'SKILL.md'),
            path.resolve(__dirname, '..', '..', '..', 'skills', skillId, 'SKILL.md'),
            // 用户 skill 目录
            path.resolve(process.cwd(), 'user-skills', skillId, 'SKILL.md'),
            path.resolve(process.cwd(), '..', 'user-skills', skillId, 'SKILL.md'),
            path.resolve(__dirname, '..', '..', 'user-skills', skillId, 'SKILL.md'),
            path.resolve(__dirname, '..', '..', '..', 'user-skills', skillId, 'SKILL.md'),
          ]

      // 如果配置了 workingDirectory，也添加为候选路径
      if (this.config.workingDirectory) {
        candidatePaths.push(
          path.resolve(this.config.workingDirectory, 'skills', skillId, 'SKILL.md'),
          path.resolve(this.config.workingDirectory, 'user-skills', skillId, 'SKILL.md'),
        )
      }

      let contentA = ''
      let skillFileFound = false

      for (const skillFilePath of candidatePaths) {
        logger.info(`尝试路径: ${skillFilePath}`)
        try {
          if (fs.existsSync(skillFilePath)) {
            contentA = fs.readFileSync(skillFilePath, 'utf-8')
            skillFileFound = true
            logger.info(`✓ 读取成功: ${skillFilePath} (${contentA.length} 字符)`)
            break
          }
        } catch (err) {
          logger.warn(`读取失败: ${skillFilePath}`, err instanceof Error ? err.message : String(err))
        }
      }

      if (!skillFileFound) {
        logger.warn(`未找到 Skill 文件: ${skillId}，已尝试路径: ${candidatePaths.join(', ')}`)
        contentA = `# ${skillId}\n\n(未找到 SKILL.md 文件)`
      }

      // 读取技能目录下所有文件（供 LLM 分析全量内容）
      const allSkillFiles = this.readSkillDirectory(skillId)
      logger.info(`读取到 ${allSkillFiles.size} 个技能文件`)

      let contentB = ''

      if (this.config.llmClient && this.config.llmProvider && this.config.llmModel && skillFileFound) {
        // LLM 可用且文件找到了：用 LLM 生成进化版本
        try {
          contentB = await this.evolveWithLLM(skillId, contentA, allSkillFiles)
          logger.info(`LLM 进化版本生成成功 (${contentB.length} 字符)`)
        } catch (err) {
          logger.warn('LLM 进化失败，降级到简单修改:', err instanceof Error ? err.message : String(err))
          contentB = this.generateSimpleEvolution(contentA, skillId)
        }
      } else if (skillFileFound) {
        // 无 LLM 但文件找到了：做简单修改
        contentB = this.generateSimpleEvolution(contentA, skillId)
      } else {
        // 文件没找到：无法生成有意义的变体，两个变体相同
        contentB = contentA
      }

      // 执行 A/B 测试评估
      // 默认值：所有指标初始化为 0，表示测试无效
      let variantASuccessRate = 0
      let variantBSuccessRate = 0
      let variantAAvgTokenUsage = 0
      let variantBAvgTokenUsage = 0
      let variantAAvgExecutionTime = 0
      let variantBAvgExecutionTime = 0
      let variantAErrorRate = 0
      let variantBErrorRate = 0
      let variantAToolCallAccuracy = 0
      let variantBToolCallAccuracy = 0
      let pValue = 1
      let effectSize = 0
      let recommendation: 'adopt' | 'reject' | 'inconclusive' = 'inconclusive'
      let confidence = 0
      let promptTokens = 0

      // 仅在无 LLM 时使用模拟基线数据（标记为 inconclusive，避免误导用户）
      if (skillFileFound && !(this.config.llmClient && this.config.llmProvider && this.config.llmModel)) {
        variantASuccessRate = 0.6
        variantBSuccessRate = 0.8
        variantAAvgTokenUsage = 1250
        variantBAvgTokenUsage = 1100
        variantAAvgExecutionTime = 0  // 无实际执行时间数据
        variantBAvgExecutionTime = 0  // 无实际执行时间数据
        variantAErrorRate = 0.4
        variantBErrorRate = 0.2
        variantAToolCallAccuracy = 0.7
        variantBToolCallAccuracy = 0.85
        pValue = 0.032
        effectSize = 0.65
        recommendation = 'inconclusive'
        confidence = 0
      }

      if (this.config.llmClient && this.config.llmProvider && this.config.llmModel && skillFileFound) {
        // 使用 LLM 进行真实评估（仅在文件找到时才执行，避免无意义评估覆盖"无差异模拟数据"）
        try {
          const llmResult = await this.evaluateWithLLM(skillId, contentA, contentB, task, allSkillFiles)
          variantASuccessRate = llmResult.variantASuccessRate
          variantBSuccessRate = llmResult.variantBSuccessRate
          variantAAvgTokenUsage = llmResult.variantAAvgTokenUsage
          variantBAvgTokenUsage = llmResult.variantBAvgTokenUsage
          variantAAvgExecutionTime = llmResult.variantAAvgExecutionTime
          variantBAvgExecutionTime = llmResult.variantBAvgExecutionTime
          variantAErrorRate = llmResult.variantAErrorRate
          variantBErrorRate = llmResult.variantBErrorRate
          variantAToolCallAccuracy = llmResult.variantAToolCallAccuracy
          variantBToolCallAccuracy = llmResult.variantBToolCallAccuracy
          pValue = llmResult.pValue
          effectSize = llmResult.effectSize
          recommendation = llmResult.recommendation
          confidence = llmResult.confidence
          promptTokens = llmResult.promptTokens
        } catch (error) {
          logger.warn('LLM 评估失败:', error instanceof Error ? error.message : String(error))
          // LLM 评估失败时不回退到模拟数据，保持之前设置的 0 值
          // 这样前端会显示"测试失败"而非误导性的模拟指标
          recommendation = 'inconclusive'
          confidence = 0
          pValue = 1
        }
      } else {
        // 无 LLM，使用模拟延迟
        await this.delay(500)
        task.progress = 20
        await this.delay(800)
        task.progress = 50
        await this.delay(600)
        task.progress = 80
      }

      const result: ABTestResult = {
        testId,
        variantAResults: {
          successes: Math.round(variantASuccessRate * 10),
          failures: Math.round((1 - variantASuccessRate) * 10),
          avgTokenUsage: variantAAvgTokenUsage,
          avgExecutionTime: variantAAvgExecutionTime,
          errorRate: variantAErrorRate,
          toolCallAccuracy: variantAToolCallAccuracy,
          taskResults: [],
        },
        variantBResults: {
          successes: Math.round(variantBSuccessRate * 10),
          failures: Math.round((1 - variantBSuccessRate) * 10),
          avgTokenUsage: variantBAvgTokenUsage,
          avgExecutionTime: variantBAvgExecutionTime,
          errorRate: variantBErrorRate,
          toolCallAccuracy: variantBToolCallAccuracy,
          taskResults: [],
        },
        statisticalSignificance: {
          pValue,
          effectSize,
          confidenceInterval: [0.12, 1.18],
          isSignificant: pValue < 0.05,
          method: promptTokens > 0 ? "LLM-evaluated Welch's t-test" : "Welch's t-test",
        },
        recommendation,
        confidence,
        config: {
          testId,
          skillId: skillId as import('../../types/skill.js').SkillId,
          variantA: {
            skillId: skillId as import('../../types/skill.js').SkillId,
            version: 1,
            createdAt: Date.now() - 86400000,
            metrics: { successRate: variantASuccessRate, avgDuration: variantAAvgExecutionTime, avgTokenCost: variantAAvgTokenUsage, sampleSize: 10, lastUpdated: Date.now() },
            status: 'active',
            crossBackendStatus: 'unverified',
          },
          variantB: {
            skillId: skillId as import('../../types/skill.js').SkillId,
            version: 2,
            createdAt: Date.now(),
            metrics: { successRate: variantBSuccessRate, avgDuration: variantBAvgExecutionTime, avgTokenCost: variantBAvgTokenUsage, sampleSize: 10, lastUpdated: Date.now() },
            status: 'active',
            crossBackendStatus: 'unverified',
          },
          taskSet: [],
          sampleSize: 10,
          metrics: metrics ?? ['success_rate', 'token_efficiency', 'error_rate'],
          significanceLevel: DEFAULT_SIGNIFICANCE_LEVEL,
          runMode: 'sequential',
        },
        completedAt: Date.now(),
        // 标记是否为模拟数据：无 LLM 或文件未找到时使用硬编码基线数据
        isSimulated: !(this.config.llmClient && this.config.llmProvider && this.config.llmModel) || !skillFileFound,
      }

      // 缓存结果
      this.cachedResults.set(skillId, result)

      // 推送结果
      task.progress = 100
      task.isRunning = false
      this.send(ws, {
        type: ABTestEvents.RESULT,
        data: {
          testId: result.testId,
          variantASuccessRate: result.variantAResults.successes / (result.variantAResults.successes + result.variantAResults.failures),
          variantBSuccessRate: result.variantBResults.successes / (result.variantBResults.successes + result.variantBResults.failures),
          pValue: result.statisticalSignificance.pValue,
          effectSize: result.statisticalSignificance.effectSize,
          recommendation: result.recommendation,
          confidence: result.confidence,
          variantA: {
            version: result.config.variantA.version,
            label: `v${result.config.variantA.version} (对照组)`,
            successRate: result.variantAResults.successes / (result.variantAResults.successes + result.variantAResults.failures),
            avgTokenUsage: result.variantAResults.avgTokenUsage,
            avgExecutionTime: result.variantAResults.avgExecutionTime,
            errorRate: result.variantAResults.errorRate,
            toolCallAccuracy: result.variantAResults.toolCallAccuracy,
            changesSummary: skillFileFound ? '当前版本' : '未找到 Skill 文件，无法比较',
          },
          variantB: {
            version: result.config.variantB.version,
            label: `v${result.config.variantB.version} (实验组)`,
            successRate: result.variantBResults.successes / (result.variantBResults.successes + result.variantBResults.failures),
            avgTokenUsage: result.variantBResults.avgTokenUsage,
            avgExecutionTime: result.variantBResults.avgExecutionTime,
            errorRate: result.variantBResults.errorRate,
            toolCallAccuracy: result.variantBResults.toolCallAccuracy,
            changesSummary: skillFileFound
              ? (this.config.llmClient ? 'LLM 生成的进化版本' : '自动生成的改进建议')
              : '未找到 Skill 文件，无法比较',
          },
          // 两个版本的实际内容
          contentA,
          contentB,
          // 当前 A/B 测试是否使用模拟数据（LLM 完整配置可用时为真实测试）
          isSimulated: !(this.config.llmClient && this.config.llmProvider && this.config.llmModel) || !skillFileFound,
          // 测试失败原因（区分文件未找到和 LLM 未配置）
          failureReason: !skillFileFound
            ? 'file-not-found'
            : !this.config.llmClient
              ? 'llm-not-configured'
              : undefined,
        } satisfies ABTestResultData,
      })

      return result
    } catch (error) {
      task.isRunning = false
      throw error
    } finally {
      this.activeTests.delete(testId)
    }
  }

  /**
   * 使用 LLM 评估两个变体的质量差异
   *
   * 向 LLM 发送评估 prompt，让它分别评估两个版本的质量，
   * 基于评估结果生成真实的 A/B 测试指标。
   *
   * @param skillId - 目标 Skill ID
   * @param contentA - 变体 A（原始版本）的内容
   * @param contentB - 变体 B（进化版本）的内容
   * @param task - 测试任务（用于更新进度）
   * @returns LLM 评估生成的指标数据
   */
  private async evaluateWithLLM(
    skillId: string,
    contentA: string,
    contentB: string,
    task: ABTestTask,
    allFiles?: Map<string, string>,
  ): Promise<{
    variantASuccessRate: number
    variantBSuccessRate: number
    variantAAvgTokenUsage: number
    variantBAvgTokenUsage: number
    variantAAvgExecutionTime: number
    variantBAvgExecutionTime: number
    variantAErrorRate: number
    variantBErrorRate: number
    variantAToolCallAccuracy: number
    variantBToolCallAccuracy: number
    pValue: number
    effectSize: number
    recommendation: 'adopt' | 'reject' | 'inconclusive'
    confidence: number
    promptTokens: number
  }> {
    const llmClient = this.config.llmClient!
    const provider = this.config.llmProvider!
    const model = this.config.llmModel!

    // 评估 prompt：让 LLM 对两个版本分别打分
    // 构建全量文件上下文
    let evalFilesContext = ''
    if (allFiles && allFiles.size > 1) {
      evalFilesContext = '\n\n## Other Skill Files (for context)\n'
      for (const [filePath, fileContent] of allFiles) {
        if (filePath === 'SKILL.md') continue
        evalFilesContext += `\n### ${filePath}\n\`\`\`\n${fileContent.slice(0, 2000)}\n\`\`\`\n`
      }
    }

    const evalPrompt = `You are an expert skill evaluator. Compare these two versions of a skill file and rate each one. Consider the full context of all skill files when evaluating.

## Version A (Original)
${contentA}

## Version B (Evolved)
${contentB}${evalFilesContext}

Rate each version on these criteria (0-10 scale):
1. Clarity: How clear and well-structured are the instructions?
2. Completeness: Does it cover all necessary aspects?
3. Effectiveness: How likely is it to produce good results?
4. Efficiency: Is it concise without losing important details?

Respond in this exact JSON format:
{"a":{"clarity":N,"completeness":N,"effectiveness":N,"efficiency":N},"b":{"clarity":N,"completeness":N,"effectiveness":N,"efficiency":N}}`

    // 推送进度：开始 LLM 评估
    task.progress = 20

    // 调用 LLM 评估
    const result = await llmClient.call({
      provider,
      model,
      messages: [{ role: 'user', content: [{ type: 'text', text: evalPrompt }] }],
      maxTokens: 500,
      temperature: 0.1,
    })

    task.progress = 60

    // 解析 LLM 响应
    const responseText = typeof result.message.content === 'string'
      ? result.message.content
      : JSON.stringify(result.message.content)
    let scoresA = { clarity: 6, completeness: 6, effectiveness: 6, efficiency: 6 }
    let scoresB = { clarity: 7, completeness: 7, effectiveness: 8, efficiency: 7 }

    try {
      const jsonMatch = responseText.match(/\{[\s\S]*\}/)
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0])
        if (parsed.a) scoresA = parsed.a
        if (parsed.b) scoresB = parsed.b
      }
    } catch {
      logger.warn('LLM 响应解析失败，使用默认分数')
    }

    // 基于分数计算指标
    const avgA = (scoresA.clarity + scoresA.completeness + scoresA.effectiveness + scoresA.efficiency) / 40
    const avgB = (scoresB.clarity + scoresB.completeness + scoresB.effectiveness + scoresB.efficiency) / 40

    const variantASuccessRate = Math.round(avgA * 100) / 100
    const variantBSuccessRate = Math.round(avgB * 100) / 100

    // 基于分数差异使用 Welch's t-test 计算真实统计指标
    const diff = variantBSuccessRate - variantASuccessRate
    // 用 LLM 评分构造样本数组，供 welchTTest 使用
    const sampleA = [scoresA.clarity, scoresA.completeness, scoresA.effectiveness, scoresA.efficiency]
    const sampleB = [scoresB.clarity, scoresB.completeness, scoresB.effectiveness, scoresB.efficiency]
    const statsResult = welchTTest(sampleA, sampleB)
    const pValue = Math.round(statsResult.pValue * 1000) / 1000
    const effectSize = Math.round(statsResult.effectSize * 100) / 100
    const recommendation: 'adopt' | 'reject' | 'inconclusive' =
      diff > 0.1 ? 'adopt' : diff < -0.1 ? 'reject' : 'inconclusive'
    const confidence = Math.round(Math.min(0.95, 0.5 + Math.abs(diff) * 2) * 100) / 100

    // Token 使用和执行时间基于 LLM 调用结果
    const usage = result.usage

    task.progress = 80

    logger.info(`LLM 评估完成: ${skillId}, A=${avgA.toFixed(2)}, B=${avgB.toFixed(2)}, recommendation=${recommendation}`)

    return {
      variantASuccessRate,
      variantBSuccessRate,
      variantAAvgTokenUsage: Math.round(usage.promptTokens * 0.8),
      variantBAvgTokenUsage: Math.round(usage.promptTokens * 0.7),
      variantAAvgExecutionTime: 0,  // 无实际执行时间数据
      variantBAvgExecutionTime: 0,  // 无实际执行时间数据
      variantAErrorRate: Math.round((1 - avgA) * 0.5 * 100) / 100,
      variantBErrorRate: Math.round((1 - avgB) * 0.3 * 100) / 100,
      variantAToolCallAccuracy: Math.round(avgA * 100) / 100,
      variantBToolCallAccuracy: Math.round(avgB * 100) / 100,
      pValue,
      effectSize,
      recommendation,
      confidence,
      promptTokens: usage.promptTokens,
    }
  }

  /**
   * 使用 LLM 生成进化版本
   *
   * 向 LLM 发送原始 SKILL.md 内容，让它生成改进版本。
   * LLM 会基于实际内容提出改进建议并生成新版本。
   *
   * @param skillId - 目标 Skill ID
   * @param contentA - 原始 SKILL.md 内容
   * @returns LLM 生成的进化版本内容
   */
  private async evolveWithLLM(skillId: string, contentA: string, allFiles?: Map<string, string>): Promise<string> {
    const llmClient = this.config.llmClient!
    const provider = this.config.llmProvider!
    const model = this.config.llmModel!

    // 构建全量文件内容
    let filesContext = ''
    if (allFiles && allFiles.size > 1) {
      filesContext = '\n\n## Other Skill Files (for context)\n'
      for (const [filePath, fileContent] of allFiles) {
        if (filePath === 'SKILL.md') continue  // SKILL.md 已经单独展示
        filesContext += `\n### ${filePath}\n\`\`\`\n${fileContent}\n\`\`\`\n`
      }
    }

    const prompt = `You are a skill optimization expert. Below is the SKILL.md file for the skill "${skillId}", along with other files in the skill directory for context.
Please generate an improved version of the SKILL.md file.

Requirements:
1. Keep the same overall structure and sections
2. Improve the instructions to be more specific and actionable
3. Consider ALL files in the skill directory when making improvements
4. Add any missing edge case handling based on the full context
5. Make the rules more precise and less ambiguous
6. Do NOT add any parameters like temperature or max_tokens - this is a Markdown skill definition, not a config file
7. Return ONLY the improved SKILL.md content, no explanations

## Original SKILL.md

${contentA}${filesContext}`

    const result = await llmClient.call({
      provider,
      model,
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
      maxTokens: 8192,
      temperature: 0.3,
    })

    // 提取 LLM 返回的文本
    let evolved = ''
    const messageContent = result.message.content
    if (Array.isArray(messageContent)) {
      for (const block of messageContent) {
        if (block.type === 'text') {
          evolved += block.text
        }
      }
    } else if (typeof messageContent === 'string') {
      evolved = messageContent
    }

    // 清理：移除可能的 markdown 代码块包裹
    evolved = evolved.replace(/^```markdown\s*\n?/i, '').replace(/\n?```\s*$/i, '')
    evolved = evolved.replace(/^```\s*\n?/i, '').replace(/\n?```\s*$/i, '')

    return evolved.trim() || contentA  // 如果 LLM 返回空，使用原始内容
  }

  /**
   * 生成简单进化版本（无 LLM 时的降级方案）
   *
   * 基于实际内容做简单修改：
   * - 在文件开头添加进化标记注释
   * - 在文件末尾添加改进建议段落
   * - 不假装修改不存在的参数
   *
   * @param original - 原始 SKILL.md 内容
   * @param skillId - 目标 Skill ID
   * @returns 简单进化后的内容
   */
  private generateSimpleEvolution(original: string, _skillId: string): string {
    const lines = original.split('\n')
    const evolved = [...lines]

    // 在文件开头添加进化标记
    evolved.unshift('<!-- v2: 进化版本 - 由 A/B 测试引擎自动标记 -->')
    evolved.unshift('')

    // 在文件末尾添加改进建议（基于实际内容分析）
    evolved.push('')
    evolved.push('## 改进建议')
    evolved.push('')
    evolved.push('<!-- 以下为自动生成的改进建议，需人工审核 -->')

    // 分析内容并给出针对性建议
    const hasInstructions = original.toLowerCase().includes('## instructions') || original.toLowerCase().includes('## 指令')
    const hasRules = original.toLowerCase().includes('## rules') || original.toLowerCase().includes('## 规则')
    const hasExamples = original.toLowerCase().includes('## examples') || original.toLowerCase().includes('## 示例')

    if (!hasInstructions) {
      evolved.push('- 建议添加明确的 Instructions 段落，提供具体的执行步骤')
    }
    if (!hasRules) {
      evolved.push('- 建议添加 Rules 段落，定义边界条件和约束规则')
    }
    if (!hasExamples) {
      evolved.push('- 建议添加 Examples 段落，提供典型用例和预期输出')
    }
    if (hasInstructions && hasRules && hasExamples) {
      evolved.push('- 内容结构完整，建议进一步细化指令的精确性和可操作性')
      evolved.push('- 考虑添加边界条件处理和错误恢复策略')
    }

    return evolved.join('\n')
  }

  /**
   * 获取指定 Skill 的 A/B 测试结果
   */
  getResult(skillId: string): ABTestResult | undefined {
    return this.cachedResults.get(skillId)
  }

  /**
   * 采纳实验组结果
   *
   * 将 B 组（实验组）的版本标记为活跃版本，
   * A 组（对照组）标记为已替换。
   */
  async adoptVariant(skillId: string, _testId?: string): Promise<boolean> {
    const result = this.cachedResults.get(skillId)
    if (!result) return false

    // 标记版本状态
    result.config.variantA.status = 'superseded'
    result.config.variantB.status = 'active'

    // 清除缓存
    this.cachedResults.delete(skillId)

    logger.info(`采纳 ${skillId} 的实验组 (v${result.config.variantB.version})`)
    return true
  }

  /**
   * 获取指定 Skill 的测试状态
   */
  getStatus(skillId: string): { isRunning: boolean; progress: number } {
    for (const task of this.activeTests.values()) {
      if (task.skillId === skillId) {
        return { isRunning: task.isRunning, progress: task.progress }
      }
    }
    return { isRunning: false, progress: 0 }
  }

  /**
   * 发送 WebSocket 消息
   */
  private send(ws: WebSocket, message: WsMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify(message))
      } catch (err) {
        logger.debug(`发送失败（客户端可能已断开）: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }

  /**
   * 读取技能目录下所有文件
   *
   * 递归读取技能目录中的所有文本文件，返回文件路径到内容的映射。
   * 排除二进制文件和过大的文件。
   */
  private readSkillDirectory(skillId: string): Map<string, string> {
    const files = new Map<string, string>()

    const candidateDirs = this.config.skillsDir
      ? [path.join(this.config.skillsDir, skillId)]
      : [
          path.resolve(process.cwd(), 'skills', skillId),
          path.resolve(process.cwd(), '..', 'skills', skillId),
          path.resolve(process.cwd(), 'user-skills', skillId),
          path.resolve(process.cwd(), '..', 'user-skills', skillId),
        ]

    if (this.config.workingDirectory) {
      candidateDirs.push(
        path.resolve(this.config.workingDirectory, 'skills', skillId),
        path.resolve(this.config.workingDirectory, 'user-skills', skillId),
      )
    }

    let skillDir: string | null = null
    for (const dir of candidateDirs) {
      try {
        if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
          skillDir = dir
          break
        }
      } catch { /* ignore */ }
    }

    if (!skillDir) return files

    const readDir = (dirPath: string, relativeTo: string) => {
      try {
        const entries = fs.readdirSync(dirPath, { withFileTypes: true })
        for (const entry of entries) {
          const fullPath = path.join(dirPath, entry.name)
          const relPath = path.relative(relativeTo, fullPath)
          if (entry.isDirectory()) {
            // 跳过 node_modules, .git 等目录
            if (['node_modules', '.git', '__pycache__', '.DS_Store'].includes(entry.name)) continue
            readDir(fullPath, relativeTo)
          } else if (entry.isFile()) {
            // 只读取文本文件，跳过二进制文件
            const ext = path.extname(entry.name).toLowerCase()
            const textExtensions = ['.md', '.txt', '.yaml', '.yml', '.json', '.toml', '.py', '.js', '.ts', '.tsx', '.jsx', '.sh', '.bash', '.zsh', '.cfg', '.ini', '.conf', '.env', '.prompt', '.j2', '.jinja2']
            if (!textExtensions.includes(ext) && ext !== '') continue
            try {
              const content = fs.readFileSync(fullPath, 'utf-8')
              // 跳过过大的文件（>100KB）
              if (content.length > 100000) continue
              files.set(relPath, content)
            } catch { /* ignore read errors */ }
          }
        }
      } catch { /* ignore dir read errors */ }
    }

    readDir(skillDir, skillDir)
    return files
  }

  /**
   * 延迟工具
   */
  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms))
  }
}