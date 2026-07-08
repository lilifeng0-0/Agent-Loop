import WebSocket from 'ws';
const WS_URL = 'ws://localhost:3000/ws';

function runTest(name, message, permissionMode, timeout = 90000) {
  return new Promise((resolve) => {
    const ws = new WebSocket(WS_URL);
    let content = '', toolCalls = [], confirmRequests = [];
    let startTime = Date.now();

    ws.on('open', () => {
      console.log(`[${name}] 发送: permissionMode=${permissionMode}`);
      ws.send(JSON.stringify({ 
        type: 'chat:message', 
        data: { content: message, permissionMode } 
      }));
    });

    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'chat:stream') content += msg.data.token;
      else if (msg.type === 'chat:tool_call') {
        toolCalls.push(msg.data);
        console.log(`[${name}] 工具调用: ${msg.data.name}`);
      }
      else if (msg.type === 'interactive:confirm_request') {
        confirmRequests.push(msg.data);
        console.log(`[${name}] ⚠️ 确认请求: ${msg.data.toolName}, reason=${msg.data.reason}`);
        ws.send(JSON.stringify({ 
          type: 'interactive:confirm_response', 
          data: { requestId: msg.data.requestId, decision: 'allow' } 
        }));
      }
      else if (msg.type === 'chat:done') {
        ws.close();
        resolve({ name, content, toolCalls, confirmRequests, completed: msg.data.completed, duration: Date.now() - startTime });
      }
      else if (msg.type === 'error') {
        ws.close();
        resolve({ name, content, toolCalls, confirmRequests, completed: false, duration: Date.now() - startTime, error: msg.data });
      }
    });

    ws.on('error', (err) => {
      resolve({ name, content, toolCalls, confirmRequests, completed: false, duration: Date.now() - startTime, error: { message: err.message } });
    });

    setTimeout(() => {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close();
      resolve({ name, content, toolCalls, confirmRequests, completed: false, duration: Date.now() - startTime, timeout: true });
    }, timeout);
  });
}

async function main() {
  console.log('=== 权限模式全面诊断测试 ===\n');

  // 测试1: bypassPermissions + 写操作（mkdir）- 应该无需确认
  console.log('--- 测试1: bypassPermissions + 写操作 ---');
  const r1 = await runTest('bypass-write', '请在当前目录创建一个名为 test-perm-diag-temp 的文件夹', 'bypassPermissions');
  console.log(`  完成:${r1.completed}, 确认请求数:${r1.confirmRequests.length}, 工具:${r1.toolCalls.map(t=>t.name).join(',')}`);
  console.log(`  回复: ${r1.content.slice(0, 200)}\n`);

  // 测试2: default + 写操作（mkdir）- 应该需要确认
  console.log('--- 测试2: default + 写操作 ---');
  const r2 = await runTest('default-write', '请在当前目录创建一个名为 test-perm-diag-temp2 的文件夹', 'default');
  console.log(`  完成:${r2.completed}, 确认请求数:${r2.confirmRequests.length}, 工具:${r2.toolCalls.map(t=>t.name).join(',')}`);
  console.log(`  回复: ${r2.content.slice(0, 200)}\n`);

  // 测试3: strict + 只读操作（echo）- 低风险应该自动允许
  console.log('--- 测试3: strict + 只读操作 ---');
  const r3 = await runTest('strict-echo', '请执行命令 echo "strict test"', 'strict');
  console.log(`  完成:${r3.completed}, 确认请求数:${r3.confirmRequests.length}, 工具:${r3.toolCalls.map(t=>t.name).join(',')}`);
  console.log(`  回复: ${r3.content.slice(0, 200)}\n`);

  // 测试4: strict + 写操作（mkdir）- 应该需要确认
  console.log('--- 测试4: strict + 写操作 ---');
  const r4 = await runTest('strict-write', '请在当前目录创建一个名为 test-perm-diag-temp3 的文件夹', 'strict');
  console.log(`  完成:${r4.completed}, 确认请求数:${r4.confirmRequests.length}, 工具:${r4.toolCalls.map(t=>t.name).join(',')}`);
  console.log(`  回复: ${r4.content.slice(0, 200)}\n`);

  // 汇总
  console.log('\n=== 诊断汇总 ===');
  console.log(`[bypass+write] 确认请求数: ${r1.confirmRequests.length} ${r1.confirmRequests.length === 0 ? '✓ 符合预期' : '✗ 不符合预期'}`);
  console.log(`[default+write] 确认请求数: ${r2.confirmRequests.length} ${r2.confirmRequests.length > 0 ? '✓ 符合预期' : '⚠️ 无确认（echo是只读，但mkdir应该需要确认）'}`);
  console.log(`[strict+echo] 确认请求数: ${r3.confirmRequests.length} ${r3.confirmRequests.length === 0 ? '✓ 符合预期（echo是只读）' : '⚠️ 不符合预期'}`);
  console.log(`[strict+write] 确认请求数: ${r4.confirmRequests.length} ${r4.confirmRequests.length > 0 ? '✓ 符合预期' : '✗ 不符合预期'}`);

  // 清理临时目录
  console.log('\n=== 清理 ===');
  try {
    const { execSync } = await import('child_process');
    execSync('rmdir /s /q test-perm-diag-temp 2>nul; rmdir /s /q test-perm-diag-temp2 2>nul; rmdir /s /q test-perm-diag-temp3 2>nul', { shell: true, cwd: process.cwd() });
    console.log('临时目录已清理');
  } catch (e) {
    console.log('清理可能失败（目录可能不存在）');
  }
}

main().catch(console.error);