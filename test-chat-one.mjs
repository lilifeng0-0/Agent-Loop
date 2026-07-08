import WebSocket from 'ws';

const WS_URL = 'ws://localhost:3000/ws';

function runDebugTest(name, message) {
  return new Promise((resolve) => {
    const ws = new WebSocket(WS_URL);
    let content = '';
    let toolCalls = [];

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
        console.log(`\n[${name}] 工具调用: ${msg.data.name}, 参数: ${JSON.stringify(msg.data.arguments).slice(0, 300)}`);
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
        console.log(`LLM回复: ${content}`);
        console.log(`工具调用数: ${toolCalls.length}`);
        if (toolCalls.length > 0) {
          console.log(`工具调用: ${JSON.stringify(toolCalls.map(t => ({ name: t.name, result: t.result?.slice(0, 300) })), null, 2)}`);
        }
        console.log(`迭代次数: ${msg.data.iterations}`);
        console.log(`========================\n`);
        ws.close();
        resolve({ name, message, content, toolCalls, iterations: msg.data.iterations, error: null });
      } else if (msg.type === 'error') {
        console.log(`\n[${name}] 错误: ${JSON.stringify(msg.data)}`);
        ws.close();
        resolve({ name, message, content, toolCalls, iterations: 0, error: msg.data });
      } else if (msg.type === 'connected') {
        // 静默
      } else if (msg.type.startsWith('agent-loop:iteration')) {
        console.log(`\n[${name}] 迭代: ${msg.data.iterationCount}, 原因: ${msg.data.continueReason}`);
      } else if (msg.type.startsWith('agent-loop:step')) {
        // 静默
      } else if (msg.type === 'chat:skill_status') {
        console.log(`\n[${name}] Skill: ${msg.data.skillId} - ${msg.data.status}`);
      } else {
        console.log(`\n[${name}] 事件: ${msg.type}`);
      }
    });

    ws.on('error', (err) => {
      console.error(`[${name}] WebSocket错误: ${err.message}`);
      resolve({ name, message, content, toolCalls, iterations: 0, error: { message: err.message } });
    });

    setTimeout(() => {
      console.log(`\n[${name}] 超时! 当前内容: ${content.slice(0, 500)}`);
      ws.close();
      resolve({ name, message, content, toolCalls, iterations: 0, timeout: true });
    }, 90000);
  });
}

// 只测试一个
const tc = { name: 'a.查看当前安装技能', message: '查看当前安装了哪些技能' };

runDebugTest(tc.name, tc.message).then(r => {
  console.log('\n========== 结果 ==========');
  console.log(JSON.stringify(r, null, 2).slice(0, 2000));
}).catch(console.error);