/**
 * 验证脚本 — 用 agnes-1.5-flash API 验证 AgentLoop 新管道
 *
 * CLI output: intentionally using console.log for user-facing pipeline
 * verification output. This file is a standalone CLI tool, not a library
 * module — console.log is the correct output mechanism here.
 *
 * 验证步骤：
 * 1. 测试 API 连通性（直接 fetch）
 * 2. 创建 LLM 客户端（OpenAIClient）
 * 3. 创建 AgentLoop（启用新管道 enableNewPipeline）
 * 4. 运行简单任务
 * 5. 输出结果和诊断信息
 *
 * @module verify-pipeline
 */

import { OpenAIClient } from './engine/llm/openai-client.js'
import { AgentLoop } from './engine/agent-loop.js'
import type { Message } from './types/message.js'
import { getConfig } from './config/loader.js'
import { createLogger } from './utils/logger.js'
const logger = createLogger('VerifyPipeline')

// ─── 配置 ───────────────────────────────────────────────────

const appConfig = getConfig()
const API_KEY = process.env.LLM_API_KEY ?? ''
const BASE_URL = process.env.LLM_BASE_URL ?? appConfig.pipeline.baseURL
const MODEL = process.env.LLM_DEFAULT_MODEL ?? appConfig.pipeline.model

// ─── 验证结果记录 ────────────────────────────────────────────

interface VerificationResult {
  step: string
  status: 'pass' | 'fail' | 'warn'
  message: string
  details?: unknown
}

const results: VerificationResult[] = []

function recordResult(step: string, status: 'pass' | 'fail' | 'warn', message: string, details?: unknown) {
  results.push({ step, status, message, details })
  const icon = status === 'pass' ? '✅' : status === 'fail' ? '❌' : '⚠️'
  console.log(`${icon} [${step}] ${message}`)
  if (details) {
    console.log('   详情:', JSON.stringify(details, null, 2))
  }
}

// ─── 步骤 1: 测试 API 连通性 ─────────────────────────────────

async function testAPIConnectivity(): Promise<boolean> {
  console.log('\n═══════════════════════════════════════════════════')
  console.log('步骤 1: 测试 API 连通性')
  console.log('═══════════════════════════════════════════════════\n')

  try {
    const response = await fetch(`${BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${API_KEY}`,
      },
      body: JSON.stringify({
        model: MODEL,
        messages: [{ role: 'user', content: 'Say OK' }],
        max_tokens: 10,
      }),
    })

    if (!response.ok) {
      const errorText = await response.text()
      recordResult('API 连通性', 'fail', `HTTP ${response.status}: ${errorText}`)
      return false
    }

    const data = await response.json() as {
      choices?: Array<{ message?: { content?: string } }>
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
      model?: string
    }

    const reply = data.choices?.[0]?.message?.content ?? ''
    recordResult('API 连通性', 'pass', `API 可用，模型: ${data.model}，回复: "${reply}"`, {
      model: data.model,
      usage: data.usage,
    })
    return true
  } catch (error) {
    logger.warn('操作失败', { error: error instanceof Error ? error.message : String(error) })
    recordResult('API 连通性', 'fail', `连接失败: ${error instanceof Error ? error.message : String(error)}`)
    return false
  }
}

// ─── 步骤 2: 创建 LLM 客户端 ────────────────────────────────

async function testLLMClient(): Promise<OpenAIClient | null> {
  console.log('\n═══════════════════════════════════════════════════')
  console.log('步骤 2: 创建 LLM 客户端 (OpenAIClient)')
  console.log('═══════════════════════════════════════════════════\n')

  try {
    const client = new OpenAIClient(API_KEY, BASE_URL)
    recordResult('LLM 客户端创建', 'pass', 'OpenAIClient 创建成功')

    // 测试非流式调用
    console.log('\n--- 测试非流式调用 ---')
    const callResult = await client.call({
      provider: 'openai',
      model: MODEL,
      apiKey: API_KEY,
      baseURL: BASE_URL,
      maxTokens: 50,
      messages: [
        {
          role: 'user',
          content: [{ type: 'text', text: '请用一句话介绍你自己' }],
          timestamp: Date.now(),
        },
      ],
    })

    const replyText = callResult.message.content
      .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
      .map(b => b.text)
      .join('')

    recordResult('LLM 非流式调用', 'pass', `调用成功，回复: "${replyText.slice(0, 100)}"`, {
      stopReason: callResult.stopReason,
      finishReason: callResult.finishReason,
      usage: callResult.usage,
    })

    return client
  } catch (error) {
    logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
    recordResult('LLM 客户端', 'fail', `创建或调用失败: ${error instanceof Error ? error.message : String(error)}`)
    return null
  }
}

