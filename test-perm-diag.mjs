import WebSocket from 'ws';
const WS_URL = 'ws://localhost:3000/ws';

function runTest(name, message, permissionMode, timeout = 90000) {
  return new Promise((resolve) => {
    const ws = new WebSocket(WS_URL);
    let content = '', toolCalls = [], confirmRequests = [], allEvents = [];
    let startTime = Date.now();

    ws.on('open', () => {
      console.log(`[${name}] 已连接, 发送: permissionMode=${permissionMode}`);
      ws.send(JSON.stringify({ 
        type: 'chat:message', 
        data: { content: message, permissionMode } 
      }));
    });

    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      const elapsed = Date.now() - startTime;
      allEvents.push({ elapsed, type: msg.type, data: msg.data });
      
      if (msg.type === 'connected') {
        console.log(`[${name}][${elapsed}ms] 连接确认, sessionId: ${msg.data.sessionId}`);
      }
      else if (msg.type === 'chat:stream') {
        content += msg.data.token;
      }
      else if (msg.type === 'chat:tool_call') {
        toolCalls.push(msg.data);
        console.log(`[${name}][${elapsed}ms] 工具调用: ${msg.data.name}, id: ${msg.data.id}`);
      }
      else if (msg.type === 'chat:skill_status') {
        console.log(`[${name}][${elapsed}ms] Skill状态: ${msg.data.skillId} -> ${msg.data.status} (${msg.data.description})`);
      }
      else if (msg.type === 'interactive:confirm_request') {
        confirmRequests.push({ elapsed, data: msg.data });
        console.log(`[${name}][${elapsed}ms] ⚠️ 确认请求: toolName=${msg.data.toolName}, reason=${msg.data.reason}`);
        // 自动允许
        ws.send(JSON.stringify({ 
          type: 'interactive:confirm_response', 
          data: { requestId: msg.data.requestId, decision: 'allow' } 
        }));
      }
      else if (msg.type === 'chat:done') {
        console.log(`[${name}][${elapsed}ms] 完成: iterations=${msg.data.iterations}, completed=${msg.data.completed}`);
        ws.close();
        resolve({ name, content, toolCalls, confirmRequests, completed: msg.data.completed, duration: elapsed, allEvents });
      }
      else if (msg.type === 'error') {
        console.log(`[${name}][${elapsed}ms] 错误: ${JSON.stringify(msg.data)}`);
        ws.close();
        resolve({ name, content, toolCalls, confirmRequests, completed: false, duration: elapsed, error: msg.data, allEvents });
      }
      else {
        console.log(`[${name}][${elapsed}ms] 其他: type=${msg.type}`);
      }
    });

    ws.on('error', (err) => {
      console.log(`[${name}] WebSocket错误: ${err.message}`);
      resolve({ name, content, toolCalls, confirmRequests, completed: false, duration: Date.now() - startTime, error: { message: err.message }, allEvents });
    });

    setTimeout(() => {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close();
      resolve({ name, content, toolCalls, confirmRequests, completed: false, duration: Date.now() - startTime, timeout: true, allEvents });
    }, timeout);
  });
}

async function main() {
  console.log('=== 权限模式深度诊断测试 ===\n');

  // 测试1: bypassPermissions模式 - 应该直接执行，不需要确认
  console.log('--- 测试1: bypassPermissions模式 ---');
  const r1 = await runTest('bypass', '请执行命令 echo "bypass test"', 'bypassPermissions');
  
  console.log(`\n[bypass 结果]`);
  console.log(`  完成: ${r1.completed}`);
  console.log(`  耗时: ${(r1.duration/1000).toFixed(1)}s`);
  console.log(`  工具调用: ${r1.toolCalls.map(t => `${t.name}(${t.id})`).join(', ')}`);
  console.log(`  确认请求数: ${r1.confirmRequests.length}`);
  if (r1.confirmRequests.length > 0) {
    console.log(`  ⚠️ 确认请求详情:`);
    for (const cr of r1.confirmRequests) {
      console.log(`    [${cr.elapsed}ms] toolName=${cr.data.toolName}, reason=${cr.data.reason}`);
    }
  }
  console.log(`  回复: ${r1.content.slice(0, 300)}`);

  // 测试2: default模式 - 需要确认
  console.log('\n--- 测试2: default模式 ---');
  const r2 = await runTest('default', '请执行命令 echo "default test"', 'default');
  
  console.log(`\n[default 结果]`);
  console.log(`  完成: ${r2.completed}`);
  console.log(`  耗时: ${(r2.duration/1000).toFixed(1)}s`);
  console.log(`  工具调用: ${r2.toolCalls.map(t => `${t.name}(${t.id})`).join(', ')}`);
  console.log(`  确认请求数: ${r2.confirmRequests.length}`);
  if (r2.confirmRequests.length > 0) {
    console.log(`  确认请求详情:`);
    for (const cr of r2.confirmRequests) {
      console.log(`    [${cr.elapsed}ms] toolName=${cr.data.toolName}, reason=${cr.data.reason}`);
    }
  }
  console.log(`  回复: ${r2.content.slice(0, 300)}`);

  // 汇总
  console.log('\n=== 诊断汇总 ===');
  console.log(`bypassPermissions 模式:`);
  console.log(`  收到确认请求: ${r1.confirmRequests.length > 0 ? '⚠️ 是（BUG!）' : '✓ 否（正确）'}`);
  console.log(`  工具调用数: ${r1.toolCalls.length}`);
  console.log(`  完成: ${r1.completed}`);
  
  console.log(`default 模式:`);
  console.log(`  收到确认请求: ${r2.confirmRequests.length > 0 ? '是（预期行为）' : '否'}`);
  console.log(`  工具调用数: ${r2.toolCalls.length}`);
  console.log(`  完成: ${r2.completed}`);

  // 关键诊断
  const bypassHasConfirm = r1.confirmRequests.length > 0;
  console.log(`\n=== 关键诊断 ===`);
  console.log(`bypassPermissions 模式下收到确认请求: ${bypassHasConfirm ? '⚠️ BUG 确认！' : '✓ 正常'}`);
  
  if (bypassHasConfirm) {
    console.log(`\n可能的原因分析:`);
    console.log(`1. securityParams 未正确传递到 BlastRadiusPermissionSkill`);
    console.log(`2. BlastRadiusPermissionSkill.loadParams() 未正确读取 securityParams.mode`);
    console.log(`3. BlastRadiusPermissionSkill 实例状态被其他请求覆盖（并发问题）`);
    console.log(`4. validateSkillOutput() 中的 P1-10 逻辑错误地将 confirmRequired 设为 ['*']`);
    console.log(`5. resolvePermissionAndFilterCalls() 中有其他路径触发确认请求`);
  }
}

main().catch(console.error);
