/**
 * 内置 Skill 阶段映射表
 *
 * 定义所有 34 个内置 Skill 在 Agent Loop 执行流程中的阶段分配和排序。
 * 用户 Skill 默认分配到 postprocess 阶段，MCP Skill 默认分配到 tool-execution 阶段。
 *
 * 阶段顺序：preprocess → security → tool-execution → postprocess → collaboration
 *
 * @module skills/builtin-phase-map
 */

import type { AgentLoopPhase } from './skill-manifest.js'

// ─── 阶段分配类型 ──────────────────────────────────────────

/**
 * 阶段分配 — 描述 Skill 在 Agent Loop 中的阶段和排序
 */
interface PhaseAssignment {
  /** Agent Loop 阶段 */
  phase: AgentLoopPhase
  /** 阶段内排序位置（从 0 开始） */
  orderInPhase: number
}

// ─── 内置 Skill 阶段映射 ──────────────────────────────────

/**
 * 内置 Skill 的阶段分配映射 — skillId → { phase, orderInPhase }
 *
 * 覆盖所有 34 个内置 Skill 的阶段分配：
 *
 * preprocess（请求预处理）:
 *   prompt-assembly(0), prompt-cache(1), context-hygiene-system(2),
 *   compression(3), system-prompt(4), prompt-optimize(5),
 *   compose-brainstorm(6), compose-plan(7), compose-ask(8)
 *
 * security（权限与安全）:
 *   advisor-review(0), behavior-institutionalization(1), blast-radius-permission(2), permission(3)
 *
 * tool-execution（工具执行）:
 *   hook-governance(0), tool-runtime-pipeline(1), tool-execution(2), skill-workflow(3),
 *   compose-execute(4), compose-debug(5), compose-tdd(6), compose-worktree(7)
 *
 * postprocess（后处理）:
 *   error-recovery(0), message-postprocess(1), compose-report(2)
 *
 * collaboration（协作与验证）:
 *   multi-agent-orchestration(0), agent-lifecycle(1), mcp-integration(2), verification-agent(3),
 *   compose-subagent(4), compose-review(5), compose-verify(6), compose-merge(7),
 *   compose-feedback(8), compose-parallel(9), compose-new-skill(10)
 */
