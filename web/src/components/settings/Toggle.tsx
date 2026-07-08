/**
 * Toggle 开关组件
 *
 * @module components/settings/Toggle
 */

export function Toggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div style={{ padding: 6, margin: -6, cursor: 'pointer' }} onClick={() => onChange(!checked)}>
      <div
        style={{
          position: 'relative',
          width: 42,
          height: 22,
          borderRadius: 11,
          transition: 'background 150ms ease',
          flexShrink: 0,
          background: checked ? 'var(--color-accent)' : 'var(--color-active)',
        }}
      >
        <span
          style={{
            position: 'absolute',
            top: 2,
            width: 18,
            height: 18,
            borderRadius: 9,
            background: 'var(--color-text-on-accent)',
            transition: 'left 150ms ease',
            left: checked ? 20 : 2,
          }}
        />
      </div>
    </div>
  )
}