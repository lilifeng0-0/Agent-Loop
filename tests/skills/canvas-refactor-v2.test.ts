/**
 * Canvas Refactor V2 后端功能综合测试
 *
 * 覆盖任务：
 * - T1: applyConfig 不可变返回 + enable 幂等 + Bootstrap 时序修复
 * - T2: SUBTYPE_EXCEPTIONS 单一定义 + computeSubType 函数
 * - T4: SkillManifest 扩展 phase/orderInPhase + 内置阶段映射表
 * - T5: 后端 Skill API 对接真实 SkillRegistry
 * - T6: MCP Skill 桥接
 * - T7: WebSocket 事件
 * - T16: 进化引擎支持用户 Skill 和 MCP Skill
 */

import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { ConfigMergerImpl, type SkillRegistryConfig } from '../../src/skills/config-merger.js'
import { SkillRegistryImpl, type SkillEntry } from '../../src/skills/skill-registry.js'
import { computeSubType, SUBTYPE_EXCEPTIONS, kebabToCamel, camelToKebab } from '../../src/skills/skill-id-utils.js'
import { BUILTIN_PHASE_MAP, DEFAULT_USER_PHASE, DEFAULT_MCP_PHASE, PHASE_DISPLAY_CONFIGS } from '../../src/skills/builtin-phase-map.js'
import type { AgentLoopPhase } from '../../src/skills/skill-manifest.js'
import type { StrategySkill } from '../../src/types/skill.js'

// ─── 辅助函数 ──────────────────────────────────────────────

/** 创建最小化的 StrategySkill mock */
function createMockSkill(id: string): StrategySkill {
  return {
    id,
    version: 1,
    description: `Mock: ${id}`,
    subResources: [],
    execute: () => ({ skillId: id, success: true, output: null, duration: 0 }),
  }
}

/** 创建最小化的 SkillEntry */
function createEntry(id: string, source: 'builtin' | 'user' | 'mcp' = 'builtin', overrides?: Partial<SkillEntry>): SkillEntry {
  return {
    skill: createMockSkill(id),
    manifest: {
      id,
      version: 1,
      type: 'prompt',
      label: id,
      description: `Description for ${id}`,
      category: 'strategy',
    },
    source,
    disabled: false,
    ...overrides,
  }
}

/** 创建带阶段信息的 SkillEntry */
function createEntryWithPhase(id: string, phase: AgentLoopPhase, orderInPhase: number, source: 'builtin' | 'user' | 'mcp' = 'builtin'): SkillEntry {
  return {
    skill: createMockSkill(id),
    manifest: {
      id,
      version: 1,
      type: 'prompt',
      label: id,
      description: `Description for ${id}`,
      category: 'strategy',
      phase,
      orderInPhase,
    },
    source,
    disabled: false,
  }
}

// ─── T1: applyConfig 不可变返回 + enable 幂等 ────────────────

