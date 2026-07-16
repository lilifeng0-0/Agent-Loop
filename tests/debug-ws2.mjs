/**
 * 调试脚本：详细查看 WebSocket 聊天流程中的所有消息
 * 重点关注错误和 LLM 调用详情
 */
import { WebSocket } from 'ws'

const WS_URL = 'ws://localhost:3000/ws'

const ws = new WebSocket(WS_URL)

ws.on('open', () => {
  console.log('[OPEN] WebSocket 已连接')
})

ws.on('message', (raw) => {
  const msg = JSON.parse(raw.toString())
  
  // 详细输出所有消息
  const dataStr = JSON.stringify(msg.data)
  const truncated = dataStr.length > 300 ? dataStr.slice(0, 300) + '...' : dataStr
  
  console.log(`\n[MSG] type=${msg.type}`)
  console.log(`  data: ${truncated}`)
  
  // 特别关注错误消息
  if (msg.type === 'error') {
    console.log(`  ⚠️ ERROR: ${JSON.stringify(msg.data)}`)
  }
  
  // 特别关注 LLM 步骤完成
  if (msg.type === 'agent-loop:step-complete') {
    const stats = msg.data?.stats
    if (stats) {
      console.log(`  📊 LLM Stats: stopReason=${stats.stopReason}, outputTokens=${stats.outputTokens}, inputTokens=${stats.inputTokens}, duration=${stats.duration}ms`)
    }
  }
  
  if (msg.type === 'connected') {
    // 发送聊天消息
    const chatMsg = {
      type: 'chat:message',
      data: {
        content: 'Hello',
        sessionId: msg.data.sessionId,
      },
    }
    console.log(`\n[SEND] ${JSON.stringify(chatMsg)}`)
    ws.send(JSON.stringify(chatMsg))
  }
  
  if (msg.type === 'chat:done') {
    console.log(`\n[DONE] fullContent length=${msg.data?.fullContent?.length}, iterations=${msg.data?.iterations}, completed=${msg.data?.completed}`)
    ws.close()
  }
})

ws.on('error', (err) => {
  console.log(`\n[WS ERROR] ${err.message}`)
})

ws.on('close', (code, reason) => {
  console.log(`\n[CLOSE] code=${code}, reason=${reason.toString()}`)
  process.exit(0)
})

setTimeout(() => {
  console.log('\n[TIMEOUT] 30秒超时')
  ws.close()
  process.exit(1)
}, 30000)