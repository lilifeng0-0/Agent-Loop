/**
 * 压缩状态管理 Store
 *
 * 管理会话智能压缩的状态、配置和操作，包括：
 * - 压缩触发与执行（双阈值检测 + 后端压缩 + 本地存档）
 * - 压缩配置持久化（localStorage）
 * - 存档查看器状态管理
 * - 错误状态追踪
 *
 * @module store/compressionStore
 */

import { create } from 'zustand'
import type { ChatMessage, ArchivedSegment, CompressionConfig, CompressionResult } from '../types'
import { wsClient } from '../services/ws-client'
import { historyStorage } from '../services/history-storage'
import { ContextBoundaryManager } from '../services/context-boundary-manager'

// ===== 默认配置 =====

/** 压缩配置默认值 */
const DEFAULT_COMPRESSION_CONFIG: CompressionConfig = {
  autoCompress: true,
  roundThreshold: 20,
  charThreshold: 100000,
  tailKeepCount: 20,
  keepArchive: true,
  showCompressionNotice: true,
}

/** localStorage 存储键 */
const STORAGE_KEY = 'evo-forge-compression-config'

/** 后端设置 API 端点 */
const SETTINGS_API = '/api/settings'

// ===== Store 类型定义 =====

/** 压缩状态 */
interface CompressionState {
  /** 是否正在压缩中 */
  isCompressing: boolean
  /** 最近一次压缩结果 */
  lastResult: CompressionResult | null
  /** 压缩配置（持久化到 localStorage） */
  config: CompressionConfig
  /** 存档查看器状态 */
  archiveViewer: {
    isOpen: boolean
    sessionId: string | null
    segmentId: string | null
  }
  /** 压缩错误信息 */
  error: string | null
}

/** 压缩操作方法 */
interface CompressionActions {
  /** 触发压缩（核心方法） */
  triggerCompression: (sessionId: string, messages: ChatMessage[], force?: boolean) => Promise<ChatMessage[]>
  /** 更新压缩配置（同步写入 localStorage + 后端） */
  updateConfig: (partial: Partial<CompressionConfig>) => void
  /** 重置压缩配置为默认值 */
  resetConfig: () => void
  /** 从后端加载配置（如果后端有配置则覆盖 localStorage） */
  initFromBackend: () => Promise<void>
  /** 清除错误信息 */
  clearError: () => void
  /** 打开存档查看器 */
  openArchiveViewer: (sessionId: string, segmentId?: string) => void
  /** 关闭存档查看器 */
  closeArchiveViewer: () => void
}

/** 压缩 Store 完整类型 */
type CompressionStore = CompressionState & CompressionActions

// ===== 辅助函数 =====

/**
 * 从 localStorage 读取压缩配置
 *
 * 读取失败时返回默认配置，不抛出异常。
 *
 * @returns 压缩配置
 */
function loadConfigFromStorage(): CompressionConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<CompressionConfig>
      // 与默认值合并，确保新增字段有默认值
      return { ...DEFAULT_COMPRESSION_CONFIG, ...parsed }
    }
  } catch (error) {
    console.warn('[CompressionStore] 读取压缩配置失败，使用默认值:', error)
  }
  return { ...DEFAULT_COMPRESSION_CONFIG }
}

/**
 * 将压缩配置写入 localStorage
 *
 * 写入失败时仅输出警告，不抛出异常。
 *
 * @param config - 要持久化的压缩配置
 */
function saveConfigToStorage(config: CompressionConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config))
  } catch (error) {
    console.warn('[CompressionStore] 写入压缩配置失败:', error)
  }
}

/**
 * 从后端加载压缩配置
 *
 * 读取失败时返回 null，不抛出异常。
 *
 * @returns 压缩配置，如果后端无配置或读取失败则返回 null
 */
async function loadConfigFromBackend(): Promise<CompressionConfig | null> {
  try {
    const response = await fetch(SETTINGS_API)
    if (!response.ok) return null

    const settings = await response.json() as Record<string, unknown>
    const compressionSection = settings.compression as Partial<CompressionConfig> | undefined
    if (compressionSection && typeof compressionSection === 'object') {
      return { ...DEFAULT_COMPRESSION_CONFIG, ...compressionSection }
    }
    return null
  } catch (error) {
    console.warn('[CompressionStore] 从后端加载压缩配置失败:', error)
    return null
  }
}

/**
 * 将压缩配置同步到后端
 *
 * 写入失败时仅输出警告，不抛出异常。
 *
 * @param config - 要同步的压缩配置
 */
async function saveConfigToBackend(config: CompressionConfig): Promise<void> {
  try {
    await fetch(SETTINGS_API, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ section: 'compression', values: config }),
    })
  } catch (error) {
    console.warn('[CompressionStore] 同步压缩配置到后端失败:', error)
  }
}

// ===== Store 创建 =====

/**
 * 压缩状态管理 Store
 *
 * 使用 zustand 管理，初始化时从 localStorage 读取配置。
 */