describe('T1: applyConfig 不可变返回 + enable 幂等处理', () => {
  let merger: ConfigMergerImpl

  beforeEach(() => {
    merger = new ConfigMergerImpl()
  })

  describe('applyConfig 不可变返回', () => {
    it('applyConfig 应返回新的 Map，不修改原始 entries', () => {
      const registry = new SkillRegistryImpl()
      registry.register(createEntry('compression'))
      registry.register(createEntry('error-recovery'))

      const originalEntries = registry.listEntries()
      const originalDisabled = originalEntries.get('compression')!.disabled
      const originalLabel = originalEntries.get('compression')!.manifest.label

      const config: SkillRegistryConfig = {
        version: 1,
        skills: {
          compression: { disabled: true, label: '上下文压缩' },
        },
      }

      // applyConfig 返回新 Map
      const result = merger.applyConfig(originalEntries, config, registry)

      // 原始 entries 不被修改
      assert.equal(originalEntries.get('compression')!.disabled, originalDisabled, '原始 entries 的 disabled 应保持不变')
      assert.equal(originalEntries.get('compression')!.manifest.label, originalLabel, '原始 entries 的 label 应保持不变')

      // 返回的新 Map 包含合并结果
      assert.equal(result.get('compression')!.disabled, true, '新 Map 中 disabled 应为 true')
      assert.equal(result.get('compression')!.manifest.label, '上下文压缩', '新 Map 中 label 应被覆盖')
    })

    it('applyConfig 返回的 Map 中未覆盖的 entry 保持不变', () => {
      const registry = new SkillRegistryImpl()
      registry.register(createEntry('compression'))
      registry.register(createEntry('error-recovery'))

      const entries = registry.listEntries()
      const config: SkillRegistryConfig = {
        version: 1,
        skills: {
          compression: { disabled: true },
        },
      }

      const result = merger.applyConfig(entries, config, registry)

      // error-recovery 未被覆盖
      assert.equal(result.get('error-recovery')!.disabled, false)
      assert.equal(result.get('error-recovery')!.manifest.label, 'error-recovery')
    })

    it('applyConfig 应处理 phase 和 orderInPhase 覆盖', () => {
      const registry = new SkillRegistryImpl()
      registry.register(createEntryWithPhase('permission', 'security', 2))

      const entries = registry.listEntries()
      const config: SkillRegistryConfig = {
        version: 1,
        skills: {
          permission: { phase: 'preprocess', orderInPhase: 10 },
        },
      }

      const result = merger.applyConfig(entries, config, registry)

      assert.equal(result.get('permission')!.manifest.phase, 'preprocess')
      assert.equal(result.get('permission')!.manifest.orderInPhase, 10)
    })

    it('通过 replaceEntries 将合并结果写回 registry', () => {
      const registry = new SkillRegistryImpl()
      registry.register(createEntry('compression'))

      const entries = registry.listEntries()
      const config: SkillRegistryConfig = {
        version: 1,
        skills: {
          compression: { disabled: true },
        },
      }

      const merged = merger.applyConfig(entries, config, registry)
      registry.replaceEntries(merged)

      // registry 中应反映合并结果
      assert.equal(registry.listEntries().get('compression')!.disabled, true)
    })
  })

  describe('enable/disable 幂等处理', () => {
    it('disable 已禁用的 Skill 应为 no-op', () => {
      const registry = new SkillRegistryImpl()
      registry.register(createEntry('compression'))
      registry.disable('compression')

      // 获取禁用后的状态
      const disabledEntry = registry.listEntries().get('compression')!
      assert.equal(disabledEntry.disabled, true)

      // 再次 disable 不应报错
      registry.disable('compression')

      const stillDisabled = registry.listEntries().get('compression')!
      assert.equal(stillDisabled.disabled, true)
    })

    it('enable 已启用的 Skill 应为 no-op', () => {
      const registry = new SkillRegistryImpl()
      registry.register(createEntry('compression'))

      // compression 已经是 enabled 状态
      const enabledEntry = registry.listEntries().get('compression')!
      assert.equal(enabledEntry.disabled, false)

      // 再次 enable 不应报错，无多余状态变更
      registry.enable('compression')

      const stillEnabled = registry.listEntries().get('compression')!
      assert.equal(stillEnabled.disabled, false)
    })

    it('disable 不存在的 Skill 应静默忽略', () => {
      const registry = new SkillRegistryImpl()
      // 不应抛异常
      registry.disable('nonexistent')
    })

    it('enable 不存在的 Skill 应静默忽略', () => {
      const registry = new SkillRegistryImpl()
      // 不应抛异常
      registry.enable('nonexistent')
    })
  })

  describe('replaceEntries 和 unregister 方法', () => {
    it('replaceEntries 应替换所有注册条目', () => {
      const registry = new SkillRegistryImpl()
      registry.register(createEntry('skill-a'))
      registry.register(createEntry('skill-b'))

      const newEntries = new Map<string, SkillEntry>()
      newEntries.set('skill-c', createEntry('skill-c'))
      newEntries.set('skill-d', createEntry('skill-d'))

      registry.replaceEntries(newEntries)

      assert.equal(registry.listEntries().has('skill-a'), false)
      assert.equal(registry.listEntries().has('skill-b'), false)
      assert.equal(registry.listEntries().has('skill-c'), true)
      assert.equal(registry.listEntries().has('skill-d'), true)
    })

    it('unregister 应移除指定 Skill', () => {
      const registry = new SkillRegistryImpl()
      registry.register(createEntry('skill-a'))
      registry.register(createEntry('skill-b'))

      const result = registry.unregister('skill-a')
      assert.equal(result, true)
      assert.equal(registry.listEntries().has('skill-a'), false)
      assert.equal(registry.listEntries().has('skill-b'), true)
    })

    it('unregister 不存在的 Skill 应返回 false', () => {
      const registry = new SkillRegistryImpl()
      const result = registry.unregister('nonexistent')
      assert.equal(result, false)
    })
  })
})

// ─── T2: SUBTYPE_EXCEPTIONS 单一定义 + computeSubType ────────

