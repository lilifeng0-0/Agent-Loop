/**
 * 简单的虚拟 DOM 实现
 * 
 * 核心概念：
 *   1. VNode（虚拟节点）—— 用 JS 对象描述 DOM 节点
 *   2. h() —— 创建 VNode 的工厂函数
 *   3. render() —— 将 VNode 渲染为真实 DOM
 *   4. diff() —— 对比新旧 VNode 树，生成补丁
 *   5. patch() —— 将补丁应用到真实 DOM
 * 
 * 使用示例见文件末尾
 */

// ============================================================
// 1. VNode 类 —— 虚拟节点
// ============================================================
class VNode {
  /**
   * @param {string} type       - 标签名，如 'div'、'span'
   * @param {object} props      - 属性对象，如 { id: 'app', class: 'container' }
   * @param {Array}  children   - 子节点数组（VNode 或 string）
   * @param {*}      key        - 可选的 key，用于 diff 优化
   * @param {object} el         - 对真实 DOM 的引用（渲染后赋值）
   */
  constructor(type, props, children, key) {
    this.type = type;                        // 标签类型
    this.props = props || {};                // 属性
    this.children = children || [];          // 子节点
    this.key = key ?? props?.key ?? null;    // 唯一标识
    this.el = null;                          // 对应的真实 DOM
  }
}

// ============================================================
// 2. h() —— 创建 VNode 的工厂函数（类似 React.createElement / Vue.h）
// ============================================================
function h(type, props, ...children) {
  // 扁平化 children，过滤掉 null/undefined/boolean
  const flatChildren = children
    .flat(Infinity)
    .filter(child => child != null && child !== true && child !== false);

  // 将纯文本转为 VNode
  const normalizedChildren = flatChildren.map(child => {
    if (typeof child === 'string' || typeof child === 'number') {
      return new VNode('text', { textValue: String(child) }, []);
    }
    return child;
  });

  return new VNode(type, props || {}, normalizedChildren);
}

/**
 * 更简洁的 h 函数别名（支持 JSX 转译或手写模板）
 */
const createElement = h;

// ============================================================
// 3. render() —— 将 VNode 渲染为真实 DOM
// ============================================================
function render(vnode, container) {
  const dom = createDOM(vnode);
  container.appendChild(dom);
  return dom;
}

/**
 * 将 VNode 转换为真实 DOM
 */
function createDOM(vnode) {
  if (!vnode || vnode.type == null) {
    return document.createTextNode('');
  }

  let dom;

  if (vnode.type === 'text') {
    // 文本节点
    dom = document.createTextNode(vnode.props.textValue || '');
  } else if (typeof vnode.type === 'function') {
    // 函数式组件
    const componentVNode = vnode.type(vnode.props);
    dom = createDOM(componentVNode);
    // 将组件内部根节点的真实 DOM 引用关联到组件 VNode
    vnode.el = componentVNode.el || dom;
    return dom;
  } else {
    // 普通元素节点
    dom = document.createElement(vnode.type);
    setProps(dom, vnode.props);
  }

  // 挂载子节点
  if (vnode.children && vnode.children.length > 0) {
    for (const child of vnode.children) {
      if (child) {
        const childDom = createDOM(child);
        dom.appendChild(childDom);
        child.el = childDom;
      }
    }
  }

  // 保存真实 DOM 引用
  vnode.el = dom;
  return dom;
}

/**
 * 设置 DOM 属性
 */
function setProps(dom, props) {
  if (!props) return;

  for (const [key, value] of Object.entries(props)) {
    setProp(dom, key, value);
  }
}