export const BUILTIN_PHASE_MAP: Record<string, PhaseAssignment> = {
  // ─── 请求预处理阶段 ────────────────────────────────────
  'prompt-assembly-architecture': { phase: 'preprocess',      orderInPhase: 0 },
  'prompt-cache-economics':       { phase: 'preprocess',      orderInPhase: 1 },
  'context-hygiene-system':       { phase: 'preprocess',      orderInPhase: 2 },
  'compression':                  { phase: 'preprocess',      orderInPhase: 3 },
  'system-prompt':                { phase: 'preprocess',      orderInPhase: 4 },
  'prompt-optimize':              { phase: 'preprocess',      orderInPhase: 5 },

  // ─── 权限与安全阶段 ────────────────────────────────────
  'advisor-review':                { phase: 'security',   orderInPhase: 0 },
  'behavior-institutionalization': { phase: 'security',   orderInPhase: 1 },
  'blast-radius-permission':       { phase: 'security',   orderInPhase: 2 },
  'permission':                    { phase: 'security',   orderInPhase: 3 },

  // ─── 工具执行阶段 ──────────────────────────────────────
  'hook-governance-layer':     { phase: 'tool-execution',  orderInPhase: 0 },
  'tool-runtime-pipeline':     { phase: 'tool-execution',  orderInPhase: 1 },
  'tool-execution':            { phase: 'tool-execution',  orderInPhase: 2 },
  'skill-workflow-packaging':  { phase: 'tool-execution',  orderInPhase: 3 },

  // ─── 后处理阶段 ────────────────────────────────────────
  'error-recovery':           { phase: 'postprocess',     orderInPhase: 0 },
  'message-postprocess':      { phase: 'postprocess',     orderInPhase: 1 },

  // ─── 协作与验证阶段 ────────────────────────────────────
  'multi-agent-orchestration':  { phase: 'collaboration',  orderInPhase: 0 },
  'agent-lifecycle-management': { phase: 'collaboration',  orderInPhase: 1 },
  'mcp-integration-plane':      { phase: 'collaboration',  orderInPhase: 2 },
  'verification-agent':         { phase: 'collaboration',  orderInPhase: 3 },

  // ─── Compose 编排 Skill ──────────────────────────────────
  'compose-brainstorm':       { phase: 'preprocess',      orderInPhase: 6 },
  'compose-plan':             { phase: 'preprocess',      orderInPhase: 7 },
  'compose-ask':              { phase: 'preprocess',      orderInPhase: 8 },
  'compose-execute':          { phase: 'tool-execution',  orderInPhase: 4 },
  'compose-debug':            { phase: 'tool-execution',  orderInPhase: 5 },
  'compose-tdd':              { phase: 'tool-execution',  orderInPhase: 6 },
  'compose-worktree':         { phase: 'tool-execution',  orderInPhase: 7 },
  'compose-report':           { phase: 'postprocess',     orderInPhase: 2 },
  'compose-subagent':         { phase: 'collaboration',   orderInPhase: 4 },
  'compose-review':           { phase: 'collaboration',   orderInPhase: 5 },
  'compose-verify':           { phase: 'collaboration',   orderInPhase: 6 },
  'compose-merge':            { phase: 'collaboration',   orderInPhase: 7 },
  'compose-feedback':         { phase: 'collaboration',   orderInPhase: 8 },
  'compose-parallel':         { phase: 'collaboration',   orderInPhase: 9 },
  'compose-new-skill':        { phase: 'collaboration',   orderInPhase: 10 },

  // ─── 模板行为规则 Skill ──────────────────────────────────
  'claude-code-behavior':     { phase: 'preprocess',      orderInPhase: 9 },
  'mimo-code-behavior':       { phase: 'preprocess',      orderInPhase: 9 },
  'open-code-behavior':       { phase: 'preprocess',      orderInPhase: 9 },
  'hermes-agent':             { phase: 'preprocess',      orderInPhase: 9 },

  // ─── 脚本 Skill（type='script'）──────────────────────────
  'cache-guard':       { phase: 'preprocess', orderInPhase: -1 },
  'loop-guard':        { phase: 'security',   orderInPhase: 3 },
  'permission-guard':  { phase: 'security',   orderInPhase: 1 },
  'context-pipeline':  { phase: 'preprocess', orderInPhase: 0 },
}

// ─── 默认阶段常量 ──────────────────────────────────────────

/** 用户 Skill 默认阶段 */
export const DEFAULT_USER_PHASE: AgentLoopPhase = 'postprocess'

/** MCP Skill 默认阶段 */
export const DEFAULT_MCP_PHASE: AgentLoopPhase = 'tool-execution'

// ─── 阶段配置（API 响应用） ────────────────────────────────

/**
 * 阶段显示配置 — 用于 API 响应和前端布局
 */
export interface PhaseDisplayConfig {
  /** 阶段标识 */
  phase: AgentLoopPhase
  /** 阶段显示名称 */
  label: string
  /** 阶段颜色 */
  color: string
}

/**
 * 五阶段显示配置
 */
export const PHASE_DISPLAY_CONFIGS: PhaseDisplayConfig[] = [
  { phase: 'preprocess',      label: '请求预处理', color: '#8b5cf6' },
  { phase: 'security',        label: '权限与安全', color: '#f59e0b' },
  { phase: 'tool-execution',  label: '工具执行',   color: '#4a9eff' },
  { phase: 'postprocess',     label: '后处理',     color: '#10b981' },
  { phase: 'collaboration',   label: '协作与验证', color: '#ec4899' },
]