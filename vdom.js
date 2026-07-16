/**
 * 简单的虚拟 DOM 实现
 * 包含：VNode 创建、渲染、Diff 对比、Patch 更新
 */

// ======================== 1. VNode 类 ========================

class VNode {
  constructor(tag, props, children, key) {
    this.tag = tag        // 标签名，如 'div', 'span'
    this.props = props || {}  // 属性对象，如 { id: 'app', class: 'foo' }
    this.children = children || []  // 子节点数组
    this.key = key || (props && props.key)  // 用于 Diff 的 key
    this.elm = null       // 对应的真实 DOM 节点
  }
}

// ======================== 2. h 函数（创建 VNode）========================

/**
 * 创建虚拟 DOM 节点
 * @param {string} tag      标签名
 * @param {object} props    属性
 * @param  {...any} children  子节点
 * @returns {VNode}
 *
 * 用法示例：
 *   h('div', { id: 'app' },
 *     h('p', { class: 'text' }, 'Hello'),
 *     'World'
 *   )
 */
function h(tag, props, ...children) {
  // 扁平化子节点数组
  const flatChildren = children.flat(Infinity).map(child => {
    // 字符串或数字 -> 文本 VNode
    if (typeof child === 'string' || typeof child === 'number') {
      return new VNode(null, { textContent: String(child) }, [], null)
    }
    return child
  })

  // 提取 key
  const key = props && props.key ? props.key : null
  if (props && props.key) {
    delete props.key
  }

  return new VNode(tag, props, flatChildren, key)
}

// ======================== 3. Render（VNode -> 真实 DOM）=======================

/**
 * 将 VNode 渲染为真实 DOM 节点
 * @param {VNode} vnode
 * @returns {HTMLElement|Text}
 */
function render(vnode) {
  // 文本节点
  if (vnode.tag === null) {
    const elm = document.createTextNode(vnode.props.textContent)
    vnode.elm = elm
    return elm
  }

  // 创建元素
  const elm = document.createElement(vnode.tag)
  vnode.elm = elm

  // 设置属性
  setProps(elm, vnode.props)

  // 递归渲染子节点
  for (const child of vnode.children) {
    elm.appendChild(render(child))
  }

  return elm
}

/**
 * 将属性设置到 DOM 元素上
 */
function setProps(elm, props) {
  for (const [key, value] of Object.entries(props || {})) {
    if (key === 'textContent') continue
    if (key === 'class') {
      elm.className = value
    } else if (key === 'style' && typeof value === 'object') {
      Object.assign(elm.style, value)
    } else if (key.startsWith('on')) {
      // 事件监听：onClick -> click
      elm.addEventListener(key.slice(2).toLowerCase(), value)
    } else if (key === 'htmlFor') {
      elm.htmlFor = value
    } else if (key in elm) {
      elm[key] = value
    } else {
      elm.setAttribute(key, String(value))
    }
  }
}

// ======================== 4. Diff & Patch ========================

/**
 * 对比新旧 VNode 并更新真实 DOM
 * @param {HTMLElement} parentElm  父级真实 DOM
 * @param {VNode} oldVNode         旧虚拟节点
 * @param {VNode} newVNode         新虚拟节点
 * @param {number} index           子节点索引
 */
function patch(parentElm, oldVNode, newVNode, index = 0) {
  // 如果旧节点不存在，直接插入新节点
  if (!oldVNode) {
    parentElm.appendChild(render(newVNode))
    return
  }

  // 如果新节点不存在，删除旧节点
  if (!newVNode) {
    const elm = oldVNode.elm
    if (elm && elm.parentNode) {
      elm.parentNode.removeChild(elm)
    }
    return
  }

  // 判断是否为相同节点（tag + key 相同）
  if (sameVNode(oldVNode, newVNode)) {
    // 对比并更新
    patchVNode(oldVNode, newVNode)
  } else {
    // 不同节点，直接替换
    const elm = oldVNode.elm
    if (elm && elm.parentNode) {
      const newElm = render(newVNode)
      elm.parentNode.replaceChild(newElm, elm)
    }
  }
}

/**
 * 判断两个节点是否相同
 */
function sameVNode(a, b) {
  return a.tag === b.tag && a.key === b.key
}

/**
 * 对比两个相同类型的节点，更新差异
 */
function patchVNode(oldVNode, newVNode) {
  const elm = newVNode.elm = oldVNode.elm

  // 都是文本节点
  if (oldVNode.tag === null && newVNode.tag === null) {
    if (oldVNode.props.textContent !== newVNode.props.textContent) {
      elm.nodeValue = newVNode.props.textContent
    }
    return
  }

  // 更新属性
  patchProps(elm, oldVNode.props, newVNode.props)

  // 更新子节点
  patchChildren(elm, oldVNode.children, newVNode.children)
}

