/**
 * 模板配置区域
 *
 * 显示可用的 Agent Loop 工作流模板（Claude Code / Mimo Code / Open Code），
 * 用户可一键应用模板，切换拦截点 Skill 配置。
 *
 * P2-5: 应用模板前校验 Skill ID 是否在 SkillRegistry 中存在，
 *       不存在的 Skill 显示警告并自动跳过。
 * P2-6: 应用模板后显示操作结果反馈（成功/部分成功/失败）。
 *
 * @module components/settings/TemplateSection
 */

import { useState, useCallback } from 'react'
import { CheckCircle, Warning, X, Sparkle, Trash } from '@phosphor-icons/react'
import type { WorkflowTemplate } from '../../types'
import { useFlowStore } from '../../store/useFlowStore'
import { useSkillRegistryStore } from '../../store/useSkillRegistryStore'
import { s } from './shared'
import { slideInDown, useStaggerAnimation, transitions } from './animation-utils'
import { SmartTemplateDialog } from '../SmartTemplateDialog'

/** 预设工作流模板（单一数据源，WorkflowTemplates 也从此导入） */
export const WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  {
    id: 'claude-code',
    name: 'Claude Code',
    description: '复现 Claude Code 的核心 Agent Loop 流程',
    interceptionPoints: [
      { id: 'preprocess', mountedSkills: ['claude-code-behavior', 'prompt-assembly-architecture', 'prompt-cache-economics', 'context-hygiene-system', 'compression', 'system-prompt', 'prompt-optimize'] },
      { id: 'llm', mountedSkills: [] },
      { id: 'security', mountedSkills: ['permission-guard', 'loop-guard', 'blast-radius-permission', 'permission'] },
      { id: 'execute', mountedSkills: ['hook-governance-layer', 'tool-runtime-pipeline', 'tool-execution', 'skill-workflow-packaging'] },
      { id: 'postprocess', mountedSkills: ['message-postprocess'] },
      { id: 'decide', mountedSkills: ['behavior-institutionalization'], loopCondition: 'LLM 响应包含工具调用 → 继续循环', maxIterations: 10 },
      { id: 'output', mountedSkills: ['multi-agent-orchestration', 'agent-lifecycle-management', 'mcp-integration-plane', 'verification-agent'] },
      { id: 'error-recovery', mountedSkills: ['error-recovery'] },
    ],
  },
  {
    id: 'mimo-code',
    name: 'Mimo Code',
    description: '复现 Mimo Code 的核心流程，含 checkpoint-writer 和记忆机制',
    interceptionPoints: [
      { id: 'preprocess', mountedSkills: ['mimo-code-behavior', 'prompt-assembly-architecture', 'context-hygiene-system', 'compression', 'system-prompt'] },
      { id: 'llm', mountedSkills: [] },
      { id: 'security', mountedSkills: ['permission-guard', 'loop-guard', 'permission'] },
      { id: 'execute', mountedSkills: ['tool-runtime-pipeline', 'tool-execution'] },
      { id: 'postprocess', mountedSkills: ['message-postprocess'] },
      { id: 'decide', mountedSkills: ['behavior-institutionalization'], loopCondition: 'LLM 响应包含工具调用 → 继续循环', maxIterations: 20 },
      { id: 'output', mountedSkills: ['multi-agent-orchestration', 'verification-agent'] },
      { id: 'error-recovery', mountedSkills: ['error-recovery'] },
    ],
  },
  {
    id: 'mimo-code-compose',
    name: 'Mimo Code Compose',
    description: 'MiMo Code 完整编排模式：Skill 优先调用、子代理驱动开发、TDD 强制执行、两阶段审查、验证门控',
    interceptionPoints: [
      { id: 'preprocess', mountedSkills: ['mimo-code-behavior', 'prompt-assembly-architecture', 'context-hygiene-system', 'compression', 'system-prompt', 'compose-brainstorm', 'compose-plan', 'compose-ask'] },
      { id: 'llm', mountedSkills: [] },
      { id: 'security', mountedSkills: ['permission-guard', 'loop-guard', 'permission'] },
      { id: 'execute', mountedSkills: ['tool-runtime-pipeline', 'tool-execution', 'compose-execute', 'compose-debug', 'compose-tdd', 'compose-worktree'] },
      { id: 'postprocess', mountedSkills: ['message-postprocess', 'compose-report'] },
      { id: 'decide', mountedSkills: ['behavior-institutionalization'], loopCondition: 'LLM 响应包含工具调用 → 继续循环', maxIterations: 20 },
      { id: 'output', mountedSkills: ['multi-agent-orchestration', 'verification-agent', 'compose-subagent', 'compose-review', 'compose-verify', 'compose-merge', 'compose-feedback', 'compose-parallel', 'compose-new-skill'] },
      { id: 'error-recovery', mountedSkills: ['error-recovery'] },
    ],
  },
  {
    id: 'open-code',
    name: 'Open Code',
    description: '复现 Open Code 的核心流程：按模型自动切换系统提示词、Agent 角色定义、Skill 按需加载、MCP 指令注入、权限分层',
    interceptionPoints: [
      { id: 'preprocess', mountedSkills: ['open-code-behavior', 'prompt-assembly-architecture', 'system-prompt', 'compression', 'context-hygiene-system'] },
      { id: 'llm', mountedSkills: [] },
      { id: 'security', mountedSkills: ['permission-guard', 'loop-guard', 'permission'] },
      { id: 'execute', mountedSkills: ['tool-execution', 'tool-runtime-pipeline', 'hook-governance-layer'] },
      { id: 'postprocess', mountedSkills: ['message-postprocess'] },
      { id: 'decide', mountedSkills: ['behavior-institutionalization'], loopCondition: 'LLM 响应包含工具调用 → 继续循环', maxIterations: 15 },
      { id: 'output', mountedSkills: ['mcp-integration-plane', 'verification-agent', 'multi-agent-orchestration'] },
      { id: 'error-recovery', mountedSkills: ['error-recovery'] },
    ],
  },
  {
    id: 'hermes-agent',
    name: 'Hermes Agent',
    description: '复现 Hermes Agent 的核心流程：缓存经济学驱动、窄腰核心+插件扩展、自改进闭环、跨会话记忆、多 Agent 角色化协作',
    interceptionPoints: [
      { id: 'preprocess', mountedSkills: ['hermes-agent', 'prompt-cache-economics', 'prompt-assembly-architecture', 'context-hygiene-system', 'compression', 'system-prompt', 'prompt-optimize'] },
      { id: 'llm', mountedSkills: [] },
      { id: 'security', mountedSkills: ['permission-guard', 'loop-guard', 'permission', 'blast-radius-permission'] },
      { id: 'execute', mountedSkills: ['tool-execution', 'tool-runtime-pipeline', 'mcp-integration-plane'] },
      { id: 'postprocess', mountedSkills: ['message-postprocess'] },
      { id: 'decide', mountedSkills: ['behavior-institutionalization'], loopCondition: 'LLM 响应包含工具调用 → 继续循环', maxIterations: 25 },
      { id: 'output', mountedSkills: ['verification-agent', 'multi-agent-orchestration', 'agent-lifecycle-management', 'skill-workflow-packaging'] },
      { id: 'error-recovery', mountedSkills: ['error-recovery'] },
    ],
  },
]

