import WebSocket from 'ws';

const WS_URL = 'ws://localhost:3000/ws';

function runTest(name, message) {
  return new Promise((resolve) => {
    const ws = new WebSocket(WS_URL);
    let content = '';
    let toolCalls = [];
    let iterationCount = 0;

    ws.on('open', () => {
      console.log(`[${name}] 已连接, 发送: ${message}`);
      ws.send(JSON.stringify({ type: 'chat:message', data: { content: message } }));
    });

    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      
      if (msg.type === 'chat:stream') {
        content += msg.data.token;
        process.stdout.write('.');
      } else if (msg.type === 'chat:tool_call') {
        toolCalls.push(msg.data);
        console.log(`\n[${name}] 工具调用: ${msg.data.name}`);
      } else if (msg.type === 'interactive:confirm_request') {
        console.log(`\n[${name}] 确认请求: ${msg.data.toolName}`);
        ws.send(JSON.stringify({
          type: 'interactive:confirm_response',
          data: { requestId: msg.data.requestId, decision: 'allow' }
        }));
      } else if (msg.type === 'chat:done') {
        console.log(`\n[${name}] 完成! 迭代=${msg.data.iterations}, 工具调用=${toolCalls.length}, 内容长度=${content.length}`);
        ws.close();
        resolve({ name, message, content, toolCalls, iterations: msg.data.iterations, error: null });
      } else if (msg.type === 'error') {
        console.log(`\n[${name}] 错误: ${JSON.stringify(msg.data)}`);
        ws.close();
        resolve({ name, message, content, toolCalls, iterations: 0, error: msg.data });
      } else if (msg.type === 'connected') {
        // 静默
      } else if (msg.type.startsWith('agent-loop:iteration')) {
        iterationCount = msg.data.iterationCount;
        console.log(`\n[${name}] 迭代${msg.data.iterationCount}: ${msg.data.continueReason}`);
      }
    });

    ws.on('error', (err) => {
      console.error(`[${name}] WS错误: ${err.message}`);
      resolve({ name, message, content, toolCalls, iterations: 0, error: { message: err.message } });
    });

    setTimeout(() => {
      console.log(`\n[${name}] 超时! 迭代=${iterationCount}, 内容长度=${content.length}`);
      ws.close();
      resolve({ name, message, content, toolCalls, iterations: 0, timeout: true });
    }, 90000);
  });
}

async function main() {
  // 测试g: 代码搜索
  const r1 = await runTest('g.代码搜索', '搜索项目中包含web-search的文件');
  console.log('\n--- g结果 ---');
  console.log(`内容: ${r1.content?.slice(0, 500) ?? '(空)'}`);
  console.log(`工具调用: ${r1.toolCalls?.length ?? 0}`);
  console.log(`超时: ${r1.timeout ?? false}`);
  
  await new Promise(r => setTimeout(r, 3000));
  
  // 测试i: 综合任务
  const r2 = await runTest('i.综合任务', '帮我分析src/tools目录下有哪些工具，每个工具的功能是什么');
  console.log('\n--- i结果 ---');
  console.log(`内容: ${r2.content?.slice(0, 500) ?? '(空)'}`);
  console.log(`工具调用: ${r2.toolCalls?.length ?? 0}`);
  console.log(`超时: ${r2.timeout ?? false}`);
}

main().catch(console.error);