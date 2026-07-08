/**
 * 全文对比弹窗组件
 *
 * 在全屏弹窗中展示两个文本版本的全量 diff 对比。
 * 供 EvolutionPanel 和 ABTestPanel 使用。
 *
 * 功能：
 * - 双面板并排 diff（左侧旧版本，右侧新版本）
 * - 行号显示
 * - 差异高亮（新增绿色、删除红色）
 * - 左右面板同步滚动
 * - 关闭按钮和标题栏
 * - 统计信息（+N 行 / -M 行）
 *
 * 使用 inline style + CSS 变量，不使用 Tailwind。
 *
 * @module components/DiffModal
 */

import { useRef, useCallback, useEffect, useMemo } from 'react'
import { X } from '@phosphor-icons/react'

/* ---- Props ---- */

export interface DiffModalProps {
  /** 是否显示弹窗 */
  open: boolean
  /** 关闭回调 */
  onClose: () => void
  /** 左侧（旧版本）内容 */
  contentA: string
  /** 右侧（新版本）内容 */
  contentB: string
  /** 标题，默认"版本对比" */
  title?: string
  /** 左侧标签，默认"原始版本" */
  labelA?: string
  /** 右侧标签，默认"进化版本" */
  labelB?: string
}

/* ---- Diff 行类型 ---- */

interface DiffLine {
  /** 行类型：unchanged / removed / added */
  type: 'unchanged' | 'removed' | 'added'
  /** 文本内容 */
  text: string
  /** 左侧行号（removed/unchanged 时有值） */
  lineNumA?: number
  /** 右侧行号（added/unchanged 时有值） */
  lineNumB?: number
}

/* ---- 简单逐行 diff 算法 ---- */

/**
 * 对两个文本进行逐行 diff。
 * 使用双指针算法：相同行标记 unchanged，不同行标记 removed（左侧）/ added（右侧）。
 */
function computeDiff(contentA: string, contentB: string): DiffLine[] {
  const linesA = contentA.split('\n')
  const linesB = contentB.split('\n')

  const result: DiffLine[] = []

  // 使用 LCS（最长公共子序列）思路的简化版本
  // 先找出所有行的匹配关系
  const matched = findMatches(linesA, linesB)

  let iA = 0
  let iB = 0
  let matchIdx = 0

  while (iA < linesA.length || iB < linesB.length) {
    const nextMatch = matched[matchIdx]

    if (nextMatch) {
      // 输出左侧删除行（在匹配之前的 A 行）
      while (iA < nextMatch.iA) {
        result.push({ type: 'removed', text: linesA[iA], lineNumA: iA + 1 })
        iA++
      }
      // 输出右侧新增行（在匹配之前的 B 行）
      while (iB < nextMatch.iB) {
        result.push({ type: 'added', text: linesB[iB], lineNumB: iB + 1 })
        iB++
      }
      // 输出匹配行（unchanged）
      result.push({
        type: 'unchanged',
        text: linesA[iA],
        lineNumA: iA + 1,
        lineNumB: iB + 1,
      })
      iA++
      iB++
      matchIdx++
    } else {
      // 没有更多匹配，剩余行全部输出
      while (iA < linesA.length) {
        result.push({ type: 'removed', text: linesA[iA], lineNumA: iA + 1 })
        iA++
      }
      while (iB < linesB.length) {
        result.push({ type: 'added', text: linesB[iB], lineNumB: iB + 1 })
        iB++
      }
    }
  }

  return result
}

/** 匹配对 */
interface MatchPair {
  iA: number
  iB: number
}

/**
 * 使用 LCS 算法找出两个行数组的匹配对。
 * 对于大文件（>500行），使用贪心策略降低复杂度。
 */
function findMatches(linesA: string[], linesB: string[]): MatchPair[] {
  const lenA = linesA.length
  const lenB = linesB.length

  // 大文件使用贪心匹配（O(n*m) 但空间更优）
  if (lenA > 500 || lenB > 500) {
    return greedyMatch(linesA, linesB)
  }

  // 小文件使用标准 LCS
  return lcsMatch(linesA, linesB)
}

