import WebSocket from 'ws';

const WS_URL = 'ws://localhost:3000/ws';

function runDebugTest(name, message) {
  return new Promise((resolve) => {
    const ws = new WebSocket(WS_URL);
    let content = '';
    let toolCalls = [];
    let allEvents = [];

    ws.on('open', () => {
      console.log(`[${name}] 已连接, 发送消息: ${message}`);
      ws.send(JSON.stringify({ type: 'chat:message', data: { content: message } }));
    });

    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      allEvents.push(msg);
      
      if (msg.type === 'chat:stream') {
        content += msg.data.token;
      } else if (msg.type === 'chat:tool_call') {
        toolCalls.push(msg.data);
        console.log(`[${name}] 工具调用: ${msg.data.name}, 参数: ${JSON.stringify(msg.data.arguments).slice(0, 200)}`);
      } else if (msg.type === 'interactive:confirm_request') {
        console.log(`[${name}] *** 需要确认! requestId=${msg.data.requestId}, tool=${msg.data.toolName} ***`);
        console.log(`[${name}] 确认原因: ${msg.data.reason}`);
        // 自动允许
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
          console.log(`工具调用: ${JSON.stringify(toolCalls.map(t => ({ name: t.name, args: t.arguments?.slice(0, 100), result: t.result?.slice(0, 200) })), null, 2)}`);
        }
        console.log(`迭代次数: ${msg.data.iterations}`);
        console.log(`事件总数: ${allEvents.length}`);
        console.log(`========================\n`);
        ws.close();
        resolve({ name, message, content, toolCalls, iterations: msg.data.iterations, error: null, eventCount: allEvents.length });
      } else if (msg.type === 'error') {
        console.log(`[${name}] 错误: ${JSON.stringify(msg.data)}`);
        ws.close();
        resolve({ name, message, content, toolCalls, iterations: 0, error: msg.data, eventCount: allEvents.length });
      } else if (msg.type === 'connected') {
        // 静默
      } else if (msg.type.startsWith('agent-loop:')) {
        console.log(`[${name}] AgentLoop: ${msg.type}`);
      } else {
        console.log(`[${name}] 事件: ${msg.type}`);
      }
    });

    ws.on('error', (err) => {
      console.error(`[${name}] WebSocket错误: ${err.message}`);
      resolve({ name, message, content, toolCalls, iterations: 0, error: { message: err.message } });
    });

    setTimeout(() => {
      console.log(`[${name}] 超时! 当前内容: ${content.slice(0, 300)}`);
      console.log(`[${name}] 事件列表: ${allEvents.map(e => e.type).join(', ')}`);
      ws.close();
      resolve({ name, message, content, toolCalls, iterations: 0, timeout: true, eventCount: allEvents.length });
    }, 45000);
  });
}

// 只测试超时的用例
const testCases = [
  { name: 'a.查看当前安装技能', message: '查看当前安装了哪些技能' },
  { name: 'b.联网问题-天气', message: '今天北京天气怎么样' },
  { name: 'g.补充-代码搜索', message: '搜索项目中包含web-search的文件' },
  { name: 'i.补充-综合任务', message: '帮我分析src/tools目录下有哪些工具，每个工具的功能是什么' },
];

async function main() {
  const results = [];
  for (const tc of testCases) {
    const result = await runDebugTest(tc.name, tc.message);
    results.push(result);
    await new Promise(r => setTimeout(r, 2000));
  }

  console.log('\n========== 调试测试结果汇总 ==========');
  for (const r of results) {
    console.log(`\n[${r.name}]`);
    console.log(`  回复长度: ${r.content?.length ?? 0}`);
    console.log(`  工具调用数: ${r.toolCalls?.length ?? 0}`);
    console.log(`  超时: ${r.timeout ?? false}`);
    console.log(`  事件数: ${r.eventCount ?? 0}`);
    if (r.content) console.log(`  回复摘要: ${r.content.slice(0, 300)}`);
  }
}

main().catch(console.error);