// ─── 步骤 3: 创建 AgentLoop（新管道） ────────────────────────

async function testAgentLoopNewPipeline(llmClient: OpenAIClient): Promise<AgentLoop | null> {
  console.log('\n═══════════════════════════════════════════════════')
  console.log('步骤 3: 创建 AgentLoop（启用新管道）')
  console.log('═══════════════════════════════════════════════════\n')

  try {
    const agentLoop = new AgentLoop(
      {
        modelConfig: { model: MODEL, maxTokens: 256 },
        workingDirectory: process.cwd(),
        enableNewPipeline: true,
        provider: 'openai',
        apiKey: API_KEY,
        baseURL: BASE_URL,
        stream: false,  // 使用非流式，便于调试
        maxIterations: 3,  // 限制迭代次数，避免无限循环
        enableRules: false,  // 禁用 Rules，避免加载失败
        enableClaudeMd: false,  // 禁用 CLAUDE.md，避免加载失败
      },
      llmClient,
    )

    recordResult('AgentLoop 创建', 'pass', 'AgentLoop 创建成功（新管道模式）')
    return agentLoop
  } catch (error) {
    logger.warn('操作失败，返回降级结果', { error: error instanceof Error ? error.message : String(error) })
    recordResult('AgentLoop 创建', 'fail', `创建失败: ${error instanceof Error ? error.message : String(error)}`, {
      errorStack: error instanceof Error ? error.stack : undefined,
    })
    return null
  }
}

// ─── 步骤 4: 运行简单任务 ────────────────────────────────────

async function testAgentLoopRun(agentLoop: AgentLoop): Promise<void> {
  console.log('\n═══════════════════════════════════════════════════')
  console.log('步骤 4: 运行简单任务')
  console.log('═══════════════════════════════════════════════════\n')

  const initialMessages: Message[] = [
    {
      role: 'user',
      content: [{ type: 'text', text: '你好，请用一句话回复我。' }],
      timestamp: Date.now(),
    },
  ]

  try {
    const result = await agentLoop.run(initialMessages)

    // 提取最终消息文本
    const lastMessage = result.messages[result.messages.length - 1]
    const lastText = lastMessage?.content
      .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
      .map(b => b.text)
      .join('') ?? ''

    recordResult('AgentLoop 运行', 'pass', 'AgentLoop 运行完成', {
      iterations: result.iterations,
      completed: result.completed,
      stopReason: result.stopReason,
      totalUsage: result.totalUsage,
      messageCount: result.messages.length,
      lastMessageRole: lastMessage?.role,
      lastMessageText: lastText.slice(0, 200),
    })

    // 输出详细消息列表
    console.log('\n--- 消息列表 ---')
    for (let i = 0; i < result.messages.length; i++) {
      const msg = result.messages[i]!
      const text = msg.content
        .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
        .map(b => b.text)
        .join('')
      const toolUses = msg.content.filter(b => b.type === 'tool_use')
      const toolResults = msg.content.filter(b => b.type === 'tool_result')

      console.log(`  [${i}] role=${msg.role}, text="${text.slice(0, 100)}"${toolUses.length > 0 ? `, toolUses=${toolUses.length}` : ''}${toolResults.length > 0 ? `, toolResults=${toolResults.length}` : ''}`)
    }

    // 输出执行日志
    console.log('\n--- 执行日志 ---')
    const events = result.logger.getEvents()
    for (const event of events) {
      console.log(`  [${new Date(event.timestamp).toISOString()}] ${event.skillId} - ${event.eventType}`)
    }

  } catch (error) {
    logger.warn('操作失败', { error: error instanceof Error ? error.message : String(error) })
    recordResult('AgentLoop 运行', 'fail', `运行失败: ${error instanceof Error ? error.message : String(error)}`, {
      errorStack: error instanceof Error ? error.stack : undefined,
    })
  }
}

