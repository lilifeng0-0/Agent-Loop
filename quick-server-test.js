// quick-server-test.js - 快速测试服务器启动
const { spawn } = require('child_process');
const path = require('path');

const cwd = path.join(__dirname);

console.log('Starting server process...');
console.log('CWD:', cwd);

const child = spawn('npx', ['tsx', 'src/server/index.ts'], {
  cwd,
  shell: true,
  stdio: ['pipe', 'pipe', 'pipe'],
  env: { ...process.env, PORT: '3000' }
});

console.log('Child PID:', child.pid);

child.stdout.on('data', (data) => {
  process.stdout.write('[OUT] ' + data.toString());
});

child.stderr.on('data', (data) => {
  process.stderr.write('[ERR] ' + data.toString());
});

child.on('close', (code, signal) => {
  console.log('Child exited, code:', code, 'signal:', signal);
  process.exit(code || 0);
});

child.on('error', (err) => {
  console.error('Spawn error:', err);
  process.exit(1);
});

// Exit after 30 seconds
setTimeout(() => {
  console.log('\n30s timeout, checking port...');
  const http = require('http');
  http.get('http://localhost:3000/api/health', (res) => {
    let d = '';
    res.on('data', c => d += c);
    res.on('end', () => {
      console.log('Health check OK:', d);
      child.kill();
      process.exit(0);
    });
  }).on('error', (e) => {
    console.log('Health check failed:', e.message);
    child.kill();
    process.exit(1);
  });
}, 30000);