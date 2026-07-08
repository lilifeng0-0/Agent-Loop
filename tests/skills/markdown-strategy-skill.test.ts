/**
 * MarkdownStrategySkill 单元测试
 *
 * 测试内容：
 * - Markdown 解析（提示词策略和规则策略）
 * - 变量插值（简单变量和点分路径变量）
 * - 条件求值（各种条件格式）
 * - Feature Gate 检查
 * - execute() 方法（提示词策略和规则策略）
 * - 策略文件加载
 * - 段落组装顺序
 * - 静态区判断
 */

import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { MarkdownStrategySkill } from '../../src/skills/markdown-strategy-skill.js'
import type {
  MarkdownStrategyConfig,
  ParsedStrategy,
} from '../../src/skills/markdown-strategy-skill.js'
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
  files: Record<string, string>
): Promise<string> {
  const tmpDir = await mkdir(path.join(os.tmpdir()!, `md-strategy-test-${Date.now()}`), { recursive: true }) as string
  for (const [name, content] of Object.entries(files)) {
    await writeFile(path.join(tmpDir, name), content, 'utf-8')
  }
  return tmpDir
}

// ─── 测试用 Markdown 内容 ──────────────────────────────────

const PROMPT_STRATEGY_MD = `# Intro Section

## 来源
- 源码文件：src/constants/prompts.ts
- 源函数：getSimpleIntroSection()
- 缓存区域：静态区

## 提示词原文

You are an interactive agent that helps users \${TASK_TYPE}.
IMPORTANT: You must NEVER generate or guess URLs.
\${CYBER_RISK_INSTRUCTION}

## 变量说明
- \`\${TASK_TYPE}\`：任务类型描述
- \`\${CYBER_RISK_INSTRUCTION}\`：安全风险指令

## 条件分支
- **ant 版本**：\`userType === 'ant'\` → 显示 ant-only 内容
- **外部版本**：\`userType !== 'ant'\` → 不包含 ant-only 指令

## Feature Gate
- 无

## 设计意图
- 定义智能体身份和安全边界
- 限制 URL 生成行为

## 失败模式
- 安全指令未注入 → 智能体可能执行危险操作
- 变量未替换 → 提示词中出现原始占位符
`

const RULES_STRATEGY_MD = `# 解析工具身份

## 来源
- 源码文件：src/services/tools/toolExecution.ts
- 关键函数：runToolUse()

## 核心逻辑
工具身份解析是管道的第一步：
1. 通过 findToolByName() 在可用工具列表中查找
2. 未找到时检查别名回退

## 关键参数
- toolUse.name: string  # 工具调用名称
- toolUseContext.options.tools  # 可用工具列表

## 失败模式
- 工具未找到且无别名匹配 → 返回 No such tool available 错误
- MCP 服务器未连接 → mcpServerType 返回 undefined
`

const FEATURE_GATED_MD = `# Gated Section

## 来源
- 源码文件：src/constants/prompts.ts

## 提示词原文

This section is gated by a feature flag.

## Feature Gate
- outputStyleConfig.keepCodingInstructions：当此值为 false 时跳过

## 设计意图
- 测试 Feature Gate 功能
`

const CONDITIONAL_MD = `# Conditional Section

## 来源
- 源码文件：src/test.ts

## 提示词原文

Conditional content here.

## 条件分支
- **有 outputStyleConfig**：有 outputStyleConfig → 显示配置化内容
- **无 outputStyleConfig**：无 outputStyleConfig → 显示默认内容

## Feature Gate
- 无
`

// ─── Markdown 解析测试 ─────────────────────────────────────

