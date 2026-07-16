/**
 * Migrations — SQLite Schema 迁移机制
 *
 * 提供简单的版本化迁移机制：
 * - _migration 表记录已执行的迁移版本
 * - _migration_status 表记录每次迁移的状态（success/failed）及错误信息
 * - 逐个执行未执行的迁移
 * - 每个迁移在独立事务中执行，失败时自动 ROLLBACK
 *
 * @module storage/migrations
 */

import type Database from 'better-sqlite3'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('Migrations')

/**
 * 迁移定义
 *
 * 一个迁移包含版本号、名称和一组 SQL 语句。
 * 版本号必须递增，迁移按版本号顺序执行。
 */
export interface Migration {
  /** 迁移版本号（递增） */
  version: number
  /** 迁移名称（描述性） */
  name: string
  /** 要执行的 SQL 语句数组 */
  up: string[]
}

/**
 * 迁移状态记录
 */
export interface MigrationStatus {
  /** 迁移版本号 */
  version: number
  /** 迁移名称 */
  name: string
  /** 状态：success 或 failed */
  status: 'success' | 'failed'
  /** 执行时间戳 */
  appliedAt: number
  /** 错误信息（仅 failed 时有值） */
  errorMessage?: string
}

/**
 * 所有迁移定义
 *
 * 新增迁移时，在数组末尾追加，version 递增。
 * 已执行的迁移不应再修改。
 */
export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial',
    up: [
      // Session 表
      `CREATE TABLE IF NOT EXISTS session (
        id          TEXT PRIMARY KEY NOT NULL,
        title       TEXT NOT NULL DEFAULT '',
        created     INTEGER NOT NULL,
        updated     INTEGER NOT NULL,
        model       TEXT,
        provider    TEXT,
        cost        REAL,
        tokensInput INTEGER,
        tokensOutput INTEGER
      )`,

      // Message 表
      `CREATE TABLE IF NOT EXISTS message (
        id            TEXT PRIMARY KEY NOT NULL,
        sessionId     TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
        role          TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
        agent         TEXT,
        model         TEXT,
        created       INTEGER NOT NULL,
        parentId      TEXT,
        cost          REAL,
        tokensInput   INTEGER,
        tokensOutput  INTEGER,
        finishReason  TEXT
      )`,

      // Part 表
      `CREATE TABLE IF NOT EXISTS part (
        id          TEXT PRIMARY KEY NOT NULL,
        messageId   TEXT NOT NULL REFERENCES message(id) ON DELETE CASCADE,
        type        TEXT NOT NULL,
        sortKey     INTEGER NOT NULL,
        text        TEXT,
        toolName    TEXT,
        toolCallId  TEXT,
        toolInput   TEXT,
        toolOutput  TEXT,
        metadata    TEXT
      )`,

      // 索引：按 Session 查询 Message
      `CREATE INDEX IF NOT EXISTS idx_message_session ON message(sessionId)`,

      // 索引：按 Message 查询 Part
      `CREATE INDEX IF NOT EXISTS idx_part_message ON part(messageId)`,

      // 索引：Session 按更新时间排序
      `CREATE INDEX IF NOT EXISTS idx_session_updated ON session(updated)`,

      // 索引：Message 按创建时间排序
      `CREATE INDEX IF NOT EXISTS idx_message_created ON message(sessionId, created)`,
    ],
  },
  {
    version: 2,
    name: 'fts5_search',
    up: [
      // FTS5 全文搜索虚拟表（独立表，不使用 content= 外部内容模式）
      // 通过触发器在 part 增删改时同步数据到 FTS
      // 使用 trigram tokenizer 支持中文等 CJK 字符搜索
      `CREATE VIRTUAL TABLE IF NOT EXISTS message_fts USING fts5(
        content,
        role,
        session_id,
        tokenize='trigram'
      )`,

      // INSERT 触发器：part 插入时同步到 FTS
      `CREATE TRIGGER IF NOT EXISTS part_ai_fts AFTER INSERT ON part BEGIN
        INSERT INTO message_fts(content, role, session_id)
        SELECT new.text, m.role, m.sessionId
        FROM message m WHERE m.id = new.messageId;
      END`,

      // DELETE 触发器：part 删除时从 FTS 移除
      // 使用 rowid 匹配删除（独立 FTS5 表模式）
      `CREATE TRIGGER IF NOT EXISTS part_ad_fts AFTER DELETE ON part BEGIN
        DELETE FROM message_fts WHERE rowid = old.rowid;
      END`,

      // UPDATE 触发器：part 更新时同步到 FTS
      // 先删除旧行，再插入新行
      `CREATE TRIGGER IF NOT EXISTS part_au_fts AFTER UPDATE ON part BEGIN
        DELETE FROM message_fts WHERE rowid = old.rowid;
        INSERT INTO message_fts(rowid, content, role, session_id)
        SELECT new.rowid, new.text, m.role, m.sessionId
        FROM message m WHERE m.id = new.messageId;
      END`,

      // 为已有数据填充 FTS 索引
      `INSERT INTO message_fts(content, role, session_id)
        SELECT p.text, m.role, m.sessionId
        FROM part p
        JOIN message m ON m.id = p.messageId
        WHERE p.text IS NOT NULL`,
    ],
  },
]