function setProp(dom, key, value) {
  // 跳过内部属性
  if (key === 'key' || key === 'textValue' || key === 'ref') return;

  // 事件处理：onClick, onInput 等
  if (key.startsWith('on')) {
    const eventType = key.slice(2).toLowerCase();
    dom._listeners = dom._listeners || {};
    dom._listeners[eventType] = value;
    dom.addEventListener(eventType, value);
  }
  // className
  else if (key === 'className') {
    dom.setAttribute('class', value);
  }
  // style 支持对象和字符串
  else if (key === 'style') {
    if (typeof value === 'string') {
      dom.style.cssText = value;
    } else if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) {
        dom.style[k] = v;
      }
    }
  }
  // 特殊属性
  else if (key === 'htmlFor') {
    dom.setAttribute('for', value);
  }
  // checked / disabled / readonly 等布尔属性
  else if (typeof value === 'boolean') {
    if (value) {
      dom.setAttribute(key, '');
      dom[key] = true;
    }
  }
  // 普通属性
  else if (value != null) {
    dom.setAttribute(key, value);
  }
}

// ============================================================
// 4. diff() —— 对比新旧 VNode，生成补丁
// ============================================================

// 补丁类型
const PATCH_TYPE = {
  REPLACE: 'REPLACE',       // 替换节点
  REORDER: 'REORDER',       // 子节点重排（带 key）
  PROPS: 'PROPS',           // 属性变更
  TEXT: 'TEXT',             // 文本变更
  REMOVE: 'REMOVE',         // 移除节点
  INSERT: 'INSERT',         // 插入节点
  UPDATE_CHILDREN: 'UPDATE_CHILDREN' // 递归更新子节点
};

/**
 * 对比两棵 VNode 树，返回补丁列表
 * @param {VNode} oldVNode
 * @param {VNode} newVNode
 * @returns {Array} patches - 补丁数组，格式: [{ type, node, props, children, index }]
 */
function diff(oldVNode, newVNode) {
  const patches = [];
  walk(oldVNode, newVNode, patches, 0);
  return patches;
}

/**
 * 递归遍历并对比节点
 */
function walk(oldNode, newNode, patches, index) {
  // 新节点为空，标记移除
  if (!newNode || newNode == null) {
    patches.push({ type: PATCH_TYPE.REMOVE, index });
    return;
  }

  // 类型不同 → 直接替换
  if (oldNode.type !== newNode.type) {
    patches.push({ type: PATCH_TYPE.REPLACE, index, node: newNode });
    return;
  }

  // 文本节点 → 检查文本内容
  if (oldNode.type === 'text') {
    if (oldNode.props.textValue !== newNode.props.textValue) {
      patches.push({ type: PATCH_TYPE.TEXT, index, text: newNode.props.textValue });
    }
    return;
  }

  // 普通元素：比较属性
  const propsPatches = diffProps(oldNode.props, newNode.props);
  if (Object.keys(propsPatches).length > 0) {
    patches.push({ type: PATCH_TYPE.PROPS, index, props: propsPatches });
  }

  // 比较子节点
  diffChildren(oldNode.children, newNode.children, patches, index);
}

/**
 * 对比属性
 */
function diffProps(oldProps, newProps) {
  const patches = {};

  oldProps = oldProps || {};
  newProps = newProps || {};

  // 查找被修改或新增的属性
  for (const key of Object.keys(newProps)) {
    if (key === 'key' || key === 'textValue') continue;
    if (oldProps[key] !== newProps[key]) {
      patches[key] = newProps[key];
    }
  }

  // 查找被删除的属性
  for (const key of Object.keys(oldProps)) {
    if (key === 'key' || key === 'textValue') continue;
    if (!(key in newProps)) {
      patches[key] = undefined; // undefined 表示删除
    }
  }

  return patches;
}

/**
 * 对比子节点（带 key 优化）
 */
function diffChildren(oldChildren, newChildren, patches, parentIndex) {
  // 处理带 key 的子节点（列表 diff）
  if (hasKeys(oldChildren) || hasKeys(newChildren)) {
    diffChildrenWithKeys(oldChildren, newChildren, patches, parentIndex);
    return;
  }

  // 无 key 时按索引逐一对比
  const maxLen = Math.max(oldChildren.length, newChildren.length);

  for (let i = 0; i < maxLen; i++) {
    const oldChild = oldChildren[i];
    const newChild = newChildren[i];
    const childIndex = getChildIndex(parentIndex, i);

    if (oldChild && newChild) {
      walk(oldChild, newChild, patches, childIndex);
    } else if (newChild) {
      // 新增子节点
      patches.push({ type: PATCH_TYPE.INSERT, index: childIndex, node: newChild });
    }
    // else: 旧子节点多余，已在 walk 中处理 REMOVE
  }

  // 旧子节点比新子节点多时，标记移除多余的
  if (oldChildren.length > newChildren.length) {
    patches.push({
      type: PATCH_TYPE.REORDER,
      index: parentIndex,
      removes: oldChildren.slice(newChildren.length).map((_, i) => newChildren.length + i)
    });
  }
}

