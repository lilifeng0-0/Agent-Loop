/**
 * Storage 模块导出
 *
 * @module storage
 */

import * as path from 'node:path'
import * as fs from 'node:fs'
import Database from 'better-sqlite3'
import { runMigrations } from './migrations.js'
import { SqliteStore } from './sqlite-store.js'
import { STORAGE_THRESHOLDS } from '../config/thresholds.js'

export { SkillReader } from './skill-reader.js'
export type { ParsedSkill, ParsedSubResource } from './skill-reader.js'
export { SkillWriter } from './skill-writer.js'
export { VersionStore } from './version-store.js'
export { SqliteStore } from './sqlite-store.js'
export { runMigrations, MIGRATIONS } from './migrations.js'
export type { Migration } from './migrations.js'
export type { SessionRow, MessageRow, PartRow, SessionStats, SearchResultRow, MessageRole, PartType, FinishReason } from './schema.js'

/**
 * 创建 SQLite 存储实例
 *
 * 工厂函数：初始化数据库连接、配置 WAL 模式和外键约束、
 * 执行迁移，返回 SqliteStore 实例。
 *
 * @param dataDir - 数据目录路径，数据库文件将创建在 dataDir/evo-forge.db
 * @returns 初始化完成的 SqliteStore 实例
 * @throws 如果数据库初始化或迁移失败
 */
export function createStore(dataDir: string): SqliteStore {
  // 确保数据目录存在
  fs.mkdirSync(dataDir, { recursive: true })

  const dbPath = path.join(dataDir, STORAGE_THRESHOLDS.DB_FILENAME)
  const db = new Database(dbPath)

  // 配置 WAL 模式 — 支持并发读取
  db.pragma('journal_mode = WAL')
  // P0-15: 设置 WAL auto_checkpoint — 每 1000 页（约 4MB）自动 checkpoint 一次
  // 防止 WAL 文件无限增长
  db.pragma('wal_autocheckpoint = 1000')
  // 启用外键约束
  db.pragma('foreign_keys = ON')
  // 设置 busy timeout — 等待锁最多 5 秒
  db.pragma(`busy_timeout = ${STORAGE_THRESHOLDS.BUSY_TIMEOUT}`)

  // 执行迁移
  runMigrations(db)

  return new SqliteStore(db)
}