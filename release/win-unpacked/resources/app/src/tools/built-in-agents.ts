/**
 * Built-in Agents — 内置 Agent 定义
 *
 * S11: 定义内置 Agent 类型（verification, explore, plan, general-purpose），
 * 与 A14 的 AgentDefinition 系统集成。
 *
 * 每个内置 Agent 有：
 * - agentType: 唯一标识
 * - prompt: 系统提示词
 * - tools: 可用工具列表
 * - permissions: 权限模式
 *
 * @module tools/built-in-agents
 */

import type { AgentDefinition, AgentPermissionMode, AgentEffort, AgentIsolation } from './agent-definition.js'

/** 内置 Agent 的详细配置（扩展 AgentDefinition） */
export interface BuiltInAgentConfig extends AgentDefinition {
  /** 系统提示词模板 */
  systemPrompt: string
  /** 是否为验证型 Agent */
  isVerification?: boolean
  /** 是否为探索型 Agent */
  isExploration?: boolean
  /** 是否为计划型 Agent */
  isPlanning?: boolean
}

// ─── 内置 Agent 系统提示词 ────────────────────────────────────

const GENERAL_PURPOSE_PROMPT = `你是一个通用编码助手 Agent。你可以执行各种编码任务，包括阅读代码、修改文件、运行命令等。
请根据用户的需求完成任务，并在完成后提供清晰的总结。`

const EXPLORE_PROMPT = `你是一个探索型 Agent。你的职责是搜索和阅读代码，理解项目结构和逻辑。

核心规则：
- 你不应该修改任何文件
- 专注于信息收集和报告
- 使用 glob、grep、read 等工具探索代码库
- 提供清晰的结构化报告

输出格式：
1. 发现摘要
2. 关键文件列表
3. 架构概述
4. 建议的下一步`

const PLAN_PROMPT = `你是一个计划型 Agent。你的职责是分析任务、制定计划、分解步骤。

核心规则：
- 你不应该修改任何文件
- 专注于规划和思考
- 分析现有代码结构
- 制定可执行的计划

输出格式：
1. 任务分析
2. 实施步骤（按优先级排序）
3. 风险评估
4. 预估工作量`

const VERIFY_PROMPT = `你是一个验证型 Agent。你的职责是验证代码变更、运行测试、检查质量。

核心规则：
- 你可以执行只读命令和运行测试
- 不应该修改源代码文件
- 专注于验证和质量检查
- 提供详细的验证报告

输出格式：
1. 验证结果（通过/失败）
2. 测试覆盖率
3. 发现的问题
4. 改进建议`

// ─── 内置 Agent 定义 ──────────────────────────────────────────

/** 通用 Agent 完整配置 */
export const BUILTIN_GENERAL_PURPOSE: BuiltInAgentConfig = {
  agentType: 'general-purpose',
  name: '通用 Agent',
  description: '通用子 Agent，可执行任意编码任务',
  tools: [],
  maxTurns: 10,
  permissionMode: 'full' as AgentPermissionMode,
  color: '#615fff',
  isolation: 'none' as AgentIsolation,
  effort: 'medium' as AgentEffort,
  source: 'builtin',
  systemPrompt: GENERAL_PURPOSE_PROMPT,
}

/** 探索 Agent 完整配置 */
export const BUILTIN_EXPLORE: BuiltInAgentConfig = {
  agentType: 'explore',
  name: '探索 Agent',
  description: '用于探索代码库、搜索文件、理解架构，不修改任何文件',
  tools: ['read', 'glob', 'grep', 'bash', 'web-search', 'web-fetch'],
  maxTurns: 15,
  permissionMode: 'readonly' as AgentPermissionMode,
  color: '#4ECDC4',
  isolation: 'none' as AgentIsolation,
  effort: 'low' as AgentEffort,
  skills: ['explore'],
  background: true,
  source: 'builtin',
  systemPrompt: EXPLORE_PROMPT,
  isExploration: true,
}

/** 计划 Agent 完整配置 */
export const BUILTIN_PLAN: BuiltInAgentConfig = {
  agentType: 'plan',
  name: '计划 Agent',
  description: '用于制定任务计划和分解步骤，只读操作',
  tools: ['read', 'glob', 'grep', 'bash', 'web-search', 'web-fetch'],
  maxTurns: 8,
  permissionMode: 'readonly' as AgentPermissionMode,
  color: '#FFD93D',
  isolation: 'none' as AgentIsolation,
  effort: 'high' as AgentEffort,
  skills: ['plan'],
  source: 'builtin',
  systemPrompt: PLAN_PROMPT,
  isPlanning: true,
}

/** 验证 Agent 完整配置 */
export const BUILTIN_VERIFY: BuiltInAgentConfig = {
  agentType: 'verify',
  name: '验证 Agent',
  description: '用于验证代码变更、运行测试、检查质量',
  tools: ['read', 'glob', 'grep', 'bash', 'web-search', 'web-fetch'],
  maxTurns: 12,
  permissionMode: 'restricted' as AgentPermissionMode,
  color: '#FF6B6B',
  isolation: 'none' as AgentIsolation,
  effort: 'high' as AgentEffort,
  skills: ['verify'],
  source: 'builtin',
  systemPrompt: VERIFY_PROMPT,
  isVerification: true,
}

/** 所有内置 Agent 配置映射 */
export const BUILTIN_AGENT_CONFIGS: ReadonlyMap<string, BuiltInAgentConfig> = new Map([
  ['general-purpose', BUILTIN_GENERAL_PURPOSE],
  ['explore', BUILTIN_EXPLORE],
  ['plan', BUILTIN_PLAN],
  ['verify', BUILTIN_VERIFY],
])

/**
 * 获取内置 Agent 配置
 *
 * @param agentType - Agent 类型标识
 * @returns 内置 Agent 配置，不存在则返回 undefined
 */
export function getBuiltInAgentConfig(agentType: string): BuiltInAgentConfig | undefined {
  return BUILTIN_AGENT_CONFIGS.get(agentType)
}

/**
 * 获取内置 Agent 的系统提示词
 *
 * @param agentType - Agent 类型标识
 * @returns 系统提示词，不存在则返回通用提示词
 */
export function getBuiltInAgentPrompt(agentType: string): string {
  return BUILTIN_AGENT_CONFIGS.get(agentType)?.systemPrompt ?? GENERAL_PURPOSE_PROMPT
}