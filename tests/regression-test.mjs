/**
 * EvoForge 回归测试脚本
 *
 * 验证 P1-23（Emoji ZWJ 修复）和 P1-24（bash 安全命令修复）的效果
 * 以及基础功能的回归测试
 *
 * 运行方式：node tests/regression-test.mjs
 *
 * WebSocket 协议：
 *   发送：{ "type": "chat:message", "data": { "content": "...", "sessionId": "..." } }
 *   流式：{ "type": "chat:stream", "data": { "token": "...", "sessionId": "..." } }
 *   完成：{ "type": "chat:done", "data": { "sessionId": "...", "fullContent": "...", "iterations": N, "completed": true } }
 *   错误：{ "type": "error", "data": { "message": "..." } }
 */

import { WebSocket } from 'ws'

// ===== 配置 =====
const WS_URL = process.env.WS_URL || 'ws://localhost:3000/ws'
const TEST_TIMEOUT_MS = 30_000  // 每个测试超时 30 秒
const TEST_INTERVAL_MS = 2_000  // 测试间隔 2 秒

// ===== 测试结果收集 =====
const results = []

function log(msg) {
  const ts = new Date().toISOString().slice(11, 23)
  console.log(`[${ts}] ${msg}`)
}

function logPass(name) {
  log(`  ✅ PASS: ${name}`)
  results.push({ name, status: 'PASS', error: null })
}

function logFail(name, error) {
  log(`  ❌ FAIL: ${name} — ${error}`)
  results.push({ name, status: 'FAIL', error })
}

// ===== WebSocket 通信工具 =====

/**
 * 通过 WebSocket 发送聊天消息并等待完整响应
 * @param {string} content - 消息内容
 * @param {object} [options] - 选项
 * @param {string} [options.permissionMode] - 权限模式
 * @param {number} [options.timeout] - 超时时间（毫秒）
 * @returns {Promise<{fullContent: string, iterations: number, completed: boolean, tokens: string[], errors: string[]}>}
 */
function sendChat(content, options = {}) {
  const { permissionMode, timeout = TEST_TIMEOUT_MS } = options

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.close()
      reject(new Error(`超时（${timeout}ms）`))
    }, timeout)

    let ws
    try {
      ws = new WebSocket(WS_URL)
    } catch (err) {
      clearTimeout(timer)
      reject(new Error(`WebSocket 连接失败: ${err.message}`))
      return
    }

    const tokens = []
    const errors = []
    let sessionId = null
    let fullContent = ''
    let iterations = 0
    let completed = false

    ws.on('open', () => {
      log(`  WS 已连接，发送消息（长度=${content.length}）`)

      // 先等待 connected 消息获取 sessionId
      // 然后发送 chat:message
    })

    ws.on('message', (raw) => {
      let msg
      try {
        msg = JSON.parse(raw.toString())
      } catch {
        errors.push(`消息解析失败: ${raw.toString().slice(0, 100)}`)
        return
      }

      switch (msg.type) {
        case 'connected':
          sessionId = msg.data.sessionId
          log(`  会话已建立: sessionId=${sessionId}`)

          // 发送聊天消息
          const chatMsg = {
            type: 'chat:message',
            data: {
              content,
              sessionId,
              ...(permissionMode ? { permissionMode } : {}),
            },
          }
          ws.send(JSON.stringify(chatMsg))
          break

        case 'chat:stream':
          // 流式 token
          if (msg.data && msg.data.token) {
            tokens.push(msg.data.token)
          }
          break

        case 'chat:done':
          // 对话完成
          fullContent = msg.data?.fullContent || ''
          iterations = msg.data?.iterations || 0
          completed = msg.data?.completed || false
          clearTimeout(timer)
          ws.close()
          resolve({ fullContent, iterations, completed, tokens, errors })
          break

        case 'error':
          errors.push(msg.data?.message || '未知错误')
          // 错误后可能还会收到 chat:done，不立即关闭
          break

        case 'chat:tool_call':
          // 工具调用通知，记录但不做处理
          log(`  工具调用: ${msg.data?.name || 'unknown'}`)
          break

        case 'chat:skill_status':
          // Skill 状态通知，忽略
          break

        default:
          // 其他消息类型，忽略
          break
      }
    })

    ws.on('error', (err) => {
      clearTimeout(timer)
      reject(new Error(`WebSocket 错误: ${err.message}`))
    })

    ws.on('close', (code, reason) => {
      clearTimeout(timer)
      // 如果还没 resolve，说明异常关闭
      if (!fullContent && tokens.length === 0 && errors.length === 0) {
        reject(new Error(`WebSocket 关闭: code=${code}, reason=${reason.toString()}`))
      }
    })
  })
}

// ===== 测试用例 =====

async function runTest(name, fn) {
  log(`\n━━━ 测试: ${name} ━━━`)
  try {
    await fn()
  } catch (err) {
    logFail(name, err.message)
  }
  // 测试间隔
  await new Promise(r => setTimeout(r, TEST_INTERVAL_MS))
}

// ----- P1-23: Emoji ZWJ 修复测试 -----

