/**
 * TeamRegistry — Team 注册表
 *
 * S6: 管理 Team 的创建/删除/查询，Team 与 ActorRegistry 的 Actor 关联，
 * 以及 Team-lead 通过 ActorInbox 与 teammate 通信。
 *
 * 核心职责：
 * - Team 的创建和删除
 * - 成员管理（添加/移除/查询）
 * - 任务分配和状态追踪
 * - 广播消息到所有 Team 成员
 * - Team 生命周期管理
 *
 * @module tools/team-registry
 */

import { randomUUID } from 'node:crypto'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname } from 'node:path'
import type { ActorInbox } from './actor-inbox.js'
import type {
  TeamType,
  TeamMember,
  TeamTask,

  TeamTaskStatus,
  TeamCreateOptions,
  TeamQueryOptions,
} from './team-types.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('TeamRegistry')

/**
 * Team 注册表
 *
 * 管理所有 Team 实例，提供创建、删除、查询和通信功能。
 *
 * @example
 * ```typescript
 * const registry = new TeamRegistry(inbox)
 *
 * // 创建 Team
 * const team = registry.createTeam({
 *   name: '开发团队',
 *   members: [
 *     { agentId: 'agent-1', name: 'Alice', agentType: 'explore' },
 *     { agentId: 'agent-2', name: 'Bob', agentType: 'verify' },
 *   ],
 * })
 *
 * // 添加成员
 * registry.addMember(team.teamId, { agentId: 'agent-3', name: 'Charlie', agentType: 'plan' })
 *
 * // 分配任务
 * registry.assignTask(team.teamId, { description: '探索代码库', assigneeId: 'agent-1', priority: 'high' })
 *
 * // 广播消息
 * registry.broadcast(team.teamId, 'lead', 'notification', { text: '开始工作' })
 * ```
 */
export class TeamRegistry {
  /** Team 映射 */
  private teams: Map<string, TeamType> = new Map()

  /** ActorInbox 实例（用于 Team 间通信） */
  private inbox: ActorInbox

  /** 持久化文件路径（可选） */
  private filePath: string | undefined

  constructor(inbox: ActorInbox, filePath?: string) {
    this.inbox = inbox
    this.filePath = filePath
    if (filePath) {
      this.load().catch(err => {
        logger.warn('加载持久化数据失败:', err)
      })
    }
  }

  /**
   * 从 JSON 文件加载 Team 数据
   */
  private async load(): Promise<void> {
    if (!this.filePath) return
    try {
      if (!existsSync(this.filePath)) return
      const content = await readFile(this.filePath, 'utf-8')
      const data = JSON.parse(content) as TeamType[]
      if (!Array.isArray(data)) return
      for (const team of data) {
        if (team.teamId) {
          this.teams.set(team.teamId, team)
        }
      }
    } catch (err) {
      logger.warn('加载持久化数据失败:', err)
    }
  }

  /**
   * 保存 Team 数据到 JSON 文件
   */
  private async save(): Promise<void> {
    if (!this.filePath) return
    try {
      const dir = dirname(this.filePath)
      if (!existsSync(dir)) {
        await mkdir(dir, { recursive: true })
      }
      const data = Array.from(this.teams.values())
      await writeFile(this.filePath, JSON.stringify(data, null, 2), 'utf-8')
    } catch (err) {
      logger.warn('保存持久化数据失败:', err)
    }
  }

  /**
   * 创建 Team
   *
   * @param options - Team 创建选项
   * @returns 创建的 Team
   */
  createTeam(options: TeamCreateOptions): TeamType {
    const teamId = `team-${Date.now()}-${randomUUID().substring(0, 8)}`

    // 构建 lead 成员
    const leadId = options.lead ?? 'main'
    const leadMember: TeamMember = {
      agentId: leadId,
      name: 'Lead',
      agentType: 'general-purpose',
      role: 'lead',
      isOnline: true,
    }

    // 构建初始成员
    const members: TeamMember[] = [leadMember]
    if (options.members) {
      for (const m of options.members) {
        members.push({
          ...m,
          role: 'teammate',
          isOnline: true,
        })
      }
    }

    const team: TeamType = {
      teamId,
      name: options.name,
      description: options.description,
      members,
      lead: leadId,
      taskList: [],
      createdAt: Date.now(),
      isActive: true,
    }

    this.teams.set(teamId, team)
    this.save()
    return { ...team }
  }

