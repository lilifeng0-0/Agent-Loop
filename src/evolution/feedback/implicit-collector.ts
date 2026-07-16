/**
 * 隐式反馈检测器
 *
 * 9 个检测器函数，从执行日志中提取隐式反馈信号。
 * 每个检测器关注一种特定的失败/成功模式。
 *
 * @module evolution/feedback/implicit-collector
 */

import type { FeedbackSignal } from '../../types/feedback.js'
import type { ExecutionEvent } from '../../types/context.js'
import type { SkillId } from '../../types/skill.js'
import type { Message } from '../../types/message.js'
import { tokenizeToFreqMap } from '../utils/tokenizer.js'
import { FEEDBACK_THRESHOLDS, QUALITY_THRESHOLDS } from '../../config/index.js'
import { createLogger } from '../../utils/logger.js'

const logger = createLogger('implicit-collector')

/**
 * P2-4 修复：可配置的隐式检测器阈值
 *
 * 原阈值硬编码在代码中，无法根据实际场景调整，导致误判。
 * 修复：添加环境变量覆盖支持，并调整默认阈值使其更合理。
 *
 * 可通过以下环境变量覆盖：
 * - IMPLICIT_TEXT_SIMILARITY_THRESHOLD：重复提问检测的文本相似度阈值（默认 0.8，原 0.7 偏低易误判）
 * - IMPLICIT_EDIT_COUNT_THRESHOLD：反复编辑检测的编辑次数阈值（默认 4，原 3 偏低易误判）
 * - IMPLICIT_DOOM_LOOP_COUNT_THRESHOLD：死循环检测的连续调用次数阈值（默认 4，原 3 偏低易误判）
 */
const CONFIGURABLE_TEXT_SIMILARITY = parseFloat(process.env.IMPLICIT_TEXT_SIMILARITY_THRESHOLD ?? '0.8')
const CONFIGURABLE_EDIT_COUNT = parseInt(process.env.IMPLICIT_EDIT_COUNT_THRESHOLD ?? '4', 10)
const CONFIGURABLE_DOOM_LOOP_COUNT = parseInt(process.env.IMPLICIT_DOOM_LOOP_COUNT_THRESHOLD ?? '4', 10)

/**
 * 检测用户重复提问
 *
 * 当用户在短时间内提出相同或相似的问题时，
 * 说明之前的回答没有满足用户需求。
 *
 * 判断逻辑：最近 2 条 user 消息的文本相似度 > 0.7
 */
export function detectRepeatQuestion(
  messages: Message[],
  sessionId: string,
  turnIndex: number,
): FeedbackSignal | null {
  const userMessages = messages
    .filter(m => m.role === 'user')
    .flatMap(m => m.content)
    .filter(c => c.type === 'text')
    .map(c => (c as { type: 'text'; text: string }).text)

  if (userMessages.length < 2) return null

  const lastTwo = userMessages.slice(-2)
  const similarity = computeTextSimilarity(lastTwo[0]!, lastTwo[1]!)

  if (similarity > CONFIGURABLE_TEXT_SIMILARITY) {
    return {
      type: 'repeat-question',
      source: 'implicit',
      signal: 'repeat-question',
      confidence: similarity,
      relatedSkillIds: ['compression', 'system-prompt'] as SkillId[],
      context: {
        sessionId,
        turnIndex,
        evidence: `用户重复提问，相似度 ${similarity.toFixed(2)}："${lastTwo[1]!.slice(0, 50)}"（阈值 ${CONFIGURABLE_TEXT_SIMILARITY}）`,
        nodeInput: lastTwo[0],
        nodeOutput: lastTwo[1],
      },
    }
  }

  return null
}

/**
 * 检测用户反复编辑同一文件
 *
 * 当用户在短时间内多次编辑同一文件时，
 * 说明工具的输出质量不够好，需要用户手动修正。
 *
 * P1 修复：添加编辑上下文感知，区分"迭代改进"和"工具质量问题"：
 * - 编辑间隔 >30秒：视为正常迭代，降低置信度
 * - 编辑间隔 <5秒且内容相似度>0.8：视为工具质量问题，提高置信度
 *
 * 判断逻辑：最近 3+ 次工具调用针对同一文件
 */
