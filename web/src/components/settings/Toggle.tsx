/**
 * Toggle 开关组件
 *
 * @module components/settings/Toggle
 */

import { useState } from 'react'
import { transitions, DURATION, EASING } from './animation-utils'

export function Toggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  const [pressed, setPressed] = useState(false)

  return (
    <div
      style={{ padding: 6, margin: -6, cursor: 'pointer' }}
      onClick={() => onChange(!checked)}
      onMouseDown={() => setPressed(true)}
      onMouseUp={() => setPressed(false)}
      onMouseLeave={() => setPressed(false)}
    >
      <div
        style={{
          position: 'relative',
          width: 42,
          height: 22,
          borderRadius: 11,
          transition: transitions.toggle,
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
            transition: `left ${DURATION.normal}ms ${EASING.spring}, transform ${DURATION.fast}ms ${EASING.default}`,
            left: checked ? 20 : 2,
            transform: pressed ? 'scale(0.85)' : 'scale(1)',
          }}
        />
      </div>
    </div>
  )
}