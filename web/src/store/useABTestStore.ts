/**
 * ABTestPanel 全局状态 Store
 *
 * 持久化 A/B 测试面板的关键状态，使组件卸载后状态不丢失。
 * 当用户关闭设置面板再重新打开时，测试进度和结果仍然保留。
 *
 * @module store/useABTestStore
 */

import { create } from 'zustand'
import type { ABTestResultData, SkillListItem } from '../types/evolution'

// ===== Store 类型定义 =====

interface ABTestState {
  // ===== 状态 =====

  /** 当前选中的 Skill ID */
  selectedSkillId: string | null
  /** Skill 列表 */
  skillList: SkillListItem[]
  /** A/B 测试结果 */
  result: ABTestResultData | null
  /** 是否正在运行测试 */
  isRunning: boolean
  /** 测试进度（0-100） */
  progress: number

  // ===== Actions =====

  /** 设置选中的 Skill ID */
  setSelectedSkillId: (id: string | null) => void
  /** 设置 Skill 列表 */
  setSkillList: (list: SkillListItem[]) => void
  /** 设置测试结果 */
  setResult: (result: ABTestResultData | null) => void
  /** 设置运行状态 */
  setIsRunning: (running: boolean) => void
  /** 设置进度 */
  setProgress: (progress: number) => void
  /** 重置测试状态（result / isRunning / progress），保留 selectedSkillId 和 skillList */
  resetABTest: () => void
}

// ===== 初始状态 =====

const initialState = {
  selectedSkillId: null as string | null,
  skillList: [] as SkillListItem[],
  result: null as ABTestResultData | null,
  isRunning: false,
  progress: 0,
}

// ===== 创建 Store =====

export const useABTestStore = create<ABTestState>((set) => ({
  // 初始状态
  selectedSkillId: initialState.selectedSkillId,
  skillList: initialState.skillList,
  result: initialState.result,
  isRunning: initialState.isRunning,
  progress: initialState.progress,

  // Actions
  setSelectedSkillId: (id) => set({ selectedSkillId: id }),
  setSkillList: (list) => set({ skillList: list }),
  setResult: (result) => set({ result }),
  setIsRunning: (running) => set({ isRunning: running }),
  setProgress: (progress) => set({ progress }),
  resetABTest: () =>
    set({
      result: null,
      isRunning: false,
      progress: 0,
    }),
}))