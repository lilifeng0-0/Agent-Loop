import WebSocket from 'ws';

const WS_URL = 'ws://localhost:3000/ws';

function runTestWithMode(name, message, permissionMode, timeout = 90000) {
  return new Promise((resolve) => {
    const ws = new WebSocket(WS_URL);
    let content = '', toolCalls = [], sessionId = '';
    let startTime = Date.now();
    let confirmRequests = [];

    ws.on('open', () => {
      console.log(`[${name}] 已连接, 权限模式: ${permissionMode}, 发送: ${message}`);
      ws.send(JSON.stringify({ 
        type: 'chat:message', 
        data: { content: message, permissionMode } 
      }));
    });

    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'connected') sessionId = msg.data.sessionId;
      else if (msg.type === 'chat:stream') content += msg.data.token;
      else if (msg.type === 'chat:tool_call') {
        toolCalls.push(msg.data);
        console.log(`[${name}] 工具调用: ${msg.data.name}`);
      }
      else if (msg.type === 'chat:skill_status') { /* 静默 */ }
      else if (msg.type === 'interactive:confirm_request') {
        confirmRequests.push(msg.data);
        console.log(`[${name}] 收到确认请求: ${msg.data.toolName}, 自动允许`);
        ws.send(JSON.stringify({ 
          type: 'interactive:confirm_response', 
          data: { requestId: msg.data.requestId, decision: 'allow' } 
        }));
      }
      else if (msg.type === 'chat:done') {
        ws.close();
        resolve({ name, content, toolCalls, confirmRequests, iterations: msg.data.iterations, completed: msg.data.completed, duration: Date.now() - startTime, error: null });
      }
      else if (msg.type === 'error') {
        ws.close();
        resolve({ name, content, toolCalls, confirmRequests, iterations: 0, completed: false, duration: Date.now() - startTime, error: msg.data });
      }
    });

    ws.on('error', (err) => {
      resolve({ name, content, toolCalls, confirmRequests, iterations: 0, completed: false, duration: Date.now() - startTime, error: { message: err.message } });
    });

    setTimeout(() => {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close();
      resolve({ name, content, toolCalls, confirmRequests, iterations: 0, completed: false, duration: Date.now() - startTime, timeout: true, error: null });
    }, timeout);
  });
}

async function main() {
  console.log('=== 权限模式选择器端到端测试 ===\n');

  // 测试1: bypassPermissions模式 - 应该直接执行，不需要确认
  console.log('--- 测试1: bypassPermissions模式 ---');
  const r1 = await runTestWithMode('bypass-echo', '请执行命令 echo "bypass test"', 'bypassPermissions');
  console.log(`完成: ${r1.completed}, 耗时: ${(r1.duration/1000).toFixed(1)}s`);
  console.log(`工具调用: ${r1.toolCalls.map(t=>t.name).join(',')}`);
  console.log(`确认请求数: ${r1.confirmRequests.length}`);
  console.log(`回复: ${r1.content.slice(0, 300)}\n`);

  // 测试2: strict模式 - 应该需要确认
  console.log('--- 测试2: strict模式 ---');
  const r2 = await runTestWithMode('strict-echo', '请执行命令 echo "strict test"', 'strict');
  console.log(`完成: ${r2.completed}, 耗时: ${(r2.duration/1000).toFixed(1)}s`);
  console.log(`工具调用: ${r2.toolCalls.map(t=>t.name).join(',')}`);
  console.log(`确认请求数: ${r2.confirmRequests.length}`);
  console.log(`回复: ${r2.content.slice(0, 300)}\n`);

  // 测试3: auto模式 - 低风险自动允许
  console.log('--- 测试3: auto模式 ---');
  const r3 = await runTestWithMode('auto-echo', '请执行命令 echo "auto test"', 'auto');
  console.log(`完成: ${r3.completed}, 耗时: ${(r3.duration/1000).toFixed(1)}s`);
  console.log(`工具调用: ${r3.toolCalls.map(t=>t.name).join(',')}`);
  console.log(`确认请求数: ${r3.confirmRequests.length}`);
  console.log(`回复: ${r3.content.slice(0, 300)}\n`);

  // 测试4: default模式 - 默认行为
  console.log('--- 测试4: default模式 ---');
  const r4 = await runTestWithMode('default-echo', '请执行命令 echo "default test"', 'default');
  console.log(`完成: ${r4.completed}, 耗时: ${(r4.duration/1000).toFixed(1)}s`);
  console.log(`工具调用: ${r4.toolCalls.map(t=>t.name).join(',')}`);
  console.log(`确认请求数: ${r4.confirmRequests.length}`);
  console.log(`回复: ${r4.content.slice(0, 300)}\n`);

  // 汇总
  console.log('\n=== 汇总 ===');
  const results = [r1, r2, r3, r4];
  for (const r of results) {
    const hasBash = r.toolCalls.some(t => /bash/i.test(t.name));
    console.log(`[${r.name}] 完成:${r.completed} | bash调用:${hasBash ? '✓' : '✗'} | 工具数:${r.toolCalls.length} | 确认请求数:${r.confirmRequests.length} | 耗时:${(r.duration/1000).toFixed(1)}s`);
  }

  // 校验
  console.log('\n=== 校验 ===');
  const bypassNoConfirm = r1.confirmRequests.length === 0;
  const strictHasConfirm = r2.confirmRequests.length > 0;
  const autoNoConfirm = r3.confirmRequests.length === 0;
  const defaultHasConfirm = r4.confirmRequests.length > 0;

  console.log(`bypassPermissions - 无需确认: ${bypassNoConfirm ? '✓ 通过' : '✗ 失败 (确认请求数: ' + r1.confirmRequests.length + ')'}`);
  console.log(`strict - 需要确认: ${strictHasConfirm ? '✓ 通过' : '✗ 失败 (确认请求数: ' + r2.confirmRequests.length + ')'}`);
  console.log(`auto - 低风险自动允许: ${autoNoConfirm ? '✓ 通过' : '✗ 失败 (确认请求数: ' + r3.confirmRequests.length + ')'}`);
  console.log(`default - 需要确认: ${defaultHasConfirm ? '✓ 通过' : '✗ 失败 (确认请求数: ' + r4.confirmRequests.length + ')'}`);

  const allPassed = bypassNoConfirm && strictHasConfirm && autoNoConfirm && defaultHasConfirm;
  console.log(`\n总体结论: ${allPassed ? '✓ 全部通过' : '✗ 存在失败'}`);
}

main().catch(console.error);