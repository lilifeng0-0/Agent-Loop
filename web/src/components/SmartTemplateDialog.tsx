/**
 * SmartTemplateDialog — 智能模板创建对话框
 *
 * 通过自然语言多轮对话，让 LLM 帮助用户生成最优的工作流模板。
 * 用户描述需求后，LLM 会通过多轮对话澄清细节，最终生成模板并预览。
 *
 * 交互流程：
 *   1. 打开对话框，显示欢迎消息
 *   2. 用户输入消息 → 调用 POST /api/templates/generate
 *   3. LLM 返回 question → 继续对话
 *   4. LLM 返回 template → 显示模板预览 + 操作按钮
 *   5. 用户点击"应用模板" → 调用 store 应用模板 → 关闭对话框
 *   6. 用户点击"重新生成" → 清空模板，继续对话
 *
 * @module components/SmartTemplateDialog
 */

import { useState, useRef, useEffect, useCallback, type KeyboardEvent } from 'react'
import { X, PaperPlaneTilt, CheckCircle, ArrowClockwise, Spinner, Warning, MagicWand } from '@phosphor-icons/react'
import type { WorkflowTemplate } from '../types'
import { useFlowStore } from '../store/useFlowStore'
import { useSkillRegistryStore } from '../store/useSkillRegistryStore'
import { useAnimationState, scaleFadeIn, scaleFadeOut, fadeIn, fadeOut, slideInDown, transitions, DURATION, EASING } from './settings/animation-utils'

// ===== API 类型定义 =====

/** 模板生成请求体 */
interface TemplateGenerateRequest {
  /** 用户消息 */
  message: string
  /** 会话 ID（续对话时传入） */
  sessionId?: string
}

/** 模板校验结果 */
interface TemplateValidationResult {
  /** 是否有效 */
  valid: boolean
  /** 错误列表 */
  errors: string[]
  /** 警告列表 */
  warnings: string[]
}

/** 模板生成响应体 */
interface TemplateGenerateResponse {
  /** 会话 ID */
  sessionId: string
  /** 响应类型 */
  type: 'question' | 'template' | 'error'
  /** LLM 追问内容（type 为 question 时） */
  question?: string
  /** 生成的模板（type 为 template 时） */
  template?: {
    id: string
    name: string
    description: string
    interceptionPoints: Array<{
      id: string
      mountedSkills: string[]
    }>
  }
  /** 校验结果 */
  validation?: TemplateValidationResult
}

// ===== 对话消息类型 =====

/** 对话消息 */
interface DialogMessage {
  /** 消息 ID */
  id: string
  /** 角色：用户 / 助手 */
  role: 'user' | 'assistant'
  /** 消息内容 */
  content: string
  /** 时间戳 */
  timestamp: number
}

// ===== 组件 Props =====

interface SmartTemplateDialogProps {
  /** 关闭对话框回调 */
  onClose: () => void
}

// ===== 常量 =====

/** API 基地址（使用相对路径，通过 Vite 代理转发到后端） */
const API_BASE = '/api'

/** 欢迎消息 */
const WELCOME_MESSAGE: DialogMessage = {
  id: 'welcome',
  role: 'assistant',
  content: '请描述你的业务需求，我将为你生成最优的工作流模板。例如："我需要一个代码审查自动化流程"或"帮我搭建 TDD 开发工作流"。',
  timestamp: Date.now(),
}

