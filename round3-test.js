/**
 * 第三轮验证测试 - 合并脚本
 * 在同一个进程中启动服务器 + 运行9个WebSocket测试
 * 必须在120秒内完成
 */
const { spawn } = require('child_process');
const http = require('http');
const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');

const SERVER_PORT = 3000;
const CWD = path.join(__dirname);
const TEST_TIMEOUT = 30000; // 每个测试30秒超时
const TEST_GAP = 1500; // 测试间隔1.5秒

let serverProcess = null;
let serverLog = '';

// ─── 工具函数 ──────────────────────────────────────────────

function checkHealth() {
  return new Promise((resolve) => {
    const req = http.get(`http://localhost:${SERVER_PORT}/api/health`, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch { resolve(null); }
      });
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

// ─── WebSocket 测试 ──────────────────────────────────────────

async function runTest(testName, message, timeout = TEST_TIMEOUT) {
  return new Promise((resolve) => {
    let ws;
    try {
      ws = new WebSocket(`ws://localhost:${SERVER_PORT}/ws`);
    } catch (err) {
      resolve({ testName, status: 'connect_error', error: err.message, content: '', iterations: 0, toolCalls: [], skillStatuses: [] });
      return;
    }

    let fullContent = '';
    let iterations = 0;
    let toolCalls = [];
    let skillStatuses = [];
    let done = false;

    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        try { ws.close(); } catch {}
        resolve({ testName, status: 'timeout', content: fullContent, iterations, toolCalls, skillStatuses });
      }
    }, timeout);

    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'chat:message', data: { content: message } }));
    });

    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'chat:stream') {
          fullContent += msg.data.token || '';
        } else if (msg.type === 'chat:tool_call') {
          toolCalls.push({ name: msg.data.name, args: msg.data.arguments });
        } else if (msg.type === 'chat:skill_status') {
          skillStatuses.push({ skillId: msg.data.skillId, status: msg.data.status });
        } else if (msg.type === 'chat:done') {
          clearTimeout(timer);
          if (!done) {
            done = true;
            iterations = msg.data.iterations;
            if (msg.data.fullContent && !fullContent) {
              fullContent = msg.data.fullContent;
            }
            try { ws.close(); } catch {}
            resolve({
              testName,
              status: msg.data.completed ? 'completed' : 'incomplete',
              content: fullContent,
              iterations,
              toolCalls,
              skillStatuses,
              streamed: msg.data.streamed
            });
          }
        }
      } catch (e) { /* 忽略解析错误 */ }
    });

    ws.on('error', (err) => {
      clearTimeout(timer);
      if (!done) {
        done = true;
        resolve({ testName, status: 'error', error: err.message, content: fullContent, iterations, toolCalls, skillStatuses });
      }
    });

    ws.on('close', () => {
      clearTimeout(timer);
      if (!done) {
        done = true;
        resolve({ testName, status: 'closed', content: fullContent, iterations, toolCalls, skillStatuses });
      }
    });
  });
}

// ─── 主流程 ──────────────────────────────────────────────

