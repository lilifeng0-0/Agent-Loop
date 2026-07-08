// test-single.mjs — 单个测试用例深度诊断
import { spawn } from 'child_process';
import { createRequire } from 'module';
import http from 'http';

const require = createRequire(import.meta.url);
const WebSocket = require('ws');

const SERVER_PORT = 3000;
const CWD = 'D:\\Trae\\试验项目\\skill-canvas';

console.log('=== 单用例深度诊断测试 ===\n');

// 检查服务器是否已运行
function checkHealth() {
  return new Promise((resolve) => {
    const req = http.get(`http://localhost:${SERVER_PORT}/api/health`, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => { try { resolve(JSON.parse(data)); } catch { resolve(null); } });
    });
    req.on('error', () => resolve(null));
    req.setTimeout(3000, () => { req.destroy(); resolve(null); });
  });
}

async function main() {
  // 启动服务器（如果需要）
  let serverProcess = null;
  let serverOutput = '';
  
  const existing = await checkHealth();
  if (existing && existing.status === 'ok') {
    console.log('服务器已运行');
  } else {
    console.log('启动服务器...');
    serverProcess = spawn('node', ['--import', 'tsx', 'src/server/index.ts'], {
      cwd: CWD, shell: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PORT: String(SERVER_PORT) }
    });
    serverProcess.stdout.on('data', (data) => { serverOutput += data.toString(); });
    serverProcess.stderr.on('data', (data) => { serverOutput += data.toString(); });
    
    // 等待服务器就绪
    for (let i = 0; i < 20; i++) {
      await new Promise(r => setTimeout(r, 2000));
      const h = await checkHealth();
      if (h && h.status === 'ok') { console.log('服务器就绪'); break; }
    }
  }

  // 测试：天气查询（30秒超时）
  console.log('\n测试: 天气查询（30秒超时）');
  
  const result = await new Promise((resolve) => {
    const ws = new WebSocket(`ws://localhost:${SERVER_PORT}/ws`);
    let fullContent = '';
    let iterations = 0;
    let toolCalls = [];
    let allMessages = [];
    let done = false;

    const timer = setTimeout(() => {
      if (!done) { done = true; try { ws.close(); } catch {} resolve({ status: 'timeout', content: fullContent, iterations, toolCalls, allMessages }); }
    }, 30000);

    ws.on('open', () => {
      console.log('WebSocket已连接，发送消息...');
      ws.send(JSON.stringify({ type: 'chat:message', data: { content: '今天北京天气怎么样' } }));
    });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        allMessages.push({ type: msg.type, time: Date.now() });
        
        if (msg.type === 'chat:stream') { fullContent += msg.data.token || ''; }
        else if (msg.type === 'chat:tool_call') { 
          toolCalls.push({ name: msg.data.name, args: msg.data.arguments });
          console.log(`  [chat:tool_call] ${msg.data.name}: ${JSON.stringify(msg.data.arguments).slice(0, 100)}`);
        }
        else if (msg.type === 'chat:skill_status') { 
          console.log(`  [chat:skill_status] ${msg.data.skillId}: ${msg.data.status}`);
        }
        else if (msg.type === 'chat:done') {
          clearTimeout(timer);
          if (!done) {
            done = true;
            iterations = msg.data.iterations;
            if (msg.data.fullContent && !fullContent) fullContent = msg.data.fullContent;
            try { ws.close(); } catch {}
            resolve({ status: msg.data.completed ? 'completed' : 'incomplete', content: fullContent, iterations, toolCalls, allMessages, streamed: msg.data.streamed });
          }
        }
        else if (msg.type === 'chat:error') {
          console.log(`  [chat:error] ${JSON.stringify(msg.data).slice(0, 200)}`);
        }
        else {
          console.log(`  [${msg.type}] ${JSON.stringify(msg.data).slice(0, 100)}`);
        }
      } catch (e) {}
    });

    ws.on('error', (err) => {
      clearTimeout(timer);
      if (!done) { done = true; resolve({ status: 'error', error: err.message, content: fullContent, iterations, toolCalls, allMessages }); }
    });

    ws.on('close', () => {
      clearTimeout(timer);
      if (!done) { done = true; resolve({ status: 'closed', content: fullContent, iterations, toolCalls, allMessages }); }
    });
  });

  console.log('\n=== 测试结果 ===');
  console.log(`状态: ${result.status}`);
  console.log(`迭代: ${result.iterations}`);
  console.log(`工具调用: ${result.toolCalls.length}个`);
  for (const tc of result.toolCalls) {
    console.log(`  - ${tc.name}: ${JSON.stringify(tc.args).slice(0, 150)}`);
  }
  console.log(`内容长度: ${result.content.length}字`);
  console.log(`内容预览: ${result.content.slice(0, 500) || '(空)'}`);
  console.log(`\n收到消息类型统计:`);
  const typeCounts = {};
  for (const m of result.allMessages) { typeCounts[m.type] = (typeCounts[m.type] || 0) + 1; }
  for (const [type, count] of Object.entries(typeCounts)) {
    console.log(`  ${type}: ${count}次`);
  }

  // 诊断日志
  if (serverOutput) {
    console.log('\n=== 服务器诊断日志 ===');
    const diagPatterns = ['流式调用收集到', '流式调用最终响应', 'LLM响应内容分析', 'LLM生成了文本但未发起工具调用', '空工具调用', '追加引导消息', 'tool_calls', 'notifyToolCall', '工具执行', 'error', 'Error'];
    const diagLines = serverOutput.split('\n').filter(l => diagPatterns.some(p => l.includes(p)));
    for (const line of diagLines.slice(0, 40)) console.log('  ' + line.trim().slice(0, 200));
  }

  if (serverProcess) serverProcess.kill();
  process.exit(0);
}

main().catch(err => { console.error('失败:', err); process.exit(1); });