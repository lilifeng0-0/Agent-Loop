// launch-and-capture.js - 启动服务器并捕获输出
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const cwd = path.join(__dirname);
const logFile = path.join(cwd, 'server-capture.log');

const child = spawn('npx', ['tsx', 'src/server/index.ts'], {
  cwd,
  shell: true,
  stdio: ['pipe', 'pipe', 'pipe'],
  env: { ...process.env, PORT: '3000' }
});

const log = (msg) => {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  fs.appendFileSync(logFile, line);
  process.stdout.write(line);
};

log(`Server process started, PID: ${child.pid}`);

child.stdout.on('data', (data) => {
  const text = data.toString();
  log(`[STDOUT] ${text.trim()}`);
});

child.stderr.on('data', (data) => {
  const text = data.toString();
  log(`[STDERR] ${text.trim()}`);
});

child.on('close', (code, signal) => {
  log(`Server exited with code: ${code}, signal: ${signal}`);
  process.exit(code || 0);
});

child.on('error', (err) => {
  log(`Failed to start: ${err.message}`);
  process.exit(1);
});

// Keep alive
process.stdin.resume();

// Auto-exit after 5 minutes
setTimeout(() => {
  log('Auto-exit after 5 minutes');
  child.kill();
  process.exit(0);
}, 300000);