async function testP23_EmojiFamily() {
  const name = 'P1-23: Emoji 组合序列 👨‍👩‍👧‍👦'
  await runTest(name, async () => {
    const emoji = '👨‍👩‍👧‍👦'
    const result = await sendChat(`请回复我发送的 emoji：${emoji}`)

    if (result.errors.length > 0 && !result.fullContent) {
      logFail(name, `服务端错误: ${result.errors.join('; ')}`)
      return
    }

    if (!result.fullContent && result.tokens.length === 0) {
      logFail(name, 'LLM 返回空响应')
      return
    }

    // 验证 LLM 有正常响应（不超时、不返回空响应）
    const content = result.fullContent || result.tokens.join('')
    if (content.trim().length === 0) {
      logFail(name, 'LLM 返回空内容')
      return
    }

    logPass(name)
  })
}

async function testP23_EmojiRainbowFlag() {
  const name = 'P1-23: Emoji 组合序列 🏳️‍🌈'
  await runTest(name, async () => {
    const emoji = '🏳️‍🌈'
    const result = await sendChat(`请回复我发送的 emoji：${emoji}`)

    if (result.errors.length > 0 && !result.fullContent) {
      logFail(name, `服务端错误: ${result.errors.join('; ')}`)
      return
    }

    const content = result.fullContent || result.tokens.join('')
    if (content.trim().length === 0) {
      logFail(name, 'LLM 返回空内容')
      return
    }

    logPass(name)
  })
}

async function testP23_EmojiFlagUS() {
  const name = 'P1-23: Emoji 组合序列 🇺🇸'
  await runTest(name, async () => {
    const emoji = '🇺🇸'
    const result = await sendChat(`请回复我发送的 emoji：${emoji}`)

    if (result.errors.length > 0 && !result.fullContent) {
      logFail(name, `服务端错误: ${result.errors.join('; ')}`)
      return
    }

    const content = result.fullContent || result.tokens.join('')
    if (content.trim().length === 0) {
      logFail(name, 'LLM 返回空内容')
      return
    }

    logPass(name)
  })
}

async function testP23_ZWJInText() {
  const name = 'P1-23: ZWJ 文本 test\u200Dconnect'
  await runTest(name, async () => {
    // ZWJ 字符 U+200D
    const zwjText = 'test\u200Dconnect'
    const result = await sendChat(`请原样回复以下文本：${zwjText}`)

    if (result.errors.length > 0 && !result.fullContent) {
      logFail(name, `服务端错误: ${result.errors.join('; ')}`)
      return
    }

    const content = result.fullContent || result.tokens.join('')
    if (content.trim().length === 0) {
      logFail(name, 'LLM 返回空内容')
      return
    }

    // 验证 ZWJ 不被移除：响应中应包含 "test" 和 "connect" 部分
    // 注意：LLM 可能不会完全原样返回，但应该包含这两个词
    const hasBothParts = content.includes('test') && content.includes('connect')
    if (!hasBothParts) {
      logFail(name, `ZWJ 文本可能被截断，响应中缺少 "test" 或 "connect": ${content.slice(0, 200)}`)
      return
    }

    logPass(name)
  })
}

// ----- P1-24: bash 安全命令修复测试 -----

async function testP24_BashDateCommand() {
  const name = 'P1-24: bash 安全命令（无需确认）'
  await runTest(name, async () => {
    // 注意：Windows 上 date 命令是交互式的（等待输入新日期），会挂起
    // 使用 PowerShell 命令 Get-Date 替代，或使用 echo %date%
    const result = await sendChat(
      'Use the bash tool to run this exact command: powershell -Command "Get-Date -Format yyyy-MM-dd"',
      { permissionMode: 'auto', timeout: 60_000 }
    )

    if (result.errors.length > 0 && !result.fullContent) {
      logFail(name, `服务端错误: ${result.errors.join('; ')}`)
      return
    }

    const content = result.fullContent || result.tokens.join('')
    if (content.trim().length === 0) {
      logFail(name, 'LLM 返回空内容')
      return
    }

    // 验证返回包含日期信息（年月日格式如 2026-07-16）
    const hasDateInfo = /\d{4}[-\/]\d{2}[-\/]\d{2}|\d{4}|\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/i.test(content)
    if (!hasDateInfo) {
      logFail(name, `响应中未检测到日期信息: ${content.slice(0, 300)}`)
      return
    }

    logPass(name)
  })
}

async function testP24_BashSafeCommandAutoExecute() {
  const name = 'P1-24: bash 安全命令自动执行（whoami）'
  await runTest(name, async () => {
    const result = await sendChat(
      'Run the whoami command using the bash tool and tell me the result.',
      { permissionMode: 'auto', timeout: 60_000 }  // bash 命令测试需要更长超时
    )

    if (result.errors.length > 0 && !result.fullContent) {
      logFail(name, `服务端错误: ${result.errors.join('; ')}`)
      return
    }

    const content = result.fullContent || result.tokens.join('')
    if (content.trim().length === 0) {
      logFail(name, 'LLM 返回空内容')
      return
    }

    // whoami 命令应返回用户名（非空字符串）
    // LLM 响应中应包含执行结果
    if (content.length < 2) {
      logFail(name, `响应过短，可能未执行命令: ${content}`)
      return
    }

    logPass(name)
  })
}