/**
 * 检查子节点是否包含 key
 */
function hasKeys(children) {
  return children && children.some(c => c && c.key != null);
}

/**
 * 带 key 的子节点 diff（高效列表更新）
 */
function diffChildrenWithKeys(oldChildren, newChildren, patches, parentIndex) {
  const oldMap = buildKeyMap(oldChildren);
  const newMap = buildKeyMap(newChildren);

  const operations = [];
  const visited = new Set();

  let lastIndex = 0;

  for (let i = 0; i < newChildren.length; i++) {
    const newChild = newChildren[i];
    const key = newChild.key;
    const oldChild = oldMap.get(key);

    if (oldChild) {
      visited.add(key);
      // 更新节点
      const childIndex = getChildIndex(parentIndex, i);
      walk(oldChild, newChild, patches, childIndex);

      // 检测是否需要移动
      if (oldChildren.indexOf(oldChild) < lastIndex) {
        // 需要移动
        operations.push({ type: 'MOVE', from: oldChildren.indexOf(oldChild), to: i });
      }
      lastIndex = Math.max(lastIndex, oldChildren.indexOf(oldChild));
    } else {
      // 新增节点
      operations.push({ type: 'INSERT', node: newChild, to: i });
    }
  }

  // 移除旧节点中不再存在的
  for (const [key, oldChild] of oldMap) {
    if (!visited.has(key)) {
      operations.push({ type: 'REMOVE', node: oldChild });
    }
  }

  if (operations.length > 0) {
    patches.push({
      type: PATCH_TYPE.REORDER,
      index: parentIndex,
      operations
    });
  }
}

function buildKeyMap(children) {
  const map = new Map();
  for (const child of children) {
    if (child && child.key != null) {
      map.set(child.key, child);
    }
  }
  return map;
}

function getChildIndex(parentIndex, childIndex) {
  return `${parentIndex}-${childIndex}`;
}

// ============================================================
// 5. patch() —— 将补丁应用到真实 DOM
// ============================================================

/**
 * 将补丁应用到指定 DOM 节点
 * @param {HTMLElement} dom     - 根 DOM 节点
 * @param {Array}       patches - diff 生成的补丁数组
 * @param {object}      vnode   - 对应的虚拟节点（用于更新 el 引用）
 */
function patch(dom, patches, vnode) {
  if (!Array.isArray(patches) || patches.length === 0) return dom;

  const patchMap = groupPatches(patches);

  applyPatches(dom, patchMap, vnode, 0);

  return dom;
}

function groupPatches(patches) {
  const map = new Map();
  for (const patch of patches) {
    const key = String(patch.index);
    if (!map.has(key)) {
      map.set(key, []);
    }
    map.get(key).push(patch);
  }
  return map;
}

function applyPatches(dom, patchMap, vnode, index) {
  const key = String(index);
  const patches = patchMap.get(key);
  if (!patches) return;

  for (const patch of patches) {
    applyPatch(dom, patch, vnode);
  }
}

