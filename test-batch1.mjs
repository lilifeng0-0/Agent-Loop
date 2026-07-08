/**
 * 批次1: a-技能查询, b1-天气查询, b2-日期查询, c-Skill调用
 */
import WebSocket from 'ws';
import { writeFileSync } from 'fs';

const WS_URL = 'ws://localhost:3000/ws';
const TIMEOUT = 120_000;

function runTest(name, message, timeout = TIMEOUT) {
  return new Promise((resolve) => {
    const ws = new WebSocket(WS_URL);
    let content = '', toolCalls = [], skillStatuses = [], allEvents = [], sessionId = '';
    let streamTokens = 0, iterations = 0, completed = false, startTime = Date.now();

    ws.on('open', () => {
      console.log(`[${name}] 已连接, 发送: ${message.slice(0, 80)}`);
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

async function main() {
  console.log('=== 批次1: a/b1/b2/c ===');
  const results = [];

  const rA = await runTest('a-技能查询', '请列出当前系统中已安装的所有技能，包括内置技能和用户自定义技能');
  console.log(`[a] 完成: ${rA.completed}, 耗时: ${(rA.duration/1000).toFixed(1)}s, 内容: ${rA.content.slice(0, 200)}`);
  results.push(rA);

  const rB1 = await runTest('b1-天气查询', '今天北京天气怎么样？请使用web搜索工具查询实时天气');
  console.log(`[b1] 完成: ${rB1.completed}, 耗时: ${(rB1.duration/1000).toFixed(1)}s, 工具: ${rB1.toolCalls.map(t=>t.name).join(',')}`);
  results.push(rB1);

  const rB2 = await runTest('b2-日期查询', '今天是星期几？请使用web搜索查询当前日期');
  console.log(`[b2] 完成: ${rB2.completed}, 耗时: ${(rB2.duration/1000).toFixed(1)}s, 工具: ${rB2.toolCalls.map(t=>t.name).join(',')}`);
  results.push(rB2);

  const rC = await runTest('c-Skill调用', '请使用 verification-agent 技能来验证代码质量');
  console.log(`[c] 完成: ${rC.completed}, 耗时: ${(rC.duration/1000).toFixed(1)}s, Skill: ${rC.skillStatuses.length}`);
  results.push(rC);

  writeFileSync('test-batch1-results.json', JSON.stringify(results, null, 2));
  console.log('批次1结果已保存到 test-batch1-results.json');
}

main().catch(e => { console.error(e); process.exit(2); });