describe('MarkdownStrategySkill - parseMarkdown', () => {
  let skill: MarkdownStrategySkill

  beforeEach(() => {
    const config: MarkdownStrategyConfig = {
      id: 'system-prompt',
      description: '测试',
      strategiesDir: './test-strategies',
      type: 'prompt',
    }
    skill = new MarkdownStrategySkill(config)
  })

  it('应正确解析提示词策略文件', () => {
    const result = skill.parseMarkdown(PROMPT_STRATEGY_MD, 'section-intro.md')

    assert.equal(result.title, 'Intro Section')
    assert.equal(result.fileName, 'section-intro.md')
    assert.ok(result.promptContent.includes('You are an interactive agent'))
    assert.ok(result.promptContent.includes('${TASK_TYPE}'))
    assert.ok(result.promptContent.includes('${CYBER_RISK_INSTRUCTION}'))
    assert.equal(result.source.length, 3)
    assert.ok(result.source[2].includes('静态区'))
    assert.equal(result.variables.size, 2)
    assert.equal(result.variables.get('TASK_TYPE'), '任务类型描述')
    assert.equal(result.variables.get('CYBER_RISK_INSTRUCTION'), '安全风险指令')
    assert.equal(result.conditions.length, 2)
    assert.equal(result.conditions[0].condition, "userType === 'ant'")
    assert.equal(result.conditions[0].content, '显示 ant-only 内容')
    assert.equal(result.featureGates.length, 0)
    assert.equal(result.designIntent.length, 2)
    assert.equal(result.failureModes.length, 2)
  })

  it('应正确解析规则策略文件', () => {
    const result = skill.parseMarkdown(RULES_STRATEGY_MD, 'resolve-tool.md')

    assert.equal(result.title, '解析工具身份')
    assert.equal(result.fileName, 'resolve-tool.md')
    assert.ok(result.coreLogic.includes('工具身份解析是管道的第一步'))
    assert.equal(result.promptContent, '')
    assert.equal(result.parameters.size, 2)
    assert.ok(result.parameters.has('toolUse.name'))
    assert.equal(result.parameters.get('toolUse.name')?.value, 'string')
    assert.equal(result.parameters.get('toolUse.name')?.comment, '工具调用名称')
    // toolUseContext.options.tools 格式：无冒号分隔的值，只有注释
    assert.ok(result.parameters.has('toolUseContext.options.tools'))
    assert.equal(result.parameters.get('toolUseContext.options.tools')?.value, '')
    assert.equal(result.parameters.get('toolUseContext.options.tools')?.comment, '可用工具列表')
    assert.equal(result.failureModes.length, 2)
  })

  it('应正确解析 Feature Gate', () => {
    const result = skill.parseMarkdown(FEATURE_GATED_MD, 'gated.md')

    assert.equal(result.featureGates.length, 1)
    assert.equal(result.featureGates[0], 'outputStyleConfig.keepCodingInstructions')
  })

  it('应正确解析条件分支', () => {
    const result = skill.parseMarkdown(CONDITIONAL_MD, 'conditional.md')

    assert.equal(result.conditions.length, 2)
    assert.equal(result.conditions[0].condition, '有 outputStyleConfig')
    assert.equal(result.conditions[0].content, '显示配置化内容')
    assert.equal(result.conditions[1].condition, '无 outputStyleConfig')
    assert.equal(result.conditions[1].content, '显示默认内容')
  })

  it('应处理空 markdown 文件', () => {
    const result = skill.parseMarkdown('', 'empty.md')

    assert.equal(result.title, '')
    assert.equal(result.fileName, 'empty.md')
    assert.equal(result.promptContent, '')
    assert.equal(result.coreLogic, '')
    assert.equal(result.variables.size, 0)
    assert.equal(result.conditions.length, 0)
    assert.equal(result.featureGates.length, 0)
    assert.equal(result.parameters.size, 0)
    assert.equal(result.failureModes.length, 0)
  })

  it('应处理只有标题的文件', () => {
    const md = '# Only Title\n'
    const result = skill.parseMarkdown(md, 'title-only.md')

    assert.equal(result.title, 'Only Title')
    assert.equal(result.promptContent, '')
  })

  it('应处理变量说明的多种格式', () => {
    const md = `# Test

## 变量说明
- \`\${VAR1}\`：变量1描述
- \${VAR2}: 变量2描述
- \`\${VAR3}\`：变量3描述
`
    const result = skill.parseMarkdown(md, 'vars.md')

    assert.equal(result.variables.size, 3)
    assert.equal(result.variables.get('VAR1'), '变量1描述')
    assert.equal(result.variables.get('VAR2'), '变量2描述')
    assert.equal(result.variables.get('VAR3'), '变量3描述')
  })

  it('应处理关键参数的多种格式', () => {
    const md = `# Test

## 关键参数
- toolUse.name: string  # 工具调用名称
- maxRetries: 3  # 最大重试次数
- simpleKey: value
`
    const result = skill.parseMarkdown(md, 'params.md')

    assert.equal(result.parameters.size, 3)
    assert.equal(result.parameters.get('toolUse.name')?.value, 'string')
    assert.equal(result.parameters.get('toolUse.name')?.comment, '工具调用名称')
    assert.equal(result.parameters.get('maxRetries')?.value, '3')
    assert.equal(result.parameters.get('maxRetries')?.comment, '最大重试次数')
    assert.equal(result.parameters.get('simpleKey')?.value, 'value')
    assert.equal(result.parameters.get('simpleKey')?.comment, '')
  })
})

