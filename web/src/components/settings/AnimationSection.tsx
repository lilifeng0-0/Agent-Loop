/**
 * AnimationSection — 动效设置面板
 *
 * 提供动效开关，允许用户手动关闭所有动画。
 * 同时显示系统 prefers-reduced-motion 状态。
 * @module components/settings/AnimationSection
 */

import { useEffect, useState } from 'react'
import { Sparkle, Eye } from '@phosphor-icons/react'
import { Toggle } from './Toggle'
import { s } from './shared'
import { useV2Store } from '../../store/useV2Store'

export function AnimationSection() {
  const animationEnabled = useV2Store((s) => s.animationEnabled)
  const setAnimationEnabled = useV2Store((s) => s.setAnimationEnabled)

  // 检测系统 prefers-reduced-motion
  const [systemReducedMotion, setSystemReducedMotion] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    setSystemReducedMotion(mq.matches)
    const handler = (e: MediaQueryListEvent) => setSystemReducedMotion(e.matches)
    mq.addEventListener('change', handler)
    return () => mq.removeEventListener('change', handler)
  }, [])

  return (
    <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* 标题 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <Sparkle size={22} style={{ color: 'var(--color-accent)' }} />
        <span style={{ ...s.textLg, ...s.semibold, ...s.text }}>动效设置</span>
      </div>

      {/* 动效开关 */}
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        padding: '12px 16px', borderRadius: 8,
        background: 'var(--color-surface)', border: '1px solid var(--color-border)',
      }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ ...s.textBase, ...s.medium, ...s.text }}>启用动效</span>
            {systemReducedMotion && (
              <span style={{
                fontSize: 11, padding: '1px 6px', borderRadius: 3,
                background: 'var(--color-warning)20', color: 'var(--color-warning)',
                display: 'flex', alignItems: 'center', gap: 4,
              }}>
                <Eye size={12} /> 系统已请求减少动画
              </span>
            )}
          </div>
          <span style={{ ...s.textXs, ...s.textTertiary }}>
            关闭后画布动画（呼吸灯、粒子流、脉冲等）将停止播放
          </span>
        </div>
        <Toggle checked={animationEnabled} onChange={setAnimationEnabled} />
      </div>

      {/* 动效说明 */}
      <div style={{
        padding: '12px 16px', borderRadius: 8,
        background: 'var(--color-canvas)', border: '1px solid var(--color-border)',
        fontSize: 13, color: 'var(--color-text-secondary)', lineHeight: 1.6,
      }}>
        <div style={{ fontWeight: 600, marginBottom: 6, color: 'var(--color-text)' }}>受影响的动效</div>
        <ul style={{ paddingLeft: 16, display: 'flex', flexDirection: 'column', gap: 3 }}>
          <li>节点呼吸灯（运行中节点脉冲）</li>
          <li>节点 hover 微光效果</li>
          <li>边粒子流动动画</li>
          <li>状态指示灯脉冲</li>
          <li>加载动画（旋转、微光、进度条）</li>
        </ul>
      </div>
    </div>
  )
}