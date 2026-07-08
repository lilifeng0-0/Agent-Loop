import WebSocket from 'ws';

const WS_URL = 'ws://localhost:3000/ws';

function runTestWithMode(name, message, permissionMode, timeout = 90000) {
  return new Promise((resolve) => {
    const ws = new WebSocket(WS_URL);
    let content = '', toolCalls = [], sessionId = '';
    let startTime = Date.now();
    let confirmRequests = [];
    let allMessages = [];

    ws.on('open', () => {
      console.log(`[${name}] 已连接, 权限模式: ${permissionMode}, 发送: ${message}`);
      const msg = { 
        type: 'chat:message', 
        data: { content: message, permissionMode } 
      };
      console.log(`[${name}] 发送消息: ${JSON.stringify(msg)}`);
      ws.send(JSON.stringify(msg));
    });

    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      allMessages.push({ time: Date.now() - startTime, type: msg.type, data: msg.data });
      
      if (msg.type === 'connected') {
        sessionId = msg.data.sessionId;
        console.log(`[${name}] 连接确认, sessionId: ${sessionId}`);
      }
      else if (msg.type === 'chat:stream') content += msg.data.token;
      else if (msg.type === 'chat:tool_call') {
        toolCalls.push(msg.data);
        console.log(`[${name}] 工具调用: ${msg.data.name}, input: ${JSON.stringify(msg.data.input).slice(0, 200)}`);
      }
      else if (msg.type === 'chat:skill_status') {
        console.log(`[${name}] Skill状态: ${msg.data.skillId} -> ${msg.data.status} (${msg.data.description})`);
      }
      else if (msg.type === 'interactive:confirm_request') {
        confirmRequests.push(msg.data);
        console.log(`[${name}] ⚠️ 收到确认请求: toolName=${msg.data.toolName}, reason=${msg.data.reason}, requestId=${msg.data.requestId}`);
        console.log(`[${name}] 自动允许该请求`);
        ws.send(JSON.stringify({ 
          type: 'interactive:confirm_response', 
          data: { requestId: msg.data.requestId, decision: 'allow' } 
        }));
      }
      else if (msg.type === 'chat:done') {
        console.log(`[${name}] 完成: iterations=${msg.data.iterations}, completed=${msg.data.completed}`);
        ws.close();
        resolve({ name, content, toolCalls, confirmRequests, iterations: msg.data.iterations, completed: msg.data.completed, duration: Date.now() - startTime, error: null, allMessages });
      }
      else if (msg.type === 'error') {
        console.log(`[${name}] 错误: ${JSON.stringify(msg.data)}`);
        ws.close();
        resolve({ name, content, toolCalls, confirmRequests, iterations: 0, completed: false, duration: Date.now() - startTime, error: msg.data, allMessages });
      }
      else {
        console.log(`[${name}] 其他消息: type=${msg.type}`);
      }
    });

    ws.on('error', (err) => {
      console.log(`[${name}] WebSocket错误: ${err.message}`);
      resolve({ name, content, toolCalls, confirmRequests, iterations: 0, completed: false, duration: Date.now() - startTime, error: { message: err.message }, allMessages });
    });

    setTimeout(() => {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close();
      resolve({ name, content, toolCalls, confirmRequests, iterations: 0, completed: false, duration: Date.now() - startTime, timeout: true, error: null, allMessages });
    }, timeout);
  });
}

async function main() {
  console.log('=== 权限模式选择器端到端测试（增强诊断版） ===\n');

  // 只测试关键的两个模式：bypassPermissions 和 strict
  console.log('--- 测试1: bypassPermissions模式（应无需确认） ---');
  const r1 = await runTestWithMode('bypass-echo', '请执行命令 echo "bypass test"', 'bypassPermissions');
  console.log(`\n结果: 完成=${r1.completed}, 耗时=${(r1.duration/1000).toFixed(1)}s`);
  console.log(`工具调用: ${r1.toolCalls.map(t=>t.name).join(',')}`);
  console.log(`确认请求数: ${r1.confirmRequests.length} ${r1.confirmRequests.length === 0 ? '✓ 符合预期' : '✗ 不符合预期（应该为0）'}`);
  console.log(`回复: ${r1.content.slice(0, 200)}\n`);

  console.log('--- 测试2: strict模式（应需要确认） ---');
  const r2 = await runTestWithMode('strict-echo', '请执行命令 echo "strict test"', 'strict');
  console.log(`\n结果: 完成=${r2.completed}, 耗时=${(r2.duration/1000).toFixed(1)}s`);
  console.log(`工具调用: ${r2.toolCalls.map(t=>t.name).join(',')}`);
  console.log(`确认请求数: ${r2.confirmRequests.length} ${r2.confirmRequests.length > 0 ? '✓ 符合预期' : '✗ 不符合预期（应该>0）'}`);
  console.log(`回复: ${r2.content.slice(0, 200)}\n`);

  // 汇总
  console.log('\n=== 汇总 ===');
  const bypassPassed = r1.confirmRequests.length === 0;
  const strictPassed = r2.confirmRequests.length > 0;
  console.log(`bypassPermissions - 无需确认: ${bypassPassed ? '✓ 通过' : '✗ 失败'}`);
  console.log(`strict - 需要确认: ${strictPassed ? '✓ 通过' : '✗ 失败'}`);
  
  const allPassed = bypassPassed && strictPassed;
  console.log(`\n总体结论: ${allPassed ? '✓ 全部通过' : '✗ 存在失败'}`);

  if (!allPassed) {
    console.log('\n=== 诊断信息 ===');
    console.log('bypassPermissions模式收到的所有消息类型:');
    for (const m of r1.allMessages) {
      console.log(`  [${m.time}ms] ${m.type}`);
    }
  }
}

main().catch(console.error);