/** 模板主题色（单一数据源，WorkflowTemplates 也从此导入） */
export const templateColors: Record<string, string> = {
  'claude-code': 'var(--color-purple)',
  'mimo-code': 'var(--color-green-light)',
  'mimo-code-compose': 'var(--color-green-dark)',
  'open-code': 'var(--color-blue)',
  'hermes-agent': 'var(--color-warning)',
}

/** 应用结果反馈消息 */
interface ApplyFeedback {
  /** 关联的模板 ID */
  templateId: string
  /** 反馈类型 */
  type: 'success' | 'partial' | 'failure'
  /** 反馈文本 */
  message: string
}

export function TemplateSection() {
  const applyWorkflowTemplate = useFlowStore((s) => s.applyWorkflowTemplate)
  /** 从 store 读取持久化的模板选中状态 */
  const activeTemplateId = useFlowStore((s) => s.activeTemplateId)
  const userTemplates = useFlowStore((s) => s.userTemplates)
  const removeUserTemplate = useFlowStore((s) => s.removeUserTemplate)

  const USER_TEMPLATE_COLOR = 'var(--color-accent)'

  const allTemplates: (WorkflowTemplate & { isUser?: boolean })[] = [
    ...WORKFLOW_TEMPLATES,
    ...userTemplates
      .filter((t) => !WORKFLOW_TEMPLATES.some((bt) => bt.id === t.id))
      .map((t) => ({ ...t, isUser: true })),
  ]

  const allColors: Record<string, string> = { ...templateColors }
  for (const t of userTemplates) {
    allColors[t.id] = USER_TEMPLATE_COLOR
  }

  /* 模板卡片交错动画 */
  const getTemplateStyle = useStaggerAnimation(allTemplates.length)

  /** 警告消息（不可用的 Skill） */
  const [warningMessage, setWarningMessage] = useState<string | null>(null)

  /** 应用结果反馈 */
  const [feedback, setFeedback] = useState<ApplyFeedback | null>(null)

  /** 智能创建模板对话框 */
  const [showSmartDialog, setShowSmartDialog] = useState(false)

  /** 关闭警告 */
  const dismissWarning = useCallback(() => {
    setWarningMessage(null)
  }, [])

  /** 应用模板 */
  const handleApply = (template: WorkflowTemplate) => {
    // P2-5: 校验模板中的 Skill ID 是否在 SkillRegistry 中存在
    const availableSkills = useSkillRegistryStore.getState().getAvailableSkills()
    const availableIds = new Set(availableSkills.map((sk) => sk.manifest.id))

    // 收集不可用的 Skill
    const missingSkills: string[] = []
    for (const ip of template.interceptionPoints) {
      for (const skillId of ip.mountedSkills) {
        if (!availableIds.has(skillId) && !missingSkills.includes(skillId)) {
          missingSkills.push(skillId)
        }
      }
    }

    // 如果有不存在的 Skill，显示警告
    if (missingSkills.length > 0) {
      setWarningMessage(
        `模板包含 ${missingSkills.length} 个未安装的 Skill：${missingSkills.join(', ')}，这些 Skill 将被跳过`
      )
    } else {
      setWarningMessage(null)
    }

    // P2-6: 应用模板并获取结果
    const result = applyWorkflowTemplate(template)

    // 根据结果显示反馈
    let feedbackMsg: string
    let feedbackType: 'success' | 'partial' | 'failure'

    if (result.status === 'failure') {
      feedbackType = 'failure'
      feedbackMsg = '✗ 应用失败：画布初始化异常'
    } else if (result.status === 'partial') {
      feedbackType = 'partial'
      feedbackMsg = `⚠ 部分应用：${result.appliedPoints} 个拦截点，${result.mountedSkills} 个 Skill，${result.skippedSkills} 个 Skill 跳过`
    } else {
      feedbackType = 'success'
      feedbackMsg = `✓ 已应用：${result.appliedPoints} 个拦截点，${result.mountedSkills} 个 Skill`
    }

    setFeedback({ templateId: template.id, type: feedbackType, message: feedbackMsg })

    // 3 秒后清除反馈消息（模板选中状态由 store 持久化，不清除）
    setTimeout(() => {
      setFeedback(null)
    }, 3000)
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div style={{ flex: 1, overflowY: 'auto', padding: 24, display: 'flex', flexDirection: 'column', gap: 32 }}>
        {/* 标题 */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ ...s.textBase, ...s.semibold, ...s.text }}>工作流模板</div>
            <button
              onClick={() => setShowSmartDialog(true)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '6px 14px',
                borderRadius: 6,
                border: '1px solid var(--color-accent)',
                background: 'transparent',
                color: 'var(--color-accent)',
                fontSize: 12,
                fontWeight: 500,
                cursor: 'pointer',
                transition: transitions.fast,
              }}
              onMouseEnter={(e) => {
                (e.currentTarget as HTMLButtonElement).style.background = 'var(--color-accent)'
                ;(e.currentTarget as HTMLButtonElement).style.color = 'var(--color-text-on-accent)'
              }}
              onMouseLeave={(e) => {
                (e.currentTarget as HTMLButtonElement).style.background = 'transparent'
                ;(e.currentTarget as HTMLButtonElement).style.color = 'var(--color-accent)'
              }}
            >
              <Sparkle size={14} />
              智能创建
            </button>
          </div>

          <div style={{ ...s.textSm, ...s.textTertiary }}>
            选择预设模板一键切换 Agent Loop 工作流配置，模板将替换当前拦截点的 Skill 挂载方案。
          </div>
        </div>

        <div style={{ height: 1, background: 'var(--color-border)' }} />

        {/* 模板卡片列表 */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {allTemplates.map((template, templateIndex) => {
            const color = allColors[template.id] ?? 'var(--color-accent)'
            const totalSkills = template.interceptionPoints.reduce(
              (sum, ip) => sum + ip.mountedSkills.length, 0
            )
            const isApplied = activeTemplateId === template.id
            const templateFeedback = feedback?.templateId === template.id ? feedback : null

            return (
              <div
                key={template.id}
                style={{
                  ...getTemplateStyle(templateIndex),
                  padding: '16px',
                  borderRadius: 8,
                  border: isApplied ? `2px solid ${color}` : `1px solid color-mix(in srgb, ${color} 19%, transparent)`,
                  background: isApplied ? `color-mix(in srgb, ${color} 9%, transparent)` : `color-mix(in srgb, ${color} 3%, transparent)`,
                  transition: transitions.fast,
                }}
                onMouseEnter={(e) => {
                  (e.currentTarget as HTMLDivElement).style.borderColor = color
                  ;(e.currentTarget as HTMLDivElement).style.background = `color-mix(in srgb, ${color} 7%, transparent)`
                }}
                onMouseLeave={(e) => {
                  // 已应用的模板保持高亮边框和背景
                  if (isApplied) {
                    (e.currentTarget as HTMLDivElement).style.borderColor = color
                    ;(e.currentTarget as HTMLDivElement).style.background = `color-mix(in srgb, ${color} 9%, transparent)`
                  } else {
                    (e.currentTarget as HTMLDivElement).style.borderColor = `color-mix(in srgb, ${color} 19%, transparent)`
                    ;(e.currentTarget as HTMLDivElement).style.background = `color-mix(in srgb, ${color} 3%, transparent)`
                  }
                }}
              >
                {/* 模板名称和描述 */}
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  marginBottom: 8,
                }}>
                  <span style={{
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    background: color,
                    flexShrink: 0,
                  }} />
                  <span style={{
                    ...s.textSm,
                    ...s.semibold,
                    ...s.text,
                    flex: 1,
                  }}>
                    {template.name}
                  </span>
                  {isApplied && (
                    <span style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 4,
                      fontSize: 12,
                      color: 'var(--color-success)',
                    }}>
                      <CheckCircle size={14} />
                      已应用
                    </span>
                  )}
                  {template.isUser && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation()
                        removeUserTemplate(template.id)
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: 2,
                        border: 'none',
                        background: 'transparent',
                        color: 'var(--color-text-tertiary)',
                        cursor: 'pointer',
                        borderRadius: 4,
                        transition: transitions.fast,
                      }}
                      onMouseEnter={(e) => {
                        (e.currentTarget as HTMLButtonElement).style.color = 'var(--color-danger)'
                      }}
                      onMouseLeave={(e) => {
                        (e.currentTarget as HTMLButtonElement).style.color = 'var(--color-text-tertiary)'
                      }}
                      title="删除模板"
                    >
                      <Trash size={14} />
                    </button>
                  )}
                </div>

                <div style={{
                  ...s.textXs,
                  color: 'var(--color-text-secondary)',
                  marginBottom: 10,
                  lineHeight: 1.5,
                }}>
                  {template.description}
                </div>

                {/* 统计信息 */}
                <div style={{
                  display: 'flex',
                  gap: 12,
                  marginBottom: 12,
                }}>
                  <span style={{
                    fontSize: 11,
                    color: 'var(--color-text-tertiary)',
                  }}>
                    {template.interceptionPoints.length} 个拦截点
                  </span>
                  <span style={{
                    fontSize: 11,
                    color: 'var(--color-text-tertiary)',
                  }}>
                    {totalSkills} 个 Skill
                  </span>
                </div>

                {/* 拦截点 Skill 预览 */}
                <div style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 4,
                  marginBottom: 12,
                }}>
                  {template.interceptionPoints.map((ip) => (
                    <span
                      key={`${template.id}-${ip.id}`}
                      style={{
                        fontSize: 10,
                        padding: '2px 6px',
                        borderRadius: 4,
                        background: 'var(--color-surface)',
                        color: 'var(--color-text-tertiary)',
                        border: '1px solid var(--color-border)',
                      }}
                    >
                      {ip.id}: {ip.mountedSkills.length} Skill{ip.mountedSkills.length !== 1 ? 's' : ''}
                    </span>
                  ))}
                </div>

                {/* P2-5: 警告消息 — 不可用的 Skill */}
                {warningMessage && (
                  <div style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 6,
                    padding: '8px 10px',
                    marginBottom: 10,
                    borderRadius: 6,
                    background: 'color-mix(in srgb, var(--color-warning) 8%, transparent)',
                    border: '1px solid color-mix(in srgb, var(--color-warning) 25%, transparent)',
                    fontSize: 11,
                    lineHeight: 1.5,
                    color: 'var(--color-warning)',
                    ...slideInDown,
                  }}>
                    <Warning size={14} style={{ flexShrink: 0, marginTop: 1 }} />
                    <span style={{ flex: 1 }}>{warningMessage}</span>
                    <button
                      onClick={dismissWarning}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: 0,
                        border: 'none',
                        background: 'transparent',
                        color: 'var(--color-warning)',
                        cursor: 'pointer',
                        fontSize: 12,
                        lineHeight: 1,
                        flexShrink: 0,
                      }}
                    >
                      <X size={12} />
                    </button>
                  </div>
                )}

                {/* P2-6: 应用结果反馈 */}
                {templateFeedback && (
                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '8px 10px',
                    marginBottom: 10,
                    borderRadius: 6,
                    background: templateFeedback.type === 'success'
                      ? 'color-mix(in srgb, var(--color-success) 8%, transparent)'
                      : templateFeedback.type === 'partial'
                        ? 'color-mix(in srgb, var(--color-warning) 8%, transparent)'
                        : 'color-mix(in srgb, var(--color-danger) 8%, transparent)',
                    border: `1px solid ${
                      templateFeedback.type === 'success'
                        ? 'color-mix(in srgb, var(--color-success) 25%, transparent)'
                        : templateFeedback.type === 'partial'
                          ? 'color-mix(in srgb, var(--color-warning) 25%, transparent)'
                          : 'color-mix(in srgb, var(--color-danger) 25%, transparent)'
                    }`,
                    fontSize: 11,
                    lineHeight: 1.5,
                    color: templateFeedback.type === 'success'
                      ? 'var(--color-success)'
                      : templateFeedback.type === 'partial'
                        ? 'var(--color-warning)'
                        : 'var(--color-danger)',
                    ...slideInDown,
                  }}>
                    {templateFeedback.type === 'success' && <CheckCircle size={14} />}
                    {templateFeedback.type === 'partial' && <Warning size={14} />}
                    {templateFeedback.type === 'failure' && <X size={14} />}
                    <span>{templateFeedback.message}</span>
                  </div>
                )}

                {/* 应用按钮 */}
                <button
                  onClick={() => handleApply(template)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 4,
                    padding: '6px 16px',
                    borderRadius: 6,
                    border: `1px solid ${color}`,
                    background: 'transparent',
                    color: color,
                    fontSize: 12,
                    fontWeight: 500,
                    cursor: 'pointer',
                    transition: transitions.fast,
                  }}
                  onMouseEnter={(e) => {
                    (e.currentTarget as HTMLButtonElement).style.background = color
                    ;(e.currentTarget as HTMLButtonElement).style.color = 'var(--color-text-on-accent)'
                  }}
                  onMouseLeave={(e) => {
                    (e.currentTarget as HTMLButtonElement).style.background = 'transparent'
                    ;(e.currentTarget as HTMLButtonElement).style.color = color
                  }}
                >
                  应用模板
                </button>
              </div>
            )
          })}
        </div>
      </div>

      {/* 智能创建模板对话框 */}
      {showSmartDialog && (
        <SmartTemplateDialog onClose={() => setShowSmartDialog(false)} />
      )}
    </div>
  )
}
