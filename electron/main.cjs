/**
 * EvoForge Desktop - Electron 主进程
 *
 * 启动后端 API 服务器并打开桌面窗口。
 * 生产模式：后端从 dist/ 加载编译后的 JS，前端由后端托管。
 * 开发模式：可配置指向 Vite 开发服务器。
 */

const { app, BrowserWindow, dialog, ipcMain } = require('electron')
const path = require('path')
const { spawn, execSync } = require('child_process')
const http = require('http')
const fs = require('fs')

// ─── 日志落盘（便于诊断打包环境问题） ───────────────────

let logFilePath = null
function logToFile(msg) {
  try {
    if (!logFilePath) {
      const dir = app.getPath('userData')
      fs.mkdirSync(dir, { recursive: true })
      logFilePath = path.join(dir, 'evoforge.log')
    }
    fs.appendFileSync(logFilePath, `[${new Date().toISOString()}] ${msg}\n`)
  } catch { /* 忽略日志写入失败 */ }
}
const origLog = console.log
const origErr = console.error
console.log = (...args) => { origLog(...args); logToFile(args.join(' ')) }
console.error = (...args) => { origErr(...args); logToFile('[ERROR] ' + args.join(' ')) }

// ─── 配置 ───────────────────────────────────────────────

/** 后端端口（与后端 server/index.ts 默认值保持一致） */
const BACKEND_PORT = 3000

/** 后端主机 */
const BACKEND_HOST = '127.0.0.1'

/** 后端健康检查 URL */
const HEALTH_URL = `http://${BACKEND_HOST}:${BACKEND_PORT}/api/health`

/** 是否开发模式（从环境变量读取） */
const DEV_MODE = process.env.EVO_FORGE_DEV === 'true'

/** 是否已打包（asar 环境） */
const IS_PACKAGED = app.isPackaged

/** 前端 URL：开发模式指向 Vite 服务器，生产模式指向后端托管的静态文件 */
const FRONTEND_URL = DEV_MODE
  ? process.env.EVO_FORGE_FRONTEND_URL || 'http://localhost:5173'
  : `http://${BACKEND_HOST}:${BACKEND_PORT}`

// ─── 状态 ───────────────────────────────────────────────

let mainWindow = null
let backendProcess = null

// ─── 路径解析 ───────────────────────────────────────────

/**
 * 获取应用根目录
 * 打包后：resources/app.asar 内；开发时：项目根目录
 */
function getAppRoot() {
  return path.join(__dirname, '..')
}

/**
 * 获取后端入口文件路径
 * 项目通过 tsx 直接运行 TS 源码（与 npm run server 一致），无需 tsc 编译
 */
function getBackendEntry() {
  return path.join(getAppRoot(), 'src', 'server', 'index.ts')
}

/**
 * 获取 tsx CLI 路径
 */
function getTsxPath() {
  return path.join(getAppRoot(), 'node_modules', 'tsx', 'dist', 'cli.cjs')
}

/**
 * 获取后端工作目录
 * 打包后使用用户数据目录，保证数据库、配置等可写
 */
function getBackendCwd() {
  if (IS_PACKAGED) {
    // 打包环境：使用用户数据目录，确保 .evo-forge、config.json 等可写
    return app.getPath('userData')
  }
  return getAppRoot()
}

/**
 * 初始化用户数据目录
 * 打包环境下，skills 等只读资源位于 resources 目录，需复制到可写的 userData，
 * 供后端（以 userData 为 cwd）读写。仅在首次运行（目标不存在）时复制。
 */
function initUserData() {
  if (!IS_PACKAGED) return

  const fs = require('fs')
  const userData = app.getPath('userData')

  // 复制 skills 目录（位于 extraResources -> process.resourcesPath/skills）
  const skillsSrc = path.join(process.resourcesPath, 'skills')
  const skillsDest = path.join(userData, 'skills')
  if (fs.existsSync(skillsSrc) && !fs.existsSync(skillsDest)) {
    try {
      fs.cpSync(skillsSrc, skillsDest, { recursive: true })
      console.log(`[electron] 已初始化 skills 目录到 ${skillsDest}`)
    } catch (err) {
      console.error('[electron] 初始化 skills 目录失败:', err.message)
    }
  }
}

// ─── 后端管理 ───────────────────────────────────────────

/**
 * 启动后端服务器
 */