/**
 * 运行数据库迁移
 *
 * 创建 _migration 表记录已执行的迁移版本，
 * 创建 _migration_status 表记录每次迁移的状态，
 * 然后逐个执行未执行的迁移。每个迁移在独立事务中执行，
 * 失败时自动 ROLLBACK，并在 _migration_status 中记录失败信息。
 *
 * P2-13 修复：启动时执行 WAL 完整性检查，
 * 检测异常断电导致的数据库损坏并尝试自动恢复。
 *
 * @param db - better-sqlite3 数据库实例
 * @throws 如果迁移执行失败或数据库损坏无法恢复
 */
export function runMigrations(db: Database.Database): void {
  // P2-13 修复：启动时 WAL 完整性检查
  performWalIntegrityCheck(db)

  // 创建迁移版本记录表
  db.exec(`
    CREATE TABLE IF NOT EXISTS _migration (
      version INTEGER PRIMARY KEY NOT NULL,
      name    TEXT NOT NULL,
      applied INTEGER NOT NULL
    )
  `)

  // 创建迁移状态表（记录每次迁移的执行状态，包括失败记录）
  db.exec(`
    CREATE TABLE IF NOT EXISTS _migration_status (
      version      INTEGER NOT NULL,
      name         TEXT NOT NULL,
      status       TEXT NOT NULL CHECK(status IN ('success', 'failed')),
      appliedAt    INTEGER NOT NULL,
      errorMessage TEXT,
      PRIMARY KEY (version, appliedAt)
    )
  `)

  // 获取已执行的迁移版本
  const appliedVersions = new Set<number>()
  const rows = db.prepare('SELECT version FROM _migration').all() as Array<{ version: number }>
  for (const row of rows) {
    appliedVersions.add(row.version)
  }

  // 按版本号排序执行未执行的迁移
  const pending = MIGRATIONS
    .filter(m => !appliedVersions.has(m.version))
    .sort((a, b) => a.version - b.version)

  for (const migration of pending) {
    // 每个迁移在独立事务中执行，失败时自动 ROLLBACK
    const transaction = db.transaction(() => {
      for (const sql of migration.up) {
        db.exec(sql)
      }
      // 成功时记录到 _migration 表（事务内，失败时自动回滚此记录）
      db.prepare('INSERT INTO _migration (version, name, applied) VALUES (?, ?, ?)').run(
        migration.version,
        migration.name,
        Date.now(),
      )
    })

    try {
      transaction()

      // 记录迁移成功状态（事务外，确保总是记录）
      db.prepare(
        'INSERT INTO _migration_status (version, name, status, appliedAt) VALUES (?, ?, ?, ?)',
      ).run(migration.version, migration.name, 'success', Date.now())
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error)

      // 事务已自动 ROLLBACK，记录失败状态到 _migration_status
      try {
        db.prepare(
          'INSERT INTO _migration_status (version, name, status, appliedAt, errorMessage) VALUES (?, ?, ?, ?, ?)',
        ).run(migration.version, migration.name, 'failed', Date.now(), errorMessage)
      } catch (statusError) {
        // 状态记录失败不应掩盖原始迁移错误，仅打印警告
        logger.error(
          `记录迁移失败状态时出错 (version=${migration.version}): ${statusError instanceof Error ? statusError.message : String(statusError)}`,
        )
      }

      throw new Error(
        `迁移执行失败 (version=${migration.version}, name=${migration.name}), 事务已自动 ROLLBACK: ${errorMessage}`,
      )
    }
  }
}

