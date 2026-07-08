/**
 * 第三轮验证测试 - 分批执行
 * Part 1: 启动服务器 + 测试用例 a-c
 */
const { spawn } = require('child_process');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');

const SERVER_PORT = 3000;
const CWD = path.join(__dirname);
const TEST_TIMEOUT = 25000;

let serverProcess = null;
let serverLog = '';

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

async function waitForServer(maxWaitMs = 40000) {
  const startTime = Date.now();
  while (Date.now() - startTime < maxWaitMs) {
    const health = await checkHealth();
    if (health && health.status === 'ok') return true;
    await new Promise(r => setTimeout(r, 2000));
  }
  return false;
}

async function runTest(testName, message, timeout = TEST_TIMEOUT) {
  return new Promise((resolve) => {
    let ws;
    try { ws = new WebSocket(`ws://localhost:${SERVER_PORT}/ws`); }
    catch (err) { resolve({ testName, status: 'connect_error', error: err.message, content: '', iterations: 0, toolCalls: [], skillStatuses: [] }); return; }

    let fullContent = '';
    let iterations = 0;
    let toolCalls = [];
    let skillStatuses = [];
    let done = false;

    const timer = setTimeout(() => {
      if (!done) { done = true; try { ws.close(); } catch {} resolve({ testName, status: 'timeout', content: fullContent, iterations, toolCalls, skillStatuses }); }
    }, timeout);

    ws.on('open', () => { ws.send(JSON.stringify({ type: 'chat:message', data: { content: message } })); });
    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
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
    ws.on('error', (err) => { clearTimeout(timer); if (!done) { done = true; resolve({ testName, status: 'error', error: err.message, content: fullContent, iterations, toolCalls, skillStatuses }); } });
    ws.on('close', () => { clearTimeout(timer); if (!done) { done = true; resolve({ testName, status: 'closed', content: fullContent, iterations, toolCalls, skillStatuses }); } });
  });
}

async function main() {
  console.log('=== 第三轮验证测试 Part 1 (a-c) ===\n');

  // 检查/启动服务器
  const existingHealth = await checkHealth();
  if (existingHealth && existingHealth.status === 'ok') {
    console.log('服务器已在运行中');
  } else {
    console.log('启动服务器...');
    serverProcess = spawn('node', ['--import', 'tsx', 'src/server/index.ts'], {
      cwd: CWD, shell: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PORT: String(SERVER_PORT) }
    });
    serverProcess.stdout.on('data', (data) => { serverLog += data.toString(); });
    serverProcess.stderr.on('data', (data) => { serverLog += data.toString(); });
    
    const started = await waitForServer(40000);
    if (!started) {
      console.log('❌ 服务器启动超时！');
      console.log(serverLog.slice(0, 2000));
      process.exit(1);
    }
    console.log('✅ 服务器启动成功！');
  }

  // 健康检查
  const health = await checkHealth();
  console.log(`健康检查: ${JSON.stringify(health)}\n`);

  // 测试 a-c
  const tests = [
    { name: 'a-查看技能', message: '查看当前安装了哪些技能' },
    { name: 'b-天气查询', message: '今天北京天气怎么样' },
    { name: 'c-星期几', message: '今天是星期几' },
  ];

  for (const test of tests) {
    console.log(`运行: ${test.name}...`);
    const result = await runTest(test.name, test.message, TEST_TIMEOUT);
    console.log(`--- ${result.testName} ---`);
    console.log(`  状态: ${result.status}`);
    console.log(`  迭代: ${result.iterations}`);
    console.log(`  工具调用: ${result.toolCalls.length}个 [${result.toolCalls.map(tc => tc.name).join(', ')}]`);
    console.log(`  chat:tool_call: ${result.toolCalls.length > 0 ? '✅' : '❌'}`);
    console.log(`  内容长度: ${result.content.length}`);
    console.log(`  内容预览: ${result.content.slice(0, 250) || '(空)'}`);
    if (result.error) console.log(`  错误: ${result.error}`);
    console.log('');
    await new Promise(r => setTimeout(r, 1500));
  }

  // 输出服务器日志中的诊断信息
  console.log('=== 诊断日志 ===');
  const diagPatterns = ['流式调用收集到', '流式调用最终响应', 'LLM响应内容分析', 'LLM生成了文本但未发起工具调用', '空工具调用', '追加引导消息', 'tool_calls', 'notifyToolCall'];
  const diagLines = serverLog.split('\n').filter(l => diagPatterns.some(p => l.includes(p)));
  for (const line of diagLines.slice(0, 30)) console.log(line.trim().slice(0, 200));
  if (diagLines.length === 0) console.log('(无匹配诊断日志)');

  // 不终止服务器，留给后续测试
  console.log('\n服务器保持运行，等待Part 2...');
}

main().catch(err => { console.error('失败:', err); if (serverProcess) serverProcess.kill(); process.exit(1); });