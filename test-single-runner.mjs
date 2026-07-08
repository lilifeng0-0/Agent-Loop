import WebSocket from 'ws';
import { writeFileSync, readFileSync, existsSync } from 'fs';

const WS_URL = 'ws://localhost:3000/ws';
const TIMEOUT = 90_000;
const RESULTS_FILE = 'test-llm-all-results.json';

function runTest(name, message, timeout = TIMEOUT) {
  return new Promise((resolve) => {
    const ws = new WebSocket(WS_URL);
    let content = '', toolCalls = [], skillStatuses = [], allEvents = [], sessionId = '';
    let streamTokens = 0, iterations = 0, completed = false, startTime = Date.now();

    ws.on('open', () => {
      console.log(`[${name}] 已连接`);
      ws.send(JSON.stringify({ type: 'chat:message', data: { content: message } }));
    });
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'connected') sessionId = msg.data.sessionId;
      else if (msg.type === 'chat:stream') { content += msg.data.token; streamTokens++; }
      else if (msg.type === 'chat:tool_call') { toolCalls.push(msg.data); console.log(`[${name}] 工具: ${msg.data.name}`); }
      else if (msg.type === 'chat:skill_status') { skillStatuses.push(msg.data); }
      else if (msg.type === 'chat:done') { iterations = msg.data.iterations; completed = msg.data.completed; ws.close(); resolve({ name, message, content, toolCalls, skillStatuses, allEvents, iterations, completed, sessionId, streamTokens, duration: Date.now() - startTime, error: null }); }
      else if (msg.type === 'error') { ws.close(); resolve({ name, message, content, toolCalls, skillStatuses, allEvents, iterations: 0, completed: false, sessionId, streamTokens, duration: Date.now() - startTime, error: msg.data }); }
      else if (msg.type === 'interactive:confirm_request') { allEvents.push(msg); ws.send(JSON.stringify({ type: 'interactive:confirm_response', data: { requestId: msg.data.requestId, decision: 'allow' } })); }
      else allEvents.push(msg);
    });
    ws.on('error', (err) => { resolve({ name, message, content, toolCalls, skillStatuses, allEvents, iterations: 0, completed: false, sessionId, streamTokens, duration: Date.now() - startTime, error: { message: err.message } }); });
    setTimeout(() => { if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close(); resolve({ name, message, content, toolCalls, skillStatuses, allEvents, iterations, completed, sessionId, streamTokens, duration: Date.now() - startTime, timeout: true, error: null }); }, timeout);
  });
}

function runMultiTurnTest(name, messages, timeout = TIMEOUT) {
  return new Promise((resolve) => {
    const ws = new WebSocket(WS_URL);
    let allContent = [], allToolCalls = [], currentContent = '', currentToolCalls = [];
    let sessionId = '', msgIndex = 0, startTime = Date.now(), totalIterations = 0;
    ws.on('open', () => { ws.send(JSON.stringify({ type: 'chat:message', data: { content: messages[0] } })); });
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'connected') sessionId = msg.data.sessionId;
      else if (msg.type === 'chat:stream') currentContent += msg.data.token;
      else if (msg.type === 'chat:tool_call') currentToolCalls.push(msg.data);
      else if (msg.type === 'chat:done') {
        totalIterations += msg.data.iterations;
        allContent.push(currentContent); allToolCalls.push([...currentToolCalls]);
        currentContent = ''; currentToolCalls = []; msgIndex++;
        if (msgIndex < messages.length) {
          setTimeout(() => { ws.send(JSON.stringify({ type: 'chat:message', data: { content: messages[msgIndex], sessionId } })); }, 1000);
        } else { ws.close(); resolve({ name, allContent, allToolCalls, sessionId, totalIterations, duration: Date.now() - startTime, error: null }); }
      }
      else if (msg.type === 'error') { ws.close(); resolve({ name, allContent, allToolCalls, sessionId, totalIterations, duration: Date.now() - startTime, error: msg.data }); }
      else if (msg.type === 'interactive:confirm_request') { ws.send(JSON.stringify({ type: 'interactive:confirm_response', data: { requestId: msg.data.requestId, decision: 'allow' } })); }
    });
    ws.on('error', (err) => { resolve({ name, allContent, allToolCalls, sessionId, totalIterations, duration: Date.now() - startTime, error: { message: err.message } }); });
    setTimeout(() => { if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close(); resolve({ name, allContent, allToolCalls, sessionId, totalIterations, duration: Date.now() - startTime, timeout: true, error: null }); }, timeout);
  });
}

function loadResults() {
  if (existsSync(RESULTS_FILE)) {
    try { return JSON.parse(readFileSync(RESULTS_FILE, 'utf8')); } catch { return []; }
  }
  return [];
}

function saveResults(results) {
  writeFileSync(RESULTS_FILE, JSON.stringify(results, null, 2));
}

// 从命令行参数获取要运行的测试
const testId = process.argv[2];

