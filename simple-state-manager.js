/**
 * simple-state-manager.js
 * 一个轻量级、零依赖的状态管理库
 *
 * 特性：
 * - createStore — 创建响应式状态仓库
 * - 支持订阅（subscribe）和取消订阅
 * - 支持中间件（middleware）
 * - 支持计算属性（computed）
 * - 支持异步 action
 * - 支持不可变状态更新（immer-like 通过结构共享）
 * - TypeScript 友好的类型定义（JSDoc）
 */

// ====================== 核心工具函数 ======================

/**
 * 深度冻结对象，防止意外修改
 * @template T
 * @param {T} obj
 * @returns {T}
 */
function deepFreeze(obj) {
  if (Object.isFrozen(obj)) return obj;
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    Object.keys(obj).forEach(key => deepFreeze(obj[key]));
  }
  if (Array.isArray(obj)) {
    obj.forEach(item => deepFreeze(item));
  }
  return Object.freeze(obj);
}

/**
 * 深度比较两个值是否相等（简单版，适用于 JSON 可序列化数据）
 * @param {*} a
 * @param {*} b
 * @returns {boolean}
 */
function deepEqual(a, b) {
  if (a === b) return true;
  if (a == null || b == null) return false;
  if (typeof a !== typeof b) return false;

  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((val, i) => deepEqual(val, b[i]));
  }

  if (typeof a === 'object' && typeof b === 'object') {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    return keysA.every(key => deepEqual(a[key], b[key]));
  }

  return false;
}

/**
 * 生成唯一 ID
 * @returns {string}
 */
function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
}

/**
 * 浅合并对象（用于不可变更新）
 * @template T
 * @param {T} target
 * @param {Partial<T>} source
 * @returns {T}
 */
function assign(target, source) {
  if (!source || Object.keys(source).length === 0) return target;
  return Object.assign({}, target, source);
}

// ====================== 中间件机制 ======================

/**
 * 内置日志中间件
 * @param {import('./simple-state-manager').Store} store
 * @returns {import('./simple-state-manager').Middleware}
 */
const loggerMiddleware = (store) => (next) => (action) => {
  const prevState = store.getState();
  console.groupCollapsed(`[StateManager] Action: ${action.type || '(anonymous)'}`);
  console.log('prev state:', prevState);
  console.log('action:', action);
  const result = next(action);
  console.log('next state:', store.getState());
  console.groupEnd();
  return result;
};

/**
 * 内置持久化中间件 — 自动将状态保存到 localStorage
 * @param {string} key
 * @param {object} [options]
 * @param {string[]} [options.paths] 只持久化指定路径
 * @returns {import('./simple-state-manager').Middleware}
 */
const persistMiddleware = (key, options = {}) => {
  const { paths } = options;
  return (store) => (next) => (action) => {
    const result = next(action);
    try {
      const state = store.getState();
      const toSave = paths
        ? paths.reduce((acc, p) => {
            const val = p.split('.').reduce((o, k) => o?.[k], state);
            if (val !== undefined) {
              const keys = p.split('.');
              keys.reduce((o, k, i) => {
                if (i === keys.length - 1) o[k] = val;
                else o[k] = o[k] || {};
                return o[k];
              }, acc);
            }
            return acc;
          }, {})
        : state;
      localStorage.setItem(key, JSON.stringify(toSave));
    } catch (e) {
      console.warn('[StateManager] persist error:', e.message);
    }
    return result;
  };
};

// ====================== 计算属性 ======================

/**
 * 计算属性管理器
 * @template TState
 */
class ComputedManager {
  constructor() {
    /** @type {Map<string, { fn: (state: TState) => any, deps: string[], cached: any, dirty: boolean }>} */
    this._computeds = new Map();
  }

  /**
   * 注册一个计算属性
   * @param {string} key
   * @param {(state: TState) => any} fn
   * @param {string[]} deps — 依赖的 state 路径，如 ['todos', 'filter']
   */
  add(key, fn, deps) {
    this._computeds.set(key, { fn, deps, cached: undefined, dirty: true });
  }

  /**
   * 标记依赖路径相关的计算属性为 dirty
   * @param {TState} prevState
   * @param {TState} nextState
   */
  markDirty(prevState, nextState) {
    for (const [key, computed] of this._computeds) {
      if (computed.dirty) continue;
      for (const dep of computed.deps) {
        const prevVal = dep.split('.').reduce((o, k) => o?.[k], prevState);
        const nextVal = dep.split('.').reduce((o, k) => o?.[k], nextState);
        if (!deepEqual(prevVal, nextVal)) {
          computed.dirty = true;
          break;
        }
      }
    }
  }