async function main() {
  const overallStart = Date.now();
  
  console.log('=== 第三轮验证测试 ===\n');
  console.log(`开始时间: ${new Date().toISOString()}\n`);

  // 步骤1：检查是否有已运行的服务器
  console.log('[1] 检查现有服务器...');
  const existingHealth = await checkHealth();
  if (existingHealth && existingHealth.status === 'ok') {
    console.log('    ✅ 服务器已在运行中');
  } else {
    console.log('    未检测到运行中的服务器，启动新实例...');
    
    // 启动服务器
    serverProcess = spawn('node', ['--import', 'tsx', 'src/server/index.ts'], {
      cwd: CWD,
      shell: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PORT: String(SERVER_PORT) }
    });

    serverProcess.stdout.on('data', (data) => {
      const text = data.toString();
      serverLog += text;
      // 只打印关键行
      const lines = text.split('\n').filter(l => l.trim());
      for (const line of lines) {
        if (line.includes('Server') || line.includes('listening') || line.includes('Error') || line.includes('error') || line.includes('端口') || line.includes('LLM') || line.includes('Bootstrap') || line.includes('Credential')) {
          console.log(`    [SRV] ${line.trim().slice(0, 120)}`);
        }
      }
    });

    serverProcess.stderr.on('data', (data) => {
      const text = data.toString();
      serverLog += text;
    });

    serverProcess.on('close', (code) => {
      console.log(`    服务器进程退出，代码: ${code}`);
    });

    // 等待服务器就绪
    console.log('    等待服务器启动...');
    const started = await waitForServer(45000);
    if (!started) {
      console.log('    ❌ 服务器启动超时！');
      console.log(`    服务器日志:\n${serverLog.slice(0, 3000)}`);
      if (serverProcess) serverProcess.kill();
      process.exit(1);
    }
    console.log('    ✅ 服务器启动成功！');
  }

  // 步骤2：验证服务器健康
  console.log('\n[2] 验证服务器健康...');
  const health = await checkHealth();
  if (health) {
    console.log(`    状态: ${health.status}`);
    console.log(`    版本: ${health.version}`);
    console.log(`    运行时间: ${Math.round(health.uptime)}秒`);
    console.log(`    WebSocket连接数: ${health.websocket?.connections ?? 0}`);
  }

  // 步骤3：运行9个测试用例
  const tests = [
    { name: 'a-查看技能', message: '查看当前安装了哪些技能' },
    { name: 'b-天气查询', message: '今天北京天气怎么样' },
    { name: 'c-星期几', message: '今天是星期几' },
    { name: 'd-Skill调用', message: '使用skill工具查看技能列表' },
    { name: 'e-MCP调用', message: '列出可用的MCP服务器' },
    { name: 'f-CLI调用', message: '运行 ls -la 命令查看当前目录' },
    { name: 'g-代码搜索', message: '在项目中搜索agent-loop相关的代码' },
    { name: 'h-文件读取', message: '读取 src/engine/agent-loop.ts 的前20行' },
    { name: 'i-综合任务', message: '查看项目结构，列出src目录下的所有文件' },
  ];

  console.log('\n[3] 运行WebSocket测试用例...\n');

  const results = [];
  for (const test of tests) {
    const elapsed = Math.round((Date.now() - overallStart) / 1000);
    console.log(`[${elapsed}s] 运行测试: ${test.name}...`);
    const result = await runTest(test.name, test.message, TEST_TIMEOUT);
    results.push(result);

    console.log(`  状态: ${result.status}`);
    console.log(`  迭代次数: ${result.iterations}`);
    console.log(`  工具调用: ${result.toolCalls.length}个 ${result.toolCalls.map(tc => tc.name).join(', ') || '(无)'}`);
    console.log(`  chat:tool_call事件: ${result.toolCalls.length > 0 ? '✅收到' : '❌未收到'}`);
    console.log(`  内容长度: ${result.content.length}字符`);
    console.log(`  内容预览: ${result.content.slice(0, 200) || '(空)'}`);
    if (result.error) console.log(`  错误: ${result.error}`);
    console.log('');

    // 测试间隔
    await new Promise(r => setTimeout(r, TEST_GAP));
  }

  // 步骤4：汇总结果
  console.log('\n=== 测试结果汇总 ===\n');
  console.log('| 编号 | 用例 | 状态 | 迭代 | 工具调用数 | chat:tool_call | 内容长度 |');
  console.log('|------|------|------|------|-----------|----------------|----------|');

  for (const r of results) {
    const toolCallCount = r.toolCalls.length;
    const toolCallStatus = toolCallCount > 0 ? '✅' : '❌';
    const contentLen = r.content.length > 0 ? `${r.content.length}字` : '(空)';
    console.log(`| ${r.testName} | ${r.status} | ${r.iterations} | ${toolCallCount} | ${toolCallStatus} | ${contentLen} |`);
  }

  // 统计
  const completed = results.filter(r => r.status === 'completed').length;
  const withToolCalls = results.filter(r => r.toolCalls.length > 0).length;
  const totalToolCalls = results.reduce((sum, r) => sum + r.toolCalls.length, 0);

  console.log(`\n完成: ${completed}/${results.length}`);
  console.log(`收到chat:tool_call事件: ${withToolCalls}/${results.length}`);
  console.log(`总工具调用数: ${totalToolCalls}`);

  // 工具调用详情
  console.log('\n=== 工具调用详情 ===');
  for (const r of results) {
    if (r.toolCalls.length > 0) {
      console.log(`\n${r.testName}:`);
      for (const tc of r.toolCalls) {
        console.log(`  - ${tc.name}: ${JSON.stringify(tc.args).slice(0, 150)}`);
      }
    }
  }

  // 步骤5：检查服务器日志中的诊断信息
  console.log('\n=== 后端诊断日志 ===\n');
  const diagnosticPatterns = [
    '流式调用收集到',
    '流式调用最终响应',
    'LLM响应内容分析',
    'LLM生成了文本但未发起工具调用',
    '空工具调用',
    '追加引导消息',
    'tool_calls',
    'notifyToolCall'
  ];
  
  const logLines = serverLog.split('\n').filter(l => l.trim());
  const diagnosticLines = logLines.filter(l => 
    diagnosticPatterns.some(p => l.includes(p))
  );
  
  if (diagnosticLines.length > 0) {
    for (const line of diagnosticLines.slice(0, 50)) {
      console.log(line.trim().slice(0, 200));
    }
  } else {
    console.log('(未找到匹配的诊断日志行)');
  }

  // 清理
  if (serverProcess) {
    console.log('\n清理：终止服务器进程...');
    serverProcess.kill();
  }

  const totalElapsed = Math.round((Date.now() - overallStart) / 1000);
  console.log(`\n总耗时: ${totalElapsed}秒`);
  console.log('测试完成！');
}

main().catch(err => {
  console.error('测试执行失败:', err);
  if (serverProcess) serverProcess.kill();
  process.exit(1);
});