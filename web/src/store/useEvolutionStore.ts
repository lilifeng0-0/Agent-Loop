/**
 * EvolutionPanel 全局状态 Store
 *
 * 持久化进化面板的关键状态，使组件卸载后状态不丢失。
 * 当用户关闭设置面板再重新打开时，进化进度和结果仍然保留。
 *
 * P2-17 修复：添加 zustand persist 中间件，持久化到 localStorage
 *
 * @module store/useEvolutionStore
 */

import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type {
  EvolveStage,
  AttributionResult,
  DiagnosisResult,
  PatchData,
  ValidationResult,
  VersionHistoryItem,
  SkillListItem,
  EvidenceBundle,
  EvolutionCheckResult,
} from '../types/evolution'

// ===== 初始状态常量 =====

const INITIAL_STATE = {
  selectedSkillId: null as string | null,
  skillList: [] as SkillListItem[],
  evolveStage: 'idle' as EvolveStage,
  progress: 0,
  attribution: null as AttributionResult | null,
  diagnosis: null as DiagnosisResult | null,
  patch: null as PatchData | null,
  validation: null as ValidationResult | null,
  versionHistory: [] as VersionHistoryItem[],
  isRunning: false,
  error: null as string | null,
  /** 完整的原始 SKILL.md 内容（供全文对比使用） */
  originalContent: '' as string,
  /** 完整的进化后 SKILL.md 内容（供全文对比使用） */
  evolvedContent: '' as string,
  /** Self-Harness Weakness Mining：证据包（聚类后的失败模式） */
  evidenceBundle: null as EvidenceBundle | null,
  /** 进化检查结果 */
  evolutionCheckResult: null as EvolutionCheckResult | null,
  /** 是否正在检查进化就绪状态 */
  isCheckingEvolution: false,
}

// ===== Store 接口 =====

export interface EvolutionStoreState {
  // 状态
  /** 当前选中的 Skill ID */
  selectedSkillId: string | null
  /** Skill 列表 */
  skillList: SkillListItem[]
  /** 进化阶段 */
  evolveStage: EvolveStage
  /** 进化进度 (0-100) */
  progress: number
  /** 归因结果 */
  attribution: AttributionResult | null
  /** 诊断结果 */
  diagnosis: DiagnosisResult | null
  /** Patch 数据 */
  patch: PatchData | null
  /** 验证结果 */
  validation: ValidationResult | null
  /** 版本历史 */
  versionHistory: VersionHistoryItem[]
  /** 是否正在运行进化 */
  isRunning: boolean
  /** 错误信息 */
  error: string | null
  /** 完整的原始 SKILL.md 内容（供全文对比使用） */
  originalContent: string
  /** 完整的进化后 SKILL.md 内容（供全文对比使用） */
  evolvedContent: string
  /** Self-Harness Weakness Mining：证据包（聚类后的失败模式） */
  evidenceBundle: EvidenceBundle | null
  /** 进化检查结果 */
  evolutionCheckResult: EvolutionCheckResult | null
  /** 是否正在检查进化就绪状态 */
  isCheckingEvolution: boolean

  // Actions
  /** 设置选中的 Skill ID */
  setSelectedSkillId: (id: string | null) => void
  /** 设置 Skill 列表 */
  setSkillList: (list: SkillListItem[]) => void
  /** 设置进化阶段 */
  setEvolveStage: (stage: EvolveStage) => void
  /** 设置进化进度 */
  setProgress: (progress: number) => void
  /** 设置归因结果 */
  setAttribution: (attribution: AttributionResult | null) => void
  /** 设置诊断结果 */
  setDiagnosis: (diagnosis: DiagnosisResult | null) => void
  /** 设置 Patch 数据 */
  setPatch: (patch: PatchData | null) => void
  /** 设置验证结果 */
  setValidation: (validation: ValidationResult | null) => void
  /** 设置版本历史 */
  setVersionHistory: (history: VersionHistoryItem[]) => void
  /** 设置是否正在运行 */
  setIsRunning: (running: boolean) => void
  /** 设置错误信息 */
  setError: (error: string | null) => void
  /** 设置完整的原始 SKILL.md 内容 */
  setOriginalContent: (content: string) => void
  /** 设置完整的进化后 SKILL.md 内容 */
  setEvolvedContent: (content: string) => void
  /** 设置证据包（聚类分析结果） */
  setEvidenceBundle: (bundle: EvidenceBundle | null) => void
  /** 设置进化检查结果 */
  setEvolutionCheckResult: (result: EvolutionCheckResult | null) => void
  /** 设置是否正在检查进化就绪状态 */
  setIsCheckingEvolution: (checking: boolean) => void
  /** 重置进化相关状态到初始值（保留 selectedSkillId 和 skillList） */
  resetEvolution: () => void
}