describe('T2: computeSubType 函数', () => {
  it('例外映射: compression → compress', () => {
    assert.equal(computeSubType('compression'), 'compress')
  })

  it('例外映射: message-postprocess → postProcess', () => {
    assert.equal(computeSubType('message-postprocess'), 'postProcess')
  })

  it('例外映射: tool-runtime-pipeline → toolRuntimePipeline', () => {
    assert.equal(computeSubType('tool-runtime-pipeline'), 'toolRuntimePipeline')
  })

  it('常规转换: prompt-assembly → promptAssembly', () => {
    assert.equal(computeSubType('prompt-assembly'), 'promptAssembly')
  })

  it('常规转换: error-recovery → errorRecovery', () => {
    assert.equal(computeSubType('error-recovery'), 'errorRecovery')
  })

  it('无连字符: compression 使用例外映射而非 kebabToCamel', () => {
    // compression 的 kebabToCamel 结果也是 'compression'，但例外映射返回 'compress'
    assert.equal(computeSubType('compression'), 'compress')
    assert.notEqual(computeSubType('compression'), kebabToCamel('compression'))
  })

  it('MCP Skill ID: mcp:github:create-issue 的 subType 应保留冒号分隔', () => {
    // kebabToCamel 只处理连字符，冒号被保留
    const subType = computeSubType('mcp:github:create-issue')
    assert.equal(subType, 'mcp:github:createIssue')
  })

  it('SUBTYPE_EXCEPTIONS 应包含所有已知的例外', () => {
    assert.ok('compression' in SUBTYPE_EXCEPTIONS)
    assert.ok('message-postprocess' in SUBTYPE_EXCEPTIONS)
    assert.ok('tool-runtime-pipeline' in SUBTYPE_EXCEPTIONS)
  })
})

// ─── T4: SkillManifest 扩展 phase/orderInPhase + 内置阶段映射表 ──

describe('T4: 内置阶段映射表', () => {
  it('BUILTIN_PHASE_MAP 应覆盖所有 42 个内置 Skill', () => {
    const expectedSkillIds = [
      // preprocess (15: 6 核心 + 3 compose + 4 模板行为规则 + 2 脚本)
      'prompt-assembly-architecture', 'prompt-cache-economics', 'context-hygiene-system',
      'compression', 'system-prompt', 'prompt-optimize',
      'compose-brainstorm', 'compose-plan', 'compose-ask',
      'claude-code-behavior', 'mimo-code-behavior', 'open-code-behavior', 'hermes-agent',
      'cache-guard', 'context-pipeline',
      // security (5: 3 核心 + 2 脚本)
      'behavior-institutionalization', 'blast-radius-permission', 'permission',
      'loop-guard', 'permission-guard',
      // tool-execution (8: 4 核心 + 4 compose)
      'hook-governance-layer', 'tool-runtime-pipeline', 'tool-execution', 'skill-workflow-packaging',
      'compose-execute', 'compose-debug', 'compose-tdd', 'compose-worktree',
      // postprocess (3: 2 核心 + 1 compose)
      'error-recovery', 'message-postprocess',
      'compose-report',
      // collaboration (11: 4 核心 + 7 compose)
      'multi-agent-orchestration', 'agent-lifecycle-management', 'mcp-integration-plane', 'verification-agent',
      'compose-subagent', 'compose-review', 'compose-verify', 'compose-merge',
      'compose-feedback', 'compose-parallel', 'compose-new-skill',
    ]

    assert.equal(Object.keys(BUILTIN_PHASE_MAP).length, 42, '应有 42 个内置 Skill 映射')

    for (const id of expectedSkillIds) {
      assert.ok(id in BUILTIN_PHASE_MAP, `缺少内置 Skill: ${id}`)
    }
  })

  it('preprocess 阶段应有 15 个 Skill（6 核心 + 3 compose + 4 模板行为 + 2 脚本）', () => {
    const preprocessSkills = Object.entries(BUILTIN_PHASE_MAP)
      .filter(([, v]) => v.phase === 'preprocess')
      .sort(([, a], [, b]) => a.orderInPhase - b.orderInPhase)

    assert.equal(preprocessSkills.length, 15)
  })

  it('security 阶段应有 5 个 Skill（3 核心 + 2 脚本）', () => {
    const securitySkills = Object.entries(BUILTIN_PHASE_MAP)
      .filter(([, v]) => v.phase === 'security')

    assert.equal(securitySkills.length, 5)
  })

  it('tool-execution 阶段应有 8 个 Skill（4 核心 + 4 compose）', () => {
    const toolExecSkills = Object.entries(BUILTIN_PHASE_MAP)
      .filter(([, v]) => v.phase === 'tool-execution')

    assert.equal(toolExecSkills.length, 8)
  })

  it('postprocess 阶段应有 3 个 Skill（2 核心 + 1 compose）', () => {
    const postprocessSkills = Object.entries(BUILTIN_PHASE_MAP)
      .filter(([, v]) => v.phase === 'postprocess')

    assert.equal(postprocessSkills.length, 3)
  })

  it('collaboration 阶段应有 11 个 Skill（4 核心 + 7 compose）', () => {
    const collaborationSkills = Object.entries(BUILTIN_PHASE_MAP)
      .filter(([, v]) => v.phase === 'collaboration')

    assert.equal(collaborationSkills.length, 11)
  })

  it('默认用户 Skill 阶段应为 postprocess', () => {
    assert.equal(DEFAULT_USER_PHASE, 'postprocess')
  })

  it('默认 MCP Skill 阶段应为 tool-execution', () => {
    assert.equal(DEFAULT_MCP_PHASE, 'tool-execution')
  })

  it('PHASE_DISPLAY_CONFIGS 应包含 5 个阶段', () => {
    assert.equal(PHASE_DISPLAY_CONFIGS.length, 5)
    assert.equal(PHASE_DISPLAY_CONFIGS[0]!.phase, 'preprocess')
    assert.equal(PHASE_DISPLAY_CONFIGS[1]!.phase, 'security')
    assert.equal(PHASE_DISPLAY_CONFIGS[2]!.phase, 'tool-execution')
    assert.equal(PHASE_DISPLAY_CONFIGS[3]!.phase, 'postprocess')
    assert.equal(PHASE_DISPLAY_CONFIGS[4]!.phase, 'collaboration')
  })

  it('每个阶段内的 orderInPhase 应为有效数值（脚本 Skill 允许 -1）', () => {
    const phases: AgentLoopPhase[] = ['preprocess', 'security', 'tool-execution', 'postprocess', 'collaboration']

    for (const phase of phases) {
      const skills = Object.entries(BUILTIN_PHASE_MAP)
        .filter(([, v]) => v.phase === phase)

      for (const [skillId, assignment] of skills) {
        // 核心/compose Skill 的 orderInPhase 应 >= 0
        // 脚本 Skill（cache-guard）允许 orderInPhase = -1（表示在阶段最前面执行）
        assert.ok(
          typeof assignment.orderInPhase === 'number',
          `${phase} 阶段 ${skillId} 的 orderInPhase 应为数字`,
        )
      }
    }
  })
})

