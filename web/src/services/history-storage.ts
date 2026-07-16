/**
 * HistoryStorageService — IndexedDB 历史存档服务
 *
 * 用于存储被压缩移除的原始消息，支持：
 * - 保存/查询/删除存档段（ArchivedSegment）
 * - 按会话 ID 获取完整原始历史
 * - 存储空间估算
 * - 懒加载数据库连接
 *
 * 数据库名：evo-forge-history
 * Object Store：archived-segments（keyPath: id）
 * 索引：sessionId（非唯一）、compressedAt（非唯一）
 *
 * @module services/history-storage
 */

import type { ArchivedSegment, ChatMessage } from '../types'

/** 数据库名称 */
const DB_NAME = 'evo-forge-history'

/** 数据库版本 */
const DB_VERSION = 1

/** Object Store 名称 */
const STORE_NAME = 'archived-segments'

/**
 * IndexedDB 历史存档服务
 *
 * 单例模式，全局共享一个实例。
 * 数据库连接采用懒加载，首次调用 init() 时创建。
 * 所有 IDB 操作均包含错误处理，异常向上抛出带有友好中文消息。
 */
class HistoryStorageService {
  /** 数据库连接实例 */
  private db: IDBDatabase | null = null

  /**
   * 初始化数据库连接（懒加载，首次调用时创建）
   *
   * 如果数据库不存在，会自动创建并建立 Object Store 和索引。
   * 如果数据库已打开，则直接返回。
   *
   * @throws 数据库打开失败时抛出带有降级提示的 Error
   */
  async init(): Promise<void> {
    if (this.db) {
      return
    }

    try {
      this.db = await this.openDatabase()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(
        `历史存档数据库初始化失败：${message}。建议刷新页面重试，如持续失败请检查浏览器是否支持 IndexedDB`
      )
    }
  }