  /**
   * 获取计算属性的值（带缓存）
   * @param {string} key
   * @param {TState} state
   * @returns {any}
   */
  get(key, state) {
    const computed = this._computeds.get(key);
    if (!computed) return undefined;
    if (computed.dirty) {
      computed.cached = computed.fn(state);
      computed.dirty = false;
    }
    return computed.cached;
  }

  /**
   * 获取所有计算属性值
   * @param {TState} state
   * @returns {Record<string, any>}
   */
  getAll(state) {
    const result = {};
    for (const key of this._computeds.keys()) {
      result[key] = this.get(key, state);
    }
    return result;
  }
}

// ====================== Store 实现 ======================

/**
 * @template TState
 * @typedef {Object} Store
 * @property {() => TState} getState
 * @property {(action: Object | Function) => any} dispatch
 * @property {(listener: (state: TState, prevState: TState) => void) => () => void} subscribe
 * @property {() => void} destroy
 */

/**
 * 创建一个状态仓库
 * @template TState
 * @param {TState} initialState — 初始状态
 * @param {object} [options]
 * @param {import('./simple-state-manager').Middleware[]} [options.middleware] — 中间件数组
 * @param {boolean} [options.freeze] — 是否冻结状态，默认 true
 * @param {boolean} [options.enableDevtools] — 是否启用开发工具支持
 * @param {Record<string, { fn: (state: TState) => any, deps: string[] }>} [options.computed] — 计算属性配置
 * @returns {Store}
 */
function createStore(initialState = {}, options = {}) {
  const {
    middleware: userMiddlewares = [],
    freeze = true,
    enableDevtools = false,
    computed: computedConfig = {},
  } = options;

  // 当前状态
  let state = { ...initialState };
  // 监听器集合
  const listeners = new Map();
  // 计算属性管理器
  const computedManager = new ComputedManager();
  // 是否正在 dispatch 中（防止递归）
  let isDispatching = false;
  // 是否已销毁
  let destroyed = false;

  // 注册计算属性
  for (const [key, config] of Object.entries(computedConfig)) {
    computedManager.add(key, config.fn, config.deps);
  }

  /**
   * 获取当前状态（包含计算属性）
   * @returns {TState}
   */
  function getState() {
    const computeds = computedManager.getAll(state);
    return Object.keys(computeds).length > 0
      ? { ...state, ...computeds }
      : freeze ? deepFreeze(state) : state;
  }

  /**
   * 获取纯净的原始状态（不包含计算属性、不冻结）
   * @returns {TState}
   */
  function getRawState() {
    return state;
  }

  /**
   * 内部 dispatch 实现（经过中间件链）
   * @param {Object | Function} action
   * @returns {any}
   */
  function rawDispatch(action) {
    if (destroyed) {
      throw new Error('[StateManager] Cannot dispatch on a destroyed store');
    }
    if (isDispatching) {
      throw new Error('[StateManager] Cannot dispatch while dispatching');
    }

    // 处理异步 action（函数形式）
    if (typeof action === 'function') {
      return action({ dispatch, getState });
    }

    // 处理没有 type 的 action
    const resolvedAction = action.type
      ? action
      : { ...action, type: action.type || Symbol('action') };

    isDispatching = true;
    const prevState = { ...state };

    let nextState;
    try {
      // 如果 action 有 reducer 函数，使用它；否则使用默认的浅合并
      if (typeof resolvedAction.reducer === 'function') {
        nextState = resolvedAction.reducer(state, resolvedAction);
      } else if (resolvedAction.payload !== undefined && resolvedAction.type) {
        // 标准 Flux Action: { type, payload }
        nextState = assign(state, resolvedAction.payload);
      } else {
        // 直接传入部分状态对象
        const { type, ...rest } = resolvedAction;
        nextState = assign(state, rest);
      }
    } finally {
      isDispatching = false;
    }

    // 如果没有变化，不触发更新
    if (deepEqual(state, nextState)) {
      return resolvedAction;
    }

    // 标记计算属性脏状态
    computedManager.markDirty(state, nextState);

    // 更新状态
    state = nextState;

    // 通知所有订阅者
    for (const [, listener] of listeners) {
      try {
        listener(getState(), prevState);
      } catch (e) {
        console.error('[StateManager] listener error:', e);
      }
    }

    return resolvedAction;
  }

  // 合成中间件链
  const middlewares = [
    ...userMiddlewares,
  ];

  // 构建中间件链：最左边的中间件最先执行
  let dispatch = rawDispatch;
  for (const middleware of middlewares.reverse()) {
    const storeApi = { getState, dispatch: (action) => dispatch(action) };
    dispatch = middleware(storeApi)(dispatch);
  }

  // 包装 dispatch 确保原始行为
  const wrappedDispatch = dispatch;
  dispatch = function dispatch(action) {
    return wrappedDispatch(action);
  };

  /**
   * 订阅状态变化
   * @param {(state: TState, prevState: TState) => void} listener
   * @returns {() => void} — 取消订阅函数
   */
  function subscribe(listener) {
    if (typeof listener !== 'function') {
      throw new Error('[StateManager] listener must be a function');
    }
    const id = uid();
    listeners.set(id, listener);
    // 返回取消订阅函数
    return () => {
      listeners.delete(id);
    };
  }

  /**
   * 销毁 store，清理所有监听器
   */
  function destroy() {
    destroyed = true;
    listeners.clear();
    state = {};
  }

  // 开发工具支持
  if (enableDevtools && typeof window !== 'undefined' && window.__REDUX_DEVTOOLS_EXTENSION__) {
    const devtools = window.__REDUX_DEVTOOLS_EXTENSION__.connect({ name: 'SimpleStateManager' });
    devtools.init(state);
    devtools.subscribe((message) => {
      if (message.type === 'DISPATCH' && message.payload.type === 'JUMP_TO_STATE') {
        state = JSON.parse(message.state);
      }
    });
    // 包装 dispatch 发送到 devtools
    const originalDispatch = dispatch;
    dispatch = function devtoolsDispatch(action) {
      const result = originalDispatch(action);
      devtools.send(action.type || 'unknown', state);
      return result;
    };
  }

  return {
    getState,
    dispatch,
    subscribe,
    destroy,
  };
}

