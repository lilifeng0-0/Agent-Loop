/**
 * 文件树组件
 *
 * 显示项目目录结构，支持展开/折叠目录、点击打开文件、高亮当前文件。
 * 通过后端 API /api/files/tree?path=xxx 获取目录结构。
 *
 * @module components/FileTree
 */

import { useState, useEffect, useCallback, memo } from 'react'

// ===== Props 类型定义 =====

export interface FileTreeProps {
  /** 根目录路径 */
  rootPath: string
  /** 文件点击回调 */
  onFileClick: (filePath: string) => void
  /** 当前打开的文件路径 */
  activeFilePath?: string
}

// ===== 数据类型 =====

/** 文件树节点 */
export interface FileTreeNode {
  /** 节点名称 */
  name: string
  /** 完整路径 */
  path: string
  /** 是否为目录 */
  isDirectory: boolean
  /** 子节点（目录才有） */
  children?: FileTreeNode[]
}

// ===== 文件图标映射 =====

/** 根据文件扩展名获取图标 */
function getFileIcon(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  const iconMap: Record<string, string> = {
    ts: '🟦',
    tsx: '🟦',
    js: '🟨',
    jsx: '🟨',
    json: '📋',
    md: '📝',
    py: '🐍',
    rs: '🦀',
    go: '🔵',
    css: '🎨',
    html: '🌐',
    yaml: '⚙️',
    yml: '⚙️',
    toml: '⚙️',
    sh: '📜',
    bash: '📜',
    sql: '🗃️',
    gitignore: '🙈',
    env: '🔐',
    lock: '🔒',
  }
  return iconMap[ext] ?? '📄'
}

/** 目录图标 */
function getDirectoryIcon(isOpen: boolean): string {
  return isOpen ? '📂' : '📁'
}

// ===== API 调用 =====

/** 从后端获取目录树 */
async function fetchFileTree(rootPath: string): Promise<FileTreeNode[]> {
  try {
    const res = await fetch(`/api/files/tree?path=${encodeURIComponent(rootPath)}`)
    if (!res.ok) throw new Error(`API 返回 ${res.status}`)
    const data = await res.json()
    return data as FileTreeNode[]
  } catch {
    // API 不可用，返回空数组
    return []
  }
}


// ===== 树节点组件 =====

interface TreeNodeProps {
  node: FileTreeNode
  depth: number
  activeFilePath?: string
  onFileClick: (filePath: string) => void
  expandedPaths: Set<string>
  toggleExpand: (path: string) => void
}

/** 单个树节点 */
const TreeNode = memo(function TreeNode({
  node,
  depth,
  activeFilePath,
  onFileClick,
  expandedPaths,
  toggleExpand,
}: TreeNodeProps) {
  const isActive = node.path === activeFilePath
  const isExpanded = expandedPaths.has(node.path)

  /** 点击处理 */
  const handleClick = useCallback(() => {
    if (node.isDirectory) {
      toggleExpand(node.path)
    } else {
      onFileClick(node.path)
    }
  }, [node, toggleExpand, onFileClick])

  return (
    <div>
      {/* 节点行 */}
      <button
        onClick={handleClick}
        className={`
          w-full flex items-center gap-1.5 px-2 py-1 text-[12px] text-left
          hover:bg-[var(--surface)]/50 transition-colors rounded
          ${isActive ? 'bg-[var(--accent)]/15 text-[var(--accent)]' : 'text-[var(--text-secondary)]'}
        `}
        style={{ paddingLeft: `${depth * 16 + 8}px` }}
        title={node.path}
      >
        {/* 展开/折叠箭头（目录才有） */}
        {node.isDirectory ? (
          <span className="w-3 text-center text-[var(--text-tertiary)] text-[12px] flex-shrink-0">
            {isExpanded ? '▼' : '▶'}
          </span>
        ) : (
          <span className="w-3 flex-shrink-0" />
        )}

        {/* 图标 */}
        <span className="flex-shrink-0 text-[13px]">
          {node.isDirectory ? getDirectoryIcon(isExpanded) : getFileIcon(node.name)}
        </span>

        {/* 名称 */}
        <span className="truncate">{node.name}</span>
      </button>

      {/* 子节点（目录展开时） */}
      {node.isDirectory && isExpanded && node.children && (
        <div>
          {node.children.map((child) => (
            <TreeNode
              key={child.path}
              node={child}
              depth={depth + 1}
              activeFilePath={activeFilePath}
              onFileClick={onFileClick}
              expandedPaths={expandedPaths}
              toggleExpand={toggleExpand}
            />
          ))}
        </div>
      )}
    </div>
  )
})

