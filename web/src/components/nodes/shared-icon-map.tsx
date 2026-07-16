/**
 * 共享图标映射表
 *
 * 统一管理所有节点组件使用的 Phosphor 图标映射，
 * 避免在 SkillNode / EntryNode / ExitNode / FunctionNode 中重复定义。
 *
 * 使用方式：
 *   import { createIconMap } from './shared-icon-map'
 *   const iconMap = createIconMap(18)   // SkillNode 使用 18px
 *   const iconMap = createIconMap(22)   // Entry/Exit/Function 使用 22px
 */

import type { ReactNode } from 'react'
import {
  ArrowsIn, ArrowClockwise, Wrench, Scroll, LockSimple, Sparkle,
  Brain, Hammer, Dna, ArrowDown, ArrowUp,
  FileText, FloppyDisk, Broom, Package, ShieldChevron, ShieldCheck,
  Plugs, FlowArrow, Users, ArrowsClockwise, Plug, CheckCircle,
} from '@phosphor-icons/react'

/** 创建图标映射表（按指定尺寸） */
export function createIconMap(size: number): Record<string, ReactNode> {
  return {
    // 旧技能
    compress: <ArrowsIn size={size} />,
    errorRecovery: <ArrowClockwise size={size} />,
    toolExecution: <Wrench size={size} />,
    systemPrompt: <Scroll size={size} />,
    permission: <LockSimple size={size} />,
    postProcess: <Sparkle size={size} />,
    llm: <Brain size={size} />,
    toolSet: <Hammer size={size} />,
    evolution: <Dna size={size} />,
    entry: <ArrowDown size={size} />,
    exit: <ArrowUp size={size} />,
    // 新技能
    promptAssembly: <FileText size={size} />,
    promptCache: <FloppyDisk size={size} />,
    contextHygiene: <Broom size={size} />,
    skillWorkflow: <Package size={size} />,
    behaviorInstitution: <ShieldChevron size={size} />,
    blastRadiusPermission: <ShieldCheck size={size} />,
    hookGovernance: <Plugs size={size} />,
    toolRuntimePipeline: <FlowArrow size={size} />,
    multiAgentOrchestration: <Users size={size} />,
    agentLifecycle: <ArrowsClockwise size={size} />,
    mcpIntegration: <Plug size={size} />,
    verificationAgent: <CheckCircle size={size} />,
  }
}