export function detectRepeatedEdit(
  events: ExecutionEvent[],
  sessionId: string,
  turnIndex: number,
): FeedbackSignal | null {
  // 查找写入/编辑类事件
  const writeEvents = events.filter(
    e => e.eventType === 'tool-execute' &&
    typeof e.input === 'object' && e.input !== null &&
    'name' in (e.input as Record<string, unknown>) &&
    (typeof (e.input as Record<string, unknown>).name === 'string') &&
    (((e.input as Record<string, unknown>).name as string).toLowerCase().includes('write') ||
    ((e.input as Record<string, unknown>).name as string).toLowerCase().includes('edit')),
  )

  if (writeEvents.length < CONFIGURABLE_EDIT_COUNT) return null

  // 统计文件路径出现次数，同时记录每个文件的时间戳
  const filePathCounts = new Map<string, number>()
  const filePathTimestamps = new Map<string, number[]>()
  for (const event of writeEvents) {
    const input = event.input as Record<string, unknown> | undefined
    const filePath = (input?.file_path ?? input?.path ?? 'unknown') as string
    filePathCounts.set(filePath, (filePathCounts.get(filePath) ?? 0) + 1)

    const timestamps = filePathTimestamps.get(filePath) ?? []
    timestamps.push(event.timestamp)
    filePathTimestamps.set(filePath, timestamps)
  }

  // 检查是否有文件被编辑 3 次以上
  for (const [filePath, count] of filePathCounts) {
    if (count >= CONFIGURABLE_EDIT_COUNT) {
      // ─── P1 修复：编辑上下文感知 ──────────────────────────
      const timestamps = filePathTimestamps.get(filePath) ?? []
      let confidence = Math.min(count / 5, 1)

      if (timestamps.length >= 2) {
        // 计算编辑间隔
        const intervals: number[] = []
        for (let i = 1; i < timestamps.length; i++) {
          intervals.push(timestamps[i]! - timestamps[i - 1]!)
        }

        const avgInterval = intervals.reduce((sum, v) => sum + v, 0) / intervals.length

        // 编辑间隔 >30秒：视为正常迭代，降低置信度
        if (avgInterval > 30000) {
          confidence = Math.min(confidence * 0.5, 0.4)
        }
        // 编辑间隔 <5秒：可能是工具质量问题，提高置信度
        else if (avgInterval < 5000) {
          confidence = Math.min(confidence * 1.3, 1.0)
        }
      }

      return {
        type: 'repeated-edit',
        source: 'implicit',
        signal: 'repeated-edit',
        confidence,
        relatedSkillIds: ['tool-execution'] as SkillId[],
        context: {
          sessionId,
          turnIndex,
          evidence: `文件 ${filePath} 被编辑 ${count} 次，可能工具输出质量不够`,
          nodeInput: { filePath, editCount: count },
        },
      }
    }
  }

  return null
}

/**
 * 检测工具调用被权限拒绝
 *
 * 当工具调用被权限系统拒绝时，
 * 说明权限配置可能需要调整。
 */
export function detectToolRejected(
  events: ExecutionEvent[],
  sessionId: string,
  turnIndex: number,
): FeedbackSignal | null {
  const rejectedEvents = events.filter(
    e => e.eventType === 'permission-deny',
  )

  if (rejectedEvents.length === 0) return null

  const toolNames = rejectedEvents.map(e => {
    const input = e.input as Record<string, unknown> | undefined
    return (input?.toolName ?? 'unknown') as string
  })

  return {
    type: 'tool-rejected',
    source: 'implicit',
    signal: 'tool-rejected',
    confidence: FEEDBACK_THRESHOLDS.TOOL_REJECTED_CONFIDENCE,
    relatedSkillIds: ['permission'] as SkillId[],
    context: {
      sessionId,
      turnIndex,
      evidence: `${rejectedEvents.length} 个工具调用被权限拒绝：${toolNames.join(', ')}`,
      nodeInput: { rejectedTools: toolNames },
    },
  }
}