// ===== 主组件 =====

export function FileTree({ rootPath, onFileClick, activeFilePath }: FileTreeProps) {
  const [treeData, setTreeData] = useState<FileTreeNode[]>([])
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set())
  const [isLoading, setIsLoading] = useState(true)

  /** 加载目录树 */
  useEffect(() => {
    let cancelled = false

    async function load() {
      setIsLoading(true)
      const data = await fetchFileTree(rootPath)

      if (cancelled) return

      if (data.length > 0) {
        setTreeData(data)
      } else {
        // API 不可用，保持空状态
        setTreeData([])
      }
      setIsLoading(false)
    }

    load()
    return () => { cancelled = true }
  }, [rootPath])

  /** 切换目录展开/折叠 */
  const toggleExpand = useCallback((path: string) => {
    setExpandedPaths((prev) => {
      const next = new Set(prev)
      if (next.has(path)) {
        next.delete(path)
      } else {
        next.add(path)
      }
      return next
    })
  }, [])

  /** 全部展开 */
  const expandAll = useCallback(() => {
    const allDirPaths = new Set<string>()
    function collectDirs(nodes: FileTreeNode[]) {
      for (const node of nodes) {
        if (node.isDirectory) {
          allDirPaths.add(node.path)
          if (node.children) collectDirs(node.children)
        }
      }
    }
    collectDirs(treeData)
    setExpandedPaths(allDirPaths)
  }, [treeData])

  /** 全部折叠 */
  const collapseAll = useCallback(() => {
    setExpandedPaths(new Set())
  }, [])

  return (
    <div className="flex flex-col h-full bg-[var(--panel)]">
      {/* 标题栏 */}
      <div className="px-3 py-2 border-b border-[var(--border)] flex items-center gap-2">
        <span className="text-[12px] font-semibold text-[var(--text)]">📁 文件树</span>
        <span className="text-[12px] text-[var(--text-tertiary)] truncate flex-1">{rootPath}</span>

        {/* 展开/折叠按钮 */}
        <button
          onClick={expandAll}
          className="text-[12px] text-[var(--text-tertiary)] hover:text-[var(--text-secondary)] px-1 transition-colors"
          title="全部展开"
        >
          ⊞
        </button>
        <button
          onClick={collapseAll}
          className="text-[12px] text-[var(--text-tertiary)] hover:text-[var(--text-secondary)] px-1 transition-colors"
          title="全部折叠"
        >
          ⊟
        </button>
      </div>

      {/* 文件树内容 */}
      <div className="flex-1 overflow-y-auto py-1">
        {isLoading ? (
          <div className="flex items-center justify-center h-20">
            <div className="text-[12px] text-[var(--text-tertiary)]">加载中...</div>
          </div>
        ) : treeData.length === 0 ? (
          <div className="flex items-center justify-center h-20">
            <div className="text-center text-[var(--text-tertiary)]">
              <div className="text-lg mb-1">📂</div>
              <div className="text-[12px]">空目录</div>
            </div>
          </div>
        ) : (
          treeData.map((node) => (
            <TreeNode
              key={node.path}
              node={node}
              depth={0}
              activeFilePath={activeFilePath}
              onFileClick={onFileClick}
              expandedPaths={expandedPaths}
              toggleExpand={toggleExpand}
            />
          ))
        )}
      </div>
    </div>
  )
}