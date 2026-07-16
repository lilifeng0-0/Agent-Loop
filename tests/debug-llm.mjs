/**
 * 调试脚本：直接测试 EvoForge 的 OpenAI 客户端
 */
import 'dotenv/config'
import { OpenAI } from 'openai'

const apiKey = process.env.LLM_API_KEY
const baseURL = process.env.LLM_BASE_URL
const model = process.env.LLM_DEFAULT_MODEL || 'gemma-4-12b-coder-fable5-composer2.5-v1'

console.log('=== 配置 ===')
console.log(`baseURL: ${baseURL}`)
console.log(`model: ${model}`)
console.log(`apiKey: ${apiKey?.slice(0, 10)}...`)

const client = new OpenAI({
  apiKey,
  baseURL,
})

// 测试流式调用（与 EvoForge 相同的参数）
async function testStream() {
  console.log('\n=== 流式调用测试 ===')
  try {
    const stream = await client.chat.completions.create({
      model,
      max_tokens: 1024,
      messages: [
        { role: 'system', content: 'You are a helpful assistant.' },
        { role: 'user', content: 'Hello, how are you?' },
      ],
      stream: true,
      stream_options: { include_usage: true },
    })

    let fullContent = ''
    let chunkCount = 0
    let usage = null

    for await (const chunk of stream) {
      chunkCount++
      const choice = chunk.choices?.[0]
      if (choice?.delta?.content) {
        fullContent += choice.delta.content
        process.stdout.write(choice.delta.content)
      }
      if (chunk.usage) {
        usage = chunk.usage
      }
      if (choice?.finish_reason) {
        console.log(`\n[finish_reason: ${choice.finish_reason}]`)
      }
    }

    console.log(`\n--- 结果 ---`)
    console.log(`chunks: ${chunkCount}`)
    console.log(`content length: ${fullContent.length}`)
    console.log(`usage: ${JSON.stringify(usage)}`)
  } catch (error) {
    console.error('流式调用失败:', error.message)
    if (error.error) {
      console.error('错误详情:', JSON.stringify(error.error))
    }
  }
}

testStream().then(() => process.exit(0)).catch(err => {
  console.error('致命错误:', err)
  process.exit(1)
})