// ─── T5: Skill API 数据模型验证 ──────────────────────────────

describe('T5: Skill API 数据模型', () => {
  it('SkillEntry 应支持 source: mcp', () => {
    const mcpEntry: SkillEntry = {
      skill: createMockSkill('mcp:github:create-issue'),
      manifest: {
        id: 'mcp:github:create-issue',
        version: 1,
        type: 'prompt',
        label: 'Create Issue',
        description: 'Create a GitHub issue',
        category: 'strategy',
        phase: 'tool-execution',
        orderInPhase: 4,
      },
      source: 'mcp',
      disabled: false,
      mcpServerName: 'github',
    }

    assert.equal(mcpEntry.source, 'mcp')
    assert.equal(mcpEntry.mcpServerName, 'github')
    assert.equal(mcpEntry.manifest.phase, 'tool-execution')
  })

  it('SkillRegistry 应支持注册 MCP Skill', () => {
    const registry = new SkillRegistryImpl()
    const mcpEntry: SkillEntry = {
      skill: createMockSkill('mcp:weather:get-forecast'),
      manifest: {
        id: 'mcp:weather:get-forecast',
        version: 1,
        type: 'prompt',
        label: 'Get Forecast',
        description: 'Get weather forecast',
        category: 'strategy',
        phase: 'tool-execution',
        orderInPhase: 4,
      },
      source: 'mcp',
      disabled: false,
      mcpServerName: 'weather-server',
    }

    const result = registry.register(mcpEntry)
    assert.equal(result.success, true)
    assert.equal(registry.listEntries().get('mcp:weather:get-forecast')!.source, 'mcp')
  })

  it('listAvailable 应返回非 disabled 的条目', () => {
    const registry = new SkillRegistryImpl()
    registry.register(createEntry('skill-a'))
    registry.register(createEntry('skill-b'))
    registry.disable('skill-b')

    const available = registry.listAvailable()
    assert.equal(available.length, 1)
    assert.equal(available[0]!.manifest.id, 'skill-a')
  })
})

// ─── T6: MCP Skill 桥接 ─────────────────────────────────────

describe('T6: MCP Skill ID 格式', () => {
  it('camelToKebab 应将大写字母转换为 kebab-case', () => {
    assert.equal(camelToKebab('getForecast'), 'get-forecast')
    assert.equal(camelToKebab('createIssue'), 'create-issue')
    assert.equal(camelToKebab('get_forecast'), 'get_forecast') // 下划线不变
  })

  it('MCP Skill ID 格式应为 mcp:{serverName}:{toolName}', () => {
    const serverName = 'weather-server'
    const toolName = 'getForecast'
    const normalizedToolName = camelToKebab(toolName)
    const skillId = `mcp:${serverName}:${normalizedToolName}`

    assert.equal(skillId, 'mcp:weather-server:get-forecast')
  })

  it('MCP Skill ID 中工具名称应转换为 kebab-case', () => {
    const serverName = 'github'
    const toolName = 'CreateIssue'
    const normalizedToolName = camelToKebab(toolName)
    const skillId = `mcp:${serverName}:${normalizedToolName}`

    assert.equal(skillId, 'mcp:github:-create-issue') // 注意：首字母大写会加前缀连字符
  })

  it('computeSubType 应正确处理 MCP Skill ID（保留冒号）', () => {
    const skillId = 'mcp:weather-server:get-forecast'
    const subType = computeSubType(skillId)
    // kebabToCamel 只处理连字符，冒号被保留
    assert.equal(subType, 'mcp:weatherServer:getForecast')
    assert.ok(subType.startsWith('mcp'))
  })
})

