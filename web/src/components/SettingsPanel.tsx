/**
 * 设置面板主组件
 *
 * 布局容器 + Tab 切换，将各设置区域委托给子组件。
 * 包含错误边界，防止子组件崩溃导致整个面板黑屏。
 * @module components/SettingsPanel
 */

import { useState, useEffect, Component, type ReactNode } from 'react'
import {
  GearSix, Plug, Anchor, Scroll, Brain, X,
  Dna, ChartBar, FloppyDisk, SquaresFour,
  Users, Sparkle, Warning,
} from '@phosphor-icons/react'
import { EvolutionPanel } from './EvolutionPanel'
import { ABTestPanel } from './ABTestPanel'
import { CheckpointPanel } from './CheckpointPanel'
import { HooksSection, McpSection, RulesSection, ModelSection, TemplateSection, AgentSection, SkillSection } from './settings'
import { s } from './settings/shared'
import { useV2Store } from '../store/useV2Store'

/* ---- 错误边界：防止单个 Tab 崩溃导致整个面板黑屏 ---- */
interface ErrorBoundaryProps {
  children: ReactNode
  name: string
}

interface ErrorBoundaryState {
  hasError: boolean
  error: Error | null
}

class SettingsTabBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props)
    this.state = { hasError: false, error: null }
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--color-warning)' }}>
            <Warning size={20} weight="fill" />
            <span style={{ fontSize: 15, fontWeight: 600 }}>「{this.props.name}」加载失败</span>
          </div>
          <div style={{ fontSize: 13, color: 'var(--color-text-tertiary)', lineHeight: 1.6, fontFamily: 'var(--font-mono)', background: 'var(--color-canvas)', padding: 12, borderRadius: 6, overflow: 'auto', maxHeight: 200 }}>
            {this.state.error?.message ?? '未知错误'}
          </div>
          <button
            onClick={() => this.setState({ hasError: false, error: null })}
            style={{ padding: '6px 16px', borderRadius: 6, fontSize: 14, border: '1px solid var(--color-border)', cursor: 'pointer', background: 'var(--color-surface)', color: 'var(--color-text-secondary)', alignSelf: 'flex-start' }}
          >
            重试
          </button>
        </div>
      )
    }
    return this.props.children
  }
}

/* ---- Tab 类型定义 ---- */
type SettingsTab = 'hooks' | 'mcp' | 'rules' | 'models' | 'template' | 'agents' | 'skills' | 'evolution' | 'abtest' | 'checkpoint'

interface SettingsTabDef {
  key: SettingsTab
  label: string
  icon: typeof GearSix
  group: 'core' | 'lab'
}

const SETTINGS_TABS: SettingsTabDef[] = [
  { key: 'hooks', label: 'Hooks', icon: Anchor, group: 'core' },
  { key: 'mcp', label: 'MCP', icon: Plug, group: 'core' },
  { key: 'rules', label: '规则', icon: Scroll, group: 'core' },
  { key: 'models', label: '模型', icon: Brain, group: 'core' },
  { key: 'template', label: '模板', icon: SquaresFour, group: 'core' },
  { key: 'agents', label: '智能体', icon: Users, group: 'core' },
  { key: 'skills', label: '技能', icon: Sparkle, group: 'core' },
  { key: 'evolution', label: '进化', icon: Dna, group: 'lab' },
  { key: 'abtest', label: 'A/B', icon: ChartBar, group: 'lab' },
  { key: 'checkpoint', label: 'CP', icon: FloppyDisk, group: 'lab' },
]

interface SettingsPanelProps {
  onClose: () => void
}

