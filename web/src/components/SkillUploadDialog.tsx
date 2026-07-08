/**
 * SkillUploadDialog — 用户上传 Skill 对话框
 *
 * 支持拖拽上传和文件选择，可解析 .md 和 .skill 文件。
 * 使用 createPortal 渲染到 document.body。
 *
 * @module components/SkillUploadDialog
 */

import { useState, useRef, type DragEvent, type ChangeEvent } from 'react'
import { createPortal } from 'react-dom'
import { X, CloudArrowUp, File, Warning } from '@phosphor-icons/react'

/* ---- Props ---- */

export interface SkillUploadDialogProps {
  onClose: () => void
  onUpload: (skillData: { id: string; label: string; description: string; content: string; fileName: string }) => void
}

/* ---- 文件解析 ---- */

interface ParsedSkill {
  id: string
  label: string
  description: string
  content: string
  fileName: string
}

/**
 * 解析上传的文件
 *
 * - .md 文件：直接读取内容，文件名作为 skill ID
 * - .skill 文件：读取内容（可能是 JSON 或 markdown 格式）
 * - .zip 文件：暂不支持
 */
async function parseFile(file: File): Promise<ParsedSkill | null> {
  const ext = file.name.split('.').pop()?.toLowerCase()

  if (ext === 'md' || ext === 'skill') {
    const content = await file.text()
    const id = file.name.replace(/\.(md|skill)$/i, '')

    // 尝试解析 .skill 文件为 JSON 格式
    if (ext === 'skill') {
      try {
        const json = JSON.parse(content)
        return {
          id: json.id ?? id,
          label: json.label ?? json.name ?? id,
          description: json.description ?? `用户上传的 Skill: ${file.name}`,
          content: json.content ?? json.prompt ?? content,
          fileName: file.name,
        }
      } catch {
        // 非 JSON 格式，当作 markdown 处理
      }
    }

    // 从 markdown 内容提取标题作为 label
    const titleMatch = content.match(/^#\s+(.+)$/m)
    const label = titleMatch?.[1]?.trim() ?? id

    // 从 markdown 内容提取描述（第一个非标题段落）
    const descMatch = content.match(/^(?!#).+/m)
    const description = descMatch?.[0]?.trim().slice(0, 100) ?? `用户上传的 Skill: ${file.name}`

    return {
      id,
      label,
      description,
      content,
      fileName: file.name,
    }
  }

  return null
}

/* ---- 组件 ---- */

export function SkillUploadDialog({ onClose, onUpload }: SkillUploadDialogProps) {
  const [isDragOver, setIsDragOver] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [parsedSkills, setParsedSkills] = useState<ParsedSkill[]>([])
  const [isProcessing, setIsProcessing] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // 处理文件列表
  const handleFiles = async (files: FileList) => {
    setError(null)
    setIsProcessing(true)

    const results: ParsedSkill[] = []
    let hasUnsupported = false

    for (const file of Array.from(files)) {
      const ext = file.name.split('.').pop()?.toLowerCase()

      if (ext === 'zip') {
        hasUnsupported = true
        continue
      }

      if (ext !== 'md' && ext !== 'skill') {
        hasUnsupported = true
        continue
      }

      const parsed = await parseFile(file)
      if (parsed) {
        results.push(parsed)
      }
    }

    setIsProcessing(false)

    if (hasUnsupported) {
      setError('暂不支持 .zip 文件，请上传 .md 或 .skill 文件')
    }

    if (results.length > 0) {
      setParsedSkills((prev) => [...prev, ...results])
    }
  }

  // 拖拽事件处理
  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.stopPropagation()
    setIsDragOver(true)
  }

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.stopPropagation()
    setIsDragOver(false)
  }

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.stopPropagation()
    setIsDragOver(false)

    if (e.dataTransfer.files.length > 0) {
      handleFiles(e.dataTransfer.files)
    }
  }

  // 文件选择处理
  const handleFileSelect = (e: ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      handleFiles(e.target.files)
    }
  }

  // 确认上传
  const handleConfirm = () => {
    for (const skill of parsedSkills) {
      onUpload(skill)
    }
  }

  // 移除已解析的 Skill
  const handleRemoveParsed = (index: number) => {
    setParsedSkills((prev) => prev.filter((_, i) => i !== index))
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
    width: 480,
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

  const dropZoneStyle: React.CSSProperties = {
    margin: '16px 20px',
    padding: '32px 20px',
    border: `2px dashed ${isDragOver ? 'var(--color-accent)' : 'var(--color-border)'}`,
    borderRadius: 'var(--radius-md)',
    background: isDragOver ? 'var(--color-active)' : 'var(--color-surface)',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    cursor: 'pointer',
    transition: 'all 0.15s ease',
  }

  return createPortal(
    <div style={overlayStyle} onClick={onClose}>
      <div style={dialogStyle} onClick={(e) => e.stopPropagation()}>
        {/* 头部 */}
        <div style={headerStyle}>
          <span style={{ fontSize: 'var(--text-base)', fontWeight: 600, color: 'var(--color-text)' }}>
            上传 Skill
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

        {/* 拖拽上传区域 */}
        <div
          style={dropZoneStyle}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          onClick={() => fileInputRef.current?.click()}
        >
          <CloudArrowUp size={32} style={{ color: isDragOver ? 'var(--color-accent)' : 'var(--color-text-tertiary)' }} />
          <span style={{ fontSize: 'var(--text-sm)', color: 'var(--color-text-secondary)' }}>
            拖拽文件到此处，或点击选择文件
          </span>
          <span style={{ fontSize: 11, color: 'var(--color-text-tertiary)' }}>
            支持 .md 和 .skill 文件
          </span>
          <input
            ref={fileInputRef}
            type="file"
            accept=".md,.skill"
            multiple
            onChange={handleFileSelect}
            style={{ display: 'none' }}
          />
        </div>

        {/* 处理中提示 */}
        {isProcessing && (
          <div style={{ padding: '8px 20px', color: 'var(--color-text-tertiary)', fontSize: 'var(--text-sm)', textAlign: 'center' }}>
            正在解析文件...
          </div>
        )}

        {/* 错误提示 */}
        {error && (
          <div style={{
            margin: '0 20px',
            padding: '8px 12px',
            background: 'var(--color-surface)',
            borderRadius: 'var(--radius-md)',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            fontSize: 'var(--text-sm)',
            color: 'var(--color-danger)',
          }}>
            <Warning size={16} />
            {error}
          </div>
        )}

        {/* 已解析的 Skill 列表 */}
        {parsedSkills.length > 0 && (
          <div style={{ flex: 1, overflowY: 'auto', padding: '8px 20px' }}>
            <div style={{ fontSize: 11, color: 'var(--color-text-tertiary)', marginBottom: 8, letterSpacing: 1 }}>
              已解析的 SKILLS
            </div>
            {parsedSkills.map((skill, index) => (
              <div
                key={`${skill.id}-${index}`}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '8px 12px',
                  marginBottom: 4,
                  background: 'var(--color-surface)',
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--color-border)',
                }}
              >
                <File size={16} style={{ color: 'var(--color-orange-bright)', flexShrink: 0 }} />
                <div style={{ flex: 1, overflow: 'hidden' }}>
                  <div style={{
                    fontSize: 'var(--text-sm)',
                    color: 'var(--color-text)',
                    fontWeight: 500,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}>
                    {skill.label}
                  </div>
                  <div style={{
                    fontSize: 11,
                    color: 'var(--color-text-tertiary)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}>
                    {skill.fileName} · {skill.description}
                  </div>
                </div>
                <button
                  onClick={() => handleRemoveParsed(index)}
                  style={{
                    background: 'none',
                    border: 'none',
                    cursor: 'pointer',
                    padding: 2,
                    display: 'flex',
                    alignItems: 'center',
                    color: 'var(--color-text-tertiary)',
                    flexShrink: 0,
                  }}
                >
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
        )}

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
            onClick={handleConfirm}
            disabled={parsedSkills.length === 0}
            style={{
              padding: '6px 16px',
              background: parsedSkills.length > 0 ? 'var(--color-accent)' : 'var(--color-surface)',
              border: '1px solid var(--color-border)',
              borderRadius: 'var(--radius-md)',
              color: parsedSkills.length > 0 ? 'var(--color-text-on-accent)' : 'var(--color-text-tertiary)',
              fontSize: 'var(--text-sm)',
              cursor: parsedSkills.length > 0 ? 'pointer' : 'not-allowed',
              fontFamily: 'var(--font-sans)',
            }}
          >
            确认上传 ({parsedSkills.length})
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}