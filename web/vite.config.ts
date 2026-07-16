import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { spawn, execSync } from 'node:child_process'
import http from 'node:http'
import path from 'node:path'

/**
 * 查找并终止占用指定端口的进程
 *
 * 跨平台实现：Windows 使用 netstat + taskkill，Unix/macOS 使用 lsof + kill。
 * 用于在启动后端前清理残留进程，避免端口占用导致启动失败。
 *
 * @param port - 需要清理的端口号
 * @returns 是否成功终止了占用端口的进程
 */
function killProcessOnPort(port: number): boolean {
  const isWin = process.platform === 'win32'

  try {
    let pid: number | undefined

    if (isWin) {
      // Windows: 使用 netstat 查找监听指定端口的进程 PID
      const output = execSync(
        `netstat -ano | findstr :${port} | findstr LISTENING`,
        { encoding: 'utf-8', timeout: 5000 },
      ).trim()
      if (!output) return false

      // netstat 输出最后一列是 PID，取第一行的 PID
      const match = output.split('\n')[0]?.trim().split(/\s+/)
      pid = match ? parseInt(match[match.length - 1], 10) : undefined
    } else {
      // Unix/macOS: 使用 lsof 查找占用端口的进程 PID
      const output = execSync(
        `lsof -ti:${port}`,
        { encoding: 'utf-8', timeout: 5000 },
      ).trim()
      if (!output) return false

      // 可能有多个 PID，取第一个
      pid = parseInt(output.split('\n')[0], 10)
    }

    if (!pid || isNaN(pid)) return false

    console.log(`[backend] 正在终止占用端口 ${port} 的进程 (PID: ${pid})`)

    if (isWin) {
      execSync(`taskkill /PID ${pid} /F`, { timeout: 5000 })
    } else {
      process.kill(pid, 'SIGKILL')
    }

    return true
  } catch {
    // execSync 在无匹配结果时会抛出异常，这是正常情况
    return false
  }
}

/**
 * 强制终止后端进程（包括其子进程树）
 *
 * 跨平台实现：Windows 使用 taskkill /T 终止进程树，Unix 使用负 PID 终止进程组。
 * 如果进程树终止失败，则回退到 killProcessOnPort 作为兜底。
 *
 * @param proc - 需要终止的子进程实例
 * @param port - 后端监听的端口号，用于兜底清理
 */
function forceKillBackend(proc: ReturnType<typeof spawn>, port: number): void {
  const isWin = process.platform === 'win32'

  try {
    if (!proc.pid) {
      // 进程未启动或已退出，尝试按端口清理
      killProcessOnPort(port)
      return
    }

    if (isWin) {
      // Windows: /T 终止进程树，/F 强制终止
      execSync(`taskkill /PID ${proc.pid} /T /F`, { timeout: 5000 })
    } else {
      // Unix: 负 PID 表示终止整个进程组
      try {
        process.kill(-proc.pid, 'SIGKILL')
      } catch {
        // 进程组终止失败，尝试终止单个进程
        proc.kill('SIGKILL')
      }
    }
  } catch {
    // 进程树终止失败，按端口兜底清理
    killProcessOnPort(port)
  }
}

/** 后端 API 服务器地址（使用 127.0.0.1 而非 localhost，避免 Windows 环境下 IPv6 解析问题） */
const BACKEND_HOST = '127.0.0.1'

/** 后端 API 服务器端口 */
const BACKEND_PORT = 3000

/** 后端就绪标志 */
let backendReady = false

/**
 * 抑制后端未就绪时的 proxy error 日志
 * Vite 内部的 http-proxy 在 ECONNREFUSED 时会打印 "http proxy error" 日志，
 * 在后端启动期间这些日志是预期行为，不应刷屏。
 * 当 backendReady 变为 true 后，所有日志恢复正常输出。
 */
const originalConsoleError = console.error
console.error = (...args: any[]) => {
  const msg = args.join(' ')
  if (!backendReady && msg.includes('http proxy error')) return
  // 抑制客户端主动断开 WebSocket 时产生的无害 socket 写入错误噪音。
  // 浏览器关闭 ws 连接后，Vite 代理仍可能向已关闭的 socket 写残余数据，
  // 触发 ECONNABORTED/ECONNRESET/EPIPE，这属于预期行为，不影响功能。
  if (
    msg.includes('ws proxy socket error') &&
    (msg.includes('ECONNABORTED') || msg.includes('ECONNRESET') || msg.includes('EPIPE'))
  ) {
    return
  }
  originalConsoleError.apply(console, args)
}

/**
 * 轮询检测后端是否就绪
 * 通过请求 /api/health 端点判断后端是否已启动并可以处理请求
 */