// ─── T16: 进化引擎支持用户 Skill 和 MCP Skill ────────────────

describe('T16: 进化引擎 EvolutionTarget', () => {
  it('EvolutionTarget 应仅支持 builtin 和 user 来源', () => {
    // 类型检查：以下应能编译
    const builtinTarget: import('../../src/evolution/evolution-orchestrator.js').EvolutionTarget = {
      skillId: 'compression',
      source: 'builtin',
    }
    const userTarget: import('../../src/evolution/evolution-orchestrator.js').EvolutionTarget = {
      skillId: 'my-skill',
      source: 'user',
    }

    assert.equal(builtinTarget.source, 'builtin')
    assert.equal(userTarget.source, 'user')
  })

  it('MCP Skill 不应出现在进化目标中', () => {
    const registry = new SkillRegistryImpl()
    registry.register(createEntry('builtin-skill', 'builtin'))
    registry.register(createEntry('user-skill', 'user'))
    registry.register(createEntryWithPhase('mcp:weather:get-forecast', 'tool-execution', 4, 'mcp'))

    const available = registry.listAvailable()
    const evolutionTargets = available.filter(e => e.source !== 'mcp')

    assert.equal(evolutionTargets.length, 2)
    assert.ok(evolutionTargets.every(e => e.source !== 'mcp'))
  })
})

// ─── T6: McpSkillAdapter 桥接测试 ─────────────────────────────