// ─── 变量插值测试 ─────────────────────────────────────────

describe('MarkdownStrategySkill - renderTemplate', () => {
  let skill: MarkdownStrategySkill

  beforeEach(() => {
    const config: MarkdownStrategyConfig = {
      id: 'system-prompt',
      description: '测试',
      strategiesDir: './test',
      type: 'prompt',
    }
    skill = new MarkdownStrategySkill(config)
  })

  it('应替换简单变量', () => {
    const template = 'Hello ${NAME}, welcome to ${PLACE}!'
    const result = skill.renderTemplate(template, { NAME: 'World', PLACE: 'skill-canvas' })
    assert.equal(result, 'Hello World, welcome to skill-canvas!')
  })

  it('未匹配的变量保持原样', () => {
    const template = 'Hello ${NAME}, ${UNKNOWN} is missing'
    const result = skill.renderTemplate(template, { NAME: 'World' })
    assert.equal(result, 'Hello World, ${UNKNOWN} is missing')
  })

  it('空变量映射时保持所有占位符', () => {
    const template = 'No ${VAR1} and ${VAR2}'
    const result = skill.renderTemplate(template, {})
    assert.equal(result, 'No ${VAR1} and ${VAR2}')
  })

  it('应支持点分路径变量插值', () => {
    const template = 'Report at ${MACRO.ISSUES_EXPLAINER} please'
    const result = skill.renderTemplateDeep(template, { 'MACRO.ISSUES_EXPLAINER': 'https://github.com/test' })
    assert.equal(result, 'Report at https://github.com/test please')
  })

  it('renderTemplateDeep 也支持简单变量', () => {
    const template = 'Hello ${NAME} and ${MACRO.PATH}'
    const result = skill.renderTemplateDeep(template, { NAME: 'World', 'MACRO.PATH': '/test' })
    assert.equal(result, 'Hello World and /test')
  })
})

// ─── 条件求值测试 ─────────────────────────────────────────

describe('MarkdownStrategySkill - evaluateCondition', () => {
  let skill: MarkdownStrategySkill

  beforeEach(() => {
    const config: MarkdownStrategyConfig = {
      id: 'system-prompt',
      description: '测试',
      strategiesDir: './test',
      type: 'prompt',
    }
    skill = new MarkdownStrategySkill(config)
  })

  it('应正确求值 "有 XXX" 条件', () => {
    const ctx = createMockContext({ outputStyleConfig: { style: 'default' } })
    assert.equal(skill.evaluateCondition('有 outputStyleConfig', ctx), true)
  })

  it('应在参数缺失时对 "有 XXX" 返回 false', () => {
    const ctx = createMockContext({})
    assert.equal(skill.evaluateCondition('有 outputStyleConfig', ctx), false)
  })

  it('应正确求值 "无 XXX" 条件', () => {
    const ctx = createMockContext({})
    assert.equal(skill.evaluateCondition('无 outputStyleConfig', ctx), true)
  })

  it('应在参数存在时对 "无 XXX" 返回 false', () => {
    const ctx = createMockContext({ outputStyleConfig: { style: 'default' } })
    assert.equal(skill.evaluateCondition('无 outputStyleConfig', ctx), false)
  })

  it('应正确求值 userType === "ant" 条件', () => {
    const ctx1 = createMockContext({ userType: 'ant' })
    assert.equal(skill.evaluateCondition("userType === 'ant'", ctx1), true)

    const ctx2 = createMockContext({ userType: 'external' })
    assert.equal(skill.evaluateCondition("userType === 'ant'", ctx2), false)
  })

  it('应正确求值 process.env.USER_TYPE === "ant" 条件', () => {
    const ctx = createMockContext({ USER_TYPE: 'ant' })
    assert.equal(skill.evaluateCondition("process.env.USER_TYPE === 'ant'", ctx), true)
  })

  it('应正确求值 feature.FLAG 条件', () => {
    const ctx = createMockContext({ feature: { VERIFICATION_AGENT: true } })
    assert.equal(skill.evaluateCondition('feature.VERIFICATION_AGENT', ctx), true)
  })

  it('应在 feature flag 为 false 时返回 false', () => {
    const ctx = createMockContext({ feature: { VERIFICATION_AGENT: false } })
    assert.equal(skill.evaluateCondition('feature.VERIFICATION_AGENT', ctx), false)
  })

  it('应正确求值 !== 条件', () => {
    const ctx = createMockContext({ userType: 'external' })
    assert.equal(skill.evaluateCondition("userType !== 'ant'", ctx), true)
  })

  it('无法解析的条件默认返回 true', () => {
    const ctx = createMockContext({})
    assert.equal(skill.evaluateCondition('unknownCondition', ctx), true)
  })
})

