/**
 * SkillContentEditor — 用户 Skill 内容编辑器
 *
 * 模态对话框，提供大文本编辑区域（等宽字体），
 * 支持保存和取消操作。使用 createPortal 渲染到 document.body。
 *
 * @module components/SkillContentEditor
 */

import { useState } from 'react'
import { createPortal } from 'react-dom'
import { X, FloppyDisk } from '@phosphor-icons/react'

/* ---- Props ---- */

export interface SkillContentEditorProps {
  /** Skill ID */
  skillId: string
  /** Skill 显示名称 */
  skillName: string
  /** 初始内容 */
  content: string
  /** 保存回调 */
  onSave: (content: string) => void
  /** 关闭回调 */
  onClose: () => void
}

/* ---- 组件 ---- */

export function SkillContentEditor({ skillName, content: initialContent, onSave, onClose }: SkillContentEditorProps) {
  const [content, setContent] = useState(initialContent)

  const handleSave = () => {
    onSave(content)
  }

  const overlayStyle: React.CSSProperties = {
    position: 'fixed',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    background: 'rgba(0, 0, 0, 0.5)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1000,
  }

  const dialogStyle: React.CSSProperties = {
    background: 'var(--color-panel)',
    border: '1px solid var(--color-border)',
    borderRadius: 'var(--radius-lg)',
    width: 600,
    maxHeight: '80vh',
    display: 'flex',
    flexDirection: 'column',
    boxShadow: '0 8px 32px rgba(0, 0, 0, 0.3)',
  }

  const headerStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '16px 20px',
    borderBottom: '1px solid var(--color-border)',
  }

  return createPortal(
    <div style={overlayStyle} onClick={onClose}>
      <div style={dialogStyle} onClick={(e) => e.stopPropagation()}>
        {/* 头部 */}
        <div style={headerStyle}>
          <span style={{ fontSize: 'var(--text-base)', fontWeight: 600, color: 'var(--color-text)' }}>
            编辑: {skillName}
          </span>
          <button
            onClick={onClose}
            style={{
              background: 'none',
              border: 'none',
              cursor: 'pointer',
              padding: 4,
              display: 'flex',
              alignItems: 'center',
              color: 'var(--color-text-tertiary)',
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* 编辑区域 */}
        <div style={{ flex: 1, padding: '16px 20px', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
          <textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            style={{
              flex: 1,
              width: '100%',
              minHeight: 300,
              padding: 12,
              background: 'var(--color-surface)',
              border: '1px solid var(--color-border)',
              borderRadius: 'var(--radius-md)',
              color: 'var(--color-text)',
              fontSize: 13,
              fontFamily: 'var(--font-mono, monospace)',
              lineHeight: 1.6,
              resize: 'none',
              outline: 'none',
            }}
            placeholder="在此编辑 Skill 内容..."
            autoFocus
          />
        </div>

        {/* 底部按钮 */}
        <div style={{
          display: 'flex',
          justifyContent: 'flex-end',
          gap: 8,
          padding: '12px 20px',
          borderTop: '1px solid var(--color-border)',
        }}>
          <button
            onClick={onClose}
            style={{
              padding: '6px 16px',
              background: 'var(--color-surface)',
              border: '1px solid var(--color-border)',
              borderRadius: 'var(--radius-md)',
              color: 'var(--color-text-secondary)',
              fontSize: 'var(--text-sm)',
              cursor: 'pointer',
              fontFamily: 'var(--font-sans)',
            }}
          >
            取消
          </button>
          <button
            onClick={handleSave}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              padding: '6px 16px',
              background: 'var(--color-accent)',
              border: '1px solid var(--color-accent)',
              borderRadius: 'var(--radius-md)',
              color: 'var(--color-text-on-accent)',
              fontSize: 'var(--text-sm)',
              cursor: 'pointer',
              fontFamily: 'var(--font-sans)',
            }}
          >
            <FloppyDisk size={14} />
            保存
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}