export const useCompressionStore = create<CompressionStore>()((set, get) => ({
  // ─── 状态初始值 ─────────────────────────────────────────

  isCompressing: false,
  lastResult: null,
  config: loadConfigFromStorage(),
  archiveViewer: {
    isOpen: false,
    sessionId: null,
    segmentId: null,
  },
  error: null,

  // ─── Actions ─────────────────────────────────────────────

  /**
   * 触发压缩（核心方法）
   *
   * 执行流程：
   * 1. 检查是否已在压缩中，防止重复触发
   * 2. 检查配置是否启用自动压缩
   * 3. 使用 ContextBoundaryManager.shouldCompress() 检查阈值
   * 4. 如果不需要压缩，直接返回原始消息
   * 5. 调用后端执行压缩
   * 6. 使用 ContextBoundaryManager.applyCompression() 处理消息替换
   * 7. 将存档消息写入 IndexedDB
   * 8. 更新压缩结果状态
   *
   * @param sessionId - 当前会话 ID
   * @param messages - 当前完整消息列表
   * @param force - 是否强制压缩（跳过 autoCompress 检查），默认 false
   * @returns 压缩后的新消息列表（如未压缩则返回原始消息）
   */
  triggerCompression: async (sessionId: string, messages: ChatMessage[], force?: boolean): Promise<ChatMessage[]> => {
    const { config } = get()

    // 步骤 1：防止重复触发
    if (get().isCompressing) {
      console.warn('[CompressionStore] 压缩已在进行中，跳过本次触发')
      return messages
    }

    // 步骤 2：检查是否启用自动压缩（force=true 时跳过此检查）
    if (!config.autoCompress && !force) {
      return messages
    }

    // 步骤 3：双阈值检测
    const shouldCompress = ContextBoundaryManager.shouldCompress(
      messages,
      config.roundThreshold,
      config.charThreshold,
    )

    // 步骤 4：不需要压缩时直接返回
    if (!shouldCompress) {
      return messages
    }

    // 步骤 5：设置压缩中状态
    set({ isCompressing: true, error: null })

    try {
      // 步骤 6：获取有效上下文
      const effectiveMessages = ContextBoundaryManager.getEffectiveMessages(messages)

      if (effectiveMessages.length === 0) {
        set({ isCompressing: false })
        return messages
      }

      // 步骤 7：调用后端压缩
      const result = await wsClient.compressMessages(sessionId, config.tailKeepCount)

      // 步骤 8：后端跳过压缩
      if (result.skipped) {
        console.info(
          `[CompressionStore] 后端跳过压缩: ${result.skipReason ?? '未知原因'}`
        )
        set({ isCompressing: false, lastResult: result })
        return messages
      }

      // 步骤 9：应用压缩（消息替换）
      const { newMessages, archivedMessages, replacedSummary } =
        ContextBoundaryManager.applyCompression(messages, config.tailKeepCount, result.summary, result)

      // 如果没有消息被存档（消息数不足 tailKeepCount），直接返回
      if (archivedMessages.length === 0) {
        set({ isCompressing: false, lastResult: result })
        return messages
      }

      // 步骤 10：将存档消息写入 IndexedDB（仅在 keepArchive 为 true 时）
      if (config.keepArchive) {
        const segment: ArchivedSegment = {
          id: result.batchId,
          sessionId,
          compressedAt: Date.now(),
          originalMessages: archivedMessages,
          replacedSummary,
          summary: result.summary,
          tokensBefore: result.tokensBefore,
          tokensAfter: result.tokensAfter,
        }

        try {
          await historyStorage.saveSegment(segment)
        } catch (storageError) {
          // 存档写入失败不影响压缩流程，仅记录警告
          console.warn(
            '[CompressionStore] 存档写入 IndexedDB 失败，压缩结果仍将生效:',
            storageError
          )
        }
      }

      // 步骤 11-12：更新状态
      set({
        isCompressing: false,
        lastResult: result,
      })

      // 步骤 13：返回新消息列表
      return newMessages
    } catch (error) {
      // 步骤 14：错误处理
      const errorMessage = error instanceof Error ? error.message : String(error)
      console.error('[CompressionStore] 压缩执行失败:', errorMessage)
      set({
        isCompressing: false,
        error: errorMessage,
      })
      // 返回原始消息，确保不丢失数据
      return messages
    }
  },

  /**
   * 更新压缩配置（同步写入 localStorage + 后端）
   *
   * 合并部分配置项，同时持久化到 localStorage 和后端。
   *
   * @param partial - 要更新的配置项
   */
  updateConfig: (partial: Partial<CompressionConfig>): void => {
    const currentConfig = get().config
    const newConfig: CompressionConfig = { ...currentConfig, ...partial }
    saveConfigToStorage(newConfig)
    set({ config: newConfig })
    // 异步同步到后端（不阻塞 UI）
    saveConfigToBackend(newConfig)
  },

  /**
   * 重置压缩配置为默认值
   *
   * 同时清除 localStorage 中的配置并同步到后端。
   */
  resetConfig: (): void => {
    const defaultConfig: CompressionConfig = { ...DEFAULT_COMPRESSION_CONFIG }
    saveConfigToStorage(defaultConfig)
    set({ config: defaultConfig })
    // 异步同步到后端（不阻塞 UI）
    saveConfigToBackend(defaultConfig)
  },

  /**
   * 从后端加载配置
   *
   * 如果后端有 compression 配置，则覆盖 localStorage 和内存中的配置。
   * 如果后端无配置或加载失败，保持当前 localStorage 配置不变。
   */
  initFromBackend: async (): Promise<void> => {
    const backendConfig = await loadConfigFromBackend()
    if (backendConfig) {
      saveConfigToStorage(backendConfig)
      set({ config: backendConfig })
    }
  },

  /**
   * 清除错误信息
   */
  clearError: (): void => {
    set({ error: null })
  },

  /**
   * 打开存档查看器
   *
   * @param sessionId - 会话 ID
   * @param segmentId - 存档段 ID（可选，打开时定位到指定段）
   */
  openArchiveViewer: (sessionId: string, segmentId?: string): void => {
    set({
      archiveViewer: {
        isOpen: true,
        sessionId,
        segmentId: segmentId ?? null,
      },
    })
  },

  /**
   * 关闭存档查看器
   */
  closeArchiveViewer: (): void => {
    set({
      archiveViewer: {
        isOpen: false,
        sessionId: null,
        segmentId: null,
      },
    })
  },
}))