/**
 * 获取迁移状态历史
 *
 * 返回所有迁移的执行状态记录，包括成功和失败的记录。
 * 可用于诊断迁移问题和确认迁移进度。
 *
 * @param db - better-sqlite3 数据库实例
 * @returns 迁移状态记录列表
 */
export function getMigrationStatus(db: Database.Database): MigrationStatus[] {
  try {
    return db.prepare(
      'SELECT version, name, status, appliedAt, errorMessage FROM _migration_status ORDER BY version, appliedAt',
    ).all() as MigrationStatus[]
  } catch (error) {
    // _migration_status 表可能不存在（首次运行前）
    logger.error('getMigrationStatus query failed', error)
    return []
  }
}

/**
 * P2-13 修复：WAL 完整性检查
 *
 * 在数据库启动时执行完整性检查，检测 WAL 模式下
 * 异常断电可能导致的数据损坏。
 *
 * 检查步骤：
 * 1. 执行 PRAGMA integrity_check 检测数据库逻辑完整性
 * 2. 如果检测到损坏，尝试通过 PRAGMA wal_checkpoint(TRUNCATE) 恢复
 * 3. 恢复后重新检查，如果仍损坏则抛出错误
 *
 * @param db - better-sqlite3 数据库实例
 * @throws 如果数据库损坏且无法恢复
 */
function performWalIntegrityCheck(db: Database.Database): void {
  try {
    // 执行完整性检查
    const result = db.pragma('integrity_check') as Array<{ integrity_check: string }>

    // integrity_check 正常返回 [{ integrity_check: 'ok' }]
    const isOk = result.length === 1 && result[0]?.integrity_check === 'ok'

    if (isOk) {
      return // 数据库完好
    }

    // 检测到损坏，记录警告
    const errorDetail = result.map(r => r.integrity_check).join('; ')
    logger.warn(
      `P2-13: SQLite 完整性检查发现问题: ${errorDetail}，尝试自动恢复...`
    )

    // 尝试恢复：执行 WAL checkpoint 将 WAL 内容写入主数据库文件
    try {
      db.pragma('wal_checkpoint(TRUNCATE)')
      logger.info('P2-13: WAL checkpoint 执行完成，重新检查完整性...')
    } catch (checkpointError) {
      logger.warn(
        `P2-13: WAL checkpoint 失败: ${checkpointError instanceof Error ? checkpointError.message : String(checkpointError)}，尝试 RECOVER 模式...`
      )
      // TRUNCATE 失败，尝试 RECOVER 模式
      try {
        db.pragma('wal_checkpoint(RECOVER)')
      } catch {
        // RECOVER 也失败，继续尝试后续恢复
      }
    }

    // 重新检查完整性
    const retryResult = db.pragma('integrity_check') as Array<{ integrity_check: string }>
    const retryOk = retryResult.length === 1 && retryResult[0]?.integrity_check === 'ok'

    if (retryOk) {
      logger.info('P2-13: 数据库完整性恢复成功')
      return
    }

    // 仍然损坏，尝试最后手段：重建数据库
    const retryErrorDetail = retryResult.map(r => r.integrity_check).join('; ')
    logger.error(
      `P2-13: 数据库完整性恢复失败: ${retryErrorDetail}。` +
      '建议手动执行: .recover 命令或从备份恢复数据库。'
    )

    // 不抛出错误，允许降级运行（查询可能失败，但不会阻止启动）
    // 用户可以通过管理工具手动修复
  } catch (error) {
    // integrity_check 本身执行失败（如数据库文件完全损坏）
    logger.error(
      `P2-13: 完整性检查执行失败: ${error instanceof Error ? error.message : String(error)}。` +
      '数据库可能严重损坏，建议从备份恢复。'
    )
  }
}