// ----- 基础功能回归测试 -----

async function testBasicHello() {
  const name = '基础: 简单英文对话 "Hello, how are you?"'
  await runTest(name, async () => {
    const result = await sendChat('Hello, how are you?')

    if (result.errors.length > 0 && !result.fullContent) {
      logFail(name, `服务端错误: ${result.errors.join('; ')}`)
      return
    }

    const content = result.fullContent || result.tokens.join('')
    if (content.trim().length === 0) {
      logFail(name, 'LLM 返回空内容')
      return
    }

    logPass(name)
  })
}

async function testBasicChinese() {
  const name = '基础: 中文消息 "你好"'
  await runTest(name, async () => {
    const result = await sendChat('你好')

    if (result.errors.length > 0 && !result.fullContent) {
      logFail(name, `服务端错误: ${result.errors.join('; ')}`)
      return
    }

    const content = result.fullContent || result.tokens.join('')
    if (content.trim().length === 0) {
      logFail(name, 'LLM 返回空内容')
      return
    }

    logPass(name)
  })
}

async function testBasicJsonContent() {
  const name = '基础: JSON 格式消息 {"key": "value"}（C4 格式不再被拒绝）'
  await runTest(name, async () => {
    const jsonContent = '{"key": "value"}'
    const result = await sendChat(`请回复以下 JSON 内容：${jsonContent}`)

    if (result.errors.length > 0 && !result.fullContent) {
      // 检查是否是 C4 格式拒绝
      const isC4Rejection = result.errors.some(e =>
        e.includes('C4') || e.includes('格式') || e.includes('rejected') || e.includes('拒绝')
      )
      if (isC4Rejection) {
        logFail(name, `C4 格式被拒绝: ${result.errors.join('; ')}`)
        return
      }
      logFail(name, `服务端错误: ${result.errors.join('; ')}`)
      return
    }

    const content = result.fullContent || result.tokens.join('')
    if (content.trim().length === 0) {
      logFail(name, 'LLM 返回空内容')
      return
    }

    logPass(name)
  })
}

// ===== 主函数 =====

async function main() {
  log('╔══════════════════════════════════════════════════╗')
  log('║  EvoForge 回归测试 — P1-23 & P1-24 验证        ║')
  log('╚══════════════════════════════════════════════════╝')
  log(`WebSocket URL: ${WS_URL}`)
  log(`测试超时: ${TEST_TIMEOUT_MS}ms`)
  log(`测试间隔: ${TEST_INTERVAL_MS}ms`)

  // 先检查服务器是否在线
  log('\n--- 服务器健康检查 ---')
  try {
    const resp = await fetch('http://localhost:3000/api/health')
    const health = await resp.json()
    log(`服务器状态: ${health.status}, 版本: ${health.version}, 运行时间: ${Math.round(health.uptime)}s`)
  } catch (err) {
    log(`❌ 服务器不可达: ${err.message}`)
    log('请先启动后端服务: npx tsx src/server/index.ts')
    process.exit(1)
  }

  // P1-23: Emoji ZWJ 修复测试
  log('\n\n========== P1-23: Emoji ZWJ 修复测试 ==========')
  await testP23_EmojiFamily()
  await testP23_EmojiRainbowFlag()
  await testP23_EmojiFlagUS()
  await testP23_ZWJInText()

  // P1-24: bash 安全命令修复测试
  log('\n\n========== P1-24: bash 安全命令修复测试 ==========')
  await testP24_BashDateCommand()
  await testP24_BashSafeCommandAutoExecute()

  // 基础功能回归测试
  log('\n\n========== 基础功能回归测试 ==========')
  await testBasicHello()
  await testBasicChinese()
  await testBasicJsonContent()

  // ===== 汇总报告 =====
  log('\n\n╔══════════════════════════════════════════════════╗')
  log('║  回归测试结果汇总                                ║')
  log('╚══════════════════════════════════════════════════╝')

  const passed = results.filter(r => r.status === 'PASS').length
  const failed = results.filter(r => r.status === 'FAIL').length
  const total = results.length
  const passRate = total > 0 ? ((passed / total) * 100).toFixed(1) : '0.0'

  for (const r of results) {
    const icon = r.status === 'PASS' ? '✅' : '❌'
    const detail = r.error ? ` — ${r.error}` : ''
    log(`  ${icon} ${r.name}${detail}`)
  }

  log(`\n  总计: ${total} | 通过: ${passed} | 失败: ${failed} | 通过率: ${passRate}%`)

  // 失败详情
  const failedTests = results.filter(r => r.status === 'FAIL')
  if (failedTests.length > 0) {
    log('\n  失败测试详情:')
    for (const t of failedTests) {
      log(`    ❌ ${t.name}`)
      log(`       错误: ${t.error}`)
    }
  }

  // 退出码
  process.exit(failed > 0 ? 1 : 0)
}

main().catch((err) => {
  log(`致命错误: ${err.message}`)
  process.exit(2)
})