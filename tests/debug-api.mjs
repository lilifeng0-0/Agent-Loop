/**
 * 调试脚本：检查 EvoForge LLM 调用链
 * 通过 REST API 获取 LLM 状态
 */
import 'dotenv/config'

async function main() {
  // 1. 检查健康状态
  console.log('=== 健康检查 ===')
  try {
    const r = await fetch('http://localhost:3000/api/health')
    const health = await r.json()
    console.log(JSON.stringify(health, null, 2))
  } catch (err) {
    console.error('健康检查失败:', err.message)
  }

  // 2. 检查 LLM 状态
  console.log('\n=== LLM 状态 ===')
  try {
    const r = await fetch('http://localhost:3000/api/llm/status')
    const status = await r.json()
    console.log(JSON.stringify(status, null, 2))
  } catch (err) {
    console.error('LLM 状态检查失败:', err.message)
  }

  // 3. 检查 capabilities
  console.log('\n=== 功能状态 ===')
  try {
    const r = await fetch('http://localhost:3000/api/capabilities')
    const caps = await r.json()
    console.log(JSON.stringify(caps, null, 2))
  } catch (err) {
    console.error('功能状态检查失败:', err.message)
  }

  // 4. 通过 REST API 发送聊天消息（非 WebSocket）
  console.log('\n=== REST API 聊天测试 ===')
  try {
    const r = await fetch('http://localhost:3000/api/chat/message', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: 'Hello, how are you?',
        sessionId: 'rest-test',
      }),
    })
    const result = await r.json()
    console.log('Status:', r.status)
    console.log(JSON.stringify(result, null, 2).slice(0, 1000))
  } catch (err) {
    console.error('REST API 聊天测试失败:', err.message)
  }
}

main().catch(err => {
  console.error('致命错误:', err)
  process.exit(1)
})