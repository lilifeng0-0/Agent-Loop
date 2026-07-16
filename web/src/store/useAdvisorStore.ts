/**
 * AdvisorPanel 全局状态 Store
 *
 * 管理 Advisor 策略审查面板的状态：
 * - 配置查询/更新
 * - 审查历史
 * - 手动触发审查
 * - 当前审查状态
 *
 * @module store/useAdvisorStore
 */

import { create } from 'zustand'
import { persist } from 'zustand/middleware'

// ===== 前端类型定义（与后端 API 响应对齐） =====

/** 触发场景类型 */
export type AdvisorTriggerType =
  | 'preCommit'
  | 'preComplete'
  | 'onError'
  | 'onApproachChange'
  | 'onToolFailure'
  | 'onUserDissatisfaction'

/** 审查裁决 */
export type AdvisorVerdict = 'proceed' | 'revise' | 'abort' | 'escalate'

/** 风险等级 */
export type AdvisorRiskLevel = 'low' | 'medium' | 'high' | 'critical'

/** 各触发场景的启用配置 */
export interface AdvisorTriggersConfig {
  preCommit: boolean
  preComplete: boolean
  onError: boolean
  onApproachChange: boolean
  onToolFailure: boolean
  onUserDissatisfaction: boolean
}

/** Advisor 配置 */
export interface AdvisorConfig {
  /** 是否启用 Advisor 审查功能 */
  enabled: boolean
  /** 审查使用的模型 */
  reviewerModel: string
  /** 各触发场景的启用配置 */
  triggers: AdvisorTriggersConfig
  /** 每个会话最大审查次数 */
  maxAdvicePerSession: number
  /** 审查调用超时时间（毫秒） */
  timeout: number
}

/** 审查建议 */
export interface AdvisorAdvice {
  /** 审查裁决 */
  verdict: AdvisorVerdict
  /** 裁决的推理过程 */
  reasoning: string
  /** 具体建议列表 */
  suggestions: string[]
  /** 风险等级 */
  riskLevel: AdvisorRiskLevel
  /** 修正方案（仅 verdict 为 revise 时提供） */
  revisedPlan?: string
}

/** 审查历史条目 */
export interface AdvisorHistoryEntry {
  /** 审查时间戳 */
  timestamp: number
  /** 触发场景 */
  triggerType: AdvisorTriggerType
  /** 审查建议 */
  advice: AdvisorAdvice
  /** 审查耗时（毫秒） */
  duration: number
}

/** 当前审查状态 */
export type AdvisorReviewStatus = 'idle' | 'reviewing' | 'success' | 'error'

// ===== 防抖配置 =====

/** 配置更新防抖延迟（毫秒） */
const DEBOUNCE_MS = 300

/** 防抖定时器引用 */
let debounceTimer: ReturnType<typeof setTimeout> | null = null

/** 待发送的配置累积器 */
let pendingConfig: Partial<AdvisorConfig> | null = null

// ===== 初始状态 =====

const INITIAL_STATE = {
  config: null as AdvisorConfig | null,
  loading: false,
  error: null as string | null,
  history: [] as AdvisorHistoryEntry[],
  reviewStatus: 'idle' as AdvisorReviewStatus,
  lastAdvice: null as AdvisorAdvice | null,
}

// ===== Store 接口 =====

export interface AdvisorStoreState {
  // ===== 状态 =====

  /** Advisor 配置 */
  config: AdvisorConfig | null
  /** 是否正在加载 */
  loading: boolean
  /** 错误信息 */
  error: string | null
  /** 审查历史 */
  history: AdvisorHistoryEntry[]
  /** 当前审查状态 */
  reviewStatus: AdvisorReviewStatus
  /** 最近一次审查建议 */
  lastAdvice: AdvisorAdvice | null

  // ===== Actions =====

  /** 获取 Advisor 配置 */
  fetchConfig: () => Promise<void>
  /** 更新 Advisor 配置 */
  updateConfig: (config: Partial<AdvisorConfig>) => Promise<void>
  /** 获取审查历史 */
  fetchHistory: () => Promise<void>
  /** 手动触发审查 */
  triggerReview: (triggerType: AdvisorTriggerType) => Promise<void>
  /** 设置审查状态 */
  setReviewStatus: (status: AdvisorReviewStatus) => void
  /** 清除错误 */
  clearError: () => void
}

