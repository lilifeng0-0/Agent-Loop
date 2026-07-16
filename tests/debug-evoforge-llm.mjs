/**
 * 调试脚本：模拟 EvoForge 的完整 LLM 调用链
 * 直接使用 OpenAIClient 的 stream 方法
 */
import 'dotenv/config'
import { OpenAI } from 'openai'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// 模拟 EvoForge 的 OpenAI 客户端
const apiKey = process.env.LLM_API_KEY
const baseURL = process.env.LLM_BASE_URL
const model = process.env.LLM_DEFAULT_MODEL || 'gemma-4-12b-coder-fable5-composer2.5-v1'

console.log('=== 配置 ===')
console.log(`baseURL: ${baseURL}`)
console.log(`model: ${model}`)

// 使用 EvoForge 相同的 OpenAI SDK 配置
const client = new OpenAI({
  apiKey,
  baseURL,
})

// 模拟 EvoForge 的流式调用（与 openai-client.ts 相同的参数）
async function testEvoForgeStream() {
  console.log('\n=== 模拟 EvoForge 流式调用 ===')
  
  // 模拟 EvoForge 的系统提示词（简化版）
  const systemPrompt = `You are EvoForge, a helpful AI assistant. You have access to various tools to help users.

Available tools:
- bash: Execute shell commands
- read: Read file contents
- write: Write file contents
- edit: Edit file contents
- glob: Find files by pattern
- grep: Search file contents

When you need to use a tool, format your response as a tool call.`
  
  const messages = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: 'Hello' },
  ]
  
  // EvoForge 的 tools 格式
  const tools = [
    {
      type: 'function',
      function: {
        name: 'bash',
        description: 'Execute a bash command',
        parameters: {
          type: 'object',
          properties: {
            command: { type: 'string', description: 'The command to execute' },
          },
          required: ['command'],
        },
      },
    },
  ]
  
  try {
    const requestParams = {
      model,
      max_tokens: 8192,
      messages,
      tools,
      stream: true,
      stream_options: { include_usage: true },
    }
    
    console.log('发送请求...')
    console.log(`  model: ${model}`)
    console.log(`  max_tokens: 8192`)
    console.log(`  messages: ${messages.length} 条`)
    console.log(`  tools: ${tools.length} 个`)
    console.log(`  stream: true`)
    console.log(`  stream_options: { include_usage: true }`)
    
    const stream = await client.chat.completions.create(requestParams)
    
    let fullContent = ''
    let chunkCount = 0
    let toolCalls = []
    let usage = null
    let finishReason = null
    
    for await (const chunk of stream) {
      chunkCount++
      const choice = chunk.choices?.[0]
      
      if (choice?.delta?.content) {
        fullContent += choice.delta.content
        process.stdout.write(choice.delta.content)
      }
      
      if (choice?.delta?.tool_calls) {
        for (const tc of choice.delta.tool_calls) {
          if (tc.id && tc.function?.name) {
            toolCalls.push({ id: tc.id, name: tc.function.name })
          }
        }
      }
      
      if (chunk.usage) {
        usage = chunk.usage
      }
      
      if (choice?.finish_reason) {
        finishReason = choice.finish_reason
      }
    }
    
    console.log(`\n--- 结果 ---`)
    console.log(`chunks: ${chunkCount}`)
    console.log(`content length: ${fullContent.length}`)
    console.log(`tool calls: ${toolCalls.length}`)
    console.log(`finish_reason: ${finishReason}`)
    console.log(`usage: ${JSON.stringify(usage)}`)
    
  } catch (error) {
    console.error('\n流式调用失败:', error.message)
    if (error.error) {
      console.error('错误详情:', JSON.stringify(error.error))
    }
    if (error.status) {
      console.error('HTTP 状态:', error.status)
    }
  }
}

// 测试不带 tools 的流式调用
async function testStreamWithoutTools() {
  console.log('\n=== 不带 tools 的流式调用 ===')
  
  const messages = [
    { role: 'system', content: 'You are a helpful assistant.' },
    { role: 'user', content: 'Hello' },
  ]
  
  try {
    const requestParams = {
      model,
      max_tokens: 8192,
      messages,
      stream: true,
      stream_options: { include_usage: true },
    }
    
    const stream = await client.chat.completions.create(requestParams)
    
    let fullContent = ''
    let chunkCount = 0
    
    for await (const chunk of stream) {
      chunkCount++
      const choice = chunk.choices?.[0]
      if (choice?.delta?.content) {
        fullContent += choice.delta.content
        process.stdout.write(choice.delta.content)
      }
    }
    
    console.log(`\n--- 结果 ---`)
    console.log(`chunks: ${chunkCount}`)
    console.log(`content: "${fullContent}"`)
    
  } catch (error) {
    console.error('\n流式调用失败:', error.message)
    if (error.status) {
      console.error('HTTP 状态:', error.status)
    }
  }
}

async function main() {
  await testStreamWithoutTools()
  await testEvoForgeStream()
}

main().then(() => process.exit(0)).catch(err => {
  console.error('致命错误:', err)
  process.exit(1)
})