// test-round3.mjs — 第三轮关键验证测试（3个核心用例）
import { spawn } from 'child_process';
import { createRequire } from 'module';
import http from 'http';

const require = createRequire(import.meta.url);
const WebSocket = require('ws');

const SERVER_PORT = 3000;
const CWD = 'D:\\Trae\\试验项目\\skill-canvas';

// ─── 启动服务器 ──────────────────────────────────────────
console.log('=== 第三轮关键验证测试 ===\n');
console.log('[1] 启动服务器...');

const server = spawn('node', ['--import', 'tsx', 'src/server/index.ts'], {
  cwd: CWD,
  shell: true,
  stdio: ['pipe', 'pipe', 'pipe'],
  env: { ...process.env, PORT: String(SERVER_PORT) }
});

let serverOutput = '';
server.stdout.on('data', (data) => { serverOutput += data.toString(); });
server.stderr.on('data', (data) => { serverOutput += data.toString(); });
server.on('close', (code) => { console.log(`服务器退出, code=${code}`); });

// ─── 等待服务器就绪 ──────────────────────────────────────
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

async function waitForServer(maxMs = 35000) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    const h = await checkHealth();
    if (h && h.status === 'ok') return true;
    await new Promise(r => setTimeout(r, 2000));
  }
  return false;
}

const ready = await waitForServer(35000);
if (!ready) {
  console.log('❌ 服务器启动超时！');
  console.log(serverOutput.slice(0, 2000));
  server.kill();
  process.exit(1);
}
console.log('✅ 服务器就绪！\n');

// ─── 测试函数 ──────────────────────────────────────────
function runTest(testName, message, timeout = 15000) {
  return new Promise((resolve) => {
    let ws;
    try { ws = new WebSocket(`ws://localhost:${SERVER_PORT}/ws`); }
    catch (err) { resolve({ testName, status: 'connect_error', error: err.message, content: '', iterations: 0, toolCalls: [] }); return; }

    let fullContent = '';
    let iterations = 0;
    let toolCalls = [];
    let skillStatuses = [];
    let done = false;

    const timer = setTimeout(() => {
      if (!done) { done = true; try { ws.close(); } catch {} resolve({ testName, status: 'timeout', content: fullContent, iterations, toolCalls, skillStatuses }); }
    }, timeout);

    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'chat:message', data: { content: message } }));
    });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'chat:stream') { fullContent += msg.data.token || ''; }
        else if (msg.type === 'chat:tool_call') { toolCalls.push({ name: msg.data.name, args: msg.data.arguments }); }
        else if (msg.type === 'chat:skill_status') { skillStatuses.push({ skillId: msg.data.skillId, status: msg.data.status }); }
        else if (msg.type === 'chat:done') {
          clearTimeout(timer);
          if (!done) {
            done = true;
            iterations = msg.data.iterations;
            if (msg.data.fullContent && !fullContent) fullContent = msg.data.fullContent;
            try { ws.close(); } catch {}
            resolve({ testName, status: msg.data.completed ? 'completed' : 'incomplete', content: fullContent, iterations, toolCalls, skillStatuses, streamed: msg.data.streamed });
          }
        }
      } catch (e) {}
    });

    ws.on('error', (err) => {
      clearTimeout(timer);
      if (!done) { done = true; resolve({ testName, status: 'error', error: err.message, content: fullContent, iterations, toolCalls, skillStatuses }); }
    });

    ws.on('close', () => {
      clearTimeout(timer);
      if (!done) { done = true; resolve({ testName, status: 'closed', content: fullContent, iterations, toolCalls, skillStatuses }); }
    });
  });
}

// ─── 运行3个关键测试 ──────────────────────────────────
const tests = [
  { name: 'b-天气查询', message: '今天北京天气怎么样', desc: '验证LLM是否通过tool_calls调用web_search（P0-1/P1-3）' },
  { name: 'f-CLI调用',  message: '运行 ls -la 命令查看当前目录', desc: '验证bash工具是否正常（P2-4）' },
  { name: 'h-文件读取', message: '读取 src/engine/agent-loop.ts 的前20行', desc: '验证LLM是否通过tool_calls调用read工具（P2-5）' },
];

const results = [];

for (const test of tests) {
  console.log(`[测试] ${test.name}: ${test.desc}`);
  const result = await runTest(test.name, test.message, 15000);
  results.push(result);

  console.log(`  状态: ${result.status}`);
  console.log(`  迭代: ${result.iterations}`);
  console.log(`  工具调用: ${result.toolCalls.length}个 [${result.toolCalls.map(t => t.name).join(', ') || '无'}]`);
  console.log(`  chat:tool_call事件: ${result.toolCalls.length > 0 ? '✅收到' : '❌未收到'}`);
  console.log(`  内容长度: ${result.content.length}字`);
  console.log(`  内容预览: ${result.content.slice(0, 200) || '(空)'}`);
  if (result.error) console.log(`  错误: ${result.error}`);
  if (result.skillStatuses?.length > 0) console.log(`  Skill状态: ${result.skillStatuses.map(s => `${s.skillId}:${s.status}`).join(', ')}`);
  console.log('');

  await new Promise(r => setTimeout(r, 2000));
}

// ─── 汇总 ──────────────────────────────────────────────
console.log('=== 结果汇总 ===\n');
console.log('| 用例 | 状态 | 迭代 | 工具调用 | chat:tool_call | 内容长度 |');
console.log('|------|------|------|----------|----------------|----------|');
for (const r of results) {
  console.log(`| ${r.testName} | ${r.status} | ${r.iterations} | ${r.toolCalls.length}个[${r.toolCalls.map(t=>t.name).join(',')}] | ${r.toolCalls.length>0?'✅':'❌'} | ${r.content.length}字 |`);
}

const withToolCalls = results.filter(r => r.toolCalls.length > 0).length;
console.log(`\n收到chat:tool_call: ${withToolCalls}/${results.length}个用例`);

// ─── 诊断日志 ──────────────────────────────────────────
console.log('\n=== 诊断日志关键行 ===');
const diagPatterns = ['流式调用收集到', '流式调用最终响应', 'LLM响应内容分析', 'LLM生成了文本但未发起工具调用', '空工具调用', '追加引导消息', 'tool_calls', 'notifyToolCall'];
const diagLines = serverOutput.split('\n').filter(l => diagPatterns.some(p => l.includes(p)));
for (const line of diagLines.slice(0, 30)) console.log('  ' + line.trim().slice(0, 200));
if (diagLines.length === 0) console.log('  (无匹配诊断日志)');

// ─── 清理 ──────────────────────────────────────────────
console.log('\n清理服务器...');
server.kill();
console.log('测试完成！');
process.exit(0);