// ─── 步骤 5: 测试 LLM 流式调用 ───────────────────────────────

async function testLLMStream(llmClient: OpenAIClient): Promise<void> {
  console.log('\n═══════════════════════════════════════════════════')
  console.log('步骤 5: 测试 LLM 流式调用')
  console.log('═══════════════════════════════════════════════════\n')

  try {
    const stream = llmClient.stream({
      provider: 'openai',
      model: MODEL,
      apiKey: API_KEY,
      baseURL: BASE_URL,
      maxTokens: 50,
      messages: [
        {
          role: 'user',
          content: [{ type: 'text', text: '请用三个词描述编程' }],
          timestamp: Date.now(),
        },
      ],
    })

    let fullText = ''
    let eventTypes: string[] = []
    let totalUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 }

    for await (const event of stream) {
      eventTypes.push(event.type)
      if (event.type === 'text-delta' && event.text) {
        fullText += event.text
      }
      if (event.type === 'usage' && event.usage) {
        totalUsage.promptTokens += event.usage.promptTokens
        totalUsage.completionTokens += event.usage.completionTokens
        totalUsage.totalTokens += event.usage.totalTokens
      }
    }

    recordResult('LLM 流式调用', 'pass', `流式调用成功，回复: "${fullText}"`, {
      eventTypes: [...new Set(eventTypes)],
      usage: totalUsage,
    })
  } catch (error) {
    logger.warn('操作失败', { error: error instanceof Error ? error.message : String(error) })
    recordResult('LLM 流式调用', 'fail', `流式调用失败: ${error instanceof Error ? error.message : String(error)}`, {
      errorStack: error instanceof Error ? error.stack : undefined,
    })
  }
}

// ─── 步骤 6: 测试 AgentLoop 流式模式 ─────────────────────────

async function testAgentLoopStream(llmClient: OpenAIClient): Promise<void> {
  console.log('\n═══════════════════════════════════════════════════')
  console.log('步骤 6: 测试 AgentLoop 流式模式（新管道）')
  console.log('═══════════════════════════════════════════════════\n')

  try {
    const agentLoop = new AgentLoop(
      {
        modelConfig: { model: MODEL, maxTokens: 256 },
        workingDirectory: process.cwd(),
        enableNewPipeline: true,
        provider: 'openai',
        apiKey: API_KEY,
        baseURL: BASE_URL,
        stream: true,  // 启用流式
        maxIterations: 3,
        enableRules: false,
        enableClaudeMd: false,
      },
      llmClient,
    )

    const initialMessages: Message[] = [
      {
        role: 'user',
        content: [{ type: 'text', text: '请用一句话介绍 TypeScript。' }],
        timestamp: Date.now(),
      },
    ]

    const result = await agentLoop.run(initialMessages)

    const lastMessage = result.messages[result.messages.length - 1]
    const lastText = lastMessage?.content
      .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
      .map(b => b.text)
      .join('') ?? ''

    recordResult('AgentLoop 流式模式', 'pass', '流式模式运行完成', {
      iterations: result.iterations,
      completed: result.completed,
      stopReason: result.stopReason,
      totalUsage: result.totalUsage,
      lastMessageText: lastText.slice(0, 200),
    })
  } catch (error) {
    logger.warn('操作失败', { error: error instanceof Error ? error.message : String(error) })
    recordResult('AgentLoop 流式模式', 'fail', `流式模式运行失败: ${error instanceof Error ? error.message : String(error)}`, {
      errorStack: error instanceof Error ? error.stack : undefined,
    })
  }
}

// ─── 步骤 7: 测试旧管道（对比） ──────────────────────────────

