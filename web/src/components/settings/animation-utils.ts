/**
 * Settings 面板共享动效工具
 *
 * 提供 CSS keyframes 注入、过渡常量/预设、动画状态 Hook 等，
 * 供所有设置面板子组件统一使用。
 *
 * @module components/settings/animation-utils
 */

import { useState, useEffect, useCallback, useRef, createElement as h } from 'react'

/* ===== 1. 动效常量 ===== */

/** 过渡时长（ms） */
export const DURATION = {
  /** 微交互（图标变色等） */
  instant: 100,
  /** 快速过渡（hover 状态） */
  fast: 150,
  /** 标准过渡（Tab 切换） */
  normal: 250,
  /** 慢速过渡（面板入场） */
  slow: 350,
  /** 更慢（面板退场） */
  slower: 500,
} as const

/** 缓动函数 */
export const EASING = {
  /** Material Design 标准 */
  default: 'cubic-bezier(0.4, 0, 0.2, 1)',
  /** 减速（入场） */
  decelerate: 'cubic-bezier(0, 0, 0.2, 1)',
  /** 加速（退场） */
  accelerate: 'cubic-bezier(0.4, 0, 1, 1)',
  /** 弹性（Toggle） */
  spring: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
  /** 锐利 */
  sharp: 'cubic-bezier(0.4, 0, 0.6, 1)',
} as const

/** 列表项交错延迟（ms） */
export const STAGGER_DELAY = 30

/* ===== 2. 过渡预设 ===== */

/** 过渡字符串预设，直接赋值给 style.transition */
export const transitions = {
  /** 通用快速过渡 */
  fast: `all ${DURATION.fast}ms ${EASING.default}`,
  /** 标准过渡 */
  normal: `all ${DURATION.normal}ms ${EASING.default}`,
  /** 颜色过渡 */
  color: `color ${DURATION.fast}ms ${EASING.default}, background ${DURATION.fast}ms ${EASING.default}`,
  /** 变换过渡 */
  transform: `transform ${DURATION.normal}ms ${EASING.decelerate}`,
  /** 透明度过渡 */
  opacity: `opacity ${DURATION.normal}ms ${EASING.default}`,
  /** 面板入场 */
  panelEnter: `transform ${DURATION.slow}ms ${EASING.decelerate}, opacity ${DURATION.slow}ms ${EASING.decelerate}`,
  /** 面板退场 */
  panelExit: `transform ${DURATION.slower}ms ${EASING.accelerate}, opacity ${DURATION.normal}ms ${EASING.accelerate}`,
  /** 对话框入场 */
  dialogEnter: `transform ${DURATION.normal}ms ${EASING.decelerate}, opacity ${DURATION.normal}ms ${EASING.decelerate}`,
  /** 对话框退场 */
  dialogExit: `transform ${DURATION.fast}ms ${EASING.accelerate}, opacity ${DURATION.fast}ms ${EASING.accelerate}`,
  /** Toggle 开关 */
  toggle: `left ${DURATION.normal}ms ${EASING.spring}, background ${DURATION.normal}ms ${EASING.default}`,
  /** Tab 下划线 */
  tabIndicator: `all ${DURATION.normal}ms ${EASING.default}`,
} as const

/* ===== 3. CSS Keyframes 样式对象 ===== */

/** 面板滑入 */
export const slideInRight: React.CSSProperties = {
  animationName: 'settingsPanelSlideIn',
  animationDuration: `${DURATION.slow}ms`,
  animationTimingFunction: EASING.decelerate,
  animationFillMode: 'forwards',
}

/** 面板滑出 */
export const slideOutRight: React.CSSProperties = {
  animationName: 'settingsPanelSlideOut',
  animationDuration: `${DURATION.slower}ms`,
  animationTimingFunction: EASING.accelerate,
  animationFillMode: 'forwards',
}

/** 淡入 */
export const fadeIn: React.CSSProperties = {
  animationName: 'settingsFadeIn',
  animationDuration: `${DURATION.normal}ms`,
  animationTimingFunction: EASING.default,
  animationFillMode: 'forwards',
}

/** 淡出 */
export const fadeOut: React.CSSProperties = {
  animationName: 'settingsBackdropFadeOut',
  animationDuration: `${DURATION.normal}ms`,
  animationTimingFunction: EASING.default,
  animationFillMode: 'forwards',
}

/** 缩放淡入（对话框） */
export const scaleFadeIn: React.CSSProperties = {
  animationName: 'settingsDialogScaleIn',
  animationDuration: `${DURATION.normal}ms`,
  animationTimingFunction: EASING.decelerate,
  animationFillMode: 'forwards',
}

/** 缩放淡出（对话框） */
export const scaleFadeOut: React.CSSProperties = {
  animationName: 'settingsDialogScaleOut',
  animationDuration: `${DURATION.fast}ms`,
  animationTimingFunction: EASING.accelerate,
  animationFillMode: 'forwards',
}

/** 从下滑入（提示条） */
export const slideInDown: React.CSSProperties = {
  animationName: 'settingsSlideInDown',
  animationDuration: `${DURATION.normal}ms`,
  animationTimingFunction: EASING.decelerate,
  animationFillMode: 'forwards',
}

