/**
 * 文件路径集中配置
 *
 * 所有文件路径常量统一在此管理，
 * 避免在业务代码中硬编码路径字符串。
 *
 * @module config/paths
 */

import path from 'node:path'
import os from 'node:os'

const HOME = os.homedir()

export const PATHS = {
  /** 项目根数据目录 */
  SKILL_CANVAS_DIR: path.join(HOME, '.skill-canvas'),
  /** Claude 配置目录 */
  CLAUDE_DIR: path.join(HOME, '.claude'),
  /** MEMORY.md 文件路径 */
  MEMORY_FILE: path.join(HOME, '.skill-canvas', 'MEMORY.md'),
  /** DEVELOP.md 文件路径 */
  DEVELOP_MD: path.join(HOME, '.claude', 'DEVELOP.md'),
  /** DESIGN.md 文件路径 */
  DESIGN_MD: path.join(HOME, '.claude', 'DESIGN.md'),
  /** Agent 记忆目录 */
  AGENT_MEMORY_DIR: path.join(HOME, '.skill-canvas', 'memory'),
  /** Agent 本地记忆目录 */
  AGENT_MEMORY_LOCAL: path.join(HOME, '.skill-canvas', 'memory', 'local'),
  /** Claude 项目目录 */
  CLAUDE_PROJECTS_DIR: path.join(HOME, '.claude', 'projects'),
  /** 数据目录 */
  DATA_DIR: path.join(HOME, '.skill-canvas', 'data'),
  /** Dream 锁文件 */
  DREAM_LOCK_FILE: path.join(HOME, '.skill-canvas', 'data', 'dream.lock'),
  /** MCP Token 存储目录 */
  MCP_TOKEN_DIR: path.join(HOME, '.skill-canvas', 'mcp-tokens'),
  /** 全局 Rules 目录 */
  GLOBAL_RULES_DIR: path.join(HOME, '.claude', 'rules'),
  /** Claude settings.json */
  CLAUDE_SETTINGS: path.join(HOME, '.claude', 'settings.json'),
  /** MCP 配置文件(全局) */
  MCP_CONFIG: path.join(HOME, '.claude', 'mcp.json'),
  /** Agent 角色目录（相对于项目根目录） */
  AGENTS_DIR: '.skill-canvas/agents',
  /** 执行日志历史目录 */
  HISTORY_DIR: path.join(HOME, '.skill-canvas', 'history'),
  /** 项目级记忆目录名（相对于项目根目录） */
  PROJECT_MEMORY_DIR: '.skill-canvas/memory',
  /** 本地记忆目录名（相对于项目根目录） */
  LOCAL_MEMORY_DIR: '.skill-canvas/memory/local',
  /** 项目根标记 */
  PROJECT_ROOT_MARKERS: ['.git', '.claude', '.skill-canvas'],

  /** 项目画像文件名（保存在项目根目录） */
  PROJECT_PROFILE_FILENAME: 'Snapshot.md',

  /** Dynamic Agent 角色存储目录（相对于 Skill 目录） */
  DYNAMIC_AGENTS_DIR: 'dynamic-agent/agents',

  /** Dynamic Agent 元数据文件 */
  DYNAMIC_AGENT_META: 'dynamic-agent/meta.json',
} as const