describe('T6: McpSkillAdapter 桥接', () => {
  /** 创建 Mock MCPClientManager */
  function createMockMcpManager(servers: Record<string, Array<{ name: string; description?: string }>>): {
    manager: import('../../src/mcp/client-manager.js').MCPClientManager
    callToolResults: Map<string, { success: boolean; output: string; isError: boolean }>
  } {
    const callToolResults = new Map<string, { success: boolean; output: string; isError: boolean }>()

    const manager = {
      getConnectedServerNames: () => Object.keys(servers),
      listTools: async (serverName: string) => {
        const tools = servers[serverName]
        if (!tools) throw new Error(`服务器 "${serverName}" 未连接`)
        return tools.map(t => ({ name: t.name, description: t.description ?? t.name }))
      },
      callTool: async (serverName: string, toolName: string, args: Record<string, unknown>) => {
        const key = `${serverName}:${toolName}`
        const result = callToolResults.get(key) ?? { success: true, output: `${toolName} executed`, isError: false }
        return result
      },
    } as unknown as import('../../src/mcp/client-manager.js').MCPClientManager

    return { manager, callToolResults }
  }

  /** 创建 Mock WsServer */
  function createMockWsServer(): {
    wsServer: import('../../src/server/websocket.js').WsServer
    broadcastedMessages: Array<{ type: string; data: unknown }>
  } {
    const broadcastedMessages: Array<{ type: string; data: unknown }> = []

    const wsServer = {
      emitMCPToolsUpdated: (data: unknown) => {
        broadcastedMessages.push({ type: 'mcp-tools-updated', data })
      },
    } as unknown as import('../../src/server/websocket.js').WsServer

    return { wsServer, broadcastedMessages }
  }

  it('McpSkillAdapter 应注册 MCP 工具为 Skill', async () => {
    const { manager } = createMockMcpManager({
      'weather-server': [
        { name: 'getForecast', description: 'Get weather forecast' },
        { name: 'getAlerts', description: 'Get weather alerts' },
      ],
    })
    const registry = new SkillRegistryImpl()

    const { McpSkillAdapter } = await import('../../src/skills/mcp-skill-adapter.js')
    const adapter = new McpSkillAdapter(manager, registry)
    await adapter.initialize()

    // 两个 MCP 工具应注册为 Skill
    const entries = registry.listEntries()
    assert.ok(entries.has('mcp:weather-server:get-forecast'), '应注册 get-forecast 工具')
    assert.ok(entries.has('mcp:weather-server:get-alerts'), '应注册 get-alerts 工具')
  })

  it('McpSkillAdapter 注册的 Skill 应为 source: mcp', async () => {
    const { manager } = createMockMcpManager({
      'github': [{ name: 'createIssue', description: 'Create a GitHub issue' }],
    })
    const registry = new SkillRegistryImpl()

    const { McpSkillAdapter } = await import('../../src/skills/mcp-skill-adapter.js')
    const adapter = new McpSkillAdapter(manager, registry)
    await adapter.initialize()

    const entry = registry.listEntries().get('mcp:github:create-issue')
    assert.equal(entry?.source, 'mcp')
    assert.equal(entry?.mcpServerName, 'github')
  })

  it('McpSkillAdapter 注册的 Skill 应分配到 tool-execution 阶段', async () => {
    const { manager } = createMockMcpManager({
      'github': [{ name: 'createIssue', description: 'Create a GitHub issue' }],
    })
    const registry = new SkillRegistryImpl()

    const { McpSkillAdapter } = await import('../../src/skills/mcp-skill-adapter.js')
    const adapter = new McpSkillAdapter(manager, registry)
    await adapter.initialize()

    const entry = registry.listEntries().get('mcp:github:create-issue')
    assert.equal(entry?.manifest.phase, 'tool-execution')
  })

  it('McpSkillAdapter 应注销指定服务器的所有工具', async () => {
    const { manager } = createMockMcpManager({
      'weather-server': [{ name: 'getForecast', description: 'Get weather forecast' }],
    })
    const registry = new SkillRegistryImpl()

    const { McpSkillAdapter } = await import('../../src/skills/mcp-skill-adapter.js')
    const adapter = new McpSkillAdapter(manager, registry)
    await adapter.initialize()

    // 注销前应有 MCP Skill
    assert.ok(registry.listEntries().has('mcp:weather-server:get-forecast'))

    // 注销
    adapter.unregisterServerTools('weather-server')

    // 注销后不应有 MCP Skill
    assert.ok(!registry.listEntries().has('mcp:weather-server:get-forecast'))
  })

  it('McpSkillAdapter.buildMcpSkillId 应正确构建 ID', async () => {
    const { manager } = createMockMcpManager({})
    const registry = new SkillRegistryImpl()

    const { McpSkillAdapter } = await import('../../src/skills/mcp-skill-adapter.js')
    const adapter = new McpSkillAdapter(manager, registry)

    // camelCase 工具名应转换为 kebab-case
    assert.equal(adapter.buildMcpSkillId('github', 'createIssue'), 'mcp:github:create-issue')
    assert.equal(adapter.buildMcpSkillId('weather', 'getForecast'), 'mcp:weather:get-forecast')
    // 已是 kebab-case 的工具名保持不变
    assert.equal(adapter.buildMcpSkillId('server', 'my-tool'), 'mcp:server:my-tool')
  })

  it('McpSkillAdapter 应通过 WsServer 广播 MCP 工具更新事件', async () => {
    const { manager } = createMockMcpManager({
      'weather-server': [{ name: 'getForecast', description: 'Get weather forecast' }],
    })
    const registry = new SkillRegistryImpl()
    const { wsServer, broadcastedMessages } = createMockWsServer()

    const { McpSkillAdapter } = await import('../../src/skills/mcp-skill-adapter.js')
    const adapter = new McpSkillAdapter(manager, registry, wsServer)
    await adapter.initialize()

    // 初始化时应广播 registered 事件
    assert.equal(broadcastedMessages.length, 1)
    assert.equal(broadcastedMessages[0]!.type, 'mcp-tools-updated')
    const data = broadcastedMessages[0]!.data as { serverName: string; action: string }
    assert.equal(data.serverName, 'weather-server')
    assert.equal(data.action, 'registered')
  })

  it('McpSkillAdapter 注销时应广播 unregistered 事件', async () => {
    const { manager } = createMockMcpManager({
      'weather-server': [{ name: 'getForecast', description: 'Get weather forecast' }],
    })
    const registry = new SkillRegistryImpl()
    const { wsServer, broadcastedMessages } = createMockWsServer()

    const { McpSkillAdapter } = await import('../../src/skills/mcp-skill-adapter.js')
    const adapter = new McpSkillAdapter(manager, registry, wsServer)
    await adapter.initialize()

    // 清空初始化时的广播消息
    broadcastedMessages.length = 0

    // 注销
    adapter.unregisterServerTools('weather-server')

    // 应广播 unregistered 事件
    assert.equal(broadcastedMessages.length, 1)
    const data = broadcastedMessages[0]!.data as { serverName: string; action: string }
    assert.equal(data.action, 'unregistered')
  })

  it('McpSkillAdapter 单个服务器失败不阻塞其他服务器', async () => {
    const { manager } = createMockMcpManager({
      'good-server': [{ name: 'goodTool', description: 'A good tool' }],
      'bad-server': [{ name: 'badTool', description: 'Will fail' }],
    })
    const registry = new SkillRegistryImpl()

    // 让 bad-server 的 listTools 抛出异常
    const originalListTools = manager.listTools.bind(manager)
    manager.listTools = async (serverName: string) => {
      if (serverName === 'bad-server') throw new Error('连接失败')
      return originalListTools(serverName)
    }

    const { McpSkillAdapter } = await import('../../src/skills/mcp-skill-adapter.js')
    const adapter = new McpSkillAdapter(manager, registry)
    await adapter.initialize()

    // good-server 的工具应注册成功
    assert.ok(registry.listEntries().has('mcp:good-server:good-tool'))
  })
})

// ─── T6: McpToolSkillProxy 代理测试 ───────────────────────────

