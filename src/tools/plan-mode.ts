/**
 * Plan Mode 工具 — 让 LLM 可以主动进入/退出 Plan Mode
 *
 * 在 Plan Mode 下，Agent 只做规划和分析，不执行写操作。
 * LLM 可以通过此工具主动切换 Plan Mode 状态。
 *
 * @module tools/plan-mode
 */

import type { ToolExecutor, ToolExecutionResult, ToolExecutionContext } from './types.js'

/** 合法的 action 值 */
const VALID_ACTIONS = ['enter', 'exit', 'status'] as const
type PlanModeAction = typeof VALID_ACTIONS[number]

/** Plan Mode 工具输入参数 */
export interface PlanModeInput {
  action: PlanModeAction
}

/**
 * Plan Mode 工具实现
 *
 * 支持三个 action：enter、exit、status。
 * 只读操作，并发安全。
 */
export class PlanModeTool implements ToolExecutor {
  name = 'plan_mode'
  description = '进入/退出计划模式，或查询当前计划模式状态'
  concurrentSafe = true
  inputSchema = {
    type: 'object' as const,
    properties: {
      action: {
        type: 'string' as const,
        enum: VALID_ACTIONS,
        description: '操作：进入计划模式/退出计划模式/查询当前状态',
      },
    },
    required: ['action'],
  }

  /** 设置 Plan Mode 状态的回调 */
  private readonly setPlanMode: (mode: boolean) => void

  /** 获取 Plan Mode 状态的回调 */
  private readonly getPlanMode: () => boolean

  /**
   * @param setPlanMode 设置 Plan Mode 状态的回调函数
   * @param getPlanMode 获取 Plan Mode 状态的回调函数
   */
  constructor(setPlanMode: (mode: boolean) => void, getPlanMode: () => boolean) {
    this.setPlanMode = setPlanMode
    this.getPlanMode = getPlanMode
  }

  async execute(input: Record<string, unknown>, _context: ToolExecutionContext): Promise<ToolExecutionResult> {
    const startTime = Date.now()
    const action = input.action as string | undefined

    // 参数验证：action
    if (!action || !VALID_ACTIONS.includes(action as PlanModeAction)) {
      return {
        success: false,
        output: `错误：无效的 action "${action ?? ''}"，合法值为：${VALID_ACTIONS.join(', ')}`,
        isError: true,
        duration: Date.now() - startTime,
      }
    }

    switch (action as PlanModeAction) {
      case 'enter':
        return this.handleEnter(startTime)
      case 'exit':
        return this.handleExit(startTime)
      case 'status':
        return this.handleStatus(startTime)
    }
  }

  /**
   * 处理 enter 操作
   */
  private handleEnter(startTime: number): ToolExecutionResult {
    const currentMode = this.getPlanMode()

    if (currentMode) {
      return {
        success: true,
        output: '已在计划模式中，无需重复进入',
        isError: false,
        duration: Date.now() - startTime,
      }
    }

    this.setPlanMode(true)

    return {
      success: true,
      output: '已进入计划模式。在此模式下，Agent 将专注于分析和规划，不执行写操作。',
      isError: false,
      duration: Date.now() - startTime,
    }
  }

  /**
   * 处理 exit 操作
   */
  private handleExit(startTime: number): ToolExecutionResult {
    const currentMode = this.getPlanMode()

    if (!currentMode) {
      return {
        success: true,
        output: '当前不在计划模式中，无需退出',
        isError: false,
        duration: Date.now() - startTime,
      }
    }

    this.setPlanMode(false)

    return {
      success: true,
      output: '已退出计划模式。Agent 现在可以正常执行所有操作。',
      isError: false,
      duration: Date.now() - startTime,
    }
  }

  /**
   * 处理 status 操作
   */
  private handleStatus(startTime: number): ToolExecutionResult {
    const currentMode = this.getPlanMode()

    return {
      success: true,
      output: currentMode
        ? '当前状态：计划模式（Plan Mode 已启用）'
        : '当前状态：正常模式（Plan Mode 未启用）',
      isError: false,
      duration: Date.now() - startTime,
    }
  }
}