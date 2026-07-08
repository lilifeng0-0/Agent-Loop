import WebSocket from 'ws';

const WS_URL = 'ws://localhost:3000/ws';

const name = 'b.天气-详细';
const message = '今天北京天气怎么样';

const ws = new WebSocket(WS_URL);
let content = '';
let toolCalls = [];
let iterationCount = 0;

ws.on('open', () => {
  console.log(`[${name}] 已连接, 发送消息: ${message}`);
  ws.send(JSON.stringify({ type: 'chat:message', data: { content: message } }));
});

ws.on('message', (data) => {
  const msg = JSON.parse(data.toString());
  
  if (msg.type === 'chat:stream') {
    content += msg.data.token;
    process.stdout.write(msg.data.token);
  } else if (msg.type === 'chat:tool_call') {
    toolCalls.push(msg.data);
    console.log(`\n[${name}] 工具调用 #${toolCalls.length}: name=${msg.data.name}`);
    console.log(`  参数: ${JSON.stringify(msg.data.arguments).slice(0, 500)}`);
    if (msg.data.result) {
      console.log(`  结果: ${JSON.stringify(msg.data.result).slice(0, 500)}`);
    }
  } else if (msg.type === 'interactive:confirm_request') {
    console.log(`\n[${name}] *** 需要确认! requestId=${msg.data.requestId}, tool=${msg.data.toolName} ***`);
    console.log(`[${name}] 确认原因: ${msg.data.reason}`);
    console.log(`[${name}] 自动允许...`);
    ws.send(JSON.stringify({
      type: 'interactive:confirm_response',
      data: { requestId: msg.data.requestId, decision: 'allow' }
    }));
  } else if (msg.type === 'chat:done') {
    console.log(`\n=== ${name} 完成 ===`);
    console.log(`工具调用数: ${toolCalls.length}`);
    console.log(`迭代次数: ${msg.data.iterations}`);
    console.log(`内容: ${content.slice(0, 500)}`);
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
    console.log(`\n[${name}] 迭代: ${msg.data.iterationCount}, 原因: ${msg.data.continueReason}`);
  } else if (msg.type.startsWith('agent-loop:step')) {
    console.log(`\n[${name}] Step: ${msg.type} - ${JSON.stringify(msg.data).slice(0, 200)}`);
  } else if (msg.type === 'chat:skill_status') {
    // 静默
  } else {
    console.log(`\n[${name}] 事件: ${msg.type} - ${JSON.stringify(msg.data).slice(0, 200)}`);
  }
});

ws.on('error', (err) => {
  console.error(`[${name}] WebSocket错误: ${err.message}`);
  process.exit(1);
});

setTimeout(() => {
  console.log(`\n[${name}] 超时! 当前内容: ${content.slice(0, 500)}`);
  console.log(`[${name}] 工具调用数: ${toolCalls.length}`);
  console.log(`[${name}] 迭代数: ${iterationCount}`);
  ws.close();
  process.exit(1);
}, 60000);