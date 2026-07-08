/**
 * NodePanel — 节点仓库面板
 *
 * 以拦截点分组展示内置 Skills，底部展示用户 Skills。
 * 支持搜索过滤和拖拽创建节点。
 *
 * @module components/NodePanel
 */

import { type DragEvent, useEffect, useState, type ReactNode } from 'react'
import {
  ArrowsIn, ArrowClockwise, Wrench, Scroll, LockSimple, Sparkle,
  Brain, Hammer, Dna, ArrowDown, ArrowUp, GearSix, MagnifyingGlass,
  FileText, FloppyDisk, Broom, Package, ShieldChevron, ShieldCheck,
  Plugs, FlowArrow, Users, ArrowsClockwise, Plug, CheckCircle,
  Lightbulb, Funnel, GitBranch,
} from '@phosphor-icons/react'
import type { NodeTemplate } from '../types'
import { useSkillRegistryStore, INTERCEPTION_POINTS, INTERCEPTION_POINT_ORDER, type InterceptionPointId, type SkillEntry } from '../store/useSkillRegistryStore'

/* ---- 图标映射（动态生成兜底） ---- */

/** 基础图标映射 — 非 Skill 节点 + 常见 Skill 图标 */
const baseIconMap: Record<string, ReactNode> = {
  _default: <Sparkle size={18} />,
  // 非 Skill 节点
  llm: <Brain size={18} />,
  toolSet: <Hammer size={18} />,
  evolution: <Dna size={18} />,
  entry: <ArrowDown size={18} />,
  exit: <ArrowUp size={18} />,
  // 拦截点图标
  filter: <Funnel size={18} />,
  brain: <Brain size={18} />,
  wrench: <Wrench size={18} />,
  sparkle: <Sparkle size={18} />,
  fork: <GitBranch size={18} />,
  users: <Users size={18} />,
  'arrow-clockwise': <ArrowClockwise size={18} />,
  // 内置 Skill 图标
  compress: <ArrowsIn size={18} />,
  errorRecovery: <ArrowClockwise size={18} />,
  toolExecution: <Wrench size={18} />,
  systemPrompt: <Scroll size={18} />,
  permission: <LockSimple size={18} />,
  postProcess: <Sparkle size={18} />,
  promptAssembly: <FileText size={18} />,
  promptCache: <FloppyDisk size={18} />,
  contextHygiene: <Broom size={18} />,
  skillWorkflow: <Package size={18} />,
  behaviorInstitution: <ShieldChevron size={18} />,
  blastRadiusPermission: <ShieldCheck size={18} />,
  hookGovernance: <Plugs size={18} />,
  toolRuntimePipeline: <FlowArrow size={18} />,
  multiAgentOrchestration: <Users size={18} />,
  agentLifecycle: <ArrowsClockwise size={18} />,
  mcpIntegration: <Plug size={18} />,
  verificationAgent: <CheckCircle size={18} />,
  promptOptimize: <Lightbulb size={18} />,
}

/** 获取图标：优先从映射表查找，兜底使用默认图标 */
function getIcon(iconKey: string): ReactNode {
  return baseIconMap[iconKey] ?? baseIconMap._default
}

/* ---- 拖拽处理 ---- */

function onDragStart(event: DragEvent<HTMLDivElement>, template: NodeTemplate) {
  const data = JSON.stringify(template)
  event.dataTransfer.setData('application/reactflow', data)
  event.dataTransfer.setData('text/plain', data)
  event.dataTransfer.effectAllowed = 'move'
}

/* ---- 拦截点 → Skill 映射 ---- */

/**
 * 将 Skill ID 映射到拦截点
 *
 * 根据 INTERCEPTION_POINTS 的 defaultSkillIds 反向映射，
 * 缺少映射的 Skill 默认分配到 postprocess 拦截点。
 */
function buildSkillToInterceptionPointMap(): Map<string, InterceptionPointId> {
  const map = new Map<string, InterceptionPointId>()
  for (const ip of INTERCEPTION_POINTS) {
    for (const skillId of ip.defaultSkillIds) {
      map.set(skillId, ip.id)
    }
  }
  return map
}

const skillToIpMap = buildSkillToInterceptionPointMap()

/* ---- 组件 ---- */

interface NodePanelProps {
  onOpenSettings?: () => void
}