// ===== Store 实现 =====

// P2-17 修复：使用 persist 中间件持久化到 localStorage
export const useEvolutionStore = create<EvolutionStoreState>()(
  persist(
    (set) => ({
      // 初始状态
      selectedSkillId: INITIAL_STATE.selectedSkillId,
      skillList: INITIAL_STATE.skillList,
      evolveStage: INITIAL_STATE.evolveStage,
      progress: INITIAL_STATE.progress,
      attribution: INITIAL_STATE.attribution,
      diagnosis: INITIAL_STATE.diagnosis,
      patch: INITIAL_STATE.patch,
      validation: INITIAL_STATE.validation,
      versionHistory: INITIAL_STATE.versionHistory,
      isRunning: INITIAL_STATE.isRunning,
      error: INITIAL_STATE.error,
      originalContent: INITIAL_STATE.originalContent,
      evolvedContent: INITIAL_STATE.evolvedContent,
      evidenceBundle: INITIAL_STATE.evidenceBundle,
      evolutionCheckResult: INITIAL_STATE.evolutionCheckResult,
      isCheckingEvolution: INITIAL_STATE.isCheckingEvolution,

      // Actions
      setSelectedSkillId: (id) => set({ selectedSkillId: id }),
      setSkillList: (list) => set({ skillList: list }),
      setEvolveStage: (stage) => set({ evolveStage: stage }),
      setProgress: (progress) => set({ progress }),
      setAttribution: (attribution) => set({ attribution }),
      setDiagnosis: (diagnosis) => set({ diagnosis }),
      setPatch: (patch) => set({ patch }),
      setValidation: (validation) => set({ validation }),
      setVersionHistory: (history) => set({ versionHistory: history }),
      setIsRunning: (running) => set({ isRunning: running }),
      setError: (error) => set({ error }),
      setOriginalContent: (content) => set({ originalContent: content }),
      setEvolvedContent: (content) => set({ evolvedContent: content }),
      setEvidenceBundle: (bundle) => set({ evidenceBundle: bundle }),
      setEvolutionCheckResult: (result) => set({ evolutionCheckResult: result }),
      setIsCheckingEvolution: (checking) => set({ isCheckingEvolution: checking }),

      /**
       * 重置进化相关状态到初始值。
       *
       * 保留 selectedSkillId 和 skillList，因为它们是用户选择上下文，
       * 重置它们会导致用户丢失当前 Skill 选择。
       * 只重置进化流程中产生的临时状态。
       */
      resetEvolution: () =>
        set({
          evolveStage: INITIAL_STATE.evolveStage,
          progress: INITIAL_STATE.progress,
          attribution: INITIAL_STATE.attribution,
          diagnosis: INITIAL_STATE.diagnosis,
          patch: INITIAL_STATE.patch,
          validation: INITIAL_STATE.validation,
          isRunning: INITIAL_STATE.isRunning,
          error: INITIAL_STATE.error,
          originalContent: INITIAL_STATE.originalContent,
          evolvedContent: INITIAL_STATE.evolvedContent,
          evidenceBundle: INITIAL_STATE.evidenceBundle,
          evolutionCheckResult: INITIAL_STATE.evolutionCheckResult,
          isCheckingEvolution: INITIAL_STATE.isCheckingEvolution,
        }),
    }),
    {
      name: 'evo-forge-evolution-store',
      // 只持久化部分状态（不持久化 isRunning 等运行时状态）
      partialize: (state) => ({
        selectedSkillId: state.selectedSkillId,
        skillList: state.skillList,
        evolveStage: state.evolveStage,
        progress: state.progress,
        attribution: state.attribution,
        diagnosis: state.diagnosis,
        patch: state.patch,
        validation: state.validation,
        versionHistory: state.versionHistory,
        error: state.error,
        originalContent: state.originalContent,
        evolvedContent: state.evolvedContent,
        evidenceBundle: state.evidenceBundle,
        evolutionCheckResult: state.evolutionCheckResult,
      }),
    },
  ),
)