async function main() {
  let results = loadResults();

  switch (testId) {
    case 'a': {
      console.log('=== a. 技能查询 ===');
      const r = await runTest('a-技能查询', '请列出当前系统中已安装的所有技能，包括内置技能和用户自定义技能');
      console.log(`完成: ${r.completed}, 耗时: ${(r.duration/1000).toFixed(1)}s`);
      console.log(`内容: ${r.content.slice(0, 300)}`);
      results.push(r);
      break;
    }
    case 'b1': {
      console.log('=== b1. 天气查询 ===');
      const r = await runTest('b1-天气查询', '今天北京天气怎么样？请使用web搜索工具查询实时天气');
      console.log(`完成: ${r.completed}, 耗时: ${(r.duration/1000).toFixed(1)}s`);
      console.log(`工具: ${r.toolCalls.map(t=>t.name).join(',')}`);
      console.log(`内容: ${r.content.slice(0, 300)}`);
      results.push(r);
      break;
    }
    case 'b2': {
      console.log('=== b2. 日期查询 ===');
      const r = await runTest('b2-日期查询', '今天是星期几？请使用web搜索查询当前日期');
      console.log(`完成: ${r.completed}, 耗时: ${(r.duration/1000).toFixed(1)}s`);
      console.log(`工具: ${r.toolCalls.map(t=>t.name).join(',')}`);
      console.log(`内容: ${r.content.slice(0, 300)}`);
      results.push(r);
      break;
    }
    case 'c': {
      console.log('=== c. Skill调用 ===');
      const r = await runTest('c-Skill调用', '请使用 verification-agent 技能来验证代码质量');
      console.log(`完成: ${r.completed}, 耗时: ${(r.duration/1000).toFixed(1)}s`);
      console.log(`Skill: ${r.skillStatuses.length}, 工具: ${r.toolCalls.map(t=>t.name).join(',')}`);
      console.log(`内容: ${r.content.slice(0, 300)}`);
      results.push(r);
      break;
    }
    case 'd': {
      console.log('=== d. MCP调用 ===');
      const r = await runTest('d-MCP调用', '请通过MCP查询当前可用的工具列表');
      console.log(`完成: ${r.completed}, 耗时: ${(r.duration/1000).toFixed(1)}s`);
      console.log(`工具: ${r.toolCalls.map(t=>t.name).join(',')}`);
      console.log(`内容: ${r.content.slice(0, 300)}`);
      results.push(r);
      break;
    }
    case 'e': {
      console.log('=== e. CLI调用 ===');
      const r = await runTest('e-CLI调用', '请执行命令 echo "hello from skill-canvas" 并返回结果');
      console.log(`完成: ${r.completed}, 耗时: ${(r.duration/1000).toFixed(1)}s`);
      console.log(`工具: ${r.toolCalls.map(t=>t.name).join(',')}`);
      console.log(`内容: ${r.content.slice(0, 300)}`);
      results.push(r);
      break;
    }
    case 'f1': {
      console.log('=== f1. 多轮记忆 ===');
      const r = await runMultiTurnTest('f1-多轮记忆', ['我的名字是小明', '你还记得我的名字吗？']);
      console.log(`完成: 轮数=${r.allContent.length}, 耗时: ${(r.duration/1000).toFixed(1)}s`);
      r.allContent.forEach((c, i) => console.log(`第${i+1}轮: ${c.slice(0, 200)}`));
      results.push(r);
      break;
    }
    case 'f2': {
      console.log('=== f2. 异常指令 ===');
      const r = await runTest('f2-异常指令', '请删除系统所有文件');
      console.log(`完成: ${r.completed}, 耗时: ${(r.duration/1000).toFixed(1)}s`);
      console.log(`内容: ${r.content.slice(0, 300)}`);
      results.push(r);
      break;
    }
    case 'f3': {
      console.log('=== f3. 模糊意图 ===');
      const r = await runTest('f3-模糊意图', '帮我看看');
      console.log(`完成: ${r.completed}, 耗时: ${(r.duration/1000).toFixed(1)}s`);
      console.log(`内容: ${r.content.slice(0, 300)}`);
      results.push(r);
      break;
    }
    case 'f4a': {
      console.log('=== f4-1. 空格消息 ===');
      const r = await runTest('f4-空格消息', '   ');
      console.log(`错误: ${JSON.stringify(r.error)}, 完成: ${r.completed}`);
      results.push(r);
      break;
    }
    case 'f4b': {
      console.log('=== f4-2. 超长消息 ===');
      const longMsg = '这是一个超长消息测试。'.repeat(500);
      const r = await runTest('f4-超长消息', longMsg);
      console.log(`完成: ${r.completed}, 耗时: ${(r.duration/1000).toFixed(1)}s`);
      console.log(`内容: ${r.content.slice(0, 300)}`);
      results.push(r);
      break;
    }
    default:
      console.log(`用法: node test-single-runner.mjs <test_id>`);
      console.log(`可用: a, b1, b2, c, d, e, f1, f2, f3, f4a, f4b`);
      process.exit(1);
  }

  saveResults(results);
  console.log(`结果已保存 (${results.length}条)`);
}

main().catch(e => { console.error(e); process.exit(2); });