import WebSocket from 'ws';

const WS_URL = 'ws://localhost:3000/ws';

const testName = process.argv[2] || 'test';
const testMessage = process.argv[3] || 'hello';

function createTestClient(name, message, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL);
    let content = '';
    let toolCalls = [];
    let allEventTypes = new Set();
    let done = false;
    const timeout = setTimeout(() => {
      if (!done) {
        done = true;
        ws.close();
        resolve({ name, content, toolCalls, allEventTypes: [...allEventTypes], timeout: true });
      }
    }, timeoutMs);

    ws.on('open', () => {
      console.log(`[${name}] WebSocket 已连接`);
    });

    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
        allEventTypes.add(msg.type);
        switch (msg.type) {
          case 'connected':
            console.log(`[${name}] 连接确认: ${msg.data.sessionId}`);
            break;
          case 'chat:stream':
            content += msg.data.token;
            break;
          case 'chat:tool_call':
            toolCalls.push({ id: msg.data.id, name: msg.data.name, arguments: msg.data.arguments });
            console.log(`[${name}] 🔧 工具调用: ${msg.data.name}`);
            break;
          case 'chat:skill_status':
            if (msg.data.status === 'running') {
              console.log(`[${name}] ⏳ ${msg.data.skillId}: ${msg.data.description}`);
            }
            break;
          case 'chat:done':
            clearTimeout(timeout);
            if (!done) {
              done = true;
              ws.close();
              console.log(`[${name}] ✅ 完成 (迭代=${msg.data.iterations})`);
              resolve({ name, content, toolCalls, allEventTypes: [...allEventTypes], iterations: msg.data.iterations, timeout: false });
            }
            break;
          case 'error':
            console.error(`[${name}] ❌ 错误:`, JSON.stringify(msg.data));
            break;
          default:
            console.log(`[${name}] 📨 事件: ${msg.type}`);
        }
      } catch(e) {
        console.error(`[${name}] 解析错误:`, e.message);
      }
    });

    ws.on('error', (err) => {
      console.error(`[${name}] WebSocket错误:`, err.message);
      clearTimeout(timeout);
      if (!done) {
        done = true;
        reject(err);
      }
    });

    ws.on('close', () => {
      clearTimeout(timeout);
      if (!done) {
        done = true;
        resolve({ name, content, toolCalls, allEventTypes: [...allEventTypes], timeout: true });
      }
    });

    setTimeout(() => {
      ws.send(JSON.stringify({ type: 'chat:message', data: { content: message } }));
      console.log(`[${name}] 📤 已发送消息: ${message}`);
    }, 2000);
  });
}

const result = await createTestClient(testName, testMessage);
console.log('\n=== 结果 ===');
console.log(JSON.stringify({
  name: result.name,
  contentLength: result.content?.length ?? 0,
  contentPreview: result.content?.slice(0, 300) ?? '',
  toolCalls: result.toolCalls?.map(t => t.name) ?? [],
  toolCallCount: result.toolCalls?.length ?? 0,
  iterations: result.iterations,
  timeout: result.timeout,
  eventTypes: result.allEventTypes
}, null, 2));