function applyPatch(dom, patch, vnode) {
  switch (patch.type) {
    case PATCH_TYPE.REPLACE: {
      const newDom = createDOM(patch.node);
      dom.parentNode.replaceChild(newDom, dom);
      break;
    }
    case PATCH_TYPE.TEXT: {
      dom.textContent = patch.text;
      break;
    }
    case PATCH_TYPE.PROPS: {
      for (const [key, value] of Object.entries(patch.props)) {
        if (value === undefined) {
          // 删除属性
          removeProp(dom, key);
        } else {
          setProp(dom, key, value);
        }
      }
      break;
    }
    case PATCH_TYPE.REMOVE: {
      dom.parentNode.removeChild(dom);
      break;
    }
    case PATCH_TYPE.INSERT: {
      const newDom = createDOM(patch.node);
      dom.appendChild(newDom);
      break;
    }
    case PATCH_TYPE.REORDER: {
      applyReordering(dom, patch);
      break;
    }
    case PATCH_TYPE.UPDATE_CHILDREN: {
      // 递归更新子节点
      const childNodes = dom.childNodes;
      for (let i = 0; i < patch.children.length && i < childNodes.length; i++) {
        applyPatches(childNodes[i], patch.childrenPatches, vnode, i);
      }
      break;
    }
  }
}

function removeProp(dom, key) {
  if (key.startsWith('on')) {
    const eventType = key.slice(2).toLowerCase();
    if (dom._listeners && dom._listeners[eventType]) {
      dom.removeEventListener(eventType, dom._listeners[eventType]);
      delete dom._listeners[eventType];
    }
  } else if (key === 'className') {
    dom.removeAttribute('class');
  } else if (key === 'style') {
    dom.removeAttribute('style');
  } else {
    dom.removeAttribute(key);
  }
}

function applyReordering(dom, patch) {
  const { operations } = patch;
  if (!operations) return;

  const children = Array.from(dom.childNodes);

  for (const op of operations) {
    switch (op.type) {
      case 'MOVE': {
        const child = children[op.from];
        const target = children[op.to] || null;
        if (child && child !== target) {
          dom.insertBefore(child, target);
        }
        break;
      }
      case 'INSERT': {
        const newDom = createDOM(op.node);
        const target = children[op.to] || null;
        dom.insertBefore(newDom, target);
        break;
      }
      case 'REMOVE': {
        // 通过 key 查找并移除
        const childToRemove = Array.from(dom.childNodes).find(
          child => child._vnode && child._vnode.key === op.node.key
        );
        if (childToRemove) {
          dom.removeChild(childToRemove);
        }
        break;
      }
    }
  }
}

// ============================================================
// 6. 实用工具
// ============================================================

/**
 * 创建响应式状态管理（类似 React useState）
 */
function createState(initialValue) {
  let value = initialValue;
  const listeners = new Set();

  return {
    get() { return value; },
    set(newValue) {
      value = typeof newValue === 'function' ? newValue(value) : newValue;
      listeners.forEach(fn => fn(value));
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    }
  };
}

// ============================================================
// 7. 使用示例（运行在浏览器环境中）
// ============================================================

/*
// ---- 基本用法 ----

// 1. 创建虚拟 DOM
const vnode = h('div', { className: 'container' },
  h('h1', { style: { color: 'blue' } }, 'Hello Virtual DOM!'),
  h('ul', { className: 'list' },
    h('li', { key: 1 }, 'Item 1'),
    h('li', { key: 2 }, 'Item 2'),
    h('li', { key: 3 }, 'Item 3'),
  ),
  h('p', { onClick: () => alert('Clicked!') }, '点击我')
);

// 2. 渲染到真实 DOM
const app = document.getElementById('app');
render(vnode, app);

// 3. 创建新的虚拟 DOM（更新）
const newVNode = h('div', { className: 'container' },
  h('h1', { style: { color: 'red' } }, 'Hello Virtual DOM! (Updated)'),
  h('ul', { className: 'list' },
    h('li', { key: 1 }, 'Item 1 - Modified'),
    h('li', { key: 2 }, 'Item 2'),
    h('li', { key: 4 }, 'Item 4 (New)'),
  ),
  h('p', { onClick: () => alert('Clicked!') }, '点击我')
);

// 4. diff + patch 更新 DOM
const patches = diff(vnode, newVNode);
patch(app, patches, newVNode);
*/

// ============================================================
// 导出
// ============================================================
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { VNode, h, createElement, render, createDOM, diff, patch, PATCH_TYPE, createState, setProp };
}