// ===== Store 实现 =====

export const useAdvisorStore = create<AdvisorStoreState>()(
  persist(
    (set, get) => ({
      // 初始状态
      config: INITIAL_STATE.config,
      loading: INITIAL_STATE.loading,
      error: INITIAL_STATE.error,
      history: INITIAL_STATE.history,
      reviewStatus: INITIAL_STATE.reviewStatus,
      lastAdvice: INITIAL_STATE.lastAdvice,

      // Actions

      fetchConfig: async () => {
        set({ loading: true, error: null })

        try {
          const response = await fetch('/api/advisor/config')
          if (!response.ok) {
            throw new Error(`API 返回 ${response.status}`)
          }

          const config = await response.json() as AdvisorConfig
          set({ config, loading: false })
        } catch (err) {
          const message = err instanceof Error ? err.message : '获取 Advisor 配置失败'
          console.warn(`[useAdvisorStore] fetchConfig 失败: ${message}`)
          set({ loading: false, error: message })
        }
      },

      updateConfig: async (partialConfig) => {
        // 乐观更新：立即更新本地状态
        const currentConfig = get().config
        if (currentConfig) {
          const optimisticConfig = { ...currentConfig, ...partialConfig }
          set({ config: optimisticConfig })
        }

        // 累积待发送的配置变更
        pendingConfig = { ...pendingConfig, ...partialConfig }

        // 清除之前的定时器
        if (debounceTimer !== null) {
          clearTimeout(debounceTimer)
        }

        // 设置新的防抖定时器
        debounceTimer = setTimeout(async () => {
          const configToSend = pendingConfig
          pendingConfig = null
          debounceTimer = null

          if (!configToSend) return

          set({ loading: true, error: null })

          try {
            const response = await fetch('/api/advisor/config', {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(configToSend),
            })

            if (!response.ok) {
              const errorData = await response.json().catch(() => ({}))
              throw new Error(
                (errorData as Record<string, string>).error ?? `API 返回 ${response.status}`,
              )
            }

            const updatedConfig = await response.json() as AdvisorConfig
            set({ config: updatedConfig, loading: false })
          } catch (err) {
            const message = err instanceof Error ? err.message : '更新 Advisor 配置失败'
            console.warn(`[useAdvisorStore] updateConfig 失败: ${message}`)
            set({ loading: false, error: message })
          }
        }, DEBOUNCE_MS)
      },

      fetchHistory: async () => {
        try {
          const response = await fetch('/api/advisor/history')
          if (!response.ok) {
            throw new Error(`API 返回 ${response.status}`)
          }

          const data = await response.json() as { entries: AdvisorHistoryEntry[]; total: number }
          set({ history: data.entries })
        } catch (err) {
          const message = err instanceof Error ? err.message : '获取审查历史失败'
          console.warn(`[useAdvisorStore] fetchHistory 失败: ${message}`)
          // 历史获取失败不阻塞面板，仅记录错误
          set({ error: message })
        }
      },

      triggerReview: async (triggerType) => {
        set({ reviewStatus: 'reviewing', error: null })

        try {
          const response = await fetch('/api/advisor/review', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ triggerType }),
          })

          if (!response.ok) {
            const errorData = await response.json().catch(() => ({}))
            throw new Error(
              (errorData as Record<string, string>).error ?? `API 返回 ${response.status}`,
            )
          }

          const result = await response.json() as {
            success: boolean
            advice: AdvisorAdvice
            duration: number
            triggerType: AdvisorTriggerType
          }

          if (result.success && result.advice) {
            set({
              reviewStatus: 'success',
              lastAdvice: result.advice,
            })

            // 刷新历史列表
            await get().fetchHistory()
          } else {
            set({ reviewStatus: 'error', error: '审查执行失败' })
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : '触发审查失败'
          console.warn(`[useAdvisorStore] triggerReview 失败: ${message}`)
          set({ reviewStatus: 'error', error: message })
        }
      },

      setReviewStatus: (status) => set({ reviewStatus: status }),

      clearError: () => set({ error: null }),
    }),
    {
      name: 'evo-forge-advisor-store',
      // 只持久化部分状态（不持久化运行时状态）
      partialize: (state) => ({
        config: state.config,
        history: state.history,
        lastAdvice: state.lastAdvice,
      }),
    },
  ),
)