/** 标准 LCS 匹配 */
function lcsMatch(linesA: string[], linesB: string[]): MatchPair[] {
  const lenA = linesA.length
  const lenB = linesB.length

  // 构建 DP 表
  const dp: number[][] = Array.from({ length: lenA + 1 }, () => new Array(lenB + 1).fill(0))

  for (let i = 1; i <= lenA; i++) {
    for (let j = 1; j <= lenB; j++) {
      if (linesA[i - 1] === linesB[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1] + 1
      } else {
        dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1])
      }
    }
  }

  // 回溯找出匹配对
  const matches: MatchPair[] = []
  let i = lenA
  let j = lenB
  while (i > 0 && j > 0) {
    if (linesA[i - 1] === linesB[j - 1]) {
      matches.unshift({ iA: i - 1, iB: j - 1 })
      i--
      j--
    } else if (dp[i - 1][j] > dp[i][j - 1]) {
      i--
    } else {
      j--
    }
  }

  return matches
}

/** 贪心匹配：对每行找最早出现的匹配 */
function greedyMatch(linesA: string[], linesB: string[]): MatchPair[] {
  const matches: MatchPair[] = []
  const usedB = new Set<number>()

  for (let iA = 0; iA < linesA.length; iA++) {
    for (let iB = 0; iB < linesB.length; iB++) {
      if (!usedB.has(iB) && linesA[iA] === linesB[iB]) {
        matches.push({ iA, iB })
        usedB.add(iB)
        break
      }
    }
  }

  return matches
}

/* ---- 主组件 ---- */

