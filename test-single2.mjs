// test-single2.mjs — 45秒超时 + 更详细的服务器日志
import { spawn } from 'child_process';
import { createRequire } from 'module';
import http from 'http';

const require = createRequire(import.meta.url);
const WebSocket = require('ws');

const SERVER_PORT = 3000;
const CWD = 'D:\\Trae\\试验项目\\skill-canvas';

console.log('=== 单用例深度诊断（45秒超时） ===\n');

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
    
    for (let i = 0; i < 25; i++) {
      await new Promise(r => setTimeout(r, 2000));
      const h = await checkHealth();
      if (h && h.status === 'ok') { console.log('服务器就绪'); break; }
    }
  }

  console.log('\n测试: 天气查询（45秒超时）');
  
  const result = await new Promise((resolve) => {
    const ws = new WebSocket(`ws://localhost:${SERVER_PORT}/ws`);
    let fullContent = '';
    let iterations = 0;
    let toolCalls = [];
    let done = false;

    const timer = setTimeout(() => {
      if (!done) { done = true; try { ws.close(); } catch {} resolve({ status: 'timeout', content: fullContent, iterations, toolCalls }); }
    }, 45000);

    ws.on('open', () => {
      console.log('WebSocket已连接');
      ws.send(JSON.stringify({ type: 'chat:message', data: { content: '今天北京天气怎么样' } }));
    });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'chat:stream') { fullContent += msg.data.token || ''; }
        else if (msg.type === 'chat:tool_call') { 
          toolCalls.push({ name: msg.data.name, args: msg.data.arguments });
          console.log(`  ✅ [chat:tool_call] ${msg.data.name}`);
        }
        else if (msg.type === 'chat:done') {
          clearTimeout(timer);
          if (!done) {
            done = true;
            iterations = msg.data.iterations;
            if (msg.data.fullContent && !fullContent) fullContent = msg.data.fullContent;
            try { ws.close(); } catch {}
            resolve({ status: msg.data.completed ? 'completed' : 'incomplete', content: fullContent, iterations, toolCalls });
          }
        }
        else if (msg.type === 'chat:error') {
          console.log(`  ❌ [chat:error] ${JSON.stringify(msg.data).slice(0, 200)}`);
        }
      } catch (e) {}
    });

    ws.on('error', (err) => {
      clearTimeout(timer);
      if (!done) { done = true; resolve({ status: 'error', error: err.message, content: fullContent, iterations, toolCalls }); }
    });
    ws.on('close', () => {
      clearTimeout(timer);
      if (!done) { done = true; resolve({ status: 'closed', content: fullContent, iterations, toolCalls }); }
    });
  });

  console.log(`\n结果: 状态=${result.status}, 迭代=${result.iterations}, 工具调用=${result.toolCalls.length}个, 内容长度=${result.content.length}`);
  if (result.content) console.log(`内容预览: ${result.content.slice(0, 300)}`);
  for (const tc of result.toolCalls) console.log(`  工具: ${tc.name}`);

  // 等一下让服务器日志刷新
  await new Promise(r => setTimeout(r, 2000));

  // 输出完整服务器日志中的关键行
  console.log('\n=== 服务器完整诊断日志 ===');
  const importantPatterns = ['notifyToolCall', '流式调用收集到', '流式调用最终响应', 'LLM响应内容分析', 'LLM生成了文本但未发起工具调用', '空工具调用', '追加引导消息', 'onToolCall', 'tool_call', 'chat:tool_call', '工具执行', 'allowedCalls', 'executeSkill'];
  const lines = serverOutput.split('\n');
  for (const line of lines) {
    if (importantPatterns.some(p => line.includes(p))) {
      console.log('  ' + line.trim().slice(0, 250));
    }
  }

  if (serverProcess) serverProcess.kill();
  process.exit(0);
}

main().catch(err => { console.error('失败:', err); process.exit(1); });