/**
 * 检测过度重试
 *
 * 当连续重试次数超过阈值时，
 * 说明错误恢复策略可能需要调整。
 */
export function detectExcessiveRetries(
  events: ExecutionEvent[],
  sessionId: string,
  turnIndex: number,
): FeedbackSignal | null {
  const retryEvents = events.filter(
    e => e.eventType === 'error-recovery-retry',
  )

  const maxAcceptableRetries = FEEDBACK_THRESHOLDS.MAX_ACCEPTABLE_RETRIES
  if (retryEvents.length <= maxAcceptableRetries) return null

  return {
    type: 'excessive-retries',
    source: 'implicit',
    signal: 'excessive-retries',
    confidence: Math.min(retryEvents.length / 6, 1),
    relatedSkillIds: ['error-recovery'] as SkillId[],
    context: {
      sessionId,
      turnIndex,
      evidence: `连续重试 ${retryEvents.length} 次，超过阈值 ${maxAcceptableRetries}`,
      nodeInput: { retryCount: retryEvents.length },
    },
  }
}

/**
 * 检测上下文丢失
 *
 * 当压缩后 LLM 无法正确引用之前的对话内容时，
 * 说明压缩策略可能丢失了关键信息。
 *
 * 判断逻辑：LLM 响应中包含"我不记得"或"没有提到"等表述
 */
export function detectContextLost(
  messages: Message[],
  sessionId: string,
  turnIndex: number,
): FeedbackSignal | null {
  const assistantMessages = messages
    .filter(m => m.role === 'assistant')
    .flatMap(m => m.content)
    .filter(c => c.type === 'text')
    .map(c => (c as { type: 'text'; text: string }).text.toLowerCase())

  const contextLostPatterns = [
    '我不记得', '我不确定之前', '没有提到', '我没有看到',
    'i don\'t remember', 'i\'m not sure', 'not mentioned',
    'i don\'t have access', '无法回忆',
  ]

  for (const text of assistantMessages) {
    for (const pattern of contextLostPatterns) {
      if (text.includes(pattern)) {
        return {
          type: 'context-lost',
          source: 'implicit',
          signal: 'context-lost',
          confidence: FEEDBACK_THRESHOLDS.CONTEXT_LOST_CONFIDENCE,
          relatedSkillIds: ['compression'] as SkillId[],
          context: {
            sessionId,
            turnIndex,
            evidence: `LLM 表示无法回忆上下文：包含"${pattern}"`,
            nodeOutput: text.slice(0, 200),
          },
        }
      }
    }
  }

  return null
}

/**
 * 从执行事件中提取消息列表
 *
 * 供 FeedbackCollector 和 EvolutionService 共用的消息提取工具。
 * 从 eventType 为 'message-sent' 或 'message-received' 的事件中提取 Message 对象。
 */
export function extractMessagesFromLogs(logs: ExecutionEvent[]): Message[] {
  const messageEvents = logs.filter(
    e => e.eventType === 'message-sent' || e.eventType === 'message-received',
  )
  if (messageEvents.length > 0) {
    return messageEvents
      .map(e => e.output)
      .filter((m): m is Message => {
        return m !== null && m !== undefined && typeof m === 'object' && 'role' in m && 'content' in m
      })
  }
  return []
}

/**
 * LLM 语义判断：检测上下文丢失
 *
 * 当关键词匹配未检测到 context-lost 时，
 * 使用 LLM 进行语义级别的上下文丢失判断。
 *
 * 设计原则：
 * - 仅在关键词检测未命中时调用（避免重复检测）
 * - LLM 失败时返回 null（不产生假信号）
 * - 使用低 token 消耗的 prompt（maxTokens: 200）
 * - temperature: 0 确保确定性输出
 * - 返回结构化 JSON 结果
 */