async function testAgentLoopOldPipeline(llmClient: OpenAIClient): Promise<void> {
  console.log('\n═══════════════════════════════════════════════════')
  console.log('步骤 5: 测试旧管道（对比）')
  console.log('═══════════════════════════════════════════════════\n')

  try {
    const agentLoop = new AgentLoop(
      {
        modelConfig: { model: MODEL, maxTokens: 256 },
        workingDirectory: process.cwd(),
        enableNewPipeline: false,  // 旧管道
        provider: 'openai',
        apiKey: API_KEY,
        baseURL: BASE_URL,
        stream: false,
        maxIterations: 3,
        enableRules: false,
        enableClaudeMd: false,
      },
      llmClient,
    )

    const initialMessages: Message[] = [
      {
        role: 'user',
        content: [{ type: 'text', text: '你好，请用一句话回复我。' }],
        timestamp: Date.now(),
      },
    ]

    const result = await agentLoop.run(initialMessages)

    const lastMessage = result.messages[result.messages.length - 1]
    const lastText = lastMessage?.content
      .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
      .map(b => b.text)
      .join('') ?? ''

    recordResult('旧管道运行', 'pass', '旧管道运行完成', {
      iterations: result.iterations,
      completed: result.completed,
      stopReason: result.stopReason,
      totalUsage: result.totalUsage,
      lastMessageText: lastText.slice(0, 200),
    })
  } catch (error) {
    logger.warn('操作失败', { error: error instanceof Error ? error.message : String(error) })
    recordResult('旧管道运行', 'fail', `运行失败: ${error instanceof Error ? error.message : String(error)}`, {
      errorStack: error instanceof Error ? error.stack : undefined,
    })
  }
}

// ─── 主函数 ──────────────────────────────────────────────────

async function main() {
  console.log('╔═══════════════════════════════════════════════════╗')
  console.log('║   验证 AgentLoop 新管道 — agnes-1.5-flash API    ║')
  console.log('╚═══════════════════════════════════════════════════╝')
  console.log(`\n模型: ${MODEL}`)
  console.log(`API: ${BASE_URL}`)
  console.log(`工作目录: ${process.cwd()}`)
  console.log(`时间: ${new Date().toISOString()}`)

  // 步骤 1: API 连通性
  const apiOk = await testAPIConnectivity()
  if (!apiOk) {
    console.log('\n❌ API 连通性测试失败，终止验证。')
    printSummary()
    return
  }

  // 步骤 2: LLM 客户端
  const llmClient = await testLLMClient()
  if (!llmClient) {
    console.log('\n❌ LLM 客户端测试失败，终止验证。')
    printSummary()
    return
  }

  // 步骤 3: AgentLoop 新管道
  const agentLoop = await testAgentLoopNewPipeline(llmClient)
  if (!agentLoop) {
    console.log('\n❌ AgentLoop 创建失败，终止验证。')
    printSummary()
    return
  }

  // 步骤 4: 运行新管道
  await testAgentLoopRun(agentLoop)

  // 步骤 5: LLM 流式调用
  await testLLMStream(llmClient)

  // 步骤 6: AgentLoop 流式模式
  await testAgentLoopStream(llmClient)

  // 步骤 7: 对比旧管道
  await testAgentLoopOldPipeline(llmClient)

  // 输出总结
  printSummary()
}

function printSummary() {
  console.log('\n╔═══════════════════════════════════════════════════╗')
  console.log('║                 验证结果总结                       ║')
  console.log('╚═══════════════════════════════════════════════════╝\n')

  const passCount = results.filter(r => r.status === 'pass').length
  const failCount = results.filter(r => r.status === 'fail').length
  const warnCount = results.filter(r => r.status === 'warn').length

  console.log(`总计: ${results.length} 项`)
  console.log(`  ✅ 通过: ${passCount}`)
  console.log(`  ❌ 失败: ${failCount}`)
  console.log(`  ⚠️  警告: ${warnCount}`)

  if (failCount > 0) {
    console.log('\n--- 失败项 ---')
    for (const r of results.filter(r => r.status === 'fail')) {
      console.log(`  ❌ [${r.step}] ${r.message}`)
    }
  }

  if (warnCount > 0) {
    console.log('\n--- 警告项 ---')
    for (const r of results.filter(r => r.status === 'warn')) {
      console.log(`  ⚠️  [${r.step}] ${r.message}`)
    }
  }

  console.log('\n--- 所有结果 ---')
  for (const r of results) {
    const icon = r.status === 'pass' ? '✅' : r.status === 'fail' ? '❌' : '⚠️'
    console.log(`  ${icon} [${r.step}] ${r.message}`)
  }

  console.log('\n═══════════════════════════════════════════════════')
}

main().catch((error) => {
  console.error('验证脚本异常退出:', error)
  process.exit(1)
})