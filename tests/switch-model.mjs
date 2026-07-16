/**
 * 切换 LLM 模型到 LM Studio 的 qwen3（支持 tools）
 */
import 'dotenv/config'

async function main() {
  // 使用 LM Studio 的 API Key 和 Base URL
  const apiKey = 'sk-lm-gOyKarSm'  // LM Studio 默认 API Key
  const baseURL = 'http://192.168.151.165:1234/v1'
  
  console.log('切换模型到 qwen/qwen3-4b-2507 (LM Studio)...')
  
  const body = JSON.stringify({
    provider: 'openai',
    apiKey: apiKey,
    baseURL: baseURL,
    model: 'qwen/qwen3-4b-2507',
  })
  
  try {
    const r = await fetch('http://localhost:3000/api/llm/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    })
    const result = await r.json()
    console.log('Status:', r.status)
    console.log('Result:', JSON.stringify(result, null, 2))
  } catch (err) {
    console.error('切换失败:', err.message)
  }
  
  // 验证配置
  try {
    const r = await fetch('http://localhost:3000/api/llm/config')
    const config = await r.json()
    console.log('\n当前配置:', JSON.stringify(config, null, 2))
  } catch (err) {
    console.error('获取配置失败:', err.message)
  }
  
  // 测试连接
  try {
    const r = await fetch('http://localhost:3000/api/llm/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Hello' }),
    })
    const result = await r.json()
    console.log('\n连接测试:', JSON.stringify(result, null, 2))
  } catch (err) {
    console.error('连接测试失败:', err.message)
  }
}

main().catch(err => {
  console.error('致命错误:', err)
  process.exit(1)
})
