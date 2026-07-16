/**
 * 一体化测试启动器：先启动服务器，再运行测试
 * 用法: node tests/run-extended-tests.mjs [--only B D ...]
 */

import { spawn } from 'child_process'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const projectRoot = join(__dirname, '..')

const HTTP_BASE = 'http://localhost:3000'

async function waitForServer(maxWaitMs = 30000) {
  const start = Date.now()
  while (Date.now() - start < maxWaitMs) {
    try {
      const res = await fetch(`${HTTP_BASE}/api/skills`)
      if (res.ok) return true
    } catch {}
    await new Promise(r => setTimeout(r, 2000))
  }
  return false
}

// 检查服务器是否已在运行
let serverRunning = false
try {
  const res = await fetch(`${HTTP_BASE}/api/skills`)
  if (res.ok) {
    console.log('✅ 后端服务已运行')
    serverRunning = true
  }
} catch {}

if (!serverRunning) {
  console.log('🔄 启动后端服务...')
  const serverProc = spawn('npx', ['tsx', 'src/server/index.ts'], {
    cwd: projectRoot,
    shell: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  // 保持服务器进程独立
  serverProc.unref()

  serverProc.stdout.on('data', (data) => {
    // 静默处理
  })
  serverProc.stderr.on('data', (data) => {
    // 静默处理
  })

  console.log('⏳ 等待服务器就绪...')
  const ok = await waitForServer()
  if (!ok) {
    console.log('❌ 服务器启动超时')
    process.exit(1)
  }
  console.log('✅ 后端服务已就绪')
}

// 运行测试
const testArgs = process.argv.slice(2)
const testProc = spawn('node', [join(__dirname, 'test-extended.mjs'), ...testArgs], {
  cwd: projectRoot,
  shell: true,
  stdio: 'inherit',
})

testProc.on('exit', (code) => {
  process.exit(code || 0)
})