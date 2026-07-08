import WebSocket from 'ws';

const WS_URL = 'ws://localhost:3000/ws';

function createTestClient(name, message, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL);
    let content = '';
    let toolCalls = [];
    let skillStatuses = [];
    let done = false;
    const timeout = setTimeout(() => {
      if (!done) {
        done = true;
        ws.close();
        resolve({ name, content, toolCalls, skillStatuses, timeout: true });
      }
    }, timeoutMs);

    ws.on('open', () => {
      console.log(`[${name}] WebSocket 已连接`);
    });

    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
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
          skillStatuses.push(msg.data);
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
            resolve({ name, content, toolCalls, skillStatuses, iterations: msg.data.iterations, timeout: false });
          }
          break;
        case 'error':
          console.error(`[${name}] ❌ 错误:`, msg.data);
          break;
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
        resolve({ name, content, toolCalls, skillStatuses, timeout: true });
      }
    });

    // 等待连接后发送消息
    setTimeout(() => {
      ws.send(JSON.stringify({ type: 'chat:message', data: { content: message } }));
      console.log(`[${name}] 📤 已发送消息: ${message}`);
    }, 2000);
  });
}

// 只测试最关键的3个修复项
async function runCriticalTests() {
  const testCases = [
    { name: 'b.联网问题-天气(P0修复验证)', message: '今天北京天气怎么样', timeout: 60000 },
    { name: 'f.CLI调用(P2修复验证)', message: '执行命令 ls -la', timeout: 60000 },
    { name: 'h.文件读取(验证真实内容)', message: '读取package.json的内容', timeout: 60000 },
  ];

  const results = [];

  for (const tc of testCases) {
    console.log(`\n${'='.repeat(60)}`);
    console.log(`测试: ${tc.name}`);
    console.log(`消息: ${tc.message}`);
    console.log('='.repeat(60));

    try {
      const result = await createTestClient(tc.name, tc.message, tc.timeout);
      results.push({ ...tc, result });

      console.log(`\n结果摘要:`);
      console.log(`  回复长度: ${result.content?.length ?? 0} 字符`);
      console.log(`  工具调用数: ${result.toolCalls?.length ?? 0}`);
      console.log(`  迭代次数: ${result.iterations ?? '?'}`);
      console.log(`  超时: ${result.timeout}`);
      if (result.content) {
        console.log(`  回复前300字: ${result.content.slice(0, 300)}`);
      }
      if (result.toolCalls?.length > 0) {
        console.log(`  工具列表: ${result.toolCalls.map(t => t.name).join(', ')}`);
      }
    } catch (err) {
      console.error(`测试失败: ${err.message}`);
      results.push({ ...tc, result: { error: err.message } });
    }

    await new Promise(r => setTimeout(r, 3000));
  }

  // 输出汇总
  console.log('\n\n' + '='.repeat(60));
  console.log('关键修复验证汇总');
  console.log('='.repeat(60));

  for (const r of results) {
    const result = r.result;
    const hasContent = (result.content?.length ?? 0) > 10;
    const hasToolCalls = (result.toolCalls?.length ?? 0) > 0;
    const notTimeout = !result.timeout;
    const notInfiniteLoop = (result.iterations ?? 0) < 15;
    const passed = hasContent && notTimeout && notInfiniteLoop;

    console.log(`\n[${r.name}] ${passed ? '✅ PASS' : '❌ FAIL'}`);
    console.log(`  回复长度: ${result.content?.length ?? 0}`);
    console.log(`  工具调用: ${result.toolCalls?.length ?? 0} ${hasToolCalls ? '(' + result.toolCalls.map(t => t.name).join(', ') + ')' : ''}`);
    console.log(`  迭代次数: ${result.iterations ?? '?'}`);
    console.log(`  超时: ${result.timeout}`);
    console.log(`  无限循环: ${!notInfiniteLoop}`);
    if (result.content) {
      console.log(`  回复摘要: ${result.content.slice(0, 200)}...`);
    }
  }
}

runCriticalTests().catch(console.error);