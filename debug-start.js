// Debug server startup
const { spawn } = require('child_process');
const path = require('path');

const child = spawn('npx', ['tsx', 'src/server/index.ts'], {
  cwd: path.join(__dirname),
  shell: true,
  stdio: ['pipe', 'pipe', 'pipe'],
  env: { ...process.env, PORT: '3000' }
});

let stdout = '';
let stderr = '';

child.stdout.on('data', (data) => {
  stdout += data.toString();
  process.stdout.write(data);
});

child.stderr.on('data', (data) => {
  stderr += data.toString();
  process.stderr.write(data);
});

child.on('close', (code, signal) => {
  console.log(`\n=== Server exited with code: ${code}, signal: ${signal} ===`);
  if (stderr) {
    console.log(`\n=== STDERR ===\n${stderr.slice(0, 3000)}`);
  }
  process.exit(code || 0);
});

child.on('error', (err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

// Keep running
process.stdin.resume();