function startBackend() {
  return new Promise((resolve, reject) => {
    const entry = getBackendEntry()
    const cwd = getBackendCwd()
    const tsxPath = getTsxPath()

    // 统一使用 tsx 运行 TS 源码（与项目 npm run server 一致）
    // ELECTRON_RUN_AS_NODE=1 让 Electron 二进制以纯 Node 模式执行脚本
    const child = spawn(process.execPath, [tsxPath, entry], {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        // 不设 NODE_ENV=production，避免触发后端生产环境强制 API Key 鉴权（本地桌面应用仅监听 127.0.0.1）
        // 用独立标志让后端托管前端静态文件
        EVO_FORGE_SERVE_FRONTEND: 'true',
        EVO_FORGE_FRONTEND_DIST: path.join(getAppRoot(), 'web', 'dist'),
        ELECTRON_RUN_AS_NODE: '1',
      },
    })

    backendProcess = child

    child.stdout.on('data', (data) => {
      const lines = data.toString().trim().split('\n')
      for (const line of lines) {
        if (line.trim()) console.log(`[backend] ${line}`)
      }
    })

    child.stderr.on('data', (data) => {
      const lines = data.toString().trim().split('\n')
      for (const line of lines) {
        if (line.trim()) console.error(`[backend] ${line}`)
      }
    })

    child.on('error', (err) => {
      console.error('[backend] 启动失败:', err.message)
      reject(err)
    })

    child.on('exit', (code) => {
      console.log(`[backend] 进程退出，code=${code}`)
      backendProcess = null
      if (code !== 0 && code !== null) {
        if (mainWindow && !mainWindow.isDestroyed()) {
          dialog.showErrorBox(
            '后端服务异常退出',
            `EvoForge 后端服务已退出 (exit code: ${code})。\n请重启应用。`
          )
        }
      }
    })

    // 等待后端就绪（tsx 冷启动 + Skill 注册较慢，给足 90s）
    waitForBackend(HEALTH_URL, 90, 1000)
      .then(() => {
        console.log('[backend] 后端服务已就绪')
        resolve()
      })
      .catch((err) => {
        reject(err)
      })
  })
}

/**
 * 轮询健康检查端点，等待后端就绪
 */
function waitForBackend(url, maxRetries, intervalMs) {
  return new Promise((resolve, reject) => {
    let retries = 0
    const check = () => {
      let settled = false
      const done = (ok) => {
        if (settled) return
        settled = true
        if (ok) resolve()
        else retry()
      }
      const req = http.get(url, (res) => {
        if (res.statusCode === 200) {
          done(true)
        } else {
          if (retries % 10 === 0) console.log(`[electron] 健康检查返回状态码 ${res.statusCode}`)
          done(false)
        }
        res.resume()
      })
      req.on('error', (err) => {
        if (retries % 10 === 0) console.log(`[electron] 健康检查连接错误: ${err.code || err.message}`)
        done(false)
      })
      req.setTimeout(2000, () => {
        req.destroy()
        done(false)
      })
    }

    const retry = () => {
      retries++
      if (retries < maxRetries) {
        setTimeout(check, intervalMs)
      } else {
        reject(new Error(`后端服务在 ${(maxRetries * intervalMs) / 1000}s 内未就绪`))
      }
    }

    // 首次检测延迟 2 秒
    setTimeout(check, 2000)
  })
}

/**
 * 停止后端服务器
 */
function stopBackend() {
  if (backendProcess) {
    console.log('[backend] 正在停止后端服务...')
    if (process.platform === 'win32') {
      try {
        execSync(`taskkill /PID ${backendProcess.pid} /T /F`, { timeout: 5000 })
      } catch {
        backendProcess.kill('SIGKILL')
      }
    } else {
      try {
        process.kill(-backendProcess.pid, 'SIGKILL')
      } catch {
        backendProcess.kill('SIGKILL')
      }
    }
    backendProcess = null
  }
}

// ─── 窗口管理 ───────────────────────────────────────────

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    title: 'EvoForge',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
    show: false,
  })

  mainWindow.loadURL(FRONTEND_URL)

  mainWindow.once('ready-to-show', () => {
    mainWindow.show()
  })

  if (DEV_MODE) {
    mainWindow.webContents.openDevTools()
  }

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

// ─── 沙箱 IPC 中继 ─────────────────────────────────────
// 主进程不直接操作 WebContainer，仅作为 IPC 中继：
//   sandbox:request  — 主进程 → 渲染进程（转发请求）
//   sandbox:response — 渲染进程 → 主进程（返回结果）
//   sandbox:status   — 主进程 → 渲染进程（状态广播）

/** 待处理的沙箱请求映射：requestId → { resolve, reject } */
const pendingSandboxRequests = new Map()

/**
 * 生成唯一请求 ID
 */
function generateRequestId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2)
}

/**
 * 注册沙箱 IPC 中继处理器
 * 必须在 createWindow() 之后调用，因为需要 mainWindow 引用
 */
