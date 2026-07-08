/**
 * WorkflowTemplates — 工作流模板选择面板
 *
 * 预设 claude-code / mimo-code / minimal / open-code 工作流模板，
 * 用户可一键切换。以模态框形式显示。
 *
 * 模板数据从 TemplateSection 统一导入，避免重复定义。
 *
 * P2-5: 应用模板前校验 Skill ID 是否在 SkillRegistry 中存在，
 *       不存在的 Skill 显示警告并自动跳过。
 * P2-6: 应用模板后显示操作结果反馈（成功/部分成功/失败）。
 */

import { useState, useCallback } from 'react'
import { X, CheckCircle, Warning, Sparkle, Trash } from '@phosphor-icons/react'
import type { WorkflowTemplate } from '../types'
import { useFlowStore } from '../store/useFlowStore'
import { useSkillRegistryStore } from '../store/useSkillRegistryStore'
import { WORKFLOW_TEMPLATES as BASE_TEMPLATES, templateColors as BASE_COLORS } from './settings/TemplateSection'
import { SmartTemplateDialog } from './SmartTemplateDialog'

/** 画布面板专属的 minimal 模板（不在设置面板中显示） */
const CANVAS_ONLY_TEMPLATES: WorkflowTemplate[] = [
  {
    id: 'minimal',
    name: '最小管道',
    description: '最简 Agent Loop，仅保留核心流程',
    interceptionPoints: [
      { id: 'preprocess', mountedSkills: ['system-prompt'] },
      { id: 'llm', mountedSkills: [] },
      { id: 'security', mountedSkills: ['permission'] },
      { id: 'execute', mountedSkills: ['tool-execution'] },
      { id: 'postprocess', mountedSkills: [] },
      { id: 'decide', mountedSkills: [], loopCondition: 'LLM 响应包含工具调用 → 继续循环', maxIterations: 5 },
      { id: 'output', mountedSkills: [] },
      { id: 'error-recovery', mountedSkills: ['error-recovery'] },
    ],
  },
]

/** 合并后的完整模板列表 */
const ALL_TEMPLATES = [...BASE_TEMPLATES, ...CANVAS_ONLY_TEMPLATES]

/** 合并后的模板主题色 */
const ALL_COLORS: Record<string, string> = {
  ...BASE_COLORS,
  'minimal': 'var(--color-warning)',
}

/** 用户模板主题色 */
const USER_TEMPLATE_COLOR = 'var(--color-accent)'

/** 应用结果反馈消息 */
interface ApplyFeedback {
  /** 关联的模板 ID */
  templateId: string
  /** 反馈类型 */
  type: 'success' | 'partial' | 'failure'
  /** 反馈文本 */
  message: string
}

interface WorkflowTemplatesProps {
  /** 关闭面板回调 */
  onClose: () => void
}

export function WorkflowTemplates({ onClose }: WorkflowTemplatesProps) {
  const applyWorkflowTemplate = useFlowStore((s) => s.applyWorkflowTemplate)
  /** 从 store 读取持久化的模板选中状态 */
  const activeTemplateId = useFlowStore((s) => s.activeTemplateId)
  const userTemplates = useFlowStore((s) => s.userTemplates)
  const removeUserTemplate = useFlowStore((s) => s.removeUserTemplate)

  const allTemplates: (WorkflowTemplate & { isUser?: boolean })[] = [
    ...ALL_TEMPLATES,
    ...userTemplates
      .filter((t) => !ALL_TEMPLATES.some((bt) => bt.id === t.id))
      .map((t) => ({ ...t, isUser: true })),
  ]

  const allColors: Record<string, string> = { ...ALL_COLORS }
  for (const t of userTemplates) {
    allColors[t.id] = USER_TEMPLATE_COLOR
  }

  /** 智能创建对话框显示状态 */
  const [showSmartDialog, setShowSmartDialog] = useState(false)

  /** 警告消息（不可用的 Skill） */
  const [warningMessage, setWarningMessage] = useState<string | null>(null)

  /** 应用结果反馈 */
  const [feedback, setFeedback] = useState<ApplyFeedback | null>(null)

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
    <div style={{
      position: 'fixed',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      background: 'rgba(0,0,0,0.5)',
      zIndex: 100,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
    }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 600,
          maxHeight: '80vh',
          background: 'var(--color-panel)',
          borderRadius: 12,
          border: '1px solid var(--color-border)',
          boxShadow: '0 16px 48px rgba(0,0,0,0.3)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {/* 头部 */}
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '16px 20px',
          borderBottom: '1px solid var(--color-border)',
          flexShrink: 0,
        }}>
          <span style={{
            fontSize: 16,
            fontWeight: 600,
            color: 'var(--color-text)',
            flex: 1,
          }}>
            工作流模板
          </span>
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
              transition: 'all 150ms ease',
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
          <button
            onClick={onClose}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 28,
              height: 28,
              borderRadius: 6,
              border: 'none',
              background: 'transparent',
              color: 'var(--color-text-tertiary)',
              cursor: 'pointer',
            }}
            onMouseEnter={(e) => {
              (e.currentTarget as HTMLButtonElement).style.background = 'var(--color-surface)'
            }}
            onMouseLeave={(e) => {
              (e.currentTarget as HTMLButtonElement).style.background = 'transparent'
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* 模板列表 */}
        <div style={{
          flex: 1,
          overflow: 'auto',
          padding: '16px 20px',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}>
          {allTemplates.map((template) => {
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
                  padding: '16px',
                  borderRadius: 8,
                  border: isApplied ? `2px solid ${color}` : `1px solid color-mix(in srgb, ${color} 19%, transparent)`,
                  background: isApplied ? `color-mix(in srgb, ${color} 9%, transparent)` : `color-mix(in srgb, ${color} 3%, transparent)`,
                  transition: 'all 150ms ease',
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
                    fontSize: 15,
                    fontWeight: 600,
                    color: 'var(--color-text)',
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
                        transition: 'color 150ms ease',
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
                  fontSize: 12,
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
                    transition: 'all 150ms ease',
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
      {showSmartDialog && (
        <SmartTemplateDialog onClose={() => setShowSmartDialog(false)} />
      )}
    </div>
  )
}
