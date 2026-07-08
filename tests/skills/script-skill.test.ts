/**
 * ScriptSkill 单元测试
 *
 * 测试内容：
 * - 构造函数：验证 id, description, scriptPath, runtime, timeout 正确设置
 * - execute 成功：执行 Python 脚本返回 EnforcementOutput
 * - execute 超时：脚本超时后返回 success=false
 * - execute 脚本不存在：指向不存在的脚本路径
 * - execute 脚本错误：语法错误的 Python 脚本
 * - execute 非 JSON 输出：输出纯文本的脚本
 * - execute 上下文序列化：SkillContext 被正确序列化为 JSON 并通过 stdin 传递
 */

import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import * as path from 'node:path'
import * as os from 'node:os'
import { ScriptSkill } from '../../src/skills/script-skill.js'
import type { SkillContext } from '../../src/types/context.js'

// ─── 辅助函数 ──────────────────────────────────────────────

/** 创建临时目录 */
async function createTempDir(prefix: string): Promise<string> {
  return mkdir(path.join(os.tmpdir()!, `${prefix}-${Date.now()}`), { recursive: true }) as Promise<string>
}

/** 创建临时 Python 脚本文件 */
async function createTempScript(
  tempDir: string,
  filename: string,
  content: string,
): Promise<string> {
  const filePath = path.join(tempDir, filename)
  await writeFile(filePath, content, 'utf-8')
  return filePath
}

/** 创建测试用 SkillContext */
function createTestContext(overrides?: Partial<SkillContext>): SkillContext {
  return {
    messages: [],
    tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    modelConfig: { model: 'test-model', maxTokens: 8192 },
    tools: [{ name: 'bash', description: 'Run bash commands', inputSchema: {} }],
    workingDirectory: '/test/workspace',
    sessionId: 'test-session-001',
    turnIndex: 3,
    logger: { log: () => {}, getEvents: () => [] },
    params: { customParam: 'value' },
    // 注意：securityParams 不再传递给子进程（P1-14 修复：防止安全配置泄露）
    // 但 SkillContext 类型仍包含此字段
    ...overrides,
  }
}

// ─── 测试 ──────────────────────────────────────────────────

describe('ScriptSkill', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await createTempDir('script-skill-test')
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  // ─── 构造函数 ─────────────────────────────────────────

  describe('构造函数', () => {
    it('应正确设置 id, description, scriptPath', () => {
      const skill = new ScriptSkill({
        id: 'test-skill',
        description: '测试脚本 Skill',
        scriptPath: '/path/to/script.py',
      })

      assert.equal(skill.id, 'test-skill')
      assert.equal(skill.description, '测试脚本 Skill')
      assert.equal(skill.version, 1)
      assert.deepEqual(skill.subResources, ['script.py'])
    })

    it('应使用默认 runtime 和 timeout', () => {
      const skill = new ScriptSkill({
        id: 'default-params',
        description: '默认参数测试',
        scriptPath: '/path/to/script.py',
      })

      // 默认值通过 execute 行为验证，此处验证构造不报错
      assert.ok(skill)
    })

    it('应支持自定义 runtime 和 timeout', () => {
      const skill = new ScriptSkill({
        id: 'custom-params',
        description: '自定义参数测试',
        scriptPath: '/path/to/script.py',
        runtime: 'python',
        timeout: 5000,
      })

      assert.ok(skill)
    })

    it('subResources 应为脚本文件名', () => {
      const skill = new ScriptSkill({
        id: 'sub-resource-test',
        description: '子资源测试',
        scriptPath: '/some/deep/path/my-guard.py',
      })

      assert.deepEqual(skill.subResources, ['my-guard.py'])
    })
  })

  // ─── execute 成功 ─────────────────────────────────────

  describe('execute 成功', () => {
    it('应执行 Python 脚本并返回 EnforcementOutput', async () => {
      const scriptPath = await createTempScript(tempDir, 'success.py', `import sys, json
data = json.loads(sys.stdin.read())
result = {"decision": "allow", "reason": "test allow"}
print(json.dumps(result))
`)

      const skill = new ScriptSkill({
        id: 'success-test',
        description: '成功执行测试',
        scriptPath,
      })

      const result = await skill.execute(createTestContext())

      assert.equal(result.success, true)
      assert.equal(result.skillId, 'success-test')
      assert.ok(result.output)
      const output = result.output as { decision: string; reason: string }
      assert.equal(output.decision, 'allow')
      assert.equal(output.reason, 'test allow')
      assert.ok(result.duration >= 0)
    })

    it('应正确返回 deny 决策', async () => {
      const scriptPath = await createTempScript(tempDir, 'deny.py', `import sys, json
data = json.loads(sys.stdin.read())
result = {"decision": "deny", "reason": "dangerous operation", "blockedItems": ["rm -rf"]}
print(json.dumps(result))
`)

      const skill = new ScriptSkill({
        id: 'deny-test',
        description: '拒绝决策测试',
        scriptPath,
      })

      const result = await skill.execute(createTestContext())

      assert.equal(result.success, true)
      const output = result.output as { decision: string; reason: string; blockedItems: string[] }
      assert.equal(output.decision, 'deny')
      assert.deepEqual(output.blockedItems, ['rm -rf'])
    })

    it('应正确返回 modify 决策', async () => {
      const scriptPath = await createTempScript(tempDir, 'modify.py', `import sys, json
data = json.loads(sys.stdin.read())
result = {"decision": "modify", "reason": "sanitized", "modifiedData": {"cmd": "ls"}}
print(json.dumps(result))
`)

      const skill = new ScriptSkill({
        id: 'modify-test',
        description: '修改决策测试',
        scriptPath,
      })

      const result = await skill.execute(createTestContext())

      assert.equal(result.success, true)
      const output = result.output as { decision: string; reason: string; modifiedData: unknown }
      assert.equal(output.decision, 'modify')
      assert.ok(output.modifiedData)
    })
  })

  // ─── execute 超时 ─────────────────────────────────────

  describe('execute 超时', () => {
    it('应在超时后返回 success=false', async () => {
      const scriptPath = await createTempScript(tempDir, 'timeout.py', `import time
time.sleep(60)
`)

      const skill = new ScriptSkill({
        id: 'timeout-test',
        description: '超时测试',
        scriptPath,
        timeout: 1000,
      })

      const result = await skill.execute(createTestContext())

      assert.equal(result.success, false)
      assert.equal(result.skillId, 'timeout-test')
      assert.equal(result.output, null)
      assert.ok(result.error)
      assert.equal(result.error.code, 'SCRIPT_SKILL_EXECUTION_ERROR')
      assert.ok(result.error.message.includes('超时'))
      assert.equal(result.error.recoverable, true)
    })
  })

  // ─── execute 脚本不存在 ───────────────────────────────

  describe('execute 脚本不存在', () => {
    it('应返回 success=false 且 recoverable=true', async () => {
      const skill = new ScriptSkill({
        id: 'not-found-test',
        description: '脚本不存在测试',
        scriptPath: path.join(tempDir, 'nonexistent.py'),
      })

      const result = await skill.execute(createTestContext())

      assert.equal(result.success, false)
      assert.equal(result.skillId, 'not-found-test')
      assert.equal(result.output, null)
      assert.ok(result.error)
      assert.equal(result.error.code, 'SCRIPT_SKILL_EXECUTION_ERROR')
      assert.equal(result.error.recoverable, true)
      // 错误详情中包含脚本路径和运行时信息
      assert.ok(result.error.details)
      const details = result.error.details as { scriptPath: string; runtime: string }
      assert.ok(details.scriptPath.includes('nonexistent.py'))
      assert.equal(details.runtime, 'python3')
    })
  })

  // ─── execute 脚本错误 ─────────────────────────────────

  describe('execute 脚本错误', () => {
    it('语法错误的脚本应返回 success=false', async () => {
      const scriptPath = await createTempScript(tempDir, 'syntax_error.py', `def broken(
  # 语法错误：缺少右括号
  print("hello"
`)

      const skill = new ScriptSkill({
        id: 'syntax-error-test',
        description: '语法错误测试',
        scriptPath,
      })

      const result = await skill.execute(createTestContext())

      assert.equal(result.success, false)
      assert.ok(result.error)
      assert.equal(result.error.code, 'SCRIPT_SKILL_EXECUTION_ERROR')
      assert.equal(result.error.recoverable, true)
    })

    it('运行时异常的脚本应返回 success=false', async () => {
      const scriptPath = await createTempScript(tempDir, 'runtime_error.py', `raise RuntimeError("intentional error")
`)

      const skill = new ScriptSkill({
        id: 'runtime-error-test',
        description: '运行时错误测试',
        scriptPath,
      })

      const result = await skill.execute(createTestContext())

      assert.equal(result.success, false)
      assert.ok(result.error)
      assert.equal(result.error.recoverable, true)
    })
  })

  // ─── execute 非 JSON 输出 ─────────────────────────────

  describe('execute 非 JSON 输出', () => {
    it('输出纯文本的脚本应返回 success=false', async () => {
      const scriptPath = await createTempScript(tempDir, 'plain_text.py', `import sys
sys.stdin.read()
print("This is not JSON")
`)

      const skill = new ScriptSkill({
        id: 'plain-text-test',
        description: '纯文本输出测试',
        scriptPath,
      })

      const result = await skill.execute(createTestContext())

      assert.equal(result.success, false)
      assert.ok(result.error)
      assert.ok(result.error.message.includes('JSON 解析失败'))
      assert.equal(result.error.recoverable, true)
    })

    it('输出为空的脚本应返回 success=false', async () => {
      const scriptPath = await createTempScript(tempDir, 'empty_output.py', `import sys
sys.stdin.read()
# 不输出任何内容
`)

      const skill = new ScriptSkill({
        id: 'empty-output-test',
        description: '空输出测试',
        scriptPath,
      })

      const result = await skill.execute(createTestContext())

      assert.equal(result.success, false)
      assert.ok(result.error)
      assert.ok(result.error.message.includes('输出为空'))
      assert.equal(result.error.recoverable, true)
    })
  })

  // ─── execute 上下文序列化 ─────────────────────────────

  describe('execute 上下文序列化', () => {
    it('SkillContext 应被正确序列化为 JSON 并通过 stdin 传递', async () => {
      const scriptPath = await createTempScript(tempDir, 'context_check.py', `import sys, json
data = json.loads(sys.stdin.read())
# 验证接收到的上下文字段
result = {
    "sessionId": data.get("sessionId"),
    "turnIndex": data.get("turnIndex"),
    "workingDirectory": data.get("workingDirectory"),
    "tools": data.get("tools"),
    "hasMessages": "messages" in data,
    "hasTokenUsage": "tokenUsage" in data,
    "hasModelConfig": "modelConfig" in data,
    "hasParams": "params" in data,
    "hasSecurityParams": "securityParams" in data,
    "customParam": data.get("params", {}).get("customParam"),
}
print(json.dumps(result))
`)

      const context = createTestContext({
        sessionId: 'ctx-session-42',
        turnIndex: 7,
        workingDirectory: '/custom/workspace',
        params: { customParam: 'hello' },
      })

      const skill = new ScriptSkill({
        id: 'context-serialize-test',
        description: '上下文序列化测试',
        scriptPath,
      })

      const result = await skill.execute(context)

      assert.equal(result.success, true)
      const output = result.output as Record<string, unknown>
      assert.equal(output.sessionId, 'ctx-session-42')
      assert.equal(output.turnIndex, 7)
      assert.equal(output.workingDirectory, '/custom/workspace')
      assert.deepEqual(output.tools, ['bash'])
      assert.equal(output.hasMessages, true)
      assert.equal(output.hasTokenUsage, true)
      assert.equal(output.hasModelConfig, true)
      assert.equal(output.hasParams, true)
      // P1-14 修复：securityParams 不再传递给子进程，防止安全配置泄露
      assert.equal(output.hasSecurityParams, false)
      assert.equal(output.customParam, 'hello')
    })

    it('tools 字段应只传递名称列表而非完整 ToolDefinition', async () => {
      const scriptPath = await createTempScript(tempDir, 'tools_check.py', `import sys, json
data = json.loads(sys.stdin.read())
tools = data.get("tools", [])
# 验证 tools 是字符串列表
result = {
    "toolsAreStrings": all(isinstance(t, str) for t in tools),
    "toolNames": tools,
}
print(json.dumps(result))
`)

      const context = createTestContext({
        tools: [
          { name: 'bash', description: 'Run bash', inputSchema: {} },
          { name: 'read', description: 'Read file', inputSchema: {} },
        ],
      })

      const skill = new ScriptSkill({
        id: 'tools-serialize-test',
        description: '工具序列化测试',
        scriptPath,
      })

      const result = await skill.execute(context)

      assert.equal(result.success, true)
      const output = result.output as Record<string, unknown>
      assert.equal(output.toolsAreStrings, true)
      assert.deepEqual(output.toolNames, ['bash', 'read'])
    })
  })
})