function registerSandboxIpcHandlers() {
  // sandbox:boot — 启动沙箱
  ipcMain.handle('sandbox:boot', async () => {
    const requestId = generateRequestId()
    return new Promise((resolve, reject) => {
      pendingSandboxRequests.set(requestId, { resolve, reject })
      mainWindow.webContents.send('sandbox:request', { id: requestId, method: 'boot' })
      // 超时处理（15s，沙箱启动需要下载 WebContainer 运行时）
      setTimeout(() => {
        if (pendingSandboxRequests.has(requestId)) {
          pendingSandboxRequests.delete(requestId)
          reject(new Error('Sandbox boot timeout'))
        }
      }, 15000)
    })
  })

  // sandbox:execute — 在沙箱中执行命令
  ipcMain.handle('sandbox:execute', async (_event, command, options) => {
    const requestId = generateRequestId()
    return new Promise((resolve, reject) => {
      pendingSandboxRequests.set(requestId, { resolve, reject })
      mainWindow.webContents.send('sandbox:request', { id: requestId, method: 'execute', command, options })
      // 超时处理（默认 120s，长时命令可通过 options.timeout 覆盖）
      const timeout = options?.timeout || 120000
      setTimeout(() => {
        if (pendingSandboxRequests.has(requestId)) {
          pendingSandboxRequests.delete(requestId)
          reject(new Error('Sandbox execute timeout'))
        }
      }, timeout)
    })
  })

  // sandbox:destroy — 销毁沙箱
  ipcMain.handle('sandbox:destroy', async () => {
    const requestId = generateRequestId()
    return new Promise((resolve, reject) => {
      // 超时保护：60秒后自动 reject 并清理 pending 条目，防止内存泄漏
      const timeoutMs = 60000
      const timeoutId = setTimeout(() => {
        if (pendingSandboxRequests.has(requestId)) {
          pendingSandboxRequests.delete(requestId)
          reject(new Error('Sandbox destroy timed out'))
        }
      }, timeoutMs)

      pendingSandboxRequests.set(requestId, {
        resolve: (result) => {
          clearTimeout(timeoutId)
          resolve(result)
        },
        reject: (err) => {
          clearTimeout(timeoutId)
          reject(err)
        },
      })
      mainWindow.webContents.send('sandbox:request', { id: requestId, method: 'destroy' })
    })
  })

  // sandbox:sync — 同步文件
  ipcMain.handle('sandbox:sync', async (_event, direction, files) => {
    // 参数校验：direction 必须为 FileSyncDirection 合法值
    const VALID_DIRECTIONS = ['host-to-sandbox', 'sandbox-to-host']
    if (!VALID_DIRECTIONS.includes(direction)) {
      throw new Error(`Invalid sync direction: '${direction}'. Must be one of: ${VALID_DIRECTIONS.join(', ')}`)
    }

    const requestId = generateRequestId()
    return new Promise((resolve, reject) => {
      pendingSandboxRequests.set(requestId, { resolve, reject })
      mainWindow.webContents.send('sandbox:request', { id: requestId, method: 'sync', direction, files })
      // 文件同步超时 30s
      setTimeout(() => {
        if (pendingSandboxRequests.has(requestId)) {
          pendingSandboxRequests.delete(requestId)
          reject(new Error('Sandbox sync timeout'))
        }
      }, 30000)
    })
  })

  // sandbox:response — 渲染进程返回结果
  ipcMain.on('sandbox:response', (_event, { id, result, error }) => {
    const pending = pendingSandboxRequests.get(id)
    if (pending) {
      pendingSandboxRequests.delete(id)
      if (error) {
        pending.reject(new Error(error))
      } else {
        pending.resolve(result)
      }
    }
  })

  // sandbox:status-update — 渲染进程推送沙箱状态变更
  ipcMain.on('sandbox:status-update', (_event, status) => {
    // 广播给所有渲染进程（当前仅 mainWindow）
    // 状态已由渲染进程通过 WebSocket 推送到前端，此处仅做日志记录
    console.log(`[sandbox] 状态变更: ${status}`)
  })
}

// ─── 应用生命周期 ───────────────────────────────────────

app.whenReady().then(async () => {
  try {
    console.log('[electron] 正在初始化用户数据...')
    initUserData()
    console.log('[electron] 正在启动后端服务...')
    await startBackend()
    console.log('[electron] 正在创建窗口...')
    createWindow()
    console.log('[electron] 正在注册沙箱 IPC 处理器...')
    registerSandboxIpcHandlers()
  } catch (err) {
    console.error('[electron] 启动失败:', err.message)
    dialog.showErrorBox('启动失败', `EvoForge 启动失败：${err.message}\n请检查日志后重试。`)
    app.quit()
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  stopBackend()
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('before-quit', () => {
  stopBackend()
})

process.on('exit', () => {
  stopBackend()
})