// ====================== 辅助工具 ======================

/**
 * 创建一个 action creator
 * @param {string} type
 * @param {(payload: any) => Object} payloadCreator
 * @returns {(payload: any) => Object}
 */
function createAction(type, payloadCreator = (payload) => payload) {
  return (...args) => {
    const payload = payloadCreator(...args);
    return { type, payload };
  };
}

/**
 * 创建一个 reducer 处理函数映射表
 * @template TState
 * @param {TState} initialState
 * @param {Record<string, (state: TState, action: Object) => TState>} handlers
 * @returns {(state: TState | undefined, action: Object) => TState}
 */
function createReducer(initialState, handlers) {
  return function reducer(state = initialState, action) {
    if (handlers.hasOwnProperty(action.type)) {
      return handlers[action.type](state, action);
    }
    return state;
  };
}

/**
 * 组合多个 store 的状态（类似 Redux combineReducers 的简易版）
 * @param {Record<string, import('./simple-state-manager').Store>} stores
 * @returns {{ getState: () => Object, subscribe: (fn: Function) => void, destroy: () => void }}
 */
function combineStores(stores) {
  const listeners = new Set();

  // 为每个子 store 注册监听
  for (const key of Object.keys(stores)) {
    stores[key].subscribe(() => {
      const combinedState = getCombinedState();
      for (const listener of listeners) {
        listener(combinedState);
      }
    });
  }

  function getCombinedState() {
    const state = {};
    for (const key of Object.keys(stores)) {
      state[key] = stores[key].getState();
    }
    return state;
  }

  return {
    getState: getCombinedState,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    destroy: () => {
      listeners.clear();
      for (const store of Object.values(stores)) {
        store.destroy();
      }
    },
  };
}

// ====================== 导出 ======================

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    createStore,
    createAction,
    createReducer,
    combineStores,
    loggerMiddleware,
    persistMiddleware,
    deepEqual,
  };
}

// AMD / ESM 支持
if (typeof define === 'function' && define.amd) {
  define([], () => ({
    createStore,
    createAction,
    createReducer,
    combineStores,
    loggerMiddleware,
    persistMiddleware,
    deepEqual,
  }));
}