/** 生成唯一 ID */
function generateId(): string {
  return `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

// ===== 子组件：聊天气泡 =====

/** 单条对话气泡 */
function ChatBubble({ message }: { message: DialogMessage }) {
  const isUser = message.role === 'user'

  return (
    <div
      style={{
        display: 'flex',
        justifyContent: isUser ? 'flex-end' : 'flex-start',
        padding: '4px 0',
      }}
    >
      <div
        style={{
          maxWidth: '85%',
          borderRadius: 12,
          borderBottomLeftRadius: isUser ? 12 : 4,
          borderBottomRightRadius: isUser ? 4 : 12,
          padding: '10px 14px',
          lineHeight: 1.6,
          fontSize: 13,
          wordBreak: 'break-word' as const,
          ...slideInDown,
          ...(isUser
            ? {
                background: 'var(--color-accent)',
                color: 'var(--color-text-on-accent)',
              }
            : {
                background: 'var(--color-surface)',
                color: 'var(--color-text)',
              }),
        }}
      >
        {!isUser && (
          <div
            style={{
              fontSize: 11,
              fontWeight: 600,
              color: 'var(--color-accent)',
              marginBottom: 4,
            }}
          >
            AI 助手
          </div>
        )}
        {message.content}
      </div>
    </div>
  )
}

// ===== 子组件：Loading 指示器 =====

function LoadingIndicator() {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '4px 0',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '10px 14px',
          borderRadius: 12,
          borderBottomRightRadius: 4,
          background: 'var(--color-surface)',
          color: 'var(--color-text-secondary)',
          fontSize: 13,
        }}
      >
        <Spinner
          size={16}
          style={{
            animation: 'smart-template-spin 1s linear infinite',
          }}
        />
        <span>AI 正在思考...</span>
      </div>
      <style>{`
        @keyframes smart-template-spin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
      `}</style>
    </div>
  )
}

// ===== 子组件：模板预览卡片 =====

function TemplatePreviewCard({
  template,
  validation,
  onApply,
  onRegenerate,
}: {
  template: WorkflowTemplate
  validation: TemplateValidationResult | null
  onApply: () => void
  onRegenerate: () => void
}) {
  const totalSkills = template.interceptionPoints.reduce(
    (sum, ip) => sum + ip.mountedSkills.length, 0
  )

  return (
    <div
      style={{
        margin: '12px 0',
        padding: 16,
        borderRadius: 8,
        border: '1px solid var(--color-accent)40',
        background: 'var(--color-accent)08',
      }}
    >
      {/* 模板名称和描述 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          marginBottom: 8,
        }}
      >
        <span
          style={{
            width: 8,
            height: 8,
            borderRadius: '50%',
            background: 'var(--color-accent)',
            flexShrink: 0,
          }}
        />
        <span
          style={{
            fontSize: 14,
            fontWeight: 600,
            color: 'var(--color-text)',
            flex: 1,
          }}
        >
          {template.name}
        </span>
      </div>

      <div
        style={{
          fontSize: 12,
          color: 'var(--color-text-secondary)',
          marginBottom: 10,
          lineHeight: 1.5,
        }}
      >
        {template.description}
      </div>

      {/* 统计信息 */}
      <div
        style={{
          display: 'flex',
          gap: 12,
          marginBottom: 10,
        }}
      >
        <span
          style={{
            fontSize: 11,
            color: 'var(--color-text-tertiary)',
          }}
        >
          {template.interceptionPoints.length} 个拦截点
        </span>
        <span
          style={{
            fontSize: 11,
            color: 'var(--color-text-tertiary)',
          }}
        >
          {totalSkills} 个 Skill
        </span>
      </div>

      {/* 拦截点 Skill 列表 */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          marginBottom: 12,
        }}
      >
        {template.interceptionPoints.map((ip, ipIdx) => (
          <div
            key={`preview-${ipIdx}-${ip.id}`}
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: 8,
            }}
          >
            <span
              style={{
                fontSize: 11,
                fontWeight: 600,
                color: 'var(--color-text-secondary)',
                minWidth: 80,
                flexShrink: 0,
                paddingTop: 2,
              }}
            >
              {ip.id}
            </span>
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 4,
              }}
            >
              {ip.mountedSkills.length > 0 ? (
                ip.mountedSkills.map((skillId) => (
                  <span
                    key={skillId}
                    style={{
                      fontSize: 10,
                      padding: '2px 6px',
                      borderRadius: 4,
                      background: 'var(--color-surface)',
                      color: 'var(--color-text-tertiary)',
                      border: '1px solid var(--color-border)',
                    }}
                  >
                    {skillId}
                  </span>
                ))
              ) : (
                <span
                  style={{
                    fontSize: 10,
                    color: 'var(--color-text-tertiary)',
                    fontStyle: 'italic',
                  }}
                >
                  无 Skill
                </span>
              )}
            </div>
          </div>
        ))}
      </div>

      {/* 校验警告 */}
      {validation && validation.warnings.length > 0 && (
        <div
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 6,
            padding: '8px 10px',
            marginBottom: 12,
            borderRadius: 6,
            background: 'var(--color-warning)15',
            border: '1px solid var(--color-warning)40',
            fontSize: 11,
            lineHeight: 1.5,
            color: 'var(--color-warning)',
          }}
        >
          <Warning size={14} style={{ flexShrink: 0, marginTop: 1 }} />
          <div style={{ flex: 1 }}>
            {validation.warnings.map((w, i) => (
              <div key={i}>{w}</div>
            ))}
          </div>
        </div>
      )}

      {/* 操作按钮 */}
      <div
        style={{
          display: 'flex',
          gap: 8,
        }}
      >
        <button
          onClick={onApply}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 4,
            padding: '6px 16px',
            borderRadius: 6,
            border: '1px solid var(--color-accent)',
            background: 'var(--color-accent)',
            color: 'var(--color-text-on-accent)',
            fontSize: 12,
            fontWeight: 500,
            cursor: 'pointer',
            transition: transitions.fast,
          }}
          onMouseEnter={(e) => {
            const el = e.currentTarget as HTMLButtonElement
            el.style.opacity = '0.9'
          }}
          onMouseLeave={(e) => {
            const el = e.currentTarget as HTMLButtonElement
            el.style.opacity = '1'
          }}
        >
          <CheckCircle size={14} />
          应用模板
        </button>
        <button
          onClick={onRegenerate}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 4,
            padding: '6px 16px',
            borderRadius: 6,
            border: '1px solid var(--color-border)',
            background: 'transparent',
            color: 'var(--color-text-secondary)',
            fontSize: 12,
            fontWeight: 500,
            cursor: 'pointer',
            transition: transitions.fast,
          }}
          onMouseEnter={(e) => {
            const el = e.currentTarget as HTMLButtonElement
            el.style.background = 'var(--color-surface)'
            el.style.color = 'var(--color-text)'
          }}
          onMouseLeave={(e) => {
            const el = e.currentTarget as HTMLButtonElement
            el.style.background = 'transparent'
            el.style.color = 'var(--color-text-secondary)'
          }}
        >
          <ArrowClockwise size={14} />
          重新生成
        </button>
      </div>
    </div>
  )
}

// ===== 主组件 =====

export function SmartTemplateDialog({ onClose }: SmartTemplateDialogProps) {
  // ---- Store ----
  const applyWorkflowTemplate = useFlowStore((s) => s.applyWorkflowTemplate)

  // ---- 动画状态 ----
  const { isVisible, shouldRender, triggerExit } = useAnimationState(true)

  const handleClose = useCallback(() => {
    triggerExit()
    setTimeout(onClose, DURATION.fast)
  }, [triggerExit, onClose])

  // ---- 组件状态 ----
  const [messages, setMessages] = useState<DialogMessage[]>([WELCOME_MESSAGE])
  const [inputValue, setInputValue] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [isOptimizing, setIsOptimizing] = useState(false)
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [generatedTemplate, setGeneratedTemplate] = useState<WorkflowTemplate | null>(null)
  const [validation, setValidation] = useState<TemplateValidationResult | null>(null)
  const [optimizeHover, setOptimizeHover] = useState(false)
  const [sendHover, setSendHover] = useState(false)
  const [closeHover, setCloseHover] = useState(false)

  // ---- Refs ----
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  // ---- 自动滚动到底部 ----
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, isLoading])

  // ---- 打开时聚焦输入框 ----
  useEffect(() => {
    setTimeout(() => inputRef.current?.focus(), 100)
  }, [])

  // ---- 发送消息 ----
  const sendMessage = useCallback(async () => {
    const trimmed = inputValue.trim()
    if (!trimmed || isLoading) return

    // 添加用户消息
    const userMessage: DialogMessage = {
      id: generateId(),
      role: 'user',
      content: trimmed,
      timestamp: Date.now(),
    }
    setMessages((prev) => [...prev, userMessage])
    setInputValue('')
    setIsLoading(true)

    // 清空之前生成的模板（如果用户继续对话）
    setGeneratedTemplate(null)
    setValidation(null)

    try {
      // 调用后端 API
      const requestBody: TemplateGenerateRequest = {
        message: trimmed,
        ...(sessionId ? { sessionId } : {}),
      }

      const res = await fetch(`${API_BASE}/templates/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
      })

      if (!res.ok) {
        let detail = ''
        try {
          const errBody = await res.json() as { error?: string; message?: string }
          detail = errBody.error ?? errBody.message ?? ''
        } catch {
          // 忽略解析错误
        }
        throw new Error(detail || `请求失败 (${res.status})`)
      }

      const data = await res.json() as TemplateGenerateResponse

      // 保存会话 ID
      setSessionId(data.sessionId)

      if (data.type === 'question' && data.question) {
        // LLM 追问，添加到对话历史
        const assistantMessage: DialogMessage = {
          id: generateId(),
          role: 'assistant',
          content: data.question,
          timestamp: Date.now(),
        }
        setMessages((prev) => [...prev, assistantMessage])
      } else if (data.type === 'template' && data.template) {
        // LLM 生成了模板
        const template: WorkflowTemplate = {
          id: data.template.id,
          name: data.template.name,
          description: data.template.description,
          interceptionPoints: data.template.interceptionPoints.map((ip) => ({
            id: ip.id as import('../store/useSkillRegistryStore').InterceptionPointId,
            mountedSkills: ip.mountedSkills,
          })),
        }

        // 添加 LLM 总结消息
        const summaryMessage: DialogMessage = {
          id: generateId(),
          role: 'assistant',
          content: `已为你生成工作流模板「${template.name}」：${template.description}。请查看下方预览，确认后点击"应用模板"即可使用。`,
          timestamp: Date.now(),
        }
        setMessages((prev) => [...prev, summaryMessage])
        setGeneratedTemplate(template)

        // 保存校验结果
        if (data.validation) {
          setValidation(data.validation)
        }
      } else if (data.type === 'error') {
        // LLM 返回错误 — 显示后端返回的实际错误详情
        const errorDetail = data.question || '未知错误'
        const errorMessage: DialogMessage = {
          id: generateId(),
          role: 'assistant',
          content: `生成模板时遇到问题：${errorDetail}`,
          timestamp: Date.now(),
        }
        setMessages((prev) => [...prev, errorMessage])
      }
    } catch (err) {
      // 网络错误或其他异常
      const errorMsg = err instanceof Error ? err.message : '未知错误'
      const errorMessage: DialogMessage = {
        id: generateId(),
        role: 'assistant',
        content: `请求失败：${errorMsg}。请检查后端服务是否已启动，或稍后重试。`,
        timestamp: Date.now(),
      }
      setMessages((prev) => [...prev, errorMessage])
    } finally {
      setIsLoading(false)
    }
  }, [inputValue, isLoading, sessionId])

  // ---- 应用模板 ----
  const handleApply = useCallback(() => {
    if (!generatedTemplate) return

    // 校验 Skill ID 是否在 SkillRegistry 中存在
    const availableSkills = useSkillRegistryStore.getState().getAvailableSkills()
    const availableIds = new Set(availableSkills.map((sk) => sk.manifest.id))

    const missingSkills: string[] = []
    for (const ip of generatedTemplate.interceptionPoints) {
      for (const skillId of ip.mountedSkills) {
        if (!availableIds.has(skillId) && !missingSkills.includes(skillId)) {
          missingSkills.push(skillId)
        }
      }
    }

    // 应用模板
    const result = applyWorkflowTemplate(generatedTemplate)

    // 如果有跳过的 Skill，更新校验结果
    if (missingSkills.length > 0) {
      setValidation((prev) => ({
        valid: prev?.valid ?? true,
        errors: prev?.errors ?? [],
        warnings: [
          ...(prev?.warnings ?? []),
          `以下 Skill 未安装，已被跳过：${missingSkills.join(', ')}`,
        ],
      }))
    }

    // 关闭对话框（应用结果由画布反馈）
    handleClose()
  }, [generatedTemplate, applyWorkflowTemplate, handleClose])

  // ---- 重新生成 ----
  const handleRegenerate = useCallback(() => {
    setGeneratedTemplate(null)
    setValidation(null)
    // 聚焦输入框，方便用户继续对话
    inputRef.current?.focus()
  }, [])

  // ---- 优化输入 ----
  const handleOptimize = useCallback(async () => {
    const trimmed = inputValue.trim()
    if (!trimmed || isOptimizing || isLoading) return

    setIsOptimizing(true)
    try {
      const res = await fetch(`${API_BASE}/templates/optimize-input`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: trimmed }),
      })

      if (!res.ok) {
        throw new Error(`优化失败 (${res.status})`)
      }

      const data = await res.json() as { optimized?: string; unchanged?: boolean; error?: string }
      // 后端明确标记未变更，或优化结果与原文相同，视为优化失败
      if (!data.unchanged && data.optimized && data.optimized.trim() && data.optimized.trim() !== trimmed) {
        setInputValue(data.optimized.trim())
      }
    } catch (err) {
      // 优化失败不影响主流程，静默处理
      console.warn('输入优化失败:', err instanceof Error ? err.message : String(err))
    } finally {
      setIsOptimizing(false)
    }
  }, [inputValue, isOptimizing, isLoading])

  // ---- 键盘事件处理 ----
  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        sendMessage()
      }
    },
    [sendMessage]
  )

  if (!shouldRender) return null

  return (
    <div
      style={{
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
        ...(isVisible ? fadeIn : fadeOut),
      }}
      onClick={handleClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 560,
          maxHeight: '80vh',
          background: 'var(--color-panel)',
          borderRadius: 12,
          border: '1px solid var(--color-border)',
          boxShadow: '0 16px 48px rgba(0,0,0,0.3)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          ...(isVisible ? scaleFadeIn : scaleFadeOut),
        }}
      >
        {/* ===== 头部 ===== */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '16px 20px',
            borderBottom: '1px solid var(--color-border)',
            flexShrink: 0,
          }}
        >
          <span
            style={{
              fontSize: 16,
              fontWeight: 600,
              color: 'var(--color-text)',
              flex: 1,
            }}
          >
            智能创建模板
          </span>
          <button
            onClick={handleClose}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 28,
              height: 28,
              borderRadius: 6,
              border: 'none',
              background: closeHover ? 'var(--color-surface)' : 'transparent',
              color: 'var(--color-text-tertiary)',
              cursor: 'pointer',
              transition: transitions.fast,
              transform: closeHover ? 'rotate(90deg) scale(1.1)' : 'rotate(0deg) scale(1)',
            }}
            onMouseEnter={() => setCloseHover(true)}
            onMouseLeave={() => setCloseHover(false)}
          >
            <X size={18} />
          </button>
        </div>

        {/* ===== 对话区域 ===== */}
        <div
          style={{
            flex: 1,
            overflow: 'auto',
            padding: '16px 20px',
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            minHeight: 0,
          }}
        >
          {messages.map((msg) => (
            <ChatBubble key={msg.id} message={msg} />
          ))}

          {/* Loading 指示器 */}
          {isLoading && <LoadingIndicator />}

          {/* 模板预览 */}
          {generatedTemplate && (
            <TemplatePreviewCard
              template={generatedTemplate}
              validation={validation}
              onApply={handleApply}
              onRegenerate={handleRegenerate}
            />
          )}

          {/* 滚动锚点 */}
          <div ref={messagesEndRef} />
        </div>

        {/* ===== 输入区域 ===== */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '12px 20px',
            borderTop: '1px solid var(--color-border)',
            flexShrink: 0,
          }}
        >
          <input
            ref={inputRef}
            type="text"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={isLoading ? 'AI 正在思考...' : '描述你的需求...'}
            disabled={isLoading}
            style={{
              flex: 1,
              padding: '8px 12px',
              borderRadius: 8,
              border: '1px solid var(--color-border)',
              background: 'var(--color-surface)',
              color: 'var(--color-text)',
              fontSize: 13,
              outline: 'none',
              transition: transitions.fast,
              ...(isLoading ? { opacity: 0.6 } : {}),
            }}
            onFocus={(e) => {
              if (!isLoading) {
                (e.currentTarget as HTMLInputElement).style.borderColor = 'var(--color-accent)'
              }
            }}
            onBlur={(e) => {
              (e.currentTarget as HTMLInputElement).style.borderColor = 'var(--color-border)'
            }}
          />
          <button
            onClick={handleOptimize}
            disabled={isOptimizing || isLoading || !inputValue.trim()}
            title="优化输入"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 36,
              height: 36,
              borderRadius: 8,
              border: 'none',
              background: optimizeHover && !isOptimizing && !isLoading && inputValue.trim()
                ? 'var(--color-accent)20'
                : 'var(--color-surface)',
              color: isOptimizing
                ? 'var(--color-accent)'
                : isLoading || !inputValue.trim()
                  ? 'var(--color-text-tertiary)'
                  : 'var(--color-accent)',
              cursor: isOptimizing || isLoading || !inputValue.trim() ? 'not-allowed' : 'pointer',
              transition: transitions.fast,
              flexShrink: 0,
              transform: optimizeHover && !isOptimizing && !isLoading && inputValue.trim()
                ? 'scale(1.08)'
                : 'scale(1)',
            }}
            onMouseEnter={() => setOptimizeHover(true)}
            onMouseLeave={() => setOptimizeHover(false)}
          >
            {isOptimizing ? (
              <Spinner
                size={16}
                style={{
                  animation: 'smart-template-spin 1s linear infinite',
                }}
              />
            ) : (
              <MagicWand
                size={16}
                style={{
                  transition: `transform ${DURATION.fast}ms ${EASING.default}`,
                  transform: optimizeHover && !isLoading && inputValue.trim()
                    ? 'rotate(-15deg)'
                    : 'rotate(0deg)',
                }}
              />
            )}
          </button>
          <button
            onClick={sendMessage}
            disabled={isLoading || !inputValue.trim()}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 36,
              height: 36,
              borderRadius: 8,
              border: 'none',
              background: isLoading || !inputValue.trim() ? 'var(--color-surface)' : 'var(--color-accent)',
              color: isLoading || !inputValue.trim() ? 'var(--color-text-tertiary)' : 'var(--color-text-on-accent)',
              cursor: isLoading || !inputValue.trim() ? 'not-allowed' : 'pointer',
              transition: transitions.fast,
              flexShrink: 0,
              transform: sendHover && !isLoading && inputValue.trim() ? 'scale(1.08)' : 'scale(1)',
              opacity: sendHover && !isLoading && inputValue.trim() ? 0.85 : 1,
            }}
            onMouseEnter={() => setSendHover(true)}
            onMouseLeave={() => setSendHover(false)}
          >
            <PaperPlaneTilt size={16} />
          </button>
        </div>
      </div>
    </div>
  )
}