  /**
   * 保存一个存档段
   *
   * 如果已存在相同 ID 的存档段，将覆盖更新。
   * 调用前会确保数据库已初始化。
   *
   * @param segment - 要保存的存档段
   * @throws 数据库未初始化或写入失败时抛出 Error
   */
  async saveSegment(segment: ArchivedSegment): Promise<void> {
    const db = await this.ensureDb()
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      const store = tx.objectStore(STORE_NAME)
      const request = store.put(segment)
      await this.wrapRequest(request)
      await this.wrapTransaction(tx)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`保存存档段失败（id: ${segment.id}）：${message}`)
    }
  }

  /**
   * 按会话 ID 获取所有存档段（按时间正序）
   *
   * 通过 sessionId 索引查询，结果按 compressedAt 升序排列。
   *
   * @param sessionId - 会话 ID
   * @returns 该会话的所有存档段，按压缩时间从早到晚排列
   * @throws 数据库未初始化或查询失败时抛出 Error
   */
  async getSegmentsBySession(sessionId: string): Promise<ArchivedSegment[]> {
    const db = await this.ensureDb()
    try {
      const tx = db.transaction(STORE_NAME, 'readonly')
      const store = tx.objectStore(STORE_NAME)
      const index = store.index('sessionId')
      const request = index.getAll(sessionId)
      const segments = await this.wrapRequest<ArchivedSegment[]>(request)

      // 按 compressedAt 升序排列
      segments.sort((a, b) => a.compressedAt - b.compressedAt)
      return segments
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`获取会话存档失败（sessionId: ${sessionId}）：${message}`)
    }
  }

  /**
   * 获取会话的完整原始历史（拼接所有存档段的 originalMessages）
   *
   * 先按时间正序获取所有存档段，再依次拼接每个段的 originalMessages，
   * 最终返回按时间顺序排列的完整原始消息列表。
   *
   * @param sessionId - 会话 ID
   * @returns 该会话的所有原始消息，按时间顺序排列
   * @throws 数据库未初始化或查询失败时抛出 Error
   */
  async getFullOriginalHistory(sessionId: string): Promise<ChatMessage[]> {
    const segments = await this.getSegmentsBySession(sessionId)
    const messages: ChatMessage[] = []
    for (const segment of segments) {
      messages.push(...segment.originalMessages)
    }
    return messages
  }

  /**
   * 获取指定存档段
   *
   * 通过主键 id 查询。
   *
   * @param segmentId - 存档段 ID（等同于压缩批次 ID）
   * @returns 存档段数据，不存在时返回 null
   * @throws 数据库未初始化或查询失败时抛出 Error
   */
  async getSegment(segmentId: string): Promise<ArchivedSegment | null> {
    const db = await this.ensureDb()
    try {
      const tx = db.transaction(STORE_NAME, 'readonly')
      const store = tx.objectStore(STORE_NAME)
      const request = store.get(segmentId)
      const result = await this.wrapRequest<ArchivedSegment | undefined>(request)
      return result ?? null
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`获取存档段失败（id: ${segmentId}）：${message}`)
    }
  }

  /**
   * 删除指定会话的所有存档
   *
   * 通过 sessionId 索引查找并逐条删除该会话的所有存档段。
   *
   * @param sessionId - 会话 ID
   * @throws 数据库未初始化或删除失败时抛出 Error
   */
  async deleteSessionArchive(sessionId: string): Promise<void> {
    const db = await this.ensureDb()
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      const store = tx.objectStore(STORE_NAME)
      const index = store.index('sessionId')

      // 通过索引获取所有匹配的主键，再逐个通过主键删除
      const keysRequest = index.getAllKeys(sessionId)
      const keys = await this.wrapRequest<IDBValidKey[]>(keysRequest)

      for (const key of keys) {
        store.delete(key)
      }

      await this.wrapTransaction(tx)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`删除会话存档失败（sessionId: ${sessionId}）：${message}`)
    }
  }

  /**
   * 删除指定存档段
   *
   * 通过主键 id 删除。
   *
   * @param segmentId - 存档段 ID
   * @throws 数据库未初始化或删除失败时抛出 Error
   */
  async deleteSegment(segmentId: string): Promise<void> {
    const db = await this.ensureDb()
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      const store = tx.objectStore(STORE_NAME)
      const request = store.delete(segmentId)
      await this.wrapRequest(request)
      await this.wrapTransaction(tx)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`删除存档段失败（id: ${segmentId}）：${message}`)
    }
  }

  /**
   * 获取存档存储空间估算
   *
   * 使用 StorageManager API 估算已用空间和配额。
   * 如果浏览器不支持 StorageManager，返回 used=0, quota=0。
   *
   * @returns 已用空间（字节）和配额（字节）
   */
  async getStorageEstimate(): Promise<{ used: number; quota: number }> {
    try {
      if (
        typeof navigator !== 'undefined' &&
        navigator.storage &&
        typeof navigator.storage.estimate === 'function'
      ) {
        const estimate = await navigator.storage.estimate()
        return {
          used: estimate.usage ?? 0,
          quota: estimate.quota ?? 0,
        }
      }
    } catch {
      // StorageManager 不可用时静默降级
    }
    return { used: 0, quota: 0 }
  }

  /**
   * 关闭数据库连接
   *
   * 关闭后需要重新调用 init() 才能继续使用。
   */
  close(): void {
    if (this.db) {
      this.db.close()
      this.db = null
    }
  }

  // ─── 内部方法 ─────────────────────────────────────────

  /**
   * 打开/创建数据库
   *
   * 如果数据库不存在，onupgradeneeded 中会创建 Object Store 和索引。
   *
   * @returns 已打开的 IDBDatabase 实例
   */
  private openDatabase(): Promise<IDBDatabase> {
    return new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION)

      request.onupgradeneeded = (event) => {
        const db = (event.target as IDBOpenDBRequest).result

        // 创建 Object Store（如果不存在）
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' })

          // 创建索引：sessionId（非唯一，用于按会话查询）
          store.createIndex('sessionId', 'sessionId', { unique: false })

          // 创建索引：compressedAt（非唯一，用于按时间排序）
          store.createIndex('compressedAt', 'compressedAt', { unique: false })
        }
      }

      request.onsuccess = (event) => {
        const db = (event.target as IDBOpenDBRequest).result

        // 监听意外关闭事件
        db.onclose = () => {
          this.db = null
        }

        // 监听版本变更事件（其他标签页升级数据库时触发）
        db.onversionchange = () => {
          db.close()
          this.db = null
        }

        resolve(db)
      }

      request.onerror = (event) => {
        const error = (event.target as IDBOpenDBRequest).error
        reject(new Error(error?.message ?? '未知错误'))
      }

      request.onblocked = () => {
        reject(new Error('数据库被其他标签页阻塞，请关闭其他标签页后重试'))
      }
    })
  }

  /**
   * 确保数据库已初始化
   *
   * 如果尚未初始化，自动调用 init()。
   *
   * @returns 已打开的 IDBDatabase 实例
   * @throws 数据库未初始化且初始化失败时抛出 Error
   */
  private async ensureDb(): Promise<IDBDatabase> {
    if (!this.db) {
      await this.init()
    }
    if (!this.db) {
      throw new Error('历史存档数据库未就绪，请稍后重试')
    }
    return this.db
  }

  /**
   * 包装 IDBRequest 为 Promise
   *
   * 将 IndexedDB 的 onsuccess/onerror 回调模式转为 Promise。
   *
   * @typeparam T - 请求结果的类型
   * @param request - IDBRequest 实例
   * @returns Promise，resolve 为请求结果
   */
  private wrapRequest<T = unknown>(request: IDBRequest<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => {
        reject(new Error(request.error?.message ?? 'IDBRequest 未知错误'))
      }
    })
  }

  /**
   * 包装 IDBTransaction 为 Promise
   *
   * 等待事务完成（complete），或在事务出错时 reject。
   *
   * @param tx - IDBTransaction 实例
   * @returns Promise，事务完成时 resolve
   */
  private wrapTransaction(tx: IDBTransaction): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve()
      tx.onerror = () => {
        reject(new Error(tx.error?.message ?? 'IDBTransaction 未知错误'))
      }
      tx.onabort = () => {
        reject(new Error(tx.error?.message ?? 'IDBTransaction 被中止'))
      }
    })
  }


}

/** 全局 HistoryStorageService 实例 */
export const historyStorage = new HistoryStorageService()

export { HistoryStorageService }