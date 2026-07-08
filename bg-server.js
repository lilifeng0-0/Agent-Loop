// bg-server.js - 后台启动服务器
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const cwd = path.join(__dirname);
const logPath = path.join(cwd, 'server-run.log');

// 清空旧日志
fs.writeFileSync(logPath, '');

const child = spawn('node', ['--import', 'tsx', 'src/server/index.ts'], {
  cwd,
  shell: true,
  stdio: ['pipe', 'pipe', 'pipe'],
  env: { ...process.env, PORT: '3000' }
});

const log = (msg) => {
  fs.appendFileSync(logPath, msg + '\n');
};

child.stdout.on('data', (data) => {
  const text = data.toString();
  log('[OUT] ' + text.trim());
});

child.stderr.on('data', (data) => {
  const text = data.toString();
  log('[ERR] ' + text.trim());
});

child.on('close', (code, signal) => {
  log(`Server exited, code: ${code}, signal: ${signal}`);
});

child.on('error', (err) => {
  log(`Spawn error: ${err.message}`);
});

// 写入PID文件
fs.writeFileSync(path.join(cwd, 'server.pid'), String(child.pid));

console.log('Server PID:', child.pid);
console.log('Log file:', logPath);