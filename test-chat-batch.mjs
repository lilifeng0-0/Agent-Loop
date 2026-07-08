import WebSocket from 'ws';

const WS_URL = 'ws://localhost:3000/ws';

function runSingleTest(name, message) {
  return new Promise((resolve, reject) => {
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
      } else if (msg.type === 'chat:tool_call') {
        toolCalls.push(msg.data);
        console.log(`[${name}] 工具调用: ${msg.data.name}`);
      } else if (msg.type === 'chat:done') {
        console.log(`\n=== ${name} 完成 ===`);
        console.log(`LLM回复: ${content}`);
        console.log(`工具调用数: ${toolCalls.length}`);
        if (toolCalls.length > 0) {
          console.log(`工具调用详情: ${JSON.stringify(toolCalls, null, 2)}`);
        }
        console.log(`迭代次数: ${msg.data.iterations}`);
        console.log(`========================\n`);
        ws.close();
        resolve({ name, message, content, toolCalls, iterations: msg.data.iterations, error: null });
      } else if (msg.type === 'error') {
        console.log(`[${name}] 错误: ${JSON.stringify(msg.data)}`);
        ws.close();
        resolve({ name, message, content, toolCalls, iterations: 0, error: msg.data });
      } else if (msg.type === 'connected') {
        // 静默
      }
    });

    ws.on('error', (err) => {
      console.error(`[${name}] WebSocket错误: ${err.message}`);
      resolve({ name, message, content, toolCalls, iterations: 0, error: { message: err.message } });
    });

    setTimeout(() => {
      console.log(`[${name}] 超时! 当前内容: ${content.slice(0, 200)}`);
      ws.close();
      resolve({ name, message, content, toolCalls, iterations: 0, timeout: true });
    }, 30000);
  });
}

// 从命令行参数获取测试范围
const batch = process.argv[2] || '1';
const allTestCases = [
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

let testCases;
if (batch === '1') testCases = allTestCases.slice(0, 3);
else if (batch === '2') testCases = allTestCases.slice(3, 6);
else if (batch === '3') testCases = allTestCases.slice(6, 9);
else testCases = allTestCases;

async function main() {
  const results = [];
  for (const tc of testCases) {
    const result = await runSingleTest(tc.name, tc.message);
    results.push(result);
    await new Promise(r => setTimeout(r, 2000));
  }

  console.log('\n========== 测试结果汇总 ==========');
  for (const r of results) {
    console.log(`\n[${r.name}]`);
    console.log(`  消息: ${r.message}`);
    console.log(`  回复长度: ${r.content?.length ?? 0}`);
    console.log(`  工具调用数: ${r.toolCalls?.length ?? 0}`);
    console.log(`  迭代次数: ${r.iterations}`);
    console.log(`  超时: ${r.timeout ?? false}`);
    if (r.error) console.log(`  错误: ${JSON.stringify(r.error)}`);
    if (r.content) console.log(`  回复摘要: ${r.content.slice(0, 300)}`);
  }
}

main().catch(console.error);