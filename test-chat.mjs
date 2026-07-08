import WebSocket from 'ws';

const WS_URL = 'ws://localhost:3000/ws';
const ws = new WebSocket(WS_URL);

let currentResolve = null;
let currentContent = '';
let toolCalls = [];

ws.on('open', () => {
  console.log('WebSocket 已连接');
});

ws.on('message', (data) => {
  const msg = JSON.parse(data.toString());
  
  switch (msg.type) {
    case 'connected':
      console.log('连接成功:', msg.data);
      break;
    case 'chat:stream':
      currentContent += msg.data.token;
      break;
    case 'chat:tool_call':
      toolCalls.push(msg.data);
      break;
    case 'chat:skill_status':
      console.log(`[Skill] ${msg.data.skillId}: ${msg.data.status} - ${msg.data.description}`);
      break;
    case 'chat:done':
      console.log('\n=== 对话完成 ===');
      console.log('LLM回复:', currentContent);
      if (toolCalls.length > 0) {
        console.log('工具调用:', JSON.stringify(toolCalls, null, 2));
      }
      console.log('迭代次数:', msg.data.iterations);
      console.log('================\n');
      if (currentResolve) {
        currentResolve({ content: currentContent, toolCalls, iterations: msg.data.iterations });
        currentResolve = null;
      }
      // 重置状态
      currentContent = '';
      toolCalls = [];
      break;
    case 'error':
      console.error('错误:', msg.data);
      if (currentResolve) {
        currentResolve({ content: currentContent, toolCalls, iterations: 0, error: msg.data });
        currentResolve = null;
      }
      currentContent = '';
      toolCalls = [];
      break;
    default:
      // 其他事件类型（如 agent-loop:step-start 等）忽略但记录
      if (msg.type.startsWith('agent-loop:') || msg.type.startsWith('mcp:') || msg.type.startsWith('interactive:')) {
        // 静默忽略
      } else {
        console.log(`[事件] ${msg.type}:`, JSON.stringify(msg.data).slice(0, 200));
      }
      break;
  }
});

ws.on('error', (err) => {
  console.error('WebSocket错误:', err.message);
});

ws.on('close', () => {
  console.log('WebSocket 已关闭');
});

// 发送消息并等待响应
function sendMessage(content) {
  return new Promise((resolve) => {
    currentResolve = resolve;
    currentContent = '';
    toolCalls = [];
    ws.send(JSON.stringify({ type: 'chat:message', data: { content } }));
    // 60秒超时
    setTimeout(() => {
      if (currentResolve) {
        resolve({ content: currentContent, toolCalls, iterations: 0, timeout: true });
        currentResolve = null;
      }
    }, 60000);
  });
}

// 等待连接后开始测试
async function runTests() {
  // 等待连接
  await new Promise(r => setTimeout(r, 2000));
  
  const results = [];
  
  // 测试用例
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
  
  for (const tc of testCases) {
    console.log(`\n>>> 测试: ${tc.name}`);
    console.log(`>>> 发送: ${tc.message}`);
    const result = await sendMessage(tc.message);
    results.push({ ...tc, result });
    // 等待3秒再发下一条
    await new Promise(r => setTimeout(r, 3000));
  }
  
  // 输出汇总
  console.log('\n\n========== 测试汇总 ==========');
  for (const r of results) {
    console.log(`\n[${r.name}]`);
    console.log(`  消息: ${r.message}`);
    console.log(`  回复长度: ${r.result.content?.length ?? 0}`);
    console.log(`  工具调用数: ${r.result.toolCalls?.length ?? 0}`);
    console.log(`  超时: ${r.result.timeout ?? false}`);
    if (r.result.error) {
      console.log(`  错误: ${JSON.stringify(r.result.error)}`);
    }
    if (r.result.content) {
      console.log(`  回复摘要: ${r.result.content.slice(0, 200)}...`);
    }
  }
  
  // 关闭连接
  ws.close();
}

runTests().catch(console.error);