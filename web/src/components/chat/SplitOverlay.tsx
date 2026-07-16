/**
 * SplitOverlay — 话题分离动效遮罩组件
 *
 * 全屏半透明遮罩 + 居中进度指示器 + 状态文字，
 * 在话题分离过程中展示动效。
 *
 * @module components/chat/SplitOverlay
 */

/** SplitOverlay 组件 Props */
interface SplitOverlayProps {
  /** 是否显示遮罩 */
  visible: boolean
  /** 进度文字（如"正在分析话题..."、"正在创建新会话..."） */
  progressText: string
}

/** 话题分离动效遮罩 */
export function SplitOverlay({ visible, progressText }: SplitOverlayProps) {
  if (!visible) return null

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'rgba(0, 0, 0, 0.6)',
        zIndex: 300,
        animation: 'splitOverlayFadeIn 200ms ease-out',
      }}
    >
      {/* 进度指示器 */}
      <div
        className="loading-spin"
        style={{
          width: 48,
          height: 48,
          borderRadius: '50%',
          border: '3px solid var(--color-accent)',
          borderTopColor: 'transparent',
        }}
      />

      {/* 进度文字 */}
      <div
        style={{
          marginTop: 'var(--space-3)',
          fontSize: 'var(--text-base)',
          color: 'var(--color-text-on-accent)',
          fontWeight: 500,
        }}
      >
        {progressText}
      </div>
    </div>
  )
}