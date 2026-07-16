/**
 * UndoConfirmDialog — 撤销确认对话框
 *
 * 撤销操作前弹出确认对话框，提示将丢失的轮次数。
 *
 * @module components/chat/UndoConfirmDialog
 */

/** UndoConfirmDialog 组件 Props */
interface UndoConfirmDialogProps {
  /** 目标轮次 */
  targetRound: number
  /** 受影响的轮次数 */
  affectedRounds: number
  /** 确认回调 */
  onConfirm: () => void
  /** 取消回调 */
  onCancel: () => void
}

/** 撤销确认对话框 */
export function UndoConfirmDialog({ targetRound, affectedRounds, onConfirm, onCancel }: UndoConfirmDialogProps) {
  const isClearAll = targetRound === 1

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'rgba(0, 0, 0, 0.5)',
        zIndex: 1000,
      }}
      onClick={onCancel}
    >
      <div
        style={{
          background: 'var(--color-surface)',
          borderRadius: 'var(--radius-lg)',
          padding: 'var(--space-4)',
          maxWidth: 400,
          width: '90%',
          boxShadow: '0 4px 24px rgba(0, 0, 0, 0.2)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ fontSize: 'var(--text-lg)', fontWeight: 600, color: 'var(--color-text)', marginBottom: 'var(--space-3)' }}>
          {isClearAll ? '确认清空所有对话？' : `确认撤销第 ${targetRound} 轮及之后的所有对话？`}
        </div>
        <div style={{ fontSize: 'var(--text-sm)', color: 'var(--color-text-secondary)', marginBottom: 'var(--space-4)' }}>
          {isClearAll
            ? '此操作将清空当前会话的所有消息，第一条用户输入将回填到输入框。'
            : `此操作将丢失 ${affectedRounds} 轮对话，被撤销的用户输入将回填到输入框。`
          }
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-2)' }}>
          <button
            onClick={onCancel}
            style={{
              padding: '6px 16px',
              border: '1px solid var(--color-border)',
              borderRadius: 'var(--radius-md)',
              background: 'transparent',
              color: 'var(--color-text-secondary)',
              cursor: 'pointer',
              fontSize: 'var(--text-sm)',
            }}
          >
            取消
          </button>
          <button
            onClick={onConfirm}
            style={{
              padding: '6px 16px',
              border: 'none',
              borderRadius: 'var(--radius-md)',
              background: 'var(--color-danger)',
              color: 'var(--color-text-on-accent)',
              cursor: 'pointer',
              fontSize: 'var(--text-sm)',
              fontWeight: 500,
            }}
          >
            {isClearAll ? '清空所有' : '确认撤销'}
          </button>
        </div>
      </div>
    </div>
  )
}