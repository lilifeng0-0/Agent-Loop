import WebSocket from 'ws';

const WS_URL = 'ws://localhost:3000/ws';

function createTestClient(name, message, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL);
    let content = '';
    let toolCalls = [];
    let skillStatuses = [];
    let allEvents = [];
    let done = false;
    const timeout = setTimeout(() => {
      if (!done) {
        done = true;
        ws.close();
        resolve({ name, content, toolCalls, skillStatuses, allEvents, timeout: true });
      }
    }, timeoutMs);

    ws.on('open', () => {
      console.log(`[${name}] WebSocket 已连接`);
    });

    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      allEvents.push(msg);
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
            resolve({ name, content, toolCalls, skillStatuses, allEvents, iterations: msg.data.iterations, timeout: false });
          }
          break;
        case 'error':
          console.error(`[${name}] ❌ 错误:`, msg.data);
          break;
        default:
          console.log(`[${name}] 📨 未知事件: ${msg.type}`);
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
        resolve({ name, content, toolCalls, skillStatuses, allEvents, timeout: true });
      }
    });

    setTimeout(() => {
      ws.send(JSON.stringify({ type: 'chat:message', data: { content: message } }));
      console.log(`[${name}] 📤 已发送消息: ${message}`);
    }, 2000);
  });
}

async function runTests() {
  const testCases = [
    { name: 'a.查看当前安装技能', message: '查看当前安装了哪些技能', timeout: 60000 },
    { name: 'c.联网问题-星期几', message: '今天是星期几', timeout: 60000 },
    { name: 'd.Skill调用', message: '使用verification-agent技能验证代码', timeout: 60000 },
    { name: 'e.MCP调用', message: '通过MCP查询可用工具', timeout: 60000 },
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
      console.log(`  事件类型: ${[...new Set(result.allEvents?.map(e => e.type) || [])].join(', ')}`);
      if (result.content) {
        console.log(`  回复前200字: ${result.content.slice(0, 200)}`);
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

  console.log('\n\n' + '='.repeat(60));
  console.log('第二批测试汇总');
  console.log('='.repeat(60));

  for (const r of results) {
    const result = r.result;
    const hasContent = (result.content?.length ?? 0) > 10;
    const notTimeout = !result.timeout;
    const notInfiniteLoop = (result.iterations ?? 0) < 15;
    const passed = hasContent && notTimeout && notInfiniteLoop;

    console.log(`\n[${r.name}] ${passed ? '✅ PASS' : '❌ FAIL'}`);
    console.log(`  回复长度: ${result.content?.length ?? 0}`);
    console.log(`  工具调用: ${result.toolCalls?.length ?? 0}`);
    console.log(`  迭代次数: ${result.iterations ?? '?'}`);
    console.log(`  超时: ${result.timeout}`);
    if (result.content) {
      console.log(`  回复摘要: ${result.content.slice(0, 200)}...`);
    }
  }
}

runTests().catch(console.error);