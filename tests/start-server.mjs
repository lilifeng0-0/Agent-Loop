/**
 * 启动 EvoForge 后端服务器并等待就绪
 * 用法: node tests/start-server.mjs
 */

import { spawn } from 'child_process'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const projectRoot = join(__dirname, '..')

const server = spawn('npx', ['tsx', 'src/server/index.ts'], {
  cwd: projectRoot,
  shell: true,
  stdio: ['ignore', 'pipe', 'pipe'],
})

let ready = false

server.stdout.on('data', (data) => {
  const text = data.toString()
  if (text.includes('3000') && !ready) {
    ready = true
    console.log('SERVER_READY')
  }
})

server.stderr.on('data', (data) => {
  const text = data.toString()
  if (text.includes('3000') && !ready) {
    ready = true
    console.log('SERVER_READY')
  }
})

server.on('error', (err) => {
  console.error('Server error:', err.message)
  process.exit(1)
})

server.on('exit', (code) => {
  console.log('Server exited with code:', code)
  process.exit(code || 0)
})

// 保持进程运行
process.on('SIGINT', () => {
  server.kill()
  process.exit(0)
})

// 等待
setInterval(() => {}, 60000)