export function DiffModal({
  open,
  onClose,
  contentA,
  contentB,
  title = '版本对比',
  labelA = '原始版本',
  labelB = '进化版本',
}: DiffModalProps) {
  const leftRef = useRef<HTMLDivElement>(null)
  const rightRef = useRef<HTMLDivElement>(null)
  const syncing = useRef(false)

  // 计算 diff
  const diffLines = useMemo(() => computeDiff(contentA, contentB), [contentA, contentB])

  // 统计差异
  const stats = useMemo(() => {
    let added = 0
    let removed = 0
    for (const line of diffLines) {
      if (line.type === 'added') added++
      if (line.type === 'removed') removed++
    }
    return { added, removed }
  }, [diffLines])

  // 拆分为左右两侧的行数据（用于并排渲染）
  const { leftLines, rightLines } = useMemo(() => {
    const left: Array<{ type: 'unchanged' | 'removed' | 'empty'; text: string; lineNum?: number }> = []
    const right: Array<{ type: 'unchanged' | 'added' | 'empty'; text: string; lineNum?: number }> = []

    for (const line of diffLines) {
      if (line.type === 'unchanged') {
        left.push({ type: 'unchanged', text: line.text, lineNum: line.lineNumA })
        right.push({ type: 'unchanged', text: line.text, lineNum: line.lineNumB })
      } else if (line.type === 'removed') {
        left.push({ type: 'removed', text: line.text, lineNum: line.lineNumA })
        right.push({ type: 'empty', text: '' })
      } else {
        // added
        left.push({ type: 'empty', text: '' })
        right.push({ type: 'added', text: line.text, lineNum: line.lineNumB })
      }
    }

    return { leftLines: left, rightLines: right }
  }, [diffLines])

  // 同步滚动
  const handleScroll = useCallback((source: 'left' | 'right') => {
    if (syncing.current) return
    syncing.current = true

    const sourceEl = source === 'left' ? leftRef.current : rightRef.current
    const targetEl = source === 'left' ? rightRef.current : leftRef.current

    if (sourceEl && targetEl) {
      targetEl.scrollTop = sourceEl.scrollTop
    }

    requestAnimationFrame(() => {
      syncing.current = false
    })
  }, [])

  // ESC 关闭
  useEffect(() => {
    if (!open) return

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [open, onClose])

  // 打开时禁止 body 滚动
  useEffect(() => {
    if (open) {
      document.body.style.overflow = 'hidden'
    }
    return () => {
      document.body.style.overflow = ''
    }
  }, [open])

  if (!open) return null

  // 行号宽度：根据最大行号位数计算
  const maxLineNum = Math.max(
    ...leftLines.map((l) => l.lineNum ?? 0),
    ...rightLines.map((l) => l.lineNum ?? 0),
  )
  const lineNumWidth = Math.max(3, String(maxLineNum).length) * 8 + 16

  return (
    <div style={{
      position: 'fixed',
      inset: 0,
      zIndex: 100,
      display: 'flex',
    }}>
      {/* 遮罩层 */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background: 'rgba(0, 0, 0, 0.6)',
          backdropFilter: 'blur(2px)',
        }}
        onClick={onClose}
      />

      {/* 弹窗主体 */}
      <div style={{
        position: 'relative',
        margin: 'auto',
        width: '92vw',
        height: '88vh',
        background: 'var(--color-surface)',
        borderRadius: 12,
        display: 'flex',
        flexDirection: 'column',
        boxShadow: '0 0 60px rgba(0, 0, 0, 0.5)',
        border: '1px solid var(--color-border)',
        overflow: 'hidden',
      }}>
        {/* 标题栏 */}
        <div style={{
          display: 'flex',
          alignItems: 'center',
          padding: '0 16px',
          height: 48,
          borderBottom: '1px solid var(--color-border)',
          background: 'var(--color-panel)',
          flexShrink: 0,
        }}>
          <span style={{
            fontSize: 16,
            fontWeight: 600,
            color: 'var(--color-text)',
          }}>
            {title}
          </span>

          {/* 统计信息 */}
          <div style={{
            display: 'flex',
            alignItems: 'center',
            gap: 16,
            marginLeft: 24,
            fontSize: 13,
          }}>
            <span style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              color: 'var(--color-success)',
              fontWeight: 500,
            }}>
              <span style={{
                display: 'inline-block',
                width: 8,
                height: 8,
                borderRadius: 2,
                background: 'var(--color-success)',
              }} />
              +{stats.added} 行
            </span>
            <span style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              color: 'var(--color-danger)',
              fontWeight: 500,
            }}>
              <span style={{
                display: 'inline-block',
                width: 8,
                height: 8,
                borderRadius: 2,
                background: 'var(--color-danger)',
              }} />
              -{stats.removed} 行
            </span>
          </div>

          {/* 弹性占位 */}
          <div style={{ flex: 1 }} />

          {/* 关闭按钮 */}
          <button
            onClick={onClose}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 32,
              height: 32,
              borderRadius: 6,
              border: 'none',
              background: 'transparent',
              color: 'var(--color-text-tertiary)',
              cursor: 'pointer',
              transition: 'background 150ms ease, color 150ms ease',
            }}
            onMouseEnter={(e) => {
              const el = e.currentTarget
              el.style.background = 'var(--color-hover)'
              el.style.color = 'var(--color-text)'
            }}
            onMouseLeave={(e) => {
              const el = e.currentTarget
              el.style.background = 'transparent'
              el.style.color = 'var(--color-text-tertiary)'
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* 双面板标签栏 */}
        <div style={{
          display: 'flex',
          borderBottom: '1px solid var(--color-border)',
          flexShrink: 0,
        }}>
          {/* 左侧标签 */}
          <div style={{
            flex: 1,
            padding: '8px 16px',
            fontSize: 13,
            fontWeight: 500,
            color: 'var(--color-text-secondary)',
            borderRight: '1px solid var(--color-border)',
            background: 'var(--color-canvas)',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}>
            <span style={{
              display: 'inline-block',
              width: 6,
              height: 6,
              borderRadius: 3,
              background: 'var(--color-danger)',
              opacity: 0.6,
            }} />
            {labelA}
          </div>
          {/* 右侧标签 */}
          <div style={{
            flex: 1,
            padding: '8px 16px',
            fontSize: 13,
            fontWeight: 500,
            color: 'var(--color-text-secondary)',
            background: 'var(--color-canvas)',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}>
            <span style={{
              display: 'inline-block',
              width: 6,
              height: 6,
              borderRadius: 3,
              background: 'var(--color-success)',
              opacity: 0.6,
            }} />
            {labelB}
          </div>
        </div>

        {/* 双面板 diff 区域 */}
        <div style={{
          flex: 1,
          display: 'flex',
          background: 'var(--color-border)',
          overflow: 'hidden',
        }}>
          {/* 左侧面板 */}
          <div
            ref={leftRef}
            onScroll={() => handleScroll('left')}
            style={{
              flex: 1,
              overflow: 'auto',
              background: 'var(--color-canvas)',
            }}
          >
            <div style={{ minWidth: '100%' }}>
              {leftLines.map((line, idx) => (
                <DiffLineRow
                  key={idx}
                  type={line.type}
                  text={line.text}
                  lineNum={line.lineNum}
                  side="left"
                  lineNumWidth={lineNumWidth}
                />
              ))}
            </div>
          </div>

          {/* 右侧面板 */}
          <div
            ref={rightRef}
            onScroll={() => handleScroll('right')}
            style={{
              flex: 1,
              overflow: 'auto',
              background: 'var(--color-canvas)',
              borderLeft: '1px solid var(--color-border)',
            }}
          >
            <div style={{ minWidth: '100%' }}>
              {rightLines.map((line, idx) => (
                <DiffLineRow
                  key={idx}
                  type={line.type}
                  text={line.text}
                  lineNum={line.lineNum}
                  side="right"
                  lineNumWidth={lineNumWidth}
                />
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/* ---- Diff 行渲染子组件 ---- */

function DiffLineRow({
  type,
  text,
  lineNum,
  side,
  lineNumWidth,
}: {
  type: 'unchanged' | 'removed' | 'added' | 'empty'
  text: string
  lineNum?: number
  side: 'left' | 'right'
  lineNumWidth: number
}) {
  // 背景色
  const bg = type === 'removed'
    ? 'rgba(239, 68, 68, 0.12)'
    : type === 'added'
      ? 'rgba(34, 197, 94, 0.12)'
      : 'transparent'

  // 文本色
  const color = type === 'removed'
    ? 'rgba(239, 68, 68, 0.85)'
    : type === 'added'
      ? 'rgba(34, 197, 94, 0.85)'
      : 'var(--color-text-secondary)'

  // 行号色
  const lineNumColor = type === 'removed'
    ? 'rgba(239, 68, 68, 0.5)'
    : type === 'added'
      ? 'rgba(34, 197, 94, 0.5)'
      : 'var(--color-text-tertiary)'

  // 前缀符号
  const prefix = type === 'removed' ? '-' : type === 'added' ? '+' : ' '

  // 左侧边框指示条
  const borderLeft = type === 'removed'
    ? '2px solid rgba(239, 68, 68, 0.4)'
    : type === 'added'
      ? '2px solid rgba(34, 197, 94, 0.4)'
      : 'none'

  return (
    <div style={{
      display: 'flex',
      alignItems: 'stretch',
      minHeight: 22,
      lineHeight: '22px',
      fontFamily: 'var(--font-mono)',
      fontSize: 13,
      background: bg,
      borderLeft,
    }}>
      {/* 行号 */}
      <div style={{
        width: lineNumWidth,
        minWidth: lineNumWidth,
        padding: '0 8px',
        textAlign: 'right',
        color: lineNumColor,
        userSelect: 'none',
        fontSize: 12,
        borderRight: '1px solid var(--color-border)',
        flexShrink: 0,
      }}>
        {lineNum ?? ''}
      </div>

      {/* 前缀符号 */}
      <div style={{
        width: 20,
        minWidth: 20,
        textAlign: 'center',
        color,
        userSelect: 'none',
        fontWeight: 600,
        flexShrink: 0,
      }}>
        {type !== 'empty' ? prefix : ''}
      </div>

      {/* 文本内容 */}
      <div style={{
        flex: 1,
        padding: '0 8px',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-all',
        color,
        overflowWrap: 'break-word',
      }}>
        {text}
      </div>
    </div>
  )
}