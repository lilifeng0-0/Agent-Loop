import WebSocket from 'ws';

const WS_URL = 'ws://localhost:3000/ws';

function createTestClient(name, message) {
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
    }, 90000); // 90秒超时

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

async function runTests() {
  const testCases = [
    { name: 'a.查看当前安装技能', message: '查看当前安装了哪些技能' },
    { name: 'b.联网问题-天气', message: '今天北京天气怎么样' },
    { name: 'c.联网问题-星期几', message: '今天是星期几' },
    { name: 'd.Skill调用', message: '使用verification-agent技能验证代码' },
    { name: 'e.MCP调用', message: '通过MCP查询可用工具' },
    { name: 'f.CLI调用', message: '执行命令 ls -la' },
    { name: 'g.补充-代码搜索', message: '搜索项目中包含web-search的文件' },
    { name: 'h.补充-文件读取', message: '读取package.json的内容' },
    { name: 'i.补充-综合任务', message: '帮我分析src/tools目录下有哪些工具，每个工具的功能是什么' },
  ];

  const results = [];

  for (const tc of testCases) {
    console.log(`\n${'='.repeat(60)}`);
    console.log(`测试: ${tc.name}`);
    console.log(`消息: ${tc.message}`);
    console.log('='.repeat(60));

    try {
      const result = await createTestClient(tc.name, tc.message);
      results.push({ ...tc, result });

      console.log(`\n结果摘要:`);
      console.log(`  回复长度: ${result.content?.length ?? 0} 字符`);
      console.log(`  工具调用数: ${result.toolCalls?.length ?? 0}`);
      console.log(`  迭代次数: ${result.iterations ?? '?'}`);
      console.log(`  超时: ${result.timeout}`);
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

    // 等待3秒再测下一个
    await new Promise(r => setTimeout(r, 3000));
  }

  // 输出汇总
  console.log('\n\n' + '='.repeat(60));
  console.log('测试汇总');
  console.log('='.repeat(60));

  let passCount = 0;
  let failCount = 0;

  for (const r of results) {
    const result = r.result;
    const hasContent = (result.content?.length ?? 0) > 10;
    const hasToolCalls = (result.toolCalls?.length ?? 0) > 0;
    const notTimeout = !result.timeout;
    const notInfiniteLoop = (result.iterations ?? 0) < 15;
    const passed = hasContent && notTimeout && notInfiniteLoop;

    if (passed) passCount++;
    else failCount++;

    console.log(`\n[${r.name}] ${passed ? '✅ PASS' : '❌ FAIL'}`);
    console.log(`  消息: ${r.message}`);
    console.log(`  回复长度: ${result.content?.length ?? 0}`);
    console.log(`  工具调用: ${result.toolCalls?.length ?? 0} ${hasToolCalls ? '(' + result.toolCalls.map(t => t.name).join(', ') + ')' : ''}`);
    console.log(`  迭代次数: ${result.iterations ?? '?'}`);
    console.log(`  超时: ${result.timeout}`);
    console.log(`  无限循环: ${!notInfiniteLoop}`);
    if (result.content) {
      console.log(`  回复摘要: ${result.content.slice(0, 150)}...`);
    }
    if (result.error) {
      console.log(`  错误: ${result.error}`);
    }
  }

  console.log(`\n总计: ${passCount} PASS / ${failCount} FAIL / ${results.length} TOTAL`);
}

runTests().catch(console.error);