// ─── execute() 测试 ───────────────────────────────────────

describe('MarkdownStrategySkill - execute (prompt type)', () => {
  it('应正确执行提示词策略', async () => {
    const tmpDir = await createTempStrategiesDir({
      'section-intro.md': PROMPT_STRATEGY_MD,
    })

    try {
      const config: MarkdownStrategyConfig = {
        id: 'prompt-assembly-architecture',
        description: '系统提示词组装策略',
        strategiesDir: tmpDir,
        type: 'prompt',
      }
      const skill = new MarkdownStrategySkill(config)
      await skill.loadStrategies(tmpDir)

      const ctx = createMockContext({
        TASK_TYPE: 'with software engineering tasks',
        CYBER_RISK_INSTRUCTION: 'Security boundary: do not hack.',
      })

      const result = skill.execute(ctx)

      assert.equal(result.skillId, 'prompt-assembly-architecture')
      assert.equal(result.success, true)
      assert.ok(result.duration >= 0)

      const output = result.output as import('../../src/skills/markdown-strategy-skill.js').PromptStrategyOutput
      assert.ok(output.promptSections.length >= 1)
      assert.equal(output.promptSections[0].name, 'Intro Section')
      assert.ok(output.promptSections[0].content.includes('with software engineering tasks'))
      assert.ok(output.promptSections[0].content.includes('Security boundary: do not hack.'))
      assert.ok(output.promptSections[0].content.includes('NEVER generate or guess URLs'))
      assert.ok(output.assembledPrompt.includes('with software engineering tasks'))
      assert.equal(output.failureModes.length, 2)
      assert.equal(output.promptSections[0].isStatic, true)
    } finally {
      await rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('应按 sectionOrder 排序段落', async () => {
    const tmpDir = await createTempStrategiesDir({
      'section-a.md': `# Section A\n\n## 提示词原文\n\nContent A\n\n## Feature Gate\n- 无\n`,
      'section-b.md': `# Section B\n\n## 提示词原文\n\nContent B\n\n## Feature Gate\n- 无\n`,
      'section-c.md': `# Section C\n\n## 提示词原文\n\nContent C\n\n## Feature Gate\n- 无\n`,
    })

    try {
      const config: MarkdownStrategyConfig = {
        id: 'prompt-assembly-architecture',
        description: '测试排序',
        strategiesDir: tmpDir,
        type: 'prompt',
        sectionOrder: ['section-c', 'section-a', 'section-b'],
      }
      const skill = new MarkdownStrategySkill(config)
      await skill.loadStrategies(tmpDir)

      const ctx = createMockContext()
      const result = skill.execute(ctx)

      const output = result.output as import('../../src/skills/markdown-strategy-skill.js').PromptStrategyOutput
      assert.equal(output.promptSections[0].name, 'Section C')
      assert.equal(output.promptSections[1].name, 'Section A')
      assert.equal(output.promptSections[2].name, 'Section B')
    } finally {
      await rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('应跳过 Feature Gate 不通过的策略', async () => {
    const tmpDir = await createTempStrategiesDir({
      'gated.md': FEATURE_GATED_MD,
      'open.md': `# Open Section\n\n## 提示词原文\n\nOpen content\n\n## Feature Gate\n- 无\n`,
    })

    try {
      const config: MarkdownStrategyConfig = {
        id: 'prompt-assembly-architecture',
        description: '测试 Feature Gate',
        strategiesDir: tmpDir,
        type: 'prompt',
      }
      const skill = new MarkdownStrategySkill(config)
      await skill.loadStrategies(tmpDir)

      // keepCodingInstructions = false → Gate 不通过
      const ctx = createMockContext({
        outputStyleConfig: { keepCodingInstructions: false },
      })
      const result = skill.execute(ctx)

      const output = result.output as import('../../src/skills/markdown-strategy-skill.js').PromptStrategyOutput
      assert.equal(output.promptSections.length, 1)
      assert.equal(output.promptSections[0].name, 'Open Section')
    } finally {
      await rm(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('MarkdownStrategySkill - execute (rules type)', () => {
  it('应正确执行规则策略', async () => {
    const tmpDir = await createTempStrategiesDir({
      'resolve-tool.md': RULES_STRATEGY_MD,
    })

    try {
      const config: MarkdownStrategyConfig = {
        id: 'tool-runtime-pipeline',
        description: '工具运行时管道',
        strategiesDir: tmpDir,
        type: 'rules',
      }
      const skill = new MarkdownStrategySkill(config)
      await skill.loadStrategies(tmpDir)

      const ctx = createMockContext()
      const result = skill.execute(ctx)

      assert.equal(result.skillId, 'tool-runtime-pipeline')
      assert.equal(result.success, true)

      const output = result.output as import('../../src/skills/markdown-strategy-skill.js').RulesStrategyOutput
      assert.equal(output.rules.length, 1)
      assert.equal(output.rules[0].name, '解析工具身份')
      assert.ok(output.rules[0].logic.includes('工具身份解析是管道的第一步'))
      assert.equal(output.parameters['toolUse.name']?.value, 'string')
      assert.equal(output.failureModes.length, 2)
    } finally {
      await rm(tmpDir, { recursive: true, force: true })
    }
  })
})

// ─── loadStrategies 测试 ──────────────────────────────────

describe('MarkdownStrategySkill - loadStrategies', () => {
  it('应加载目录下所有 .md 文件', async () => {
    const tmpDir = await createTempStrategiesDir({
      'strategy-a.md': `# A\n\n## 提示词原文\n\nContent A\n`,
      'strategy-b.md': `# B\n\n## 提示词原文\n\nContent B\n`,
      'not-a-strategy.txt': 'This should be ignored',
    })

    try {
      const config: MarkdownStrategyConfig = {
        id: 'system-prompt',
        description: '测试',
        strategiesDir: tmpDir,
        type: 'prompt',
      }
      const skill = new MarkdownStrategySkill(config)
      await skill.loadStrategies(tmpDir)

      const parsed = skill.getParsedStrategies()
      assert.equal(parsed.size, 2)
      assert.ok(parsed.has('strategy-a.md'))
      assert.ok(parsed.has('strategy-b.md'))
      assert.ok(!parsed.has('not-a-strategy.txt'))
    } finally {
      await rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('不存在的目录应抛出错误', async () => {
    const config: MarkdownStrategyConfig = {
      id: 'system-prompt',
      description: '测试',
      strategiesDir: '/nonexistent/path',
      type: 'prompt',
    }
    const skill = new MarkdownStrategySkill(config)

    await assert.rejects(
      async () => skill.loadStrategies('/nonexistent/path'),
      /无法读取策略目录/
    )
  })

  it('应支持相对路径', async () => {
    const tmpDir = await createTempStrategiesDir({
      'test.md': `# Test\n\n## 提示词原文\n\nHello\n`,
    })

    try {
      const config: MarkdownStrategyConfig = {
        id: 'system-prompt',
        description: '测试',
        strategiesDir: path.basename(tmpDir),
        type: 'prompt',
      }
      const skill = new MarkdownStrategySkill(config)
      await skill.loadStrategies(path.dirname(tmpDir))

      const parsed = skill.getParsedStrategies()
      assert.equal(parsed.size, 1)
    } finally {
      await rm(tmpDir, { recursive: true, force: true })
    }
  })
})

// ─── 静态区判断测试 ───────────────────────────────────────

describe('MarkdownStrategySkill - 静态区判断', () => {
  it('应根据来源信息中的缓存区域判断静态区', async () => {
    const tmpDir = await createTempStrategiesDir({
      'static.md': `# Static Section\n\n## 来源\n- 缓存区域：静态区\n\n## 提示词原文\n\nStatic content\n\n## Feature Gate\n- 无\n`,
      'dynamic.md': `# Dynamic Section\n\n## 来源\n- 缓存区域：动态区\n\n## 提示词原文\n\nDynamic content\n\n## Feature Gate\n- 无\n`,
    })

    try {
      const config: MarkdownStrategyConfig = {
        id: 'system-prompt',
        description: '测试',
        strategiesDir: tmpDir,
        type: 'prompt',
      }
      const skill = new MarkdownStrategySkill(config)
      await skill.loadStrategies(tmpDir)

      const ctx = createMockContext()
      const result = skill.execute(ctx)

      const output = result.output as import('../../src/skills/markdown-strategy-skill.js').PromptStrategyOutput
      const staticSection = output.promptSections.find(s => s.name === 'Static Section')
      const dynamicSection = output.promptSections.find(s => s.name === 'Dynamic Section')

      assert.ok(staticSection)
      assert.ok(dynamicSection)
      assert.equal(staticSection.isStatic, true)
      assert.equal(dynamicSection.isStatic, false)
    } finally {
      await rm(tmpDir, { recursive: true, force: true })
    }
  })
})

// ─── 边界情况测试 ─────────────────────────────────────────

describe('MarkdownStrategySkill - 边界情况', () => {
  it('未加载策略时 execute 应返回空结果', () => {
    const config: MarkdownStrategyConfig = {
      id: 'system-prompt',
      description: '测试',
      strategiesDir: './test',
      type: 'prompt',
    }
    const skill = new MarkdownStrategySkill(config)

    const ctx = createMockContext()
    const result = skill.execute(ctx)

    assert.equal(result.success, true)
    const output = result.output as import('../../src/skills/markdown-strategy-skill.js').PromptStrategyOutput
    assert.equal(output.promptSections.length, 0)
    assert.equal(output.assembledPrompt, '')
  })

  it('getType 应返回正确的策略类型', () => {
    const promptConfig: MarkdownStrategyConfig = {
      id: 'system-prompt',
      description: '测试',
      strategiesDir: './test',
      type: 'prompt',
    }
    const promptSkill = new MarkdownStrategySkill(promptConfig)
    assert.equal(promptSkill.getType(), 'prompt')

    const rulesConfig: MarkdownStrategyConfig = {
      id: 'tool-runtime-pipeline',
      description: '测试',
      strategiesDir: './test',
      type: 'rules',
    }
    const rulesSkill = new MarkdownStrategySkill(rulesConfig)
    assert.equal(rulesSkill.getType(), 'rules')
  })

  it('应正确处理条件分支满足的策略', async () => {
    const tmpDir = await createTempStrategiesDir({
      'conditional.md': CONDITIONAL_MD,
    })

    try {
      const config: MarkdownStrategyConfig = {
        id: 'system-prompt',
        description: '测试条件',
        strategiesDir: tmpDir,
        type: 'prompt',
      }
      const skill = new MarkdownStrategySkill(config)
      await skill.loadStrategies(tmpDir)

      // 有 outputStyleConfig → 条件满足
      const ctx1 = createMockContext({ outputStyleConfig: { style: 'default' } })
      const result1 = skill.execute(ctx1)
      const output1 = result1.output as import('../../src/skills/markdown-strategy-skill.js').PromptStrategyOutput
      assert.equal(output1.promptSections.length, 1)

      // 无 outputStyleConfig → "无 outputStyleConfig" 条件满足
      const ctx2 = createMockContext({})
      const result2 = skill.execute(ctx2)
      const output2 = result2.output as import('../../src/skills/markdown-strategy-skill.js').PromptStrategyOutput
      assert.equal(output2.promptSections.length, 1)
    } finally {
      await rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('subResources 应在加载后包含策略文件路径', async () => {
    const tmpDir = await createTempStrategiesDir({
      'test.md': `# Test\n\n## 提示词原文\n\nHello\n`,
    })

    try {
      const config: MarkdownStrategyConfig = {
        id: 'system-prompt',
        description: '测试',
        strategiesDir: tmpDir,
        type: 'prompt',
      }
      const skill = new MarkdownStrategySkill(config)
      await skill.loadStrategies(tmpDir)

      assert.equal(skill.subResources.length, 1)
      assert.ok(skill.subResources[0].includes('test.md'))
    } finally {
      await rm(tmpDir, { recursive: true, force: true })
    }
  })
})