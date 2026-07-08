import WebSocket from 'ws';

const WS_URL = 'ws://localhost:3000/ws';

function runTest(permissionMode) {
  return new Promise((resolve) => {
    const ws = new WebSocket(WS_URL);
    let content = '';
    let toolCalls = [];
    let confirmRequests = [];
    let startTime = Date.now();

    ws.on('open', () => {
      console.log(`[${permissionMode}] 已连接, 发送消息`);
      ws.send(JSON.stringify({ 
        type: 'chat:message', 
        data: { content: '请执行命令 echo hello', permissionMode } 
      }));
    });

    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      
      if (msg.type === 'chat:tool_call') {
        toolCalls.push(msg.data);
        console.log(`[${permissionMode}] 工具调用: ${msg.data.name}`);
      }
      else if (msg.type === 'interactive:confirm_request') {
        confirmRequests.push(msg.data);
        console.log(`[${permissionMode}] ⚠️ 确认请求: toolName=${msg.data.toolName}, reason=${msg.data.reason}`);
        ws.send(JSON.stringify({ 
          type: 'interactive:confirm_response', 
          data: { requestId: msg.data.requestId, decision: 'allow' } 
        }));
      }
      else if (msg.type === 'chat:skill_status' && msg.data.skillId === 'blast-radius-permission') {
        console.log(`[${permissionMode}] 权限Skill: ${msg.data.status} - ${msg.data.description}`);
      }
      else if (msg.type === 'chat:stream') {
        content += msg.data.token;
      }
      else if (msg.type === 'chat:done') {
        console.log(`[${permissionMode}] 完成: iterations=${msg.data.iterations}, completed=${msg.data.completed}`);
        ws.close();
        resolve({ permissionMode, content, toolCalls, confirmRequests, duration: Date.now() - startTime });
      }
      else if (msg.type === 'error') {
        console.log(`[${permissionMode}] 错误: ${JSON.stringify(msg.data)}`);
        ws.close();
        resolve({ permissionMode, content, toolCalls, confirmRequests, duration: Date.now() - startTime, error: msg.data });
      }
    });

    ws.on('error', (err) => {
      console.log(`[${permissionMode}] WebSocket错误: ${err.message}`);
      resolve({ permissionMode, content: '', toolCalls: [], confirmRequests: [], duration: 0, error: err.message });
    });

    setTimeout(() => {
      ws.close();
      resolve({ permissionMode, content, toolCalls, confirmRequests, duration: Date.now() - startTime, timeout: true });
    }, 60000);
  });
}

async function main() {
  console.log('=== 权限模式端到端测试 ===\n');

  // 测试1: bypassPermissions - 应该直接执行
  console.log('--- 测试1: bypassPermissions ---');
  const r1 = await runTest('bypassPermissions');
  console.log(`确认请求数: ${r1.confirmRequests.length} ${r1.confirmRequests.length === 0 ? '✓' : '✗ (应为0)'}`);
  console.log(`回复: ${r1.content.slice(0, 200)}\n`);

  // 测试2: strict - 应该需要确认
  console.log('--- 测试2: strict ---');
  const r2 = await runTest('strict');
  console.log(`确认请求数: ${r2.confirmRequests.length} ${r2.confirmRequests.length > 0 ? '✓' : '✗ (应>0)'}`);
  console.log(`回复: ${r2.content.slice(0, 200)}\n`);

  // 测试3: auto - 低风险应自动允许
  console.log('--- 测试3: auto ---');
  const r3 = await runTest('auto');
  console.log(`确认请求数: ${r3.confirmRequests.length} ${r3.confirmRequests.length === 0 ? '✓' : '✗ (应为0)'}`);
  console.log(`回复: ${r3.content.slice(0, 200)}\n`);

  // 测试4: default - 应该需要确认
  console.log('--- 测试4: default ---');
  const r4 = await runTest('default');
  console.log(`确认请求数: ${r4.confirmRequests.length} ${r4.confirmRequests.length > 0 ? '✓' : '✗ (应>0)'}`);
  console.log(`回复: ${r4.content.slice(0, 200)}\n`);

  // 汇总
  console.log('\n=== 汇总 ===');
  console.log(`bypassPermissions: 确认=${r1.confirmRequests.length} ${r1.confirmRequests.length === 0 ? '✓' : '✗'}`);
  console.log(`strict: 确认=${r2.confirmRequests.length} ${r2.confirmRequests.length > 0 ? '✓' : '✗'}`);
  console.log(`auto: 确认=${r3.confirmRequests.length} ${r3.confirmRequests.length === 0 ? '✓' : '✗'}`);
  console.log(`default: 确认=${r4.confirmRequests.length} ${r4.confirmRequests.length > 0 ? '✓' : '✗'}`);
}

main().catch(console.error);