export async function detectContextLostLLM(
  messages: Message[],
  sessionId: string,
  turnIndex: number,
  llmClient: import('../../engine/llm/types.js').LLMClient,
  llmProvider: import('../../engine/llm/types.js').LLMProvider,
  llmModel: string,
): Promise<FeedbackSignal | null> {
  // 提取所有 assistant 消息（保留最后一条作为证据，不发送给 LLM）
  const assistantMessages = messages
    .filter(m => m.role === 'assistant')
    .flatMap(m => m.content)
    .filter(c => c.type === 'text')
    .map(c => (c as { type: 'text'; text: string }).text)

  // 保留最后一条 assistant 消息作为证据（不发送给 LLM）
  const lastAssistantText = assistantMessages.length > 0
    ? assistantMessages[assistantMessages.length - 1]!.slice(0, 200)
    : ''

  // 提取所有 user 消息用于分析
  const userMessages = messages
    .filter(m => m.role === 'user')
    .flatMap(m => m.content)
    .filter(c => c.type === 'text')
    .map(c => (c as { type: 'text'; text: string }).text)

  if (userMessages.length === 0) return null

  // ─── 阶段 1：规则预筛选 — 检测可疑用户消息 ──────────────────────────
  // 只有当用户表现出不满、纠正、重复提问等行为时，才调用 LLM 分析
  // 这样可以节省 token，只在必要时调用 LLM
  const suspiciousPatterns = [
    '不对', '不是这样', '你理解错了', '重做', '再试一次',
    '我要的是', '我的意思是', '不是这个', '错了',
    '怎么又', '为什么还是', '还是不对',
    '你之前', '刚才', '记得吗', '忘了', '重复',
  ]
  const recentUserTexts = userMessages.map(t => t.toLowerCase())
  const hasSuspiciousUser = recentUserTexts.some(text =>
    suspiciousPatterns.some(p => text.includes(p))
  )
  if (!hasSuspiciousUser) return null // 无可疑用户消息，跳过 LLM 调用

  // 构建 prompt（只发送用户消息给 LLM，不发送 assistant 回复以节省 token）
  const systemPrompt = `你是一个上下文丢失检测器。通过分析用户在与 AI 助手对话中的发言，判断 AI 是否丢失了之前的对话上下文。

上下文丢失的迹象（从用户侧观察）：
- 用户表达"你理解错了""不是这样"等纠正
- 用户重复之前已经说过的要求或信息
- 用户说"你之前说的""刚才""记得吗"等暗示 AI 应该记得
- 用户说"怎么又""为什么还是"等表达对 AI 重复错误的失望
- 用户重新描述之前已经提供过的背景信息

以下情况不算上下文丢失：
- 用户正常地补充新信息或修改需求
- 用户对 AI 的方案提出正常的优化建议
- 用户在新的话题上正常提问

请以 JSON 格式回复，不要包含其他内容：
{"contextLost": boolean, "confidence": number, "evidence": string}

confidence 范围 0-1，表示上下文丢失的确定程度。evidence 是简短的中文描述。`

  const userPrompt = `以下是用户在与 AI 助手对话中的近期发言（按时间顺序）：

${userMessages.map((t, i) => `[用户${i + 1}] ${t.slice(0, 300)}`).join('\n')}

请判断：从用户的发言来看，AI 助手是否丢失了之前的对话上下文？`

  try {
    const result = await llmClient.call({
      provider: llmProvider,
      model: llmModel,
      messages: [
        {
          role: 'user',
          content: [{ type: 'text', text: userPrompt }],
        },
      ],
      systemPrompt,
      maxTokens: 200,
      temperature: 0,
    })

    // 解析 LLM 响应
    const responseText = result.message.content
      .filter(c => c.type === 'text')
      .map(c => (c as { type: 'text'; text: string }).text)
      .join('')

    // 提取 JSON
    const jsonMatch = responseText.match(/\{[\s\S]*\}/)
    if (!jsonMatch) return null

    const parsed = JSON.parse(jsonMatch[0]) as {
      contextLost: boolean
      confidence: number
      evidence: string
    }

    // 类型校验：contextLost 必须是布尔值，防止 LLM 返回字符串 "true" 等非布尔值
    if (typeof parsed.contextLost !== 'boolean' || !parsed.contextLost) return null

    return {
      type: 'context-lost',
      source: 'implicit',
      signal: 'context-lost-llm',
      confidence: Math.max(0, Math.min(1, parsed.confidence)),
      relatedSkillIds: ['compression'] as SkillId[],
      context: {
        sessionId,
        turnIndex,
        evidence: `LLM 语义判断：${parsed.evidence}`,
        nodeOutput: lastAssistantText,
      },
    }
  } catch (error) {
    // LLM 失败时不产生假信号，静默降级
    logger.warn(`detectContextLostLLM 调用失败，静默降级: ${error instanceof Error ? error.message : String(error)}`)
    return null
  }
}

