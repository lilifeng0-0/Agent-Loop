// test-quick.mjs — 快速测试，捕获所有日志
import { spawn } from 'child_process';
import { createRequire } from 'module';
import http from 'http';

const require = createRequire(import.meta.url);
const WebSocket = require('ws');

const SERVER_PORT = 3000;
const CWD = 'D:\\Trae\\试验项目\\skill-canvas';

console.log('=== 快速测试 ===\n');

async function main() {
  let serverProcess = null;
  let serverOutput = '';
  
  const existing = await new Promise((resolve) => {
    const req = http.get(`http://localhost:${SERVER_PORT}/api/health`, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => { try { resolve(JSON.parse(data)); } catch { resolve(null); } });
    });
    req.on('error', () => resolve(null));
    req.setTimeout(3000, () => { req.destroy(); resolve(null); });
  });
  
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
    
    for (let i = 0; i < 20; i++) {
      await new Promise(r => setTimeout(r, 2000));
      const h = await new Promise((resolve) => {
        const req = http.get(`http://localhost:${SERVER_PORT}/api/health`, (res) => {
          let data = '';
          res.on('data', chunk => data += chunk);
          res.on('end', () => { try { resolve(JSON.parse(data)); } catch { resolve(null); } });
        });
        req.on('error', () => resolve(null));
        req.setTimeout(3000, () => { req.destroy(); resolve(null); });
      });
      if (h && h.status === 'ok') { console.log('服务器就绪'); break; }
    }
  }

  console.log('\n发送测试消息...');
  
  const result = await new Promise((resolve) => {
    const ws = new WebSocket(`ws://localhost:${SERVER_PORT}/ws`);
    let fullContent = '';
    let toolCalls = [];
    let done = false;

    const timer = setTimeout(() => {
      if (!done) { done = true; try { ws.close(); } catch {} resolve({ status: 'timeout', content: fullContent, toolCalls }); }
    }, 30000);

    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'chat:message', data: { content: '今天北京天气怎么样' } }));
    });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'chat:stream') { fullContent += msg.data.token || ''; }
        else if (msg.type === 'chat:tool_call') { toolCalls.push(msg.data.name); console.log(`✅ chat:tool_call: ${msg.data.name}`); }
        else if (msg.type === 'chat:done') {
          clearTimeout(timer);
          if (!done) { done = true; try { ws.close(); } catch {} resolve({ status: 'done', content: fullContent, toolCalls }); }
        }
      } catch (e) {}
    });
    ws.on('error', () => { clearTimeout(timer); if (!done) { done = true; resolve({ status: 'error', content: fullContent, toolCalls }); } });
    ws.on('close', () => { clearTimeout(timer); if (!done) { done = true; resolve({ status: 'closed', content: fullContent, toolCalls }); } });
  });

  console.log(`\n结果: ${result.status}, 工具调用=[${result.toolCalls}], 内容=${result.content.slice(0, 200)}`);

  // 等日志刷新
  await new Promise(r => setTimeout(r, 2000));

  // 输出所有包含 BlastRadius 或 权限 的日志
  console.log('\n=== BlastRadius/权限相关日志 ===');
  const lines = serverOutput.split('\n');
  for (const line of lines) {
    if (line.includes('BlastRadius') || line.includes('blast-radius') || line.includes('权限过滤') || line.includes('notifyToolCall') || line.includes('allowedCalls') || line.includes('confirm') && line.includes('allow')) {
      console.log('  ' + line.trim().slice(0, 250));
    }
  }

  if (serverProcess) serverProcess.kill();
  process.exit(0);
}

main().catch(err => { console.error('失败:', err); process.exit(1); });