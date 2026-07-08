import { useV2Store } from '../store/useV2Store'
import { CheckCircle, XCircle, CaretDown, CaretRight, FileText, Brain, NotePencil } from '@phosphor-icons/react'
import type { CheckpointRecord, CheckpointError } from '../types/v2'

interface CheckpointItemProps {
  record: CheckpointRecord
  isExpanded: boolean
  onToggle: () => void
}

function CheckpointItem({ record, isExpanded, onToggle }: CheckpointItemProps) {
  return (
    <div style={{ display: 'flex', gap: 12 }}>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
        <div style={{ width: 12, height: 12, borderRadius: 6, background: 'var(--color-success)', border: '2px solid var(--color-success)' }} />
        <div style={{ width: 2, flex: 1, background: 'var(--color-border)' }} />
      </div>
      <div style={{ flex: 1, paddingBottom: 12, minWidth: 0 }}>
        <button
          onClick={onToggle}
          style={{
            width: '100%',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            textAlign: 'left',
            background: 'transparent',
            border: 'none',
            cursor: 'pointer',
            borderRadius: 6,
            padding: '6px 8px',
            transition: 'background 150ms ease',
            color: 'inherit',
            font: 'inherit',
          }}
          onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--color-surface)' }}
          onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent' }}
        >
          <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--color-text)' }}>
            {new Date(record.completedAt).toLocaleTimeString()}
          </span>
          <span style={{ fontSize: 13, color: 'var(--color-text-tertiary)', fontFamily: 'var(--font-mono)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {record.sessionId.slice(0, 8)}
          </span>
          <span style={{ fontSize: 13, padding: '2px 6px', borderRadius: 5, background: 'rgba(34, 197, 94, 0.15)', color: 'var(--color-success)', flexShrink: 0 }}>
            完成
          </span>
          <span style={{ color: 'var(--color-text-tertiary)', fontSize: 13, marginLeft: 'auto', flexShrink: 0 }}>
            {isExpanded ? <CaretDown size={10} /> : <CaretRight size={10} />}
          </span>
        </button>
        {isExpanded && (
          <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <ArtifactView title="checkpoint.md" content={record.artifacts.checkpointMd} icon={<FileText size={12} />} />
            <ArtifactView title="MEMORY.md" content={record.artifacts.memoryMd} icon={<Brain size={12} />} />
            <ArtifactView title="notes.md" content={record.artifacts.notesMd} icon={<NotePencil size={12} />} />
          </div>
        )}
      </div>
    </div>
  )
}

interface ArtifactViewProps {
  title: string
  content: string
  icon: React.ReactNode
}

function ArtifactView({ title, content, icon }: ArtifactViewProps) {
  return (
    <div style={{ borderRadius: 6, border: '1px solid var(--color-border)', overflow: 'hidden' }}>
      <div style={{ padding: '6px 10px', background: 'rgba(30, 30, 30, 0.5)', fontSize: 13, fontWeight: 500, color: 'var(--color-text-secondary)', display: 'flex', alignItems: 'center', gap: 6 }}>
        {icon}
        <span>{title}</span>
      </div>
      <pre style={{ padding: '8px 10px', background: 'var(--color-canvas)', fontSize: 14, color: 'var(--color-text-secondary)', overflowX: 'auto', whiteSpace: 'pre-wrap', maxHeight: 160, overflowY: 'auto', lineHeight: 1.625, fontFamily: 'var(--font-mono)', margin: 0 }}>
        {content || '(空)'}
      </pre>
    </div>
  )
}

interface CheckpointErrorItemProps {
  error: CheckpointError
}

function CheckpointErrorItem({ error }: CheckpointErrorItemProps) {
  return (
    <div style={{ display: 'flex', gap: 12 }}>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
        <div style={{ width: 12, height: 12, borderRadius: 6, background: 'var(--color-danger)', border: '2px solid var(--color-danger)' }} />
        <div style={{ width: 2, flex: 1, background: 'var(--color-border)' }} />
      </div>
      <div style={{ flex: 1, paddingBottom: 12, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px' }}>
          <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--color-text)' }}>
            {new Date(error.timestamp).toLocaleTimeString()}
          </span>
          <span style={{ fontSize: 13, color: 'var(--color-text-tertiary)', fontFamily: 'var(--font-mono)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {error.sessionId.slice(0, 8)}
          </span>
          <span style={{ fontSize: 13, padding: '2px 6px', borderRadius: 5, background: 'rgba(239, 68, 68, 0.15)', color: 'var(--color-danger)', flexShrink: 0 }}>
            错误
          </span>
        </div>
        <div style={{ padding: '0 8px', fontSize: 13, color: 'rgba(239, 68, 68, 0.8)' }}>
          {error.error}
        </div>
      </div>
    </div>
  )
}

interface CheckpointTimelineProps {
  records: CheckpointRecord[]
  errors: CheckpointError[]
  expandedSessionId: string | null
  onToggleExpand: (sessionId: string) => void
}

export function CheckpointTimeline({
  records,
  errors,
  expandedSessionId,
  onToggleExpand,
}: CheckpointTimelineProps) {
  if (records.length === 0 && errors.length === 0) {
    return (
      <div style={{ textAlign: 'center', color: 'var(--color-text-tertiary)', fontSize: 13, padding: 16 }}>
        暂无历史记录
      </div>
    )
  }

  type TimelineEntry =
    | { type: 'record'; data: CheckpointRecord; time: number }
    | { type: 'error'; data: CheckpointError; time: number }

  const entries: TimelineEntry[] = [
    ...records.map((r) => ({ type: 'record' as const, data: r, time: r.completedAt })),
    ...errors.map((e) => ({ type: 'error' as const, data: e, time: e.timestamp })),
  ].sort((a, b) => b.time - a.time)

  return (
    <div style={{ display: 'flex', flexDirection: 'column' }}>
      {entries.map((entry) => {
        if (entry.type === 'record') {
          return (
            <CheckpointItem
              key={entry.data.sessionId}
              record={entry.data}
              isExpanded={expandedSessionId === entry.data.sessionId}
              onToggle={() => onToggleExpand(entry.data.sessionId)}
            />
          )
        }
        return (
          <CheckpointErrorItem
            key={`error-${entry.data.sessionId}`}
            error={entry.data}
          />
        )
      })}
    </div>
  )
}