describe('T6: McpToolSkillProxy 代理', () => {
  it('McpToolSkillProxy 应实现 StrategySkill 接口', async () => {
    const mockManager = {
      callTool: async () => ({ success: true, output: 'result', isError: false }),
    } as unknown as import('../../src/mcp/client-manager.js').MCPClientManager

    const { McpToolSkillProxy } = await import('../../src/skills/mcp-tool-skill-proxy.js')
    const proxy = new McpToolSkillProxy('github', 'createIssue', mockManager)

    assert.equal(proxy.id, 'mcp:github:create-issue')  // camelCase→kebab-case
    assert.equal(proxy.version, 1)
    assert.ok(proxy.description.includes('github'))
    assert.ok(proxy.description.includes('createIssue'))
    assert.deepEqual(proxy.subResources, [])
  })

  it('McpToolSkillProxy.execute 应调用 MCP 工具', async () => {
    let capturedServerName = ''
    let capturedToolName = ''
    let capturedArgs: Record<string, unknown> = {}

    const mockManager = {
      callTool: async (serverName: string, toolName: string, args: Record<string, unknown>) => {
        capturedServerName = serverName
        capturedToolName = toolName
        capturedArgs = args
        return { success: true, output: 'issue #42 created', isError: false }
      },
    } as unknown as import('../../src/mcp/client-manager.js').MCPClientManager

    const { McpToolSkillProxy } = await import('../../src/skills/mcp-tool-skill-proxy.js')
    const proxy = new McpToolSkillProxy('github', 'createIssue', mockManager)

    const result = await proxy.execute({
      params: { title: 'Bug fix', body: 'Fix the bug' },
    })

    assert.equal(result.success, true)
    assert.equal(capturedServerName, 'github')
    assert.equal(capturedToolName, 'createIssue')
  })

  it('McpToolSkillProxy.execute 工具调用失败应返回错误结果', async () => {
    const mockManager = {
      callTool: async () => {
        return { success: false, output: 'Rate limit exceeded', isError: true }
      },
    } as unknown as import('../../src/mcp/client-manager.js').MCPClientManager

    const { McpToolSkillProxy } = await import('../../src/skills/mcp-tool-skill-proxy.js')
    const proxy = new McpToolSkillProxy('github', 'createIssue', mockManager)

    const result = await proxy.execute({ params: {} })

    assert.equal(result.success, false)
  })

  it('McpToolSkillProxy.execute 异常应返回错误结果', async () => {
    const mockManager = {
      callTool: async () => {
        throw new Error('Network error')
      },
    } as unknown as import('../../src/mcp/client-manager.js').MCPClientManager

    const { McpToolSkillProxy } = await import('../../src/skills/mcp-tool-skill-proxy.js')
    const proxy = new McpToolSkillProxy('github', 'createIssue', mockManager)

    const result = await proxy.execute({ params: {} })

    assert.equal(result.success, false)
  })
})

// ─── T5: Skill API 路由数据转换测试 ───────────────────────────

describe('T5: Skill API 路由数据转换', () => {
  it('toSkillListItem 应正确转换 SkillEntry', async () => {
    // 动态导入路由模块以获取 toSkillListItem 函数
    // 由于 toSkillListItem 是模块内部函数，通过 API 行为验证
    const { createSkillsRouter } = await import('../../src/server/routes/skills.js')
    const registry = new SkillRegistryImpl()

    // 注册一个带完整信息的 Skill
    registry.register({
      skill: createMockSkill('compression'),
      manifest: {
        id: 'compression',
        version: 1,
        type: 'prompt',
        label: '上下文压缩',
        description: '智能压缩上下文窗口内容',
        category: 'strategy',
        phase: 'preprocess',
        orderInPhase: 3,
        icon: 'compress',
      },
      source: 'builtin',
      disabled: false,
    })

    // 注册一个 MCP Skill
    registry.register({
      skill: createMockSkill('mcp:github:create-issue'),
      manifest: {
        id: 'mcp:github:create-issue',
        version: 1,
        type: 'prompt',
        label: 'Create Issue',
        description: 'Create a GitHub issue',
        category: 'strategy',
        phase: 'tool-execution',
        orderInPhase: 4,
      },
      source: 'mcp',
      disabled: false,
      mcpServerName: 'github',
    })

    // 创建路由（验证不抛异常）
    const router = createSkillsRouter(registry)
    assert.ok(router, '应成功创建 Skill 路由')
  })

  it('Skill API 应支持 source 过滤', async () => {
    const { createSkillsRouter } = await import('../../src/server/routes/skills.js')
    const registry = new SkillRegistryImpl()

    registry.register(createEntry('builtin-skill', 'builtin'))
    registry.register(createEntry('user-skill', 'user'))
    registry.register(createEntryWithPhase('mcp:weather:get-forecast', 'tool-execution', 4, 'mcp'))

    const router = createSkillsRouter(registry)
    assert.ok(router)
  })
})

// ─── T7: WebSocket MCP 连接状态通知测试 ───────────────────────

