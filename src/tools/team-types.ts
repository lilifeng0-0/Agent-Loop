/**
 * TeamTypes — Team 系统类型定义
 *
 * S6: 定义 Team、TeamMember、TeamTask 等核心类型，
 * 支持 Team 的创建/删除/查询和 Team-lead 与 teammate 通信。
 *
 * 核心设计：
 * - Team 由一个 lead 和多个 teammate 组成
 * - TeamMember 关联到 ActorRegistry 的 Actor
 * - Team-lead 通过 ActorInbox 与 teammate 通信
 * - TeamTask 描述 Team 级别的任务分配
 *
 * @module tools/team-types
 */

/** Team 成员角色 */
export type TeamMemberRole = 'lead' | 'teammate'

/** Team 任务状态 */
export type TeamTaskStatus = 'pending' | 'assigned' | 'in_progress' | 'completed' | 'failed'

/** Team 成员定义 */
export interface TeamMember {
  /** Agent ID（关联 ActorRegistry 中的 Actor） */
  agentId: string
  /** 显示名称 */
  name: string
  /** Agent 类型 */
  agentType: string
  /** 角色 */
  role: TeamMemberRole
  /** 是否在线 */
  isOnline?: boolean
  /** 当前任务 ID */
  currentTaskId?: string
}

/** Team 任务 */
export interface TeamTask {
  /** 任务 ID */
  taskId: string
  /** 任务描述 */
  description: string
  /** 分配给的成员 ID */
  assigneeId?: string
  /** 任务状态 */
  status: TeamTaskStatus
  /** 任务输出 */
  output?: string
  /** 创建时间 */
  createdAt: number
  /** 完成时间 */
  completedAt?: number
  /** 优先级 */
  priority: 'high' | 'medium' | 'low'
}

/** Team 定义 */
export interface TeamType {
  /** Team 唯一标识 */
  teamId: string
  /** Team 名称 */
  name: string
  /** Team 描述 */
  description?: string
  /** Team 成员列表 */
  members: TeamMember[]
  /** Team lead 的 agentId */
  lead: string
  /** Team 任务列表 */
  taskList: TeamTask[]
  /** 创建时间 */
  createdAt: number
  /** 是否活跃 */
  isActive: boolean
}

/** Team 创建选项 */
export interface TeamCreateOptions {
  /** Team 名称 */
  name: string
  /** Team 描述 */
  description?: string
  /** 初始成员列表 */
  members?: Omit<TeamMember, 'role'>[]
  /** Lead 的 agentId */
  lead?: string
}

/** Team 查询选项 */
export interface TeamQueryOptions {
  /** 是否只查询活跃 Team */
  activeOnly?: boolean
  /** 按 lead 过滤 */
  leadId?: string
}