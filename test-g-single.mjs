import WebSocket from 'ws';

const WS_URL = 'ws://localhost:3000/ws';

const name = 'g.代码搜索';
const message = '搜索项目中包含web-search的文件';

const ws = new WebSocket(WS_URL);
let content = '';
let toolCalls = [];
let iterationCount = 0;
let startTime = Date.now();

ws.on('open', () => {
  console.log(`[${name}] 已连接, 发送: ${message}`);
  ws.send(JSON.stringify({ type: 'chat:message', data: { content: message } }));
});

ws.on('message', (data) => {
  const msg = JSON.parse(data.toString());
  
  if (msg.type === 'chat:stream') {
    content += msg.data.token;
  } else if (msg.type === 'chat:tool_call') {
    toolCalls.push(msg.data);
    console.log(`[${new Date().toISOString()}] 工具调用: ${msg.data.name}, 参数: ${JSON.stringify(msg.data.arguments).slice(0, 200)}`);
  } else if (msg.type === 'interactive:confirm_request') {
    console.log(`[${new Date().toISOString()}] 确认请求: ${msg.data.toolName}, 原因: ${msg.data.reason}`);
    ws.send(JSON.stringify({
      type: 'interactive:confirm_response',
      data: { requestId: msg.data.requestId, decision: 'allow' }
    }));
  } else if (msg.type === 'chat:done') {
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log(`\n[${name}] 完成! 耗时=${elapsed}s, 迭代=${msg.data.iterations}, 工具调用=${toolCalls.length}`);
    console.log(`内容: ${content.slice(0, 1000)}`);
    ws.close();
    process.exit(0);
  } else if (msg.type === 'error') {
    console.log(`\n[${name}] 错误: ${JSON.stringify(msg.data)}`);
    ws.close();
    process.exit(1);
  } else if (msg.type === 'connected') {
    // 静默
  } else if (msg.type.startsWith('agent-loop:iteration')) {
    iterationCount = msg.data.iterationCount;
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log(`[${new Date().toISOString()}] 迭代${msg.data.iterationCount} (${elapsed}s): ${msg.data.continueReason}`);
  } else if (msg.type === 'chat:skill_status') {
    // 静默
  } else if (msg.type.startsWith('agent-loop:step')) {
    // 静默
  }
});

ws.on('error', (err) => {
  console.error(`[${name}] WS错误: ${err.message}`);
  process.exit(1);
});

setTimeout(() => {
  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log(`\n[${name}] 超时! 耗时=${elapsed}s, 迭代=${iterationCount}, 工具调用=${toolCalls.length}`);
  console.log(`内容: ${content.slice(0, 500)}`);
  ws.close();
  process.exit(1);
}, 60000);