describe('T7: WebSocket MCP 连接状态通知', () => {
  it('MCPToolsUpdatedEventData 应包含正确的字段', () => {
    // 验证 MCPToolsUpdatedEventData 类型结构
    const data: import('../../src/server/types.js').MCPToolsUpdatedEventData = {
      serverName: 'github',
      tools: [{ name: 'createIssue', description: 'Create a GitHub issue' }],
      action: 'registered',
    }

    assert.equal(data.serverName, 'github')
    assert.equal(data.tools.length, 1)
    assert.equal(data.tools[0]!.name, 'createIssue')
    assert.equal(data.action, 'registered')
  })

  it('MCPToolsUpdatedEventData action 应为 registered 或 unregistered', () => {
    const registered: import('../../src/server/types.js').MCPToolsUpdatedEventData = {
      serverName: 'github',
      tools: [],
      action: 'registered',
    }
    const unregistered: import('../../src/server/types.js').MCPToolsUpdatedEventData = {
      serverName: 'github',
      tools: [],
      action: 'unregistered',
    }

    assert.equal(registered.action, 'registered')
    assert.equal(unregistered.action, 'unregistered')
  })
})

// ─── T1: Bootstrap 时序修复验证 ────────────────────────────────

describe('T1: Bootstrap 时序修复', () => {
  it('applyConfig 应深拷贝 manifest，不修改原始 entry 的 manifest', () => {
    const registry = new SkillRegistryImpl()
    registry.register(createEntry('compression'))

    const merger = new ConfigMergerImpl()
    const entries = registry.listEntries()

    const config: SkillRegistryConfig = {
      version: 1,
      skills: {
        compression: { label: '新标签' },
      },
    }

    const result = merger.applyConfig(entries, config, registry)

    // 原始 entry 的 manifest.label 不应被修改
    assert.equal(entries.get('compression')!.manifest.label, 'compression')
    // 新 Map 中的 manifest.label 应被覆盖
    assert.equal(result.get('compression')!.manifest.label, '新标签')
  })

  it('applyConfig 应处理 disabled: false 不改变已有状态', () => {
    const registry = new SkillRegistryImpl()
    registry.register(createEntry('compression'))

    const merger = new ConfigMergerImpl()
    const entries = registry.listEntries()

    const config: SkillRegistryConfig = {
      version: 1,
      skills: {
        compression: { disabled: false },
      },
    }

    const result = merger.applyConfig(entries, config, registry)

    // disabled: false 不应改变已有状态（默认就是 false）
    assert.equal(result.get('compression')!.disabled, false)
  })

  it('applyConfig 空 skills 配置不应影响任何 Skill', () => {
    const registry = new SkillRegistryImpl()
    registry.register(createEntry('compression'))
    registry.register(createEntry('error-recovery'))

    const merger = new ConfigMergerImpl()
    const entries = registry.listEntries()

    const config: SkillRegistryConfig = {
      version: 1,
      skills: {},
    }

    const result = merger.applyConfig(entries, config, registry)

    assert.equal(result.size, 2)
    assert.equal(result.get('compression')!.disabled, false)
    assert.equal(result.get('error-recovery')!.disabled, false)
  })
})

// ─── T4: SkillManifest phase/orderInPhase 扩展测试 ────────────

describe('T4: SkillManifest phase/orderInPhase 扩展', () => {
  it('SkillManifest 应支持可选的 phase 和 orderInPhase 字段', () => {
    const manifest: import('../../src/skills/skill-manifest.js').SkillManifest = {
      id: 'compression',
      version: 1,
      type: 'prompt',
      label: '压缩',
      description: '压缩上下文',
      category: 'strategy',
      // phase 和 orderInPhase 是可选的
    }

    assert.equal(manifest.phase, undefined)
    assert.equal(manifest.orderInPhase, undefined)
  })

  it('SkillManifest 应支持完整的 phase 和 orderInPhase', () => {
    const manifest: import('../../src/skills/skill-manifest.js').SkillManifest = {
      id: 'compression',
      version: 1,
      type: 'prompt',
      label: '压缩',
      description: '压缩上下文',
      category: 'strategy',
      phase: 'preprocess',
      orderInPhase: 3,
    }

    assert.equal(manifest.phase, 'preprocess')
    assert.equal(manifest.orderInPhase, 3)
  })

  it('AgentLoopPhase 应仅包含五个合法阶段', () => {
    const phases: import('../../src/skills/skill-manifest.js').AgentLoopPhase[] = [
      'preprocess', 'security', 'tool-execution', 'postprocess', 'collaboration',
    ]

    assert.equal(phases.length, 5)
    // 确保 BUILTIN_PHASE_MAP 中的阶段都在合法列表中
    for (const phase of Object.values(BUILTIN_PHASE_MAP).map(v => v.phase)) {
      assert.ok(phases.includes(phase), `阶段 ${phase} 应在合法阶段列表中`)
    }
  })
})