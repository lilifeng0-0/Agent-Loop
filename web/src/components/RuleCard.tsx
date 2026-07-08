/**
 * 规则卡片组件
 *
 * 显示单条规则的摘要信息，点击可展开查看完整内容。
 *
 * @module components/RuleCard
 */

import { useState } from 'react'
import { useV2Store } from '../store/useV2Store'
import type { ParsedRule } from '../types/v2'
import { RULE_PRIORITY_LABELS } from '../types/v2'

/** 优先级颜色配置 */
const PRIORITY_COLORS: Record<number, { text: string; bg: string }> = {
  0: { text: 'var(--color-text-secondary)', bg: 'rgba(156, 163, 175, 0.1)' },
  1: { text: 'var(--color-accent)', bg: 'rgba(97, 95, 255, 0.1)' },
  2: { text: 'var(--color-warning)', bg: 'rgba(245, 158, 11, 0.1)' },
  3: { text: 'var(--color-success)', bg: 'rgba(34, 197, 94, 0.1)' },
}

/** 规则卡片属性 */
interface RuleCardProps {
  /** 规则数据 */
  rule: ParsedRule
}

export function RuleCard({ rule }: RuleCardProps) {
  const expandedPath = useV2Store((s) => s.rulesExpandedPath)
  const setExpandedPath = useV2Store((s) => s.setRulesExpandedPath)

  const isExpanded = expandedPath === rule.filePath
  const priorityCfg = PRIORITY_COLORS[rule.priority] ?? PRIORITY_COLORS[0]!

  // hover 状态（模拟 hover:bg-[var(--surface)]/50）
  const [isHovered, setHovered] = useState(false)

  // 点击展开/折叠
  const handleToggle = () => {
    setExpandedPath(isExpanded ? null : rule.filePath)
  }

  // 解析文件名
  const fileName = rule.filePath.split('/').pop() ?? rule.filePath

  return (
    <div>
      <button
        style={{
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '10px 12px',
          textAlign: 'left',
          background: isHovered ? 'rgba(24, 24, 27, 0.5)' : 'transparent',
          transition: 'background-color 150ms ease',
          border: 'none',
          cursor: 'pointer',
          font: 'inherit',
        }}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onClick={handleToggle}
      >
        {/* 匹配状态指示 */}
        <div
          style={{
            width: 8,
            height: 8,
            borderRadius: 6,
            flexShrink: 0,
            background: rule.isMatched === false ? 'var(--color-warning)' : rule.isMatched === true ? 'var(--color-success)' : 'var(--color-text-tertiary)',
          }}
        />

        {/* 文件名 */}
        <span
          style={{
            fontSize: 14,
            fontWeight: 500,
            color: 'var(--color-text)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            flex: 1,
            fontFamily: 'var(--font-mono)',
          }}
        >
          {fileName}
        </span>

        {/* 优先级标签 */}
        <span
          style={{
            fontSize: 13,
            padding: '2px 6px',
            borderRadius: 6,
            background: priorityCfg.bg,
            color: priorityCfg.text,
            flexShrink: 0,
          }}
        >
          {RULE_PRIORITY_LABELS[rule.priority]}
        </span>

        {/* 启用/禁用状态 */}
        {rule.enabled === false && (
          <span
            style={{
              fontSize: 13,
              padding: '2px 6px',
              borderRadius: 6,
              background: 'rgba(239, 68, 68, 0.1)',
              color: 'var(--color-danger)',
              flexShrink: 0,
            }}
          >
            已禁用
          </span>
        )}

        {/* 展开/折叠箭头 */}
        <span
          style={{
            color: 'var(--color-text-tertiary)',
            fontSize: 13,
            flexShrink: 0,
          }}
        >
          {isExpanded ? '▼' : '▶'}
        </span>
      </button>

      {/* 展开详情 */}
      {isExpanded && (
        <div style={{ borderTop: '1px solid var(--color-border)' }}>
          {/* 规则元信息 */}
          <div
            style={{
              padding: '8px 12px',
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
              fontSize: 13,
              borderBottom: '1px solid var(--color-border)',
            }}
          >
            {/* 文件路径 */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ color: 'var(--color-text-secondary)' }}>路径：</span>
              <span
                style={{
                  color: 'var(--color-text-secondary)',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 14,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {rule.filePath}
              </span>
            </div>

            {/* 描述 */}
            {rule.description && (
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                <span style={{ color: 'var(--color-text-secondary)', flexShrink: 0 }}>描述：</span>
                <span style={{ color: 'var(--color-text-secondary)' }}>{rule.description}</span>
              </div>
            )}

            {/* 条件匹配 */}
            {rule.paths && (
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                <span style={{ color: 'var(--color-text-secondary)', flexShrink: 0 }}>匹配：</span>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {(Array.isArray(rule.paths) ? rule.paths : [rule.paths]).map((p, i) => (
                    <span
                      key={i}
                      style={{
                        padding: '2px 6px',
                        borderRadius: 6,
                        fontSize: 13,
                        fontFamily: 'var(--font-mono)',
                        background: rule.isMatched ? 'rgba(34, 197, 94, 0.1)' : 'rgba(245, 158, 11, 0.1)',
                        color: rule.isMatched ? 'var(--color-success)' : 'var(--color-warning)',
                      }}
                    >
                      {p}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* 匹配状态 */}
            {rule.paths && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ color: 'var(--color-text-secondary)' }}>状态：</span>
                <span style={{ color: rule.isMatched ? 'var(--color-success)' : 'var(--color-warning)' }}>
                  {rule.isMatched ? '✓ 匹配当前 CWD' : '✗ 不匹配当前 CWD'}
                </span>
              </div>
            )}

            {/* 文件大小 */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ color: 'var(--color-text-secondary)' }}>大小：</span>
              <span style={{ color: 'var(--color-text-secondary)' }}>{(rule.size / 1024).toFixed(1)} KB</span>
            </div>
          </div>

          {/* 规则正文 */}
          <div style={{ padding: '8px 12px' }}>
            <div style={{ fontSize: 13, color: 'var(--color-text-tertiary)', marginBottom: 4 }}>规则正文：</div>
            <pre
              style={{
                fontSize: 14,
                color: 'var(--color-text-secondary)',
                background: 'var(--color-canvas)',
                borderRadius: 6,
                padding: 12,
                overflowX: 'auto',
                whiteSpace: 'pre-wrap',
                maxHeight: 240,
                overflowY: 'auto',
                lineHeight: 1.625,
                fontFamily: 'var(--font-mono)',
                margin: 0,
              }}
            >
              {rule.body}
            </pre>
          </div>
        </div>
      )}
    </div>
  )
}