function waitForBackend(maxRetries = 30, intervalMs = 1000): void {
  let retries = 0
  const check = () => {
    if (backendReady) return
    const req = http.get(`http://${BACKEND_HOST}:${BACKEND_PORT}/api/health`, (res) => {
      if (res.statusCode === 200) {
        backendReady = true
        console.log('[backend] 后端服务已就绪')
      } else {
        scheduleRetry()
      }
      res.resume() // 消费响应体，释放连接
    })
    req.on('error', () => {
      scheduleRetry()
    })
    req.setTimeout(2000, () => {
      req.destroy()
      scheduleRetry()
    })
  }

  const scheduleRetry = () => {
    retries++
    if (retries < maxRetries) {
      setTimeout(check, intervalMs)
    } else {
      console.warn('[backend] 后端服务未在预期时间内就绪，代理请求可能会失败')
    }
  }

  // 首次检测延迟 2 秒，给后端一些启动时间
  setTimeout(check, 2000)
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),

    // 启动后端 API 服务器
    {
      name: 'start-backend',
      configureServer(server) {
        // 后端入口：项目根目录下的 src/server/index.ts
        const backendEntry = path.resolve(__dirname, '../src/server/index.ts')
        const isWin = process.platform === 'win32'

        // 启动前清理占用端口的残留进程
        killProcessOnPort(BACKEND_PORT)

        const proc = spawn(
          process.execPath,
          [path.resolve(__dirname, '../node_modules/tsx/dist/cli.cjs'), backendEntry],
          {
            cwd: path.resolve(__dirname, '..'),
            stdio: 'pipe',
            shell: false,
          },
        )

        proc.stdout?.on('data', (data: Buffer) => {
          const lines = data.toString().trim().split('\n')
          for (const line of lines) {
            if (line.trim()) console.log(`[backend] ${line}`)
          }
        })

        proc.stderr?.on('data', (data: Buffer) => {
          const lines = data.toString().trim().split('\n')
          for (const line of lines) {
            if (line.trim()) console.error(`[backend] ${line}`)
          }
        })

        proc.on('error', (err) => {
          console.error('[backend] 启动失败:', err.message)
        })

        proc.on('exit', (code) => {
          if (code !== null && code !== 0) {
            console.warn(`[backend] 进程退出，code=${code}`)
          }
          backendReady = false
        })

        // 启动后端就绪检测
        waitForBackend()

        // Vite 关闭时同时强制关闭后端（包括子进程树）
        server.httpServer?.on('close', () => {
          forceKillBackend(proc, BACKEND_PORT)
        })
      },
    },
  ],
  build: {
    rollupOptions: {
      // P1-8 修复：@monaco-editor/react 是可选依赖，未安装时 CodeEditor 会降级为 textarea
      // 修正拼写：@monico-editor/react → @monaco-editor/react
      external: (id) => id === '@monaco-editor/react',
      output: {
        globals: {
          '@monaco-editor/react': 'MonacoEditor',
        },
      },
    },
  },
  server: {
    // P2-15 修复：添加 Content-Security-Policy 头
    headers: {
      'Content-Security-Policy': [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline' 'unsafe-eval'", // Vite HMR 需要 unsafe-eval
        "style-src 'self' 'unsafe-inline'",
        "font-src 'self'",
        "connect-src 'self' ws://localhost:* http://localhost:* ws://127.0.0.1:* http://127.0.0.1:*", // WebSocket 和 API
        "img-src 'self' data: blob:",
        "worker-src 'self' blob:", // Monaco Editor Web Worker
      ].join('; '),
    },
    proxy: {
      // 将 /api 请求代理到后端 API 服务器
      '/api': {
        target: `http://${BACKEND_HOST}:${BACKEND_PORT}`,
        changeOrigin: true,
        // 代理错误处理：当后端不可用时返回友好的 JSON 错误
        configure: (proxy) => {
          proxy.on('error', (_err, _req, res) => {
            const proxyRes = res as unknown as { statusCode?: number; end?: (chunk: string) => void }
            if (proxyRes.statusCode !== undefined) {
              proxyRes.statusCode = 502
            }
            proxyRes.end?.(JSON.stringify({
              success: false,
              error: !backendReady
                ? '后端服务正在启动中，请稍后重试。'
                : '后端服务未启动或连接失败，请稍后重试。如果问题持续，请检查后端服务是否已启动。',
            }))
          })
        },
      },
      // 将 WebSocket 请求代理到后端
      '/ws': {
        target: `ws://${BACKEND_HOST}:${BACKEND_PORT}`,
        ws: true,
        configure: (proxy) => {
          proxy.on('error', () => {})
        },
      },
    },
  },
})