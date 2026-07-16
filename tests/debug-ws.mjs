/**
 * 调试脚本：详细查看 WebSocket 消息流
 */
import { WebSocket } from 'ws'

const WS_URL = 'ws://localhost:3000/ws'

const ws = new WebSocket(WS_URL)

ws.on('open', () => {
  console.log('[OPEN] WebSocket 已连接')
})

ws.on('message', (raw) => {
  const msg = JSON.parse(raw.toString())
  console.log(`[MSG] type=${msg.type}`, JSON.stringify(msg.data).slice(0, 500))
  
  if (msg.type === 'connected') {
    // 发送聊天消息
    const chatMsg = {
      type: 'chat:message',
      data: {
        content: 'Hello, how are you?',
        sessionId: msg.data.sessionId,
      },
    }
    console.log('[SEND]', JSON.stringify(chatMsg))
    ws.send(JSON.stringify(chatMsg))
  }
  
  if (msg.type === 'chat:done') {
    console.log('[DONE] 关闭连接')
    ws.close()
  }
})

ws.on('error', (err) => {
  console.log('[ERROR]', err.message)
})

ws.on('close', (code, reason) => {
  console.log(`[CLOSE] code=${code}, reason=${reason.toString()}`)
  process.exit(0)
})

// 30 秒超时
setTimeout(() => {
  console.log('[TIMEOUT] 30秒超时，强制退出')
  ws.close()
  process.exit(1)
}, 30000)