import WebSocket from 'ws';

const WS_URL = 'ws://localhost:3000/ws';

const ws = new WebSocket(WS_URL);
let allRawMessages = [];
let done = false;

const timeout = setTimeout(() => {
  if (!done) {
    done = true;
    ws.close();
    console.log('\n=== 超时，关闭连接 ===');
    printResults();
  }
}, 60000);

ws.on('open', () => {
  console.log('WebSocket 已连接');
  // 等待连接确认后发送消息
  setTimeout(() => {
    ws.send(JSON.stringify({ type: 'chat:message', data: { content: '请使用bash工具执行命令 dir' } }));
    console.log('📤 已发送消息: 请使用bash工具执行命令 dir');
  }, 2000);
});

ws.on('message', (data) => {
  const raw = data.toString();
  try {
    const msg = JSON.parse(raw);
    allRawMessages.push(msg);
    
    // 打印每个事件的类型和关键信息
    if (msg.type === 'chat:tool_call') {
      console.log(`🔧🔧🔧 收到 chat:tool_call 事件! name=${msg.data?.name}, id=${msg.data?.id}`);
    } else if (msg.type === 'chat:stream') {
      process.stdout.write('.');
    } else if (msg.type === 'chat:done') {
      console.log(`\n✅ 完成 (迭代=${msg.data?.iterations})`);
      clearTimeout(timeout);
      if (!done) {
        done = true;
        ws.close();
        printResults();
      }
    } else if (msg.type === 'chat:skill_status') {
      if (msg.data?.status === 'running') {
        console.log(`⏳ ${msg.data.skillId}: ${msg.data.description}`);
      }
    } else {
      console.log(`📨 事件: ${msg.type}`);
    }
  } catch(e) {
    console.error('解析错误:', e.message, 'raw:', raw.slice(0, 100));
  }
});

ws.on('error', (err) => {
  console.error('WebSocket错误:', err.message);
  clearTimeout(timeout);
});

ws.on('close', () => {
  clearTimeout(timeout);
  if (!done) {
    done = true;
    printResults();
  }
});

function printResults() {
  console.log('\n\n=== 所有事件类型统计 ===');
  const typeCounts = {};
  for (const msg of allRawMessages) {
    typeCounts[msg.type] = (typeCounts[msg.type] || 0) + 1;
  }
  for (const [type, count] of Object.entries(typeCounts)) {
    console.log(`  ${type}: ${count}`);
  }
  
  // 检查是否有 chat:tool_call 事件
  const toolCallEvents = allRawMessages.filter(m => m.type === 'chat:tool_call');
  console.log(`\nchat:tool_call 事件数量: ${toolCallEvents.length}`);
  if (toolCallEvents.length > 0) {
    console.log('chat:tool_call 事件详情:', JSON.stringify(toolCallEvents, null, 2));
  }
  
  // 检查是否有 skill_status 事件包含工具执行
  const toolSkillEvents = allRawMessages.filter(m => 
    m.type === 'chat:skill_status' && 
    (m.data?.skillId?.includes('tool') || m.data?.description?.includes('工具'))
  );
  console.log(`\n工具相关 skill_status 事件: ${toolSkillEvents.length}`);
  for (const e of toolSkillEvents) {
    console.log(`  ${e.data.skillId}: ${e.data.status} - ${e.data.description}`);
  }
  
  // 获取完整内容
  const content = allRawMessages
    .filter(m => m.type === 'chat:stream')
    .map(m => m.data?.token || '')
    .join('');
  console.log(`\n完整回复 (${content.length} 字符):`);
  console.log(content.slice(0, 500));
}