  /**
   * 删除 Team
   *
   * 通知所有成员 Team 已解散，然后移除 Team。
   *
   * @param teamId - Team ID
   * @returns 是否成功删除
   */
  deleteTeam(teamId: string): boolean {
    const team = this.teams.get(teamId)
    if (!team) return false

    // 通知所有成员 Team 已解散
    for (const member of team.members) {
      this.inbox.send('system', member.agentId, 'notification', {
        type: 'team-dissolved',
        teamId,
        teamName: team.name,
      })
    }

    const deleted = this.teams.delete(teamId)
    if (deleted) this.save()
    return deleted
  }

  /**
   * 获取 Team
   *
   * @param teamId - Team ID
   * @returns Team 定义，不存在则返回 undefined
   */
  getTeam(teamId: string): TeamType | undefined {
    const team = this.teams.get(teamId)
    return team ? { ...team, members: [...team.members], taskList: [...team.taskList] } : undefined
  }

  /**
   * 查询 Team 列表
   *
   * @param options - 查询选项
   * @returns Team 数组
   */
  listTeams(options?: TeamQueryOptions): TeamType[] {
    let teams = Array.from(this.teams.values())

    if (options?.activeOnly) {
      teams = teams.filter(t => t.isActive)
    }

    if (options?.leadId) {
      teams = teams.filter(t => t.lead === options.leadId)
    }

    return teams.map(t => ({ ...t, members: [...t.members], taskList: [...t.taskList] }))
  }

  /**
   * 添加成员到 Team
   *
   * @param teamId - Team ID
   * @param member - 成员信息
   * @returns 更新后的 Team，不存在则返回 undefined
   */
  addMember(teamId: string, member: Omit<TeamMember, 'role'>): TeamType | undefined {
    const team = this.teams.get(teamId)
    if (!team) return undefined

    // 检查是否已是成员
    if (team.members.some(m => m.agentId === member.agentId)) {
      return { ...team, members: [...team.members], taskList: [...team.taskList] }
    }

    const newMember: TeamMember = {
      ...member,
      role: 'teammate',
      isOnline: true,
    }

    team.members.push(newMember)

    // 通知新成员加入
    this.inbox.send('system', member.agentId, 'notification', {
      type: 'team-joined',
      teamId,
      teamName: team.name,
    })

    // 通知 lead
    this.inbox.send('system', team.lead, 'notification', {
      type: 'team-member-added',
      teamId,
      memberName: member.name,
      memberAgentId: member.agentId,
    })

    this.save()
    return { ...team, members: [...team.members], taskList: [...team.taskList] }
  }

  /**
   * 从 Team 移除成员
   *
   * Lead 不能被移除。
   *
   * @param teamId - Team ID
   * @param agentId - 成员 Agent ID
   * @returns 是否成功移除
   */
  removeMember(teamId: string, agentId: string): boolean {
    const team = this.teams.get(teamId)
    if (!team) return false

    // Lead 不能被移除
    if (team.lead === agentId) {
      return false
    }

    const idx = team.members.findIndex(m => m.agentId === agentId)
    if (idx === -1) return false

    team.members.splice(idx, 1)

    // 通知被移除的成员
    this.inbox.send('system', agentId, 'notification', {
      type: 'team-removed',
      teamId,
      teamName: team.name,
    })

    this.save()
    return true
  }

  /**
   * 获取 Team 成员列表
   *
   * @param teamId - Team ID
   * @returns 成员数组，Team 不存在则返回空数组
   */
  getMembers(teamId: string): TeamMember[] {
    const team = this.teams.get(teamId)
    return team ? [...team.members] : []
  }