/** 脉冲动画 */
export const pulse: React.CSSProperties = {
  animationName: 'settingsPulse',
  animationDuration: '1s',
  animationTimingFunction: EASING.default,
  animationIterationCount: 'infinite',
}

/* ===== 4. useAnimationState Hook ===== */

/**
 * 管理组件入场/退场动画状态
 *
 * 典型用法：
 * ```tsx
 * const { isVisible, shouldRender, triggerExit } = useAnimationState(true)
 *
 * // 退场时先播放动画再卸载
 * <button onClick={triggerExit}>关闭</button>
 * {shouldRender && (
 *   <div style={isVisible ? slideInRight : slideOutRight}>内容</div>
 * )}
 * ```
 *
 * @param initialVisible - 初始是否可见
 * @param exitDuration   - 退场动画时长（ms），默认 DURATION.slower
 */
export function useAnimationState(
  initialVisible: boolean,
  exitDuration: number = DURATION.slower,
): {
  isVisible: boolean
  shouldRender: boolean
  triggerExit: () => void
  triggerEnter: () => void
} {
  const [isVisible, setIsVisible] = useState(initialVisible)
  const [shouldRender, setShouldRender] = useState(initialVisible)
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // 清理定时器
  useEffect(() => {
    return () => {
      if (exitTimerRef.current) clearTimeout(exitTimerRef.current)
    }
  }, [])

  const triggerExit = useCallback(() => {
    setIsVisible(false)
    // 等退场动画结束后再卸载 DOM
    exitTimerRef.current = setTimeout(() => {
      setShouldRender(false)
    }, exitDuration)
  }, [exitDuration])

  const triggerEnter = useCallback(() => {
    if (exitTimerRef.current) {
      clearTimeout(exitTimerRef.current)
      exitTimerRef.current = null
    }
    setShouldRender(true)
    // 下一帧再设为可见，确保 DOM 已挂载
    requestAnimationFrame(() => {
      setIsVisible(true)
    })
  }, [])

  return { isVisible, shouldRender, triggerExit, triggerEnter }
}

/* ===== 5. useStaggerAnimation Hook ===== */

/**
 * 列表项交错入场动画
 *
 * 典型用法：
 * ```tsx
 * const getItemStyle = useStaggerAnimation(items.length)
 *
 * <div style={getItemStyle(index)}>
 *   {item.content}
 * </div>
 * ```
 *
 * @param itemCount  - 列表项数量
 * @param baseDelay  - 每项递增延迟（ms），默认 STAGGER_DELAY
 */
export function useStaggerAnimation(
  itemCount: number,
  baseDelay: number = STAGGER_DELAY,
): (index: number) => React.CSSProperties {
  const [mounted, setMounted] = useState(false)

  useEffect(() => {
    // 首帧先渲染 opacity:0，下一帧触发过渡
    const raf = requestAnimationFrame(() => setMounted(true))
    return () => cancelAnimationFrame(raf)
  }, [itemCount])

  return useCallback(
    (index: number): React.CSSProperties => {
      const delay = mounted ? index * baseDelay : 0
      return {
        opacity: mounted ? 1 : 0,
        transform: mounted ? 'translateY(0)' : 'translateY(6px)',
        transition: `opacity ${DURATION.normal}ms ${EASING.decelerate} ${delay}ms, transform ${DURATION.normal}ms ${EASING.decelerate} ${delay}ms`,
      }
    },
    [mounted, baseDelay],
  )
}

/* ===== 6. AnimationKeyframes 组件 ===== */

/** CSS @keyframes 定义文本 */
const KEYFRAMES_CSS = /* css */ `
@keyframes settingsPanelSlideIn {
  from { transform: translateX(100%); opacity: 0; }
  to   { transform: translateX(0);    opacity: 1; }
}
@keyframes settingsPanelSlideOut {
  from { transform: translateX(0);    opacity: 1; }
  to   { transform: translateX(100%); opacity: 0; }
}
@keyframes settingsBackdropFadeIn {
  from { opacity: 0; }
  to   { opacity: 1; }
}
@keyframes settingsBackdropFadeOut {
  from { opacity: 1; }
  to   { opacity: 0; }
}
@keyframes settingsDialogScaleIn {
  from { transform: scale(0.95); opacity: 0; }
  to   { transform: scale(1);    opacity: 1; }
}
@keyframes settingsDialogScaleOut {
  from { transform: scale(1);    opacity: 1; }
  to   { transform: scale(0.95); opacity: 0; }
}
@keyframes settingsSlideInDown {
  from { transform: translateY(-8px); opacity: 0; }
  to   { transform: translateY(0);    opacity: 1; }
}
@keyframes settingsFadeIn {
  from { opacity: 0; }
  to   { opacity: 1; }
}
@keyframes settingsPulse {
  0%   { opacity: 1; }
  50%  { opacity: 0.5; }
  100% { opacity: 1; }
}
`

/**
 * 在 DOM 中注入 CSS @keyframes
 *
 * 在 App 根组件或 SettingsPanel 中渲染一次即可。
 * 使用 <style> 标签注入，避免全局 CSS 文件依赖。
 */
export function AnimationKeyframes(): JSX.Element {
  return h('style', { dangerouslySetInnerHTML: { __html: KEYFRAMES_CSS } })
}