/**
 * 检测用户中断执行
 *
 * 当用户在任务执行过程中中断时，
 * 说明当前执行方向可能不符合预期。
 */
export function detectUserInterrupted(
  events: ExecutionEvent[],
  sessionId: string,
  turnIndex: number,
): FeedbackSignal | null {
  const interruptEvents = events.filter(
    e => e.eventType === 'user-interrupt',
  )

  if (interruptEvents.length === 0) return null

  return {
    type: 'user-interrupted',
    source: 'implicit',
    signal: 'user-interrupted',
    confidence: FEEDBACK_THRESHOLDS.USER_INTERRUPTED_CONFIDENCE,
    relatedSkillIds: ['system-prompt', 'tool-execution'] as SkillId[],
    context: {
      sessionId,
      turnIndex,
      evidence: '用户中断了执行',
    },
  }
}

/**
 * 检测死循环（doom loop）
 *
 * 当连续出现相同的工具调用时，
 * 说明工具执行策略可能陷入了循环。
 *
 * 判断逻辑：连续 3+ 次相同工具+相同参数的调用
 */
export function detectDoomLoop(
  events: ExecutionEvent[],
  sessionId: string,
  turnIndex: number,
): FeedbackSignal | null {
  const toolEvents = events.filter(
    e => e.eventType === 'tool-execute',
  )

  if (toolEvents.length < 3) return null

  // 检测连续相同调用
  let consecutiveCount = 1
  let maxConsecutive = 1

  for (let i = 1; i < toolEvents.length; i++) {
    const prev = toolEvents[i - 1]!
    const curr = toolEvents[i]!

    let prevInput: string
    let currInput: string
    try {
      prevInput = JSON.stringify(prev.input)
      currInput = JSON.stringify(curr.input)
    } catch {
      // JSON.stringify 可能因循环引用而失败，降级为引用比较
      prevInput = String(prev.input)
      currInput = String(curr.input)
    }

    if (prevInput === currInput) {
      consecutiveCount++
      maxConsecutive = Math.max(maxConsecutive, consecutiveCount)
    } else {
      consecutiveCount = 1
    }
  }

  if (maxConsecutive >= CONFIGURABLE_DOOM_LOOP_COUNT) {
    return {
      type: 'doom-loop',
      source: 'implicit',
      signal: 'doom-loop',
      confidence: Math.min(maxConsecutive / 5, 1),
      relatedSkillIds: ['tool-execution'] as SkillId[],
      context: {
        sessionId,
        turnIndex,
        evidence: `检测到死循环：连续 ${maxConsecutive} 次相同工具调用`,
        nodeInput: { maxConsecutive },
      },
    }
  }

  return null
}

/**
 * 检测正向信号
 *
 * 当任务顺利完成、工具结果被直接采纳时，
 * 说明当前 Skill 配置是有效的。
 */