  /**
   * 分配任务给 Team 成员
   *
   * @param teamId - Team ID
   * @param task - 任务信息
   * @returns 创建的 TeamTask
   */
  assignTask(
    teamId: string,
    task: { description: string; assigneeId?: string; priority?: 'high' | 'medium' | 'low' },
  ): TeamTask | undefined {
    const team = this.teams.get(teamId)
    if (!team) return undefined

    const taskId = `task-${Date.now()}-${randomUUID().substring(0, 8)}`

    const teamTask: TeamTask = {
      taskId,
      description: task.description,
      assigneeId: task.assigneeId,
      status: task.assigneeId ? 'assigned' : 'pending',
      createdAt: Date.now(),
      priority: task.priority ?? 'medium',
    }

    team.taskList.push(teamTask)

    // 通知被分配的成员
    if (task.assigneeId) {
      this.inbox.send(team.lead, task.assigneeId, 'command', {
        type: 'task-assignment',
        taskId,
        teamId,
        description: task.description,
        priority: task.priority,
      })
    }

    this.save()
    return { ...teamTask }
  }

  /**
   * 更新任务状态
   *
   * @param teamId - Team ID
   * @param taskId - 任务 ID
   * @param status - 新状态
   * @param output - 任务输出（可选）
   * @returns 更新后的 TeamTask，不存在则返回 undefined
   */
  updateTaskStatus(
    teamId: string,
    taskId: string,
    status: TeamTaskStatus,
    output?: string,
  ): TeamTask | undefined {
    const team = this.teams.get(teamId)
    if (!team) return undefined

    const task = team.taskList.find(t => t.taskId === taskId)
    if (!task) return undefined

    task.status = status
    if (output !== undefined) {
      task.output = output
    }
    if (status === 'completed' || status === 'failed') {
      task.completedAt = Date.now()
    }

    // 通知 lead 任务状态变更
    this.inbox.send(task.assigneeId ?? 'system', team.lead, 'notification', {
      type: 'task-status-update',
      taskId,
      teamId,
      status,
      output,
    })

    this.save()
    return { ...task }
  }

  /**
   * 获取 Team 任务列表
   *
   * @param teamId - Team ID
   * @param status - 按状态过滤（可选）
   * @returns 任务数组
   */
  getTasks(teamId: string, status?: TeamTaskStatus): TeamTask[] {
    const team = this.teams.get(teamId)
    if (!team) return []

    let tasks = team.taskList
    if (status) {
      tasks = tasks.filter(t => t.status === status)
    }

    return [...tasks]
  }

  /**
   * 广播消息到 Team 所有成员
   *
   * @param teamId - Team ID
   * @param fromActorId - 发送者 Agent ID
   * @param type - 消息类型
   * @param payload - 消息负载
   * @returns 发送的消息数量
   */
  broadcast(
    teamId: string,
    fromActorId: string,
    type: 'notification' | 'result' | 'command',
    payload: unknown,
  ): number {
    const team = this.teams.get(teamId)
    if (!team) return 0

    let count = 0
    for (const member of team.members) {
      if (member.agentId !== fromActorId) {
        this.inbox.send(fromActorId, member.agentId, type, {
          ...(typeof payload === 'object' && payload !== null ? payload as Record<string, unknown> : { data: payload }),
          _broadcast: true,
          _teamId: teamId,
        })
        count++
      }
    }

    return count
  }

  /**
   * 获取成员所属的所有 Team
   *
   * @param agentId - Agent ID
   * @returns Team 数组
   */
  getTeamsForMember(agentId: string): TeamType[] {
    return Array.from(this.teams.values())
      .filter(t => t.members.some(m => m.agentId === agentId))
      .map(t => ({ ...t, members: [...t.members], taskList: [...t.taskList] }))
  }

  /**
   * 设置 Team 活跃状态
   *
   * @param teamId - Team ID
   * @param isActive - 是否活跃
   */
  setActive(teamId: string, isActive: boolean): void {
    const team = this.teams.get(teamId)
    if (team) {
      team.isActive = isActive
      this.save()
    }
  }

  /**
   * 获取 Team 数量
   */
  getTeamCount(): number {
    return this.teams.size
  }

  /**
   * 清理所有 Team
   */
  clearAll(): void {
    this.teams.clear()
    this.save()
  }
}