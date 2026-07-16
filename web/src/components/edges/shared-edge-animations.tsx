/**
 * 共享边动画组件
 *
 * 统一管理 MessageEdge 和 DataFlowEdge 中共享的 SVG filter、marker 定义
 * 以及电子流粒子动画，避免在边组件中重复定义。
 *
 * 使用方式：
 *   1. 在 FlowCanvas 中渲染 <SharedSvgDefs />（全局一次）
 *   2. 在边组件中使用 <ElectronFlowParticles edgePath={...} />
 */

/** 电子粒子颜色 — Alice Blue (#F0F8FF)，冰冷蓝白色 */
const ELECTRON_COLOR = '#F0F8FF'

/**
 * 共享 SVG 定义
 *
 * 包含所有边组件共享的 SVG filter 和 marker 定义。
 * 在 FlowCanvas 中通过全局 SVG 容器渲染，全局只渲染一次，避免重复定义。
 */
export function SharedSvgDefs() {
  return (
    <defs>
      {/* 电子流辉光滤镜 — 双层模糊 + 源图叠加，产生柔和发光光晕效果 */}
      <filter id="electron-glow" x="-100%" y="-100%" width="300%" height="300%">
        {/* 外层辉光 — 大范围柔化扩散，形成光晕 */}
        <feGaussianBlur in="SourceGraphic" stdDeviation="4" result="outerBlur" />
        {/* 内层辉光 — 紧凑聚焦，增强核心亮度 */}
        <feGaussianBlur in="SourceGraphic" stdDeviation="1.5" result="innerBlur" />
        <feMerge>
          <feMergeNode in="outerBlur" />
          <feMergeNode in="innerBlur" />
          <feMergeNode in="SourceGraphic" />
        </feMerge>
      </filter>

      {/* 默认箭头 — 与深色主题 text-tertiary 色一致 */}
      <marker
        id="arrowhead"
        viewBox="0 0 10 10"
        refX="8"
        refY="5"
        markerWidth="6"
        markerHeight="6"
        orient="auto-start-reverse"
      >
        <path d="M 0 0 L 10 5 L 0 10 z" fill="#71717a" />
      </marker>

      {/* 流动箭头 — accent 色 (#615fff) */}
      <marker
        id="arrowhead-accent"
        viewBox="0 0 10 10"
        refX="8"
        refY="5"
        markerWidth="6"
        markerHeight="6"
        orient="auto-start-reverse"
      >
        <path d="M 0 0 L 10 5 L 0 10 z" fill="#615fff" />
      </marker>
    </defs>
  )
}

/**
 * 电子流粒子动画
 *
 * 3 个粒子沿 edgePath 错开运动，配合双层辉光滤镜和拖尾椭圆产生流动效果。
 * 粒子颜色使用 Alice Blue (#F0F8FF)，呈现冰冷蓝白色发光效果，
 * 搭配 electron-glow 滤镜产生柔和光晕，营造能量脉冲的视觉感。
 *
 * 注意：SVG animateMotion 的 dur/begin 属性不支持 CSS 变量，
 * 因此保持硬编码值。对应 design token 如下：
 *   dur="1.8s"  → --particle-duration (1.8s)
 *   begin 交错  → --particle-stagger (0.6s)
 *   粒子颜色   → --color-electron (#F0F8FF)
 *
 * @param edgePath - 贝塞尔曲线路径
 */
export function ElectronFlowParticles({ edgePath }: { edgePath: string }) {
  return (
    <>
      {/* 主粒子 + 拖尾 */}
      <circle r={3} fill={ELECTRON_COLOR} opacity={0.9} filter="url(#electron-glow)">
        <animateMotion dur="1.8s" repeatCount="indefinite" path={edgePath} begin="0s" />
      </circle>
      <ellipse rx={6} ry={1.5} fill={ELECTRON_COLOR} opacity={0.3}>
        <animateMotion dur="1.8s" repeatCount="indefinite" path={edgePath} begin="0s" />
      </ellipse>

      {/* 第二粒子 + 拖尾 */}
      <circle r={2.5} fill={ELECTRON_COLOR} opacity={0.7} filter="url(#electron-glow)">
        <animateMotion dur="1.8s" repeatCount="indefinite" path={edgePath} begin="0.6s" />
      </circle>
      <ellipse rx={5} ry={1.2} fill={ELECTRON_COLOR} opacity={0.2}>
        <animateMotion dur="1.8s" repeatCount="indefinite" path={edgePath} begin="0.6s" />
      </ellipse>

      {/* 第三粒子（最小） */}
      <circle r={1.5} fill={ELECTRON_COLOR} opacity={0.5} filter="url(#electron-glow)">
        <animateMotion dur="1.8s" repeatCount="indefinite" path={edgePath} begin="1.2s" />
      </circle>
    </>
  )
}