/* ---- 主组件 ---- */
export function SettingsPanel({ onClose }: SettingsPanelProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>('hooks')
  const capabilitiesLoaded = useV2Store((s) => s.capabilitiesLoaded)
  const fetchCapabilities = useV2Store((s) => s.fetchCapabilities)

  useEffect(() => {
    fetchCapabilities()
  }, [fetchCapabilities])


  const coreTabs = SETTINGS_TABS.filter((t) => t.group === 'core')
  const labTabs = SETTINGS_TABS.filter((t) => t.group === 'lab')

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 50, display: 'flex' }}>
      {/* 遮罩 */}
      <div style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.5)' }} onClick={onClose} />

      {/* 面板主体 */}
      <div style={{ position: 'relative', marginLeft: 0, width: 720, height: '100%', ...s.panel, borderLeft: '1px solid var(--color-border)', display: 'flex', flexDirection: 'column', boxShadow: '0 0 40px rgba(0,0,0,0.5)' }}>
        {/* 头部 */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 20px', height: 48, borderBottom: '1px solid var(--color-border)', flexShrink: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <GearSix size={22} style={{ color: 'var(--color-text-secondary)' }} />
            <span style={{ ...s.textBase, ...s.semibold, ...s.text }}>设置</span>
          </div>
          <button onClick={onClose} style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--color-text-tertiary)' }}>
            <X size={22} />
          </button>
        </div>

        {/* 内容区 */}
        <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
          {/* 左侧导航 */}
          <nav style={{ width: 160, borderRight: '1px solid var(--color-border)', padding: '12px 0', flexShrink: 0, display: 'flex', flexDirection: 'column' }}>
            {/* 核心菜单 */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '0 8px' }}>
              {coreTabs.map((tab) => {
                const Icon = tab.icon
                const isActive = activeTab === tab.key
                return (
                  <button
                    key={tab.key}
                    onClick={() => setActiveTab(tab.key)}
                    style={{
                      width: '100%', display: 'flex', alignItems: 'center', gap: 10,
                      padding: '10px 12px', borderRadius: 6, fontSize: 15,
                      transition: 'all 150ms ease', cursor: 'pointer',
                      ...(isActive
                        ? { background: 'var(--color-accent-subtle)', color: 'var(--color-accent)', fontWeight: 600, borderLeftWidth: 3, borderLeftStyle: 'solid', borderLeftColor: 'var(--color-accent)' }
                        : { background: 'transparent', color: 'var(--color-text-secondary)' }),
                    }}
                  >
                    <Icon size={18} weight={isActive ? 'fill' : 'regular'} />
                    <span>{tab.label}</span>
                  </button>
                )
              })}
            </div>

            {/* 分隔线 + 实验区 */}
            <div style={{ marginTop: 32, marginBottom: 6, marginLeft: 12, marginRight: 12, height: 1, background: 'var(--color-border)' }} />

            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '0 8px' }}>
              <div style={{ padding: '4px 10px', fontSize: 13, fontWeight: 500, color: 'var(--color-text-tertiary)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>实验</div>
              {labTabs.map((tab) => {
                const Icon = tab.icon
                const isActive = activeTab === tab.key
                return (
                  <button
                    key={tab.key}
                    onClick={() => setActiveTab(tab.key)}
                    style={{
                      width: '100%', display: 'flex', alignItems: 'center', gap: 10,
                      padding: '10px 12px', borderRadius: 6, fontSize: 15,
                      transition: 'all 150ms ease', cursor: 'pointer',
                      ...(isActive
                        ? { background: 'var(--color-accent-subtle)', color: 'var(--color-accent)', fontWeight: 600, borderLeftWidth: 3, borderLeftStyle: 'solid', borderLeftColor: 'var(--color-accent)' }
                        : { background: 'transparent', color: 'var(--color-text-secondary)' }),
                    }}
                  >
                    <Icon size={18} weight={isActive ? 'fill' : 'regular'} />
                    <span>{tab.label}</span>
                  </button>
                )
              })}
            </div>
          </nav>

          {/* 右侧内容 — 所有 Tab 始终挂载，用 display:none 隐藏非活跃 Tab，避免卸载丢失 state */}
          <div style={{ flex: 1, minWidth: 0, overflow: 'hidden', background: 'var(--color-surface)' }}>
            {!capabilitiesLoaded ? (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: 'var(--color-text-tertiary)', fontSize: 14 }}>
                正在检测功能可用性...
              </div>
            ) : (
              <>
                <div style={{ display: activeTab === 'hooks' ? 'flex' : 'none', flexDirection: 'column', height: '100%' }}><SettingsTabBoundary name="Hooks"><HooksSection /></SettingsTabBoundary></div>
                <div style={{ display: activeTab === 'mcp' ? 'flex' : 'none', flexDirection: 'column', height: '100%' }}><SettingsTabBoundary name="MCP"><McpSection /></SettingsTabBoundary></div>
                <div style={{ display: activeTab === 'rules' ? 'flex' : 'none', flexDirection: 'column', height: '100%' }}><SettingsTabBoundary name="规则"><RulesSection /></SettingsTabBoundary></div>
                <div style={{ display: activeTab === 'models' ? 'flex' : 'none', flexDirection: 'column', height: '100%' }}><SettingsTabBoundary name="模型"><ModelSection /></SettingsTabBoundary></div>
                <div style={{ display: activeTab === 'template' ? 'flex' : 'none', flexDirection: 'column', height: '100%' }}><SettingsTabBoundary name="模板"><TemplateSection /></SettingsTabBoundary></div>
                <div style={{ display: activeTab === 'agents' ? 'flex' : 'none', flexDirection: 'column', height: '100%' }}><SettingsTabBoundary name="智能体"><AgentSection /></SettingsTabBoundary></div>
                <div style={{ display: activeTab === 'skills' ? 'flex' : 'none', flexDirection: 'column', height: '100%' }}><SettingsTabBoundary name="技能"><SkillSection /></SettingsTabBoundary></div>
                <div style={{ display: activeTab === 'evolution' ? 'flex' : 'none', flexDirection: 'column', height: '100%' }}><SettingsTabBoundary name="进化"><EvolutionPanel /></SettingsTabBoundary></div>
                <div style={{ display: activeTab === 'abtest' ? 'flex' : 'none', flexDirection: 'column', height: '100%' }}><SettingsTabBoundary name="A/B"><ABTestPanel /></SettingsTabBoundary></div>
                <div style={{ display: activeTab === 'checkpoint' ? 'flex' : 'none', flexDirection: 'column', height: '100%' }}><SettingsTabBoundary name="CP"><CheckpointPanel /></SettingsTabBoundary></div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