/**
 * 对比并更新属性
 */
function patchProps(elm, oldProps, newProps) {
  oldProps = oldProps || {}
  newProps = newProps || {}

  // 删除旧有但新没有的属性
  for (const key of Object.keys(oldProps)) {
    if (!(key in newProps)) {
      if (key === 'class') {
        elm.className = ''
      } else if (key.startsWith('on')) {
        elm.removeEventListener(key.slice(2).toLowerCase(), oldProps[key])
      } else {
        elm.removeAttribute(key)
      }
    }
  }

  // 添加或更新属性
  for (const [key, value] of Object.entries(newProps)) {
    if (oldProps[key] !== value) {
      if (key === 'class') {
        elm.className = value || ''
      } else if (key === 'style' && typeof value === 'object') {
        // 删除旧样式
        if (typeof oldProps.style === 'object') {
          for (const k of Object.keys(oldProps.style)) {
            if (!(k in value)) {
              elm.style[k] = ''
            }
          }
        }
        Object.assign(elm.style, value)
      } else if (key.startsWith('on')) {
        elm.addEventListener(key.slice(2).toLowerCase(), value)
      } else if (key === 'textContent') {
        // 不处理
      } else if (key in elm) {
        elm[key] = value
      } else {
        elm.setAttribute(key, String(value))
      }
    }
  }
}

/**
 * 对比并更新子节点（带 key 的 diff 算法）
 */
function patchChildren(parentElm, oldChildren, newChildren) {
  // 双端指针
  let oldStartIdx = 0
  let oldEndIdx = oldChildren.length - 1
  let newStartIdx = 0
  let newEndIdx = newChildren.length - 1

  let oldStartVNode = oldChildren[0]
  let oldEndVNode = oldChildren[oldEndIdx]
  let newStartVNode = newChildren[0]
  let newEndVNode = newChildren[newEndIdx]

  // 建立旧子节点的 key -> 索引 映射
  const oldKeyMap = createKeyMap(oldChildren)

  while (oldStartIdx <= oldEndIdx && newStartIdx <= newEndIdx) {
    // 跳过已处理的节点
    if (!oldStartVNode) {
      oldStartVNode = oldChildren[++oldStartIdx]
      continue
    }
    if (!oldEndVNode) {
      oldEndVNode = oldChildren[--oldEndIdx]
      continue
    }

    // 1) 头头对比
    if (sameVNode(oldStartVNode, newStartVNode)) {
      patchVNode(oldStartVNode, newStartVNode)
      oldStartVNode = oldChildren[++oldStartIdx]
      newStartVNode = newChildren[++newStartIdx]
    }
    // 2) 尾尾对比
    else if (sameVNode(oldEndVNode, newEndVNode)) {
      patchVNode(oldEndVNode, newEndVNode)
      oldEndVNode = oldChildren[--oldEndIdx]
      newEndVNode = newChildren[--newEndIdx]
    }
    // 3) 头尾对比（旧头 vs 新尾）
    else if (sameVNode(oldStartVNode, newEndVNode)) {
      patchVNode(oldStartVNode, newEndVNode)
      parentElm.insertBefore(oldStartVNode.elm, oldEndVNode.elm.nextSibling)
      oldStartVNode = oldChildren[++oldStartIdx]
      newEndVNode = newChildren[--newEndIdx]
    }
    // 4) 尾头对比（旧尾 vs 新头）
    else if (sameVNode(oldEndVNode, newStartVNode)) {
      patchVNode(oldEndVNode, newStartVNode)
      parentElm.insertBefore(oldEndVNode.elm, oldStartVNode.elm)
      oldEndVNode = oldChildren[--oldEndIdx]
      newStartVNode = newChildren[++newStartIdx]
    }
    // 5) 通过 key 查找复用
    else {
      const key = newStartVNode.key
      let idxInOld = key != null ? oldKeyMap.get(key) : undefined

      if (idxInOld !== undefined) {
        const vnodeToMove = oldChildren[idxInOld]
        if (vnodeToMove.tag === newStartVNode.tag) {
          patchVNode(vnodeToMove, newStartVNode)
          oldChildren[idxInOld] = undefined  // 标记已处理
          parentElm.insertBefore(vnodeToMove.elm, oldStartVNode.elm)
        } else {
          // 标签不同，重新创建
          parentElm.insertBefore(render(newStartVNode), oldStartVNode.elm)
        }
      } else {
        // 新节点，直接插入
        parentElm.insertBefore(render(newStartVNode), oldStartVNode.elm)
      }
      newStartVNode = newChildren[++newStartIdx]
    }
  }

  // 添加剩余新节点
  if (oldStartIdx > oldEndIdx) {
    const beforeElm = newChildren[newEndIdx + 1]
      ? newChildren[newEndIdx + 1].elm
      : null
    for (let i = newStartIdx; i <= newEndIdx; i++) {
      if (newChildren[i]) {
        parentElm.insertBefore(render(newChildren[i]), beforeElm)
      }
    }
  }
  // 删除多余旧节点
  else if (newStartIdx > newEndIdx) {
    for (let i = oldStartIdx; i <= oldEndIdx; i++) {
      if (oldChildren[i]) {
        const elm = oldChildren[i].elm
        if (elm && elm.parentNode) {
          elm.parentNode.removeChild(elm)
        }
      }
    }
  }
}