export function NodePanel({ onOpenSettings }: NodePanelProps) {
  const [search, setSearch] = useState('')

  // 从 SkillRegistryStore 动态获取
  const initialize = useSkillRegistryStore((s) => s.initialize)
  const entries = useSkillRegistryStore((s) => s.entries)
  const loadingStatus = useSkillRegistryStore((s) => s.loadingStatus)
  const error = useSkillRegistryStore((s) => s.error)

  // 初始化 Skill 注册表
  useEffect(() => {
    initialize()
  }, [initialize])

  // 按拦截点分组 Skill entries（用户 Skill 单独分离）
  const interceptionPointGroups = new Map<InterceptionPointId, SkillEntry[]>()
  for (const ip of INTERCEPTION_POINTS) {
    interceptionPointGroups.set(ip.id, [])
  }

  // 用户 Skill 单独收集，不分配到拦截点
  const userSkillEntries: SkillEntry[] = []

  // 将 entries 分配到拦截点或用户 Skill 列表
  for (const entry of entries.filter((e) => !e.disabled)) {
    // 用户 Skill 独立显示在底部"用户 SKILLS"区域
    if (entry.source === 'user') {
      userSkillEntries.push(entry)
      continue
    }
    const subType = entry.subType ?? entry.manifest.id
    const ipId = skillToIpMap.get(subType) ?? skillToIpMap.get(entry.manifest.id) ?? 'postprocess'
    const group = interceptionPointGroups.get(ipId)
    if (group) {
      group.push(entry)
    } else {
      // 兜底：分配到 postprocess
      interceptionPointGroups.get('postprocess')!.push(entry)
    }
  }

  // 搜索过滤
  const filteredInterceptionPoints = search
    ? INTERCEPTION_POINTS.filter((ip) => {
        // 拦截点名称匹配
        if (ip.label.toLowerCase().includes(search.toLowerCase())) return true
        if (ip.description.toLowerCase().includes(search.toLowerCase())) return true
        // 拦截点下的 Skill 匹配
        const group = interceptionPointGroups.get(ip.id) ?? []
        return group.some((e) =>
          e.manifest.label.toLowerCase().includes(search.toLowerCase()) ||
          e.manifest.description.toLowerCase().includes(search.toLowerCase())
        )
      })
    : INTERCEPTION_POINTS

  // 搜索过滤用户 Skill
  const filteredUserSkills = search
    ? userSkillEntries.filter((e) =>
        e.manifest.label.toLowerCase().includes(search.toLowerCase()) ||
        e.manifest.description.toLowerCase().includes(search.toLowerCase())
      )
    : userSkillEntries

  return (
    <aside
      className="w-full h-full flex flex-col overflow-hidden"
      style={{ background: 'var(--color-panel)', borderRight: '1px solid var(--color-border)' }}
    >
      {/* 面板头部：标题 + 设置按钮 */}
      <div className="panel-header" style={{ justifyContent: 'space-between' }}>
        <span style={{ fontSize: 'var(--text-base)', fontWeight: 'var(--font-medium)' }}>
          Agent Loop
        </span>
        <button className="icon-btn" onClick={onOpenSettings} title="设置">
          <GearSix size={18} />
        </button>
      </div>

      {/* 搜索框 */}
      <div style={{ padding: 'var(--space-3)', flexShrink: 0 }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 'var(--space-2)',
            height: '32px',
            padding: '0 var(--space-3)',
            background: 'var(--color-input)',
            border: '1px solid var(--color-border)',
            borderRadius: 'var(--radius-md)',
          }}
        >
          <MagnifyingGlass size={15} style={{ color: 'var(--color-text-tertiary)', flexShrink: 0 }} />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索拦截点或 Skill..."
            style={{
              flex: 1,
              background: 'transparent',
              border: 'none',
              outline: 'none',
              color: 'var(--color-text)',
              fontSize: 'var(--text-sm)',
              fontFamily: 'var(--font-sans)',
              lineHeight: 1,
            }}
          />
        </div>
      </div>

      {/* 加载/错误状态提示 */}
      {loadingStatus === 'loading' && (
        <div style={{ padding: 'var(--space-3)', color: 'var(--color-text-tertiary)', fontSize: 'var(--text-sm)', textAlign: 'center' }}>
          加载中...
        </div>
      )}
      {loadingStatus === 'error' && (
        <div style={{ padding: 'var(--space-3)', color: 'var(--color-danger)', fontSize: 'var(--text-sm)', textAlign: 'center' }}>
          无法加载 Skill 列表
          {error && <div style={{ fontSize: 11, marginTop: 4, color: 'var(--color-text-tertiary)' }}>{error}</div>}
        </div>
      )}

      {/* 节点列表 */}
      <nav style={{ flex: 1, overflowY: 'auto', padding: 'var(--space-2) 0' }}>
        {/* 拦截点分组 */}
        <div className="panel-section-title" style={{ color: 'var(--color-text-tertiary)', fontSize: 10, letterSpacing: 1 }}>
          INTERCEPTION POINTS
        </div>

        {filteredInterceptionPoints.map((ip) => {
          const group = interceptionPointGroups.get(ip.id) ?? []
          // 搜索过滤 Skill
          const filteredGroup = search
            ? group.filter((e) =>
                e.manifest.label.toLowerCase().includes(search.toLowerCase()) ||
                e.manifest.description.toLowerCase().includes(search.toLowerCase())
              )
            : group

          return (
            <div key={ip.id}>
              {/* 拦截点标题 */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '6px 12px',
                  cursor: 'default',
                }}
              >
                {/* 拦截点图标 */}
                <span style={{ color: ip.color, display: 'flex', alignItems: 'center' }}>
                  {getIcon(ip.icon)}
                </span>
                {/* 拦截点名称 */}
                <span style={{
                  color: 'var(--color-text)',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 600,
                  flex: 1,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}>
                  {ip.label}
                </span>
                {/* Skill 数量 */}
                <span style={{
                  fontSize: 10,
                  color: ip.color,
                  background: `${ip.color}20`,
                  padding: '0 5px',
                  borderRadius: 6,
                  flexShrink: 0,
                }}>
                  {group.length}
                </span>
              </div>

              {/* 拦截点下的 Skill 列表 */}
              {filteredGroup.map((entry) => {
                const subType = entry.subType ?? entry.manifest.id
                const template: NodeTemplate = {
                  type: 'skillNode',
                  label: entry.manifest.label || entry.manifest.id,
                  description: entry.manifest.description || '',
                  category: entry.manifest.category,
                  icon: entry.manifest.icon || subType,
                  color: ip.color,
                  nodeType: 'skillNode',
                  subType,
                  skillKind: entry.manifest.type,
                }

                return (
                  <div
                    key={`${ip.id}-${entry.manifest.id}`}
                    className="list-item"
                    draggable
                    onDragStart={(e) => onDragStart(e, template)}
                    title={entry.manifest.description}
                    style={{ paddingLeft: 28 }}
                  >
                    {/* Skill 图标 */}
                    <span style={{ color: ip.color, display: 'flex', alignItems: 'center' }}>
                      {getIcon(entry.manifest.icon || subType)}
                    </span>
                    {/* Skill 标签 */}
                    <span style={{
                      color: 'var(--color-text)',
                      fontSize: 'var(--text-sm)',
                      flex: 1,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}>
                      {entry.manifest.label}
                    </span>
                    {/* 来源标识 */}
                    {entry.source === 'mcp' && (
                      <span style={{
                        fontSize: 9,
                        padding: '1px 4px',
                        borderRadius: 3,
                        background: 'var(--color-surface)',
                        color: 'var(--color-text-tertiary)',
                        flexShrink: 0,
                      }}>
                        MCP{entry.mcpServerName ? `:${entry.mcpServerName}` : ''}
                      </span>
                    )}
                    {/* 脚本类型标识 */}
                    {entry.manifest.type === 'script' && (
                      <span style={{
                        fontSize: 9,
                        padding: '1px 4px',
                        borderRadius: 3,
                        background: 'var(--color-success)20',
                        color: 'var(--color-success)',
                        flexShrink: 0,
                      }}>
                        PY
                      </span>
                    )}
                    {/* 类型色点 */}
                    <span style={{
                      width: '8px',
                      height: '8px',
                      borderRadius: '50%',
                      flexShrink: 0,
                      backgroundColor: ip.color,
                    }} />
                  </div>
                )
              })}

              {/* 无 Skill 时显示提示 */}
              {group.length === 0 && (
                <div style={{
                  paddingLeft: 28,
                  paddingRight: 12,
                  padding: '4px 12px 4px 28px',
                  fontSize: 11,
                  color: 'var(--color-text-tertiary)',
                  fontStyle: 'italic',
                }}>
                  {ip.id === 'llm' ? 'LLM 模型调用' : '无挂载 Skill'}
                </div>
              )}
            </div>
          )
        })}

        {/* 入口/出口节点 */}
        <div style={{ marginTop: 8 }}>
          <div className="panel-section-title">ENTRY / EXIT</div>
          {[
            { type: 'entryNode', label: '入口', description: '接收用户消息', icon: 'entry', color: 'var(--color-warning)', nodeType: 'entryNode' as const, subType: 'entry' },
            { type: 'exitNode', label: '出口', description: '输出到对话框', icon: 'exit', color: 'var(--color-warning)', nodeType: 'exitNode' as const, subType: 'exit' },
          ].map((template) => (
            <div
              key={template.type + '-' + template.subType}
              className="list-item"
              draggable
              onDragStart={(e) => onDragStart(e, template as NodeTemplate)}
              title={template.description}
            >
              <span style={{ color: 'var(--color-text-secondary)', display: 'flex', alignItems: 'center' }}>
                {getIcon(template.icon)}
              </span>
              <span style={{
                color: 'var(--color-text)',
                fontSize: 'var(--text-sm)',
                flex: 1,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}>
                {template.label}
              </span>
              <span style={{
                width: '8px',
                height: '8px',
                borderRadius: '50%',
                flexShrink: 0,
                backgroundColor: template.color,
              }} />
            </div>
          ))}
        </div>

        {/* 用户 Skills 区域 */}
        <div style={{ marginTop: 8 }}>
          <div className="panel-section-title" style={{ color: 'var(--color-text-tertiary)', fontSize: 10, letterSpacing: 1 }}>
            用户 SKILLS
          </div>

          {filteredUserSkills.map((entry) => {
            const subType = entry.subType ?? entry.manifest.id
            const template: NodeTemplate = {
              type: 'skillNode',
              label: entry.manifest.label || entry.manifest.id,
              description: entry.manifest.description || '',
              category: entry.manifest.category,
              icon: entry.manifest.icon || subType,
              color: 'var(--color-orange-bright)',
              nodeType: 'skillNode',
              subType,
              isUserSkill: true,
              skillKind: entry.manifest.type,
            }

            return (
              <div
                key={`user-${entry.manifest.id}`}
                className="list-item"
                draggable
                onDragStart={(e) => onDragStart(e, template)}
                title={entry.manifest.description}
              >
                {/* Skill 图标 */}
                <span style={{ color: 'var(--color-orange-bright)', display: 'flex', alignItems: 'center' }}>
                  {getIcon(entry.manifest.icon || subType)}
                </span>
                {/* Skill 标签 */}
                <span style={{
                  color: 'var(--color-text)',
                  fontSize: 'var(--text-sm)',
                  flex: 1,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}>
                  {entry.manifest.label}
                </span>
                {/* 用户来源标识 */}
                <span style={{
                  fontSize: 9,
                  padding: '1px 4px',
                  borderRadius: 3,
                  background: 'var(--color-orange-bright)', opacity: 0.12,
                  color: 'var(--color-orange-bright)',
                  flexShrink: 0,
                }}>
                  用户
                </span>
                {/* 脚本类型标识 */}
                {entry.manifest.type === 'script' && (
                  <span style={{
                    fontSize: 9,
                    padding: '1px 4px',
                    borderRadius: 3,
                    background: 'var(--color-success)20',
                    color: 'var(--color-success)',
                    flexShrink: 0,
                  }}>
                    PY
                  </span>
                )}
                {/* 类型色点 */}
                <span style={{
                  width: '8px',
                  height: '8px',
                  borderRadius: '50%',
                  flexShrink: 0,
                  backgroundColor: 'var(--color-orange-bright)',
                }} />
              </div>
            )
          })}

          {/* 无用户 Skill 时显示提示 */}
          {filteredUserSkills.length === 0 && (
            <div style={{
              paddingLeft: 12,
              paddingRight: 12,
              padding: '4px 12px',
              fontSize: 11,
              color: 'var(--color-text-tertiary)',
              fontStyle: 'italic',
            }}>
              暂无用户自定义 Skill
            </div>
          )}
        </div>
      </nav>
    </aside>
  )
}