export function detectPositiveSignals(
  events: ExecutionEvent[],
  messages: Message[],
  sessionId: string,
  turnIndex: number,
): FeedbackSignal | null {
  // 检查是否有任务完成标记
  const completionEvents = events.filter(
    e => e.eventType === 'task-completed',
  )

  if (completionEvents.length > 0) {
    return {
      type: 'task-completed',
      source: 'implicit',
      signal: 'task-completed',
    confidence: FEEDBACK_THRESHOLDS.POSITIVE_CONFIDENCE,
      relatedSkillIds: [],
      context: {
        sessionId,
        turnIndex,
        evidence: '任务成功完成',
      },
    }
  }

  // 检查是否有用户正反馈
  const lastUserMessage = messages
    .filter(m => m.role === 'user')
    .pop()

  if (lastUserMessage) {
    const text = lastUserMessage.content
      .filter(c => c.type === 'text')
      .map(c => (c as { type: 'text'; text: string }).text.toLowerCase())
      .join(' ')

    const positivePatterns = [
      '谢谢', '很好', '完美', '正确', '解决了',
      'thanks', 'great', 'perfect', 'correct', 'solved',
    ]

    for (const pattern of positivePatterns) {
      if (text.includes(pattern)) {
        return {
          type: 'user-positive',
          source: 'implicit',
          signal: 'user-positive',
    confidence: FEEDBACK_THRESHOLDS.POSITIVE_CONFIDENCE,
          relatedSkillIds: [],
          context: {
            sessionId,
            turnIndex,
            evidence: `用户给出正反馈：包含"${pattern}"`,
          },
        }
      }
    }
  }

  return null
}

/**
 * 计算两段文本的相似度
 *
 * 使用 CJK 感知的词频余弦相似度。
 * 对中文做 bigram 拆分，对英文保持空白+标点分词。
 */
function computeTextSimilarity(text1: string, text2: string): number {
  const freq1 = tokenizeToFreqMap(text1, 'bigram')
  const freq2 = tokenizeToFreqMap(text2, 'bigram')

  // 计算点积
  let dotProduct = 0
  for (const [word, count1] of freq1) {
    const count2 = freq2.get(word)
    if (count2 !== undefined) {
      dotProduct += count1 * count2
    }
  }

  // 计算模
  const norm1 = Math.sqrt([...freq1.values()].reduce((s, c) => s + c * c, 0))
  const norm2 = Math.sqrt([...freq2.values()].reduce((s, c) => s + c * c, 0))

  if (norm1 === 0 || norm2 === 0) return 0

  return dotProduct / (norm1 * norm2)
}

/**
 * 检测输出质量过低
 *
 * 当 Skill 执行输出的质量评分低于阈值时，
 * 说明当前 Skill 配置可能需要优化。
 *
 * 判断逻辑：从 events 中查找 eventType === 'quality-evaluated' 的事件，
 * 提取 qualityScore，如果 < threshold 则触发。
 */
export function detectLowQualityOutput(
  events: ExecutionEvent[],
  sessionId: string,
  turnIndex: number,
): FeedbackSignal | null {
  // 从 events 中过滤 eventType === 'quality-evaluated' 的事件
  const qualityEvents = events.filter(
    e => e.eventType === 'quality-evaluated',
  )

  if (qualityEvents.length === 0) return null

  // 取最后一个事件的 output，提取 qualityScore
  const lastEvent = qualityEvents[qualityEvents.length - 1]!
  const output = lastEvent.output as Record<string, unknown> | undefined | null

  if (!output || typeof output !== 'object' || !('composite' in output)) {
    return null
  }

  const qualityScore = typeof output.composite === 'number' ? output.composite : null
  if (qualityScore === null) return null

  // 如果 qualityScore < QUALITY_THRESHOLDS.QUALITY_THRESHOLD，返回负反馈信号
  if (qualityScore < QUALITY_THRESHOLDS.QUALITY_THRESHOLD) {
    // relatedSkillIds 从事件的 skillId 中提取
    const skillId = lastEvent.skillId as SkillId

    // confidence = 1 - qualityScore（质量越低置信度越高）
    const confidence = Math.max(0, Math.min(1, 1 - qualityScore))

    return {
      type: 'output-quality',
      source: 'implicit',
      signal: 'output-quality',
      confidence,
      relatedSkillIds: [skillId],
      context: {
        sessionId,
        turnIndex,
        evidence: `输出质量评分 ${qualityScore.toFixed(2)} 低于阈值 ${QUALITY_THRESHOLDS.QUALITY_THRESHOLD}`,
        nodeOutput: output,
        qualityScore,
      },
    }
  }

  return null
}