/**
 * 创建子节点的 key -> 索引 映射
 */
function createKeyMap(children) {
  const map = new Map()
  for (let i = 0; i < children.length; i++) {
    const child = children[i]
    if (child && child.key != null) {
      map.set(child.key, i)
    }
  }
  return map
}

// ======================== 5. 便捷的更新触发器 ========================

/**
 * 创建一个状态管理容器，数据变化时自动更新视图
 * @param {HTMLElement} container  挂载容器
 * @param {Function} viewFn        接收状态返回 VNode 的渲染函数
 * @param {object} initialState    初始状态
 * @returns {object} 包含 state 和 setState 的对象
 */
function createApp(container, viewFn, initialState = {}) {
  let state = { ...initialState }
  let vnode = null

  function update() {
    const newVNode = viewFn(state)
    if (vnode) {
      patch(container, vnode, newVNode)
    } else {
      container.appendChild(render(newVNode))
    }
    vnode = newVNode
  }

  return {
    get state() {
      return state
    },
    setState(newState) {
      const nextState = typeof newState === 'function'
        ? newState(state)
        : { ...state, ...newState }
      state = nextState
      update()
    },
    mount() {
      update()
    }
  }
}

// ======================== 6. 示例与测试 ========================

/**
 * 以下是一个完整的 Todo 示例，展示如何使用这个虚拟 DOM 库。
 * 取消注释下面的代码即可运行。
 *
 * 在浏览器中创建一个 HTML 文件，引入此 JS，然后调用 runTodoDemo()
 */

/*
function runTodoDemo() {
  const container = document.getElementById('app')

  // 定义视图函数
  function view(state) {
    return h('div', { class: 'todo-app' },
      h('h1', {}, '📋 虚拟 DOM Todo'),
      h('div', { class: 'input-row' },
        h('input', {
          type: 'text',
          value: state.inputValue,
          onInput: (e) => {
            app.setState({ inputValue: e.target.value })
          },
          placeholder: '输入待办事项...'
        }),
        h('button', {
          onClick: () => {
            if (state.inputValue.trim()) {
              app.setState({
                todos: [...state.todos, { id: Date.now(), text: state.inputValue, done: false }],
                inputValue: ''
              })
            }
          }
        }, '添加')
      ),
      h('ul', { class: 'todo-list' },
        ...state.todos.map(todo =>
          h('li', {
            key: todo.id,
            class: todo.done ? 'done' : '',
            style: {
              textDecoration: todo.done ? 'line-through' : 'none',
              cursor: 'pointer'
            },
            onClick: () => {
              app.setState({
                todos: state.todos.map(t =>
                  t.id === todo.id ? { ...t, done: !t.done } : t
                )
              })
            }
          },
            todo.text,
            ' ',
            h('button', {
              onClick: (e) => {
                e.stopPropagation()
                app.setState({
                  todos: state.todos.filter(t => t.id !== todo.id)
                })
              },
              style: { color: 'red', marginLeft: '8px' }
            }, '✕')
          )
        )
      ),
      h('div', { class: 'footer' },
        `共 ${state.todos.length} 项，已完成 ${state.todos.filter(t => t.done).length} 项`
      )
    )
  }

  // 创建应用
  const app = createApp(container, view, {
    todos: [
      { id: 1, text: '学习虚拟 DOM', done: true },
      { id: 2, text: '理解 Diff 算法', done: false },
      { id: 3, text: '自己实现一个', done: false }
    ],
    inputValue: ''
  })

  app.mount()
  return app
}
*/

// ======================== 导出 ========================

// Node.js / ES Module 导出
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { VNode, h, render, patch, createApp }
}

// 浏览器全局导出
if (typeof window !== 'undefined') {
  window.VDOM = { VNode, h, render, patch, createApp }
}