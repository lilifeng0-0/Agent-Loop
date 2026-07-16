/**
 * SqliteStore — SQLite 持久化存储实现
 *
 * 提供 Session/Message/Part 的 CRUD 操作。
 * 使用 better-sqlite3 同步 API，简单可靠。
 *
 * @module storage/sqlite-store
 */

import Database from 'better-sqlite3'
import type { SessionRow, MessageRow, PartRow, SessionStats, SearchResultRow } from './schema.js'
import { PAGINATION_DEFAULTS } from '../config/thresholds.js'

/**
 * SQLite 持久化存储
 *
 * 封装 better-sqlite3 数据库实例，提供 Session/Message/Part 的
 * 完整 CRUD 操作和统计查询。
 *
 * P2-13 说明：better-sqlite3 使用同步 API，在大量数据查询时会阻塞事件循环。
 * 这在以下场景可能成为问题：
 * 1. 全文搜索（searchMessages）返回大量结果时
 * 2. 批量查询（getPartsForMessages）处理大量 messageId 时
 * 3. 分页查询（listSessions/listMessages）在大数据集上的 COUNT(*) 操作
 *
 * 缓解方案：
 * - 当前实现已通过分页限制（MAX_PAGE_SIZE=200）控制单次查询量
 * - 如需处理更大数据集，考虑使用 worker_threads 将数据库操作移至工作线程
 * - 或迁移至异步 SQLite 库（如 sql.js 或 better-sqlite3 的 worker 模式）
 *
 * 使用方式：
 * ```ts
 * const store = createStore('/path/to/data')
 * store.createSession({ id: '...', title: '...', created: Date.now(), updated: Date.now() })
 * const session = store.getSession('...')
 * store.close()
 * ```
 */
export class SqliteStore {
  /** better-sqlite3 数据库实例 */
  private db: Database.Database

  /**
   * @param db - 已初始化的 better-sqlite3 数据库实例（迁移已执行）
   */
  constructor(db: Database.Database) {
    this.db = db
  }

  // ─── Session CRUD ───────────────────────────────────────────────────────

  /**
   * 创建 Session
   *
   * @param session - Session 行数据
   * @throws 如果主键冲突或外键约束失败
   */
  createSession(session: SessionRow): void {
    const stmt = this.db.prepare(`
      INSERT INTO session (id, title, created, updated, model, provider, cost, tokensInput, tokensOutput)
      VALUES (@id, @title, @created, @updated, @model, @provider, @cost, @tokensInput, @tokensOutput)
    `)
    try {
      stmt.run({
        id: session.id,
        title: session.title,
        created: session.created,
        updated: session.updated,
        model: session.model ?? null,
        provider: session.provider ?? null,
        cost: session.cost ?? null,
        tokensInput: session.tokensInput ?? null,
        tokensOutput: session.tokensOutput ?? null,
      })
    } catch (error) {
      throw new Error(`创建 Session 失败 (id=${session.id}): ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * 获取 Session
   *
   * @param id - Session ID
   * @returns Session 行数据，不存在则返回 undefined
   */
  getSession(id: string): SessionRow | undefined {
    const stmt = this.db.prepare('SELECT * FROM session WHERE id = ?')
    const row = stmt.get(id) as SessionRow | undefined
    if (!row) return undefined
    return this.normalizeSessionRow(row)
  }

  /**
   * 更新 Session
   *
   * 仅更新传入的字段，同时自动更新 updated 时间戳。
   *
   * @param id - Session ID
   * @param updates - 要更新的字段（部分）
   * @throws 如果 Session 不存在
   */
  updateSession(id: string, updates: Partial<SessionRow>): void {
    const allowedKeys = ['title', 'updated', 'model', 'provider', 'cost', 'tokensInput', 'tokensOutput'] as const
    const setClauses: string[] = []
    const params: Record<string, unknown> = { id }

    for (const key of allowedKeys) {
      if (key in updates) {
        setClauses.push(`${key} = @${key}`)
        params[key] = updates[key] ?? null
      }
    }

    // 始终更新 updated 时间戳（如果调用方未显式指定）
    if (!('updated' in updates)) {
      setClauses.push('updated = @updated')
      params.updated = Date.now()
    }

    if (setClauses.length === 0) return

    const sql = `UPDATE session SET ${setClauses.join(', ')} WHERE id = @id`
    const stmt = this.db.prepare(sql)

    try {
      const result = stmt.run(params)
      if (result.changes === 0) {
        throw new Error(`Session 不存在 (id=${id})`)
      }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error)
      if (errorMsg.includes('Session 不存在')) throw error
      throw new Error(`更新 Session 失败 (id=${id}): ${errorMsg}`)
    }
  }

  /**
   * 列出 Session（支持分页）
   *
   * 按更新时间倒序排列。
   * P2-18: 返回分页结果，包含 total 和 hasMore。
   *
   * @param options - 分页选项
   * @param options.limit - 返回数量上限（默认 50，最大 200）
   * @param options.offset - 偏移量（默认 0，最小 0）
   * @returns 分页结果，包含 sessions、total 和 hasMore
   */
  listSessions(options?: { limit?: number; offset?: number }): { sessions: SessionRow[]; total: number; hasMore: boolean } {
    const rawLimit = options?.limit ?? PAGINATION_DEFAULTS.DEFAULT_PAGE_SIZE
    const rawOffset = options?.offset ?? 0

    // 查询总数（始终执行）
    const countStmt = this.db.prepare('SELECT COUNT(*) AS total FROM session')
    const { total } = countStmt.get() as { total: number }

    // limit=0 表示仅查询总数，不返回数据
    if (rawLimit === 0) {
      return { sessions: [], total, hasMore: total > 0 }
    }

    const limit = Math.max(1, Math.min(rawLimit, PAGINATION_DEFAULTS.MAX_PAGE_SIZE))
    const offset = Math.max(0, rawOffset)

    // 分页查询
    const stmt = this.db.prepare('SELECT * FROM session ORDER BY updated DESC LIMIT ? OFFSET ?')
    const rows = stmt.all(limit, offset) as SessionRow[]
    const sessions = rows.map(row => this.normalizeSessionRow(row))

    return {
      sessions,
      total,
      hasMore: offset + sessions.length < total,
    }
  }

  // ─── Message CRUD ───────────────────────────────────────────────────────

  /**
   * 创建 Message
   *
   * @param message - Message 行数据
   * @throws 如果主键冲突或外键约束失败（sessionId 不存在）
   */
  createMessage(message: MessageRow): void {
    const stmt = this.db.prepare(`
      INSERT INTO message (id, sessionId, role, agent, model, created, parentId, cost, tokensInput, tokensOutput, finishReason)
      VALUES (@id, @sessionId, @role, @agent, @model, @created, @parentId, @cost, @tokensInput, @tokensOutput, @finishReason)
    `)
    try {
      stmt.run({
        id: message.id,
        sessionId: message.sessionId,
        role: message.role,
        agent: message.agent ?? null,
        model: message.model ?? null,
        created: message.created,
        parentId: message.parentId ?? null,
        cost: message.cost ?? null,
        tokensInput: message.tokensInput ?? null,
        tokensOutput: message.tokensOutput ?? null,
        finishReason: message.finishReason ?? null,
      })
    } catch (error) {
      throw new Error(`创建 Message 失败 (id=${message.id}): ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * 获取 Message
   *
   * @param id - Message ID
   * @returns Message 行数据，不存在则返回 undefined
   */
  getMessage(id: string): MessageRow | undefined {
    const stmt = this.db.prepare('SELECT * FROM message WHERE id = ?')
    const row = stmt.get(id) as MessageRow | undefined
    if (!row) return undefined
    return this.normalizeMessageRow(row)
  }

  /**
   * 列出 Session 下的 Message（支持分页）
   *
   * 按创建时间正序排列。
   * P2-18: 添加分页参数，避免长会话返回大量数据。
   *
   * @param sessionId - Session ID
   * @param options - 分页选项
   * @param options.limit - 返回数量上限（默认 50，最大 200）
   * @param options.offset - 偏移量（默认 0，最小 0）
   * @returns 分页结果，包含 messages、total 和 hasMore
   */
  listMessages(
    sessionId: string,
    options?: { limit?: number; offset?: number },
  ): { messages: MessageRow[]; total: number; hasMore: boolean } {
    // 输入校验与默认值
    const rawLimit = options?.limit ?? PAGINATION_DEFAULTS.DEFAULT_PAGE_SIZE
    const rawOffset = options?.offset ?? 0

    // 查询总数（始终执行）
    const countStmt = this.db.prepare('SELECT COUNT(*) AS total FROM message WHERE sessionId = ?')
    const { total } = countStmt.get(sessionId) as { total: number }

    // limit=0 表示仅查询总数，不返回数据
    if (rawLimit === 0) {
      return { messages: [], total, hasMore: total > 0 }
    }

    const limit = Math.max(1, Math.min(rawLimit, PAGINATION_DEFAULTS.MAX_PAGE_SIZE))
    const offset = Math.max(0, rawOffset)

    // 分页查询
    const stmt = this.db.prepare('SELECT * FROM message WHERE sessionId = ? ORDER BY created ASC LIMIT ? OFFSET ?')
    const rows = stmt.all(sessionId, limit, offset) as MessageRow[]
    const messages = rows.map(row => this.normalizeMessageRow(row))

    return {
      messages,
      total,
      hasMore: offset + messages.length < total,
    }
  }

  // ─── Part CRUD ──────────────────────────────────────────────────────────

  /**
   * 创建 Part
   *
   * @param part - Part 行数据
   * @throws 如果主键冲突或外键约束失败（messageId 不存在）
   */
  createPart(part: PartRow): void {
    const stmt = this.db.prepare(`
      INSERT INTO part (id, messageId, type, sortKey, text, toolName, toolCallId, toolInput, toolOutput, metadata)
      VALUES (@id, @messageId, @type, @sortKey, @text, @toolName, @toolCallId, @toolInput, @toolOutput, @metadata)
    `)
    try {
      stmt.run({
        id: part.id,
        messageId: part.messageId,
        type: part.type,
        sortKey: part.sortKey,
        text: part.text ?? null,
        toolName: part.toolName ?? null,
        toolCallId: part.toolCallId ?? null,
        toolInput: part.toolInput ?? null,
        toolOutput: part.toolOutput ?? null,
        metadata: part.metadata ?? null,
      })
    } catch (error) {
      throw new Error(`创建 Part 失败 (id=${part.id}): ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * 获取 Message 下的所有 Part
   *
   * 按 sortKey 正序排列。
   *
   * @param messageId - Message ID
   * @returns Part 行数据列表
   */
  getParts(messageId: string): PartRow[] {
    const stmt = this.db.prepare('SELECT * FROM part WHERE messageId = ? ORDER BY sortKey ASC')
    const rows = stmt.all(messageId) as PartRow[]
    return rows.map(row => this.normalizePartRow(row))
  }

  /**
   * P2-17: 批量获取多个 Message 下的所有 Part
   *
   * 使用 IN 查询替代逐条查询，解决 N+1 性能问题。
   * 返回的 Part 按 messageId 分组，方便调用方按消息处理。
   *
   * @param messageIds - Message ID 列表
   * @returns 按 messageId 分组的 Part 行数据映射
   */
  getPartsForMessages(messageIds: string[]): Map<string, PartRow[]> {
    if (messageIds.length === 0) return new Map()

    // 使用 IN 查询批量获取
    const placeholders = messageIds.map(() => '?').join(',')
    const stmt = this.db.prepare(
      `SELECT * FROM part WHERE messageId IN (${placeholders}) ORDER BY sortKey ASC`,
    )
    const rows = stmt.all(...messageIds) as PartRow[]

    // 按 messageId 分组
    const partsByMessage = new Map<string, PartRow[]>()
    for (const row of rows) {
      const normalized = this.normalizePartRow(row)
      const existing = partsByMessage.get(normalized.messageId)
      if (existing) {
        existing.push(normalized)
      } else {
        partsByMessage.set(normalized.messageId, [normalized])
      }
    }

    // 确保所有 messageId 都有条目（即使没有 Part）
    for (const id of messageIds) {
      if (!partsByMessage.has(id)) {
        partsByMessage.set(id, [])
      }
    }

    return partsByMessage
  }

  /**
   * 获取单个 Part
   *
   * @param id - Part ID
   * @returns Part 行数据，不存在则返回 undefined
   */
  getPart(id: string): PartRow | undefined {
    const stmt = this.db.prepare('SELECT * FROM part WHERE id = ?')
    const row = stmt.get(id) as PartRow | undefined
    if (!row) return undefined
    return this.normalizePartRow(row)
  }

  // ─── 查询 ──────────────────────────────────────────────────────────────

  /**
   * 获取 Session 统计信息
   *
   * 统计指定 Session 下的消息数量、总费用和总 token 数。
   *
   * @param sessionId - Session ID
   * @returns 统计信息
   */
  getSessionStats(sessionId: string): SessionStats {
    const stmt = this.db.prepare(`
      SELECT
        COUNT(*) AS messageCount,
        COALESCE(SUM(cost), 0) AS totalCost,
        COALESCE(SUM(COALESCE(tokensInput, 0) + COALESCE(tokensOutput, 0)), 0) AS totalTokens
      FROM message
      WHERE sessionId = ?
    `)
    const row = stmt.get(sessionId) as { messageCount: number; totalCost: number; totalTokens: number }
    return {
      messageCount: row.messageCount,
      totalCost: row.totalCost,
      totalTokens: row.totalTokens,
    }
  }

  /**
   * 获取最近的 Session 列表
   *
   * 按更新时间倒序排列。
   *
   * @param limit - 返回数量上限
   * @returns Session 行数据列表
   */
  getRecentSessions(limit: number): SessionRow[] {
    const stmt = this.db.prepare('SELECT * FROM session ORDER BY updated DESC LIMIT ?')
    const rows = stmt.all(limit) as SessionRow[]
    return rows.map(row => this.normalizeSessionRow(row))
  }

  // ─── 全文搜索 ────────────────────────────────────────────────────────

  /**
   * 全文搜索消息内容
   *
   * 使用 FTS5 全文搜索引擎搜索 part 表中的文本内容，
   * 返回按 BM25 相关度排序的结果。
   *
   * @param query - 搜索关键词（FTS5 语法）
   * @param options - 搜索选项
   * @returns 搜索结果列表，按相关度降序
   * @throws 如果 FTS5 表不存在（旧数据库未迁移）
   */
  searchMessages(query: string, options?: {
    /** 最大返回条数（默认 20） */
    limit?: number
    /** 限定会话 ID（可选） */
    sessionId?: string
    /** 限定角色（可选） */
    role?: string
  }): SearchResultRow[] {
    const limit = options?.limit ?? PAGINATION_DEFAULTS.SEARCH_DEFAULT_LIMIT
    const escapedQuery = this.escapeFts5Query(query)

    // 构建查询
    let sql = 'SELECT rowid, content, role, session_id, rank FROM message_fts WHERE message_fts MATCH ?'
    const params: (string | number)[] = [escapedQuery]

    if (options?.sessionId) {
      sql += ' AND session_id = ?'
      params.push(options.sessionId)
    }

    if (options?.role) {
      sql += ' AND role = ?'
      params.push(options.role)
    }

    sql += ' ORDER BY rank LIMIT ?'
    params.push(limit)

    const stmt = this.db.prepare(sql)
    const rows = stmt.all(...params) as Array<{
      rowid: number
      content: string
      role: string
      session_id: string
      rank: number
    }>

    return rows.map(row => ({
      rowid: row.rowid,
      content: row.content ?? '',
      role: row.role ?? '',
      session_id: row.session_id ?? '',
      rank: row.rank,
    }))
  }

  /**
   * 转义 FTS5 查询字符串
   *
   * P1-16 验证：当前 searchMessages 已使用参数化查询（MATCH ?），
   * SQL 注入风险已通过参数绑定消除。此方法仅处理 FTS5 语法安全，
   * 防止 FTS5 特殊语法导致查询错误或意外行为。
   *
   * 对用户输入进行安全处理，防止 FTS5 语法错误：
   * - 转义双引号（FTS5 中双引号用于短语查询，需成对出现）
   * - 移除 FTS5 特殊操作符（NEAR, NOT, AND, OR, *）
   * - P2-16 修复：增强转义，处理 FTS5 的其他特殊语法
   *   - 转义左/右大括号 {}（FTS5 列过滤器语法）
   *   - 转义冒号 :（FTS5 列名分隔符）
   *   - 移除 ^ 前缀运算符（FTS5 初始列匹配）
   *   - 处理不平衡的引号
   * - 将查询包装为短语查询
   *
   * @param query - 原始查询字符串
   * @returns 安全的 FTS5 查询字符串
   */
  private escapeFts5Query(query: string): string {
    // P2-16 修复：增强 FTS5 查询转义
    let cleaned = query
      // 转义双引号（FTS5 中双引号用于短语查询，需成对出现）
      .replace(/"/g, '""')
      // 移除 FTS5 特殊操作符关键字（不区分大小写）
      .replace(/\bNEAR\b/gi, '')
      .replace(/\bNOT\b/gi, '')
      .replace(/\bAND\b/gi, '')
      .replace(/\bOR\b/gi, '')
      // 移除通配符 *（FTS5 前缀搜索）
      .replace(/\*/g, '')
      // 移除 ^ 初始列匹配运算符
      .replace(/\^/g, '')
      // 转义大括号（FTS5 列过滤器语法，如 {col1 col2}:term）
      .replace(/[{}]/g, '')
      // 转义冒号（FTS5 列名分隔符，如 col:term）
      .replace(/:/g, ' ')
      .trim()

    if (!cleaned) {
      cleaned = query.trim()
    }

    // 包装为短语查询，防止语法错误
    return `"${cleaned}"`
  }

  // ─── 生命周期 ───────────────────────────────────────────────────────────

  /**
   * 关闭数据库连接
   *
   * 调用后不应再使用此实例。
   */
  close(): void {
    this.db.close()
  }

  // ─── 内部工具 ───────────────────────────────────────────────────────────

  /**
   * 规范化 Session 行数据
   *
   * 将 SQLite 返回的 null 值转换为 undefined，
   * 以匹配 TypeScript 接口的可选字段语义。
   */
  private normalizeSessionRow(row: SessionRow): SessionRow {
    return {
      id: row.id,
      title: row.title,
      created: row.created,
      updated: row.updated,
      model: row.model ?? undefined,
      provider: row.provider ?? undefined,
      cost: row.cost ?? undefined,
      tokensInput: row.tokensInput ?? undefined,
      tokensOutput: row.tokensOutput ?? undefined,
    }
  }

  /**
   * 规范化 Message 行数据
   */
  private normalizeMessageRow(row: MessageRow): MessageRow {
    return {
      id: row.id,
      sessionId: row.sessionId,
      role: row.role,
      agent: row.agent ?? undefined,
      model: row.model ?? undefined,
      created: row.created,
      parentId: row.parentId ?? undefined,
      cost: row.cost ?? undefined,
      tokensInput: row.tokensInput ?? undefined,
      tokensOutput: row.tokensOutput ?? undefined,
      finishReason: row.finishReason ?? undefined,
    }
  }

  /**
   * 规范化 Part 行数据
   */
  private normalizePartRow(row: PartRow): PartRow {
    return {
      id: row.id,
      messageId: row.messageId,
      type: row.type,
      sortKey: row.sortKey,
      text: row.text ?? undefined,
      toolName: row.toolName ?? undefined,
      toolCallId: row.toolCallId ?? undefined,
      toolInput: row.toolInput ?? undefined,
      toolOutput: row.toolOutput ?? undefined,
      metadata: row.metadata ?? undefined,
    }
  }
}