/**
 * VerificationAgentSkill 单元测试
 *
 * 测试内容：
 * - 基本属性（id, version, description）
 * - 步骤 1：读取原始任务
 * - 步骤 2：运行基线验证（自动 FAIL）
 * - 步骤 3：类型特定策略
 * - 步骤 4：执行系统
 * - 步骤 5：对抗性探测
 * - 步骤 6：检查已处理
 * - 步骤 7：PARTIAL 裁定
 * - 步骤 8：严格裁决
 * - 变更类型推断
 * - 分数计算
 * - 诊断接口
 * - 完整验证流程
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { MarkdownStrategySkill } from '../../src/skills/markdown-strategy-skill.js'
import { VerificationAgentSkill } from '../../src/skills/verification-agent-skill.js'
import type { VerificationAgentOutput, VerificationVerdict, ChangeType } from '../../src/skills/verification-agent-skill.js'
import type { SkillContext } from '../../src/types/context.js'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import * as path from 'node:path'
import * as os from 'node:os'

// ─── 辅助函数 ──────────────────────────────────────────────

/** 创建最小化的 SkillContext */
function createMockContext(overrides: Partial<SkillContext['params']> = {}): SkillContext {
  return {
    messages: [],
    tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    modelConfig: { model: 'test', maxTokens: 4096 },
    tools: [],
    workingDirectory: '/test',
    sessionId: 'test-session',
    turnIndex: 0,
    logger: { log: () => {}, getEvents: () => [] },
    params: { ...overrides },
  }
}

/** 创建临时目录并写入策略文件 */
async function createTempStrategiesDir(
  files: Record<string, string>,
): Promise<string> {
  const tmpDir = await mkdir(
    path.join(os.tmpdir()!, `verification-agent-test-${Date.now()}`),
    { recursive: true },
  ) as string
  for (const [name, content] of Object.entries(files)) {
    await writeFile(path.join(tmpDir, name), content, 'utf-8')
  }
  return tmpDir
}

/** 创建验证策略文件集 */
function createVerificationStrategyFiles(): Record<string, string> {
  return {
    'read-original-task.md': `# 阅读原始任务

## 来源
- 源码文件：src/tools/AgentTool/built-in/verificationAgent.ts

## 核心逻辑
验证者接收的输入和必须执行的首步

## 关键参数
- 原始任务描述  # 验证的目标
- 变更文件列表  # 验证的范围

## 失败模式
- 依赖摘要而非原始材料 → 可能遗漏关键需求
`,
    'run-baseline.md': `# 运行基线

## 来源
- 源码文件：src/tools/AgentTool/built-in/verificationAgent.ts

## 核心逻辑
1. 构建：运行项目构建 → 失败 = 自动 FAIL
2. 测试套件：运行完整测试 → 失败 = 自动 FAIL
3. 代码检查：eslint, tsc, mypy 等

## 关键参数
- 构建命令：从 CLAUDE.md / package.json / Makefile 获取
- 测试命令：从项目配置获取

## 失败模式
- 构建失败 → 自动 FAIL，无需继续
- 测试失败 → 自动 FAIL，无需继续
`,
    'type-specific.md': `# 类型特定策略

## 来源
- 源码文件：src/tools/AgentTool/built-in/verificationAgent.ts

## 核心逻辑
源码为每种变更类型定义了详细的验证策略

## 关键参数
- 变更类型分类  # 决定策略选择

## 失败模式
- 前端未检查浏览器自动化工具 → 可能错过可用能力
`,
    'exercise-system.md': `# 运行真实系统

## 来源
- 源码文件：src/tools/AgentTool/built-in/verificationAgent.ts

## 核心逻辑
验证者必须对抗的自我合理化模式

## 关键参数
- BASH_TOOL_NAME  # 可用于运行命令

## 失败模式
- 阅读代码代替运行 → 不是验证
`,
    'adversarial-probe.md': `# 对抗性探测

## 来源
- 源码文件：src/tools/AgentTool/built-in/verificationAgent.ts

## 核心逻辑
对抗性探测的种子列表

## 关键参数
- 并发测试目标：create-if-not-exists 路径

## 失败模式
- 仅运行快乐路径测试 → 未满足对抗性探测要求
`,
    'check-fail.md': `# 检查失败

## 来源
- 源码文件：src/tools/AgentTool/built-in/verificationAgent.ts

## 核心逻辑
FAIL 前的三重检查

## 关键参数
- CLAUDE.md / README 中的设计说明

## 失败模式
- 将有意设计报为 FAIL → 浪费修复时间
`,
    'partial-verdict.md': `# PARTIAL 裁定

## 来源
- 源码文件：src/tools/AgentTool/built-in/verificationAgent.ts

## 核心逻辑
PARTIAL 的使用条件

## 关键参数
- VERDICT 格式：字面字符串，无变体

## 失败模式
- 用 PARTIAL 隐藏犹豫 → 必须继续调查
`,
    'verdict-format.md': `# 裁定格式

## 来源
- 源码文件：src/tools/AgentTool/built-in/verificationAgent.ts

## 核心逻辑
严格的输出格式合约

## 关键参数
- Check 标题：验证内容描述
- VERDICT: 字面字符串

## 失败模式
- 格式变体 → 解析失败
`,
  }
}

/** 创建并初始化 VerificationAgentSkill */
async function createVerificationSkill(
  strategyFiles?: Record<string, string>,
): Promise<{ skill: VerificationAgentSkill; tmpDir: string }> {
  const files = strategyFiles ?? createVerificationStrategyFiles()
  const tmpDir = await createTempStrategiesDir(files)

  const strategyLoader = new MarkdownStrategySkill({
    id: 'verification-agent',
    description: '验证智能体策略',
    strategiesDir: tmpDir,
    type: 'rules',
    sectionOrder: [
      'read-original-task',
      'run-baseline',
      'type-specific',
      'exercise-system',
      'adversarial-probe',
      'check-fail',
      'partial-verdict',
      'verdict-format',
    ],
  })

  await strategyLoader.loadStrategies(process.cwd())
  const skill = new VerificationAgentSkill(strategyLoader)

  return { skill, tmpDir }
}

// ─── 测试 ──────────────────────────────────────────────────

describe('VerificationAgentSkill', () => {

  // ─── 基本属性 ──────────────────────────────────────────

  describe('基本属性', () => {
    it('应有正确的 id', async () => {
      const { skill, tmpDir } = await createVerificationSkill()
      void tmpDir
      assert.equal(skill.id, 'verification-agent')
    })

    it('应有正确的 version', async () => {
      const { skill, tmpDir } = await createVerificationSkill()
      void tmpDir
      assert.equal(skill.version, 1)
    })

    it('应有描述', async () => {
      const { skill, tmpDir } = await createVerificationSkill()
      void tmpDir
      assert.ok(skill.description.length > 0)
      assert.ok(skill.description.includes('验证智能体'))
    })
  })

  // ─── 完整验证流程 ──────────────────────────────────────

  describe('完整验证流程', () => {
    it('缺少任务描述时应 FAIL', async () => {
      const { skill, tmpDir } = await createVerificationSkill()
      void tmpDir

      const context = createMockContext({
        changedFiles: ['src/app.ts'],
      })

      const result = await skill.execute(context)
      assert.equal(result.success, false)
      assert.equal(result.skillId, 'verification-agent')

      const output = result.output as VerificationAgentOutput
      assert.equal(output.verdict, 'FAIL')
      assert.equal(output.score, 0)
      assert.ok(output.failures.length > 0)
      assert.ok(output.failures.some(f => f.includes('任务描述')))
    })

    it('缺少变更文件时应包含 partials', async () => {
      const { skill, tmpDir } = await createVerificationSkill()
      void tmpDir

      const context = createMockContext({
        taskDescription: '实现用户登录功能',
      })

      const result = await skill.execute(context)
      const output = result.output as VerificationAgentOutput
      assert.ok(output.partials.some(p => p.includes('变更文件')))
    })

    it('有完整参数时应完成所有步骤', async () => {
      const { skill, tmpDir } = await createVerificationSkill()
      void tmpDir

      // 不提供 buildCommand/testCommand/lintCommand 以避免实际命令执行失败导致 autoFail
      // 这些命令的缺失会记录 partials 但不会阻止后续步骤执行
      const context = createMockContext({
        taskDescription: '实现用户登录功能',
        changedFiles: ['src/auth.ts', 'src/routes/login.ts'],
        changeType: 'backend-api' as ChangeType,
      })

      const result = await skill.execute(context)
      assert.equal(result.skillId, 'verification-agent')

      const output = result.output as VerificationAgentOutput
      // 应有所有 8 个策略步骤
      assert.equal(output.appliedStrategies.length, 8)
      assert.ok(output.appliedStrategies.includes('read-original-task'))
      assert.ok(output.appliedStrategies.includes('run-baseline'))
      assert.ok(output.appliedStrategies.includes('type-specific'))
      assert.ok(output.appliedStrategies.includes('exercise-system'))
      assert.ok(output.appliedStrategies.includes('adversarial-probe'))
      assert.ok(output.appliedStrategies.includes('check-fail'))
      assert.ok(output.appliedStrategies.includes('partial-verdict'))
      assert.ok(output.appliedStrategies.includes('verdict-format'))
    })

    it('应有正确的输出结构', async () => {
      const { skill, tmpDir } = await createVerificationSkill()
      void tmpDir

      const context = createMockContext({
        taskDescription: '修复登录 bug',
        changedFiles: ['src/auth.ts'],
      })

      const result = await skill.execute(context)
      const output = result.output as VerificationAgentOutput

      assert.ok('verdict' in output)
      assert.ok('score' in output)
      assert.ok('evidence' in output)
      assert.ok('failures' in output)
      assert.ok('partials' in output)
      assert.ok('duration' in output)
      assert.ok('appliedStrategies' in output)
      assert.ok('changeType' in output)
      assert.ok(typeof output.verdict === 'string')
      assert.ok(typeof output.score === 'number')
      assert.ok(Array.isArray(output.evidence))
      assert.ok(Array.isArray(output.failures))
      assert.ok(Array.isArray(output.partials))
      assert.ok(typeof output.duration === 'number')
    })
  })

  // ─── 裁决逻辑 ──────────────────────────────────────────

  describe('裁决逻辑', () => {
    it('有失败项时应为 FAIL', async () => {
      const { skill, tmpDir } = await createVerificationSkill()
      void tmpDir

      // 缺少 taskDescription 会产生失败
      const context = createMockContext({
        changedFiles: ['src/app.ts'],
      })

      const result = await skill.execute(context)
      const output = result.output as VerificationAgentOutput
      assert.equal(output.verdict, 'FAIL')
    })

    it('无命令证据时应为 PARTIAL', async () => {
      const { skill, tmpDir } = await createVerificationSkill()
      void tmpDir

      // 有参数但无实际命令执行
      const context = createMockContext({
        taskDescription: '实现功能',
        changedFiles: ['src/app.ts'],
      })

      const result = await skill.execute(context)
      const output = result.output as VerificationAgentOutput
      // 无命令证据时不能给 PASS
      assert.ok(output.verdict !== 'PASS')
    })

    it('裁决应为 PASS/FAIL/PARTIAL 之一', async () => {
      const { skill, tmpDir } = await createVerificationSkill()
      void tmpDir

      const context = createMockContext({
        taskDescription: '实现功能',
        changedFiles: ['src/app.ts'],
      })

      const result = await skill.execute(context)
      const output = result.output as VerificationAgentOutput
      assert.ok(['PASS', 'FAIL', 'PARTIAL'].includes(output.verdict))
    })
  })

  // ─── 变更类型推断 ──────────────────────────────────────

  describe('变更类型推断', () => {
    it('前端文件应推断为 frontend', async () => {
      const { skill, tmpDir } = await createVerificationSkill()
      void tmpDir

      const context = createMockContext({
        taskDescription: '添加登录页面',
        changedFiles: ['src/Login.tsx', 'src/styles.css'],
      })

      const result = await skill.execute(context)
      const output = result.output as VerificationAgentOutput
      assert.equal(output.changeType, 'frontend')
    })

    it('API 文件应推断为 backend-api', async () => {
      const { skill, tmpDir } = await createVerificationSkill()
      void tmpDir

      const context = createMockContext({
        taskDescription: '添加用户 API',
        changedFiles: ['src/api/users.py', 'src/routes/auth.py'],
      })

      const result = await skill.execute(context)
      const output = result.output as VerificationAgentOutput
      assert.equal(output.changeType, 'backend-api')
    })

    it('迁移文件应推断为 database-migration', async () => {
      const { skill, tmpDir } = await createVerificationSkill()
      void tmpDir

      const context = createMockContext({
        taskDescription: '添加用户表迁移',
        changedFiles: ['src/migrations/001_create_users.sql'],
      })

      const result = await skill.execute(context)
      const output = result.output as VerificationAgentOutput
      assert.equal(output.changeType, 'database-migration')
    })

    it('空文件列表应推断为 generic', async () => {
      const { skill, tmpDir } = await createVerificationSkill()
      void tmpDir

      const context = createMockContext({
        taskDescription: '实现功能',
        changedFiles: [],
      })

      const result = await skill.execute(context)
      const output = result.output as VerificationAgentOutput
      assert.equal(output.changeType, 'generic')
    })

    it('显式指定 changeType 应优先使用', async () => {
      const { skill, tmpDir } = await createVerificationSkill()
      void tmpDir

      const context = createMockContext({
        taskDescription: '修复登录 bug',
        changedFiles: ['src/auth.ts'],
        changeType: 'bug-fix' as ChangeType,
      })

      const result = await skill.execute(context)
      const output = result.output as VerificationAgentOutput
      assert.equal(output.changeType, 'bug-fix')
    })
  })

  // ─── 证据收集 ──────────────────────────────────────────

  describe('证据收集', () => {
    it('每条证据应有 check, passed, commandRun, output, strategySource', async () => {
      const { skill, tmpDir } = await createVerificationSkill()
      void tmpDir

      const context = createMockContext({
        taskDescription: '实现功能',
        changedFiles: ['src/app.ts'],
      })

      const result = await skill.execute(context)
      const output = result.output as VerificationAgentOutput

      for (const e of output.evidence) {
        assert.ok('check' in e, `证据缺少 check 字段`)
        assert.ok('passed' in e, `证据缺少 passed 字段`)
        assert.ok('commandRun' in e, `证据缺少 commandRun 字段`)
        assert.ok('output' in e, `证据缺少 output 字段`)
        assert.ok('strategySource' in e, `证据缺少 strategySource 字段`)
        assert.ok(typeof e.check === 'string')
        assert.ok(typeof e.passed === 'boolean')
        assert.ok(typeof e.commandRun === 'string')
        assert.ok(typeof e.output === 'string')
        assert.ok(typeof e.strategySource === 'string')
      }
    })

    it('证据应覆盖所有策略步骤', async () => {
      const { skill, tmpDir } = await createVerificationSkill()
      void tmpDir

      // 不提供 buildCommand/testCommand 以避免实际命令执行失败导致 autoFail 提前返回
      const context = createMockContext({
        taskDescription: '实现功能',
        changedFiles: ['src/app.ts'],
      })

      const result = await skill.execute(context)
      const output = result.output as VerificationAgentOutput

      const sources = new Set(output.evidence.map(e => e.strategySource))
      assert.ok(sources.has('read-original-task'))
      assert.ok(sources.has('run-baseline'))
      assert.ok(sources.has('type-specific'))
      assert.ok(sources.has('exercise-system'))
      assert.ok(sources.has('adversarial-probe'))
    })
  })

  // ─── 基线验证 ──────────────────────────────────────────

  describe('基线验证', () => {
    it('跳过基线时应记录 partials', async () => {
      const { skill, tmpDir } = await createVerificationSkill()
      void tmpDir

      const context = createMockContext({
        taskDescription: '实现功能',
        changedFiles: ['src/app.ts'],
        skipBaseline: true,
      })

      const result = await skill.execute(context)
      const output = result.output as VerificationAgentOutput
      assert.ok(output.partials.some(p => p.includes('基线验证被跳过')))
    })

    it('未提供构建命令时应记录 partials', async () => {
      const { skill, tmpDir } = await createVerificationSkill()
      void tmpDir

      const context = createMockContext({
        taskDescription: '实现功能',
        changedFiles: ['src/app.ts'],
      })

      const result = await skill.execute(context)
      const output = result.output as VerificationAgentOutput
      assert.ok(output.partials.some(p => p.includes('未提供构建命令')))
    })
  })

  // ─── 对抗性探测 ────────────────────────────────────────

  describe('对抗性探测', () => {
    it('backend-api 应选择全部 4 种探测', async () => {
      const { skill, tmpDir } = await createVerificationSkill()
      void tmpDir

      const context = createMockContext({
        taskDescription: '实现用户 API',
        changedFiles: ['src/api/users.py'],
        changeType: 'backend-api' as ChangeType,
      })

      const result = await skill.execute(context)
      const output = result.output as VerificationAgentOutput

      const adversarialEvidence = output.evidence.filter(
        e => e.strategySource === 'adversarial-probe',
      )
      assert.ok(adversarialEvidence.length >= 4)
    })

    it('frontend 应选择边界值探测', async () => {
      const { skill, tmpDir } = await createVerificationSkill()
      void tmpDir

      const context = createMockContext({
        taskDescription: '添加登录页面',
        changedFiles: ['src/Login.tsx'],
        changeType: 'frontend' as ChangeType,
      })

      const result = await skill.execute(context)
      const output = result.output as VerificationAgentOutput

      const adversarialEvidence = output.evidence.filter(
        e => e.strategySource === 'adversarial-probe',
      )
      assert.ok(adversarialEvidence.length >= 1)
      assert.ok(adversarialEvidence.some(e => e.check.includes('边界值')))
    })
  })

  // ─── 分数计算 ──────────────────────────────────────────

  describe('分数计算', () => {
    it('FAIL 时分数应为 0', async () => {
      const { skill, tmpDir } = await createVerificationSkill()
      void tmpDir

      const context = createMockContext({
        // 不提供 taskDescription → FAIL
        changedFiles: ['src/app.ts'],
      })

      const result = await skill.execute(context)
      const output = result.output as VerificationAgentOutput
      assert.equal(output.verdict, 'FAIL')
      assert.equal(output.score, 0)
    })

    it('分数应在 0-1 范围内', async () => {
      const { skill, tmpDir } = await createVerificationSkill()
      void tmpDir

      const context = createMockContext({
        taskDescription: '实现功能',
        changedFiles: ['src/app.ts'],
        buildCommand: 'npm run build',
      })

      const result = await skill.execute(context)
      const output = result.output as VerificationAgentOutput
      assert.ok(output.score >= 0)
      assert.ok(output.score <= 1)
    })
  })

  // ─── 诊断接口 ──────────────────────────────────────────

  describe('诊断接口', () => {
    it('diagnose 应为非 verification-agent 的失败返回 null', async () => {
      const { skill, tmpDir } = await createVerificationSkill()
      void tmpDir

      const result = skill.diagnose!({
        sessionId: 'test',
        turnIndex: 0,
        skillId: 'compression' as any,
        failure: 'test failure',
        input: null,
        output: null,
        events: [],
        attribution: { type: 'execution-lapse', confidence: 0, reasoning: '', feedbackSignal: {} as any, evidence: [] },
      })

      assert.equal(result, null)
    })

    it('diagnose 应为 verification-agent 的失败返回诊断', async () => {
      const { skill, tmpDir } = await createVerificationSkill()
      void tmpDir

      const result = skill.diagnose!({
        sessionId: 'test',
        turnIndex: 0,
        skillId: 'verification-agent',
        failure: '构建失败',
        input: null,
        output: null,
        events: [],
        attribution: { type: 'execution-lapse', confidence: 0, reasoning: '', feedbackSignal: {} as any, evidence: [] },
      })

      assert.ok(result !== null)
      assert.equal(result.skillId, 'verification-agent')
      assert.ok(result.problem.length > 0)
      assert.ok(result.suggestedFix.length > 0)
    })
  })

  // ─── 错误处理 ──────────────────────────────────────────

  describe('错误处理', () => {
    it('策略加载失败时应返回错误结果', async () => {
      // 创建一个没有策略文件的空目录
      const emptyDir = await createTempStrategiesDir({})
      void emptyDir

      const strategyLoader = new MarkdownStrategySkill({
        id: 'verification-agent',
        description: '验证智能体策略',
        strategiesDir: emptyDir,
        type: 'rules',
      })

      await strategyLoader.loadStrategies(process.cwd())
      const skill = new VerificationAgentSkill(strategyLoader)

      const context = createMockContext({
        taskDescription: '实现功能',
        changedFiles: ['src/app.ts'],
      })

      const result = await skill.execute(context)
      // 空策略文件不应崩溃，但结果可能不完整
      assert.equal(result.skillId, 'verification-agent')
    })
  })

  // ─── 持续时间 ──────────────────────────────────────────

  describe('持续时间', () => {
    it('应记录执行耗时', async () => {
      const { skill, tmpDir } = await createVerificationSkill()
      void tmpDir

      const context = createMockContext({
        taskDescription: '实现功能',
        changedFiles: ['src/app.ts'],
      })

      const result = await skill.execute(context)
      assert.ok(result.duration >= 0)

      const output = result.output as VerificationAgentOutput
      assert.ok(output.duration >= 0)
    })
  })
})