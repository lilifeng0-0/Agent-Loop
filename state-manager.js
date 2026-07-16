/**
 * simple-state-manager — 轻量级 JavaScript 状态管理库
 * ====================================================
 * 特性：
 *   - 单一状态树 (Single State Tree)
 *   - 通过 action 派发更新 (dispatch)
 *   - 支持中间件 (middleware)
 *   - 细粒度订阅 (subscribe)
 *   - 计算属性 (computed)
 *   - 时间旅行 (time travel / undo)
 *   - 持久化 (persist)
 *   - 零依赖
 */

class SimpleStore {
  /**
   * @param {Object} options
   * @param {Object}  [options.state={}]         初始状态
   * @param {Object}  [options.actions={}]        同步/异步 action 函数
   * @param {Object}  [options.getters={}]        计算属性（getter）
   * @param {Array}   [options.middlewares=[]]     中间件数组
   * @param {Boolean} [options.enableHistory=false] 是否开启历史记录（用于时间旅行）
   * @param {Object}  [options.persist=null]       持久化配置
   * @param {String}  [options.persist.key='store'] localStorage key
   * @param {Array}   [options.persist.paths=[]]   需要持久化的状态路径（空数组=全部）
   */
  constructor(options = {}) {
    const {
      state = {},
      actions = {},
      getters = {},
      middlewares = [],
      enableHistory = false,
      persist = null,
    } = options;

    // --- 内部状态 ---
    this._state = this._deepClone(state);
    this._actions = actions;
    this._getterDefs = getters;
    this._middlewares = middlewares;
    this._enableHistory = enableHistory;
    this._persistConfig = persist;

    // 订阅者：{ path: Set<listener> }，'' 代表全局
    this._subscribers = new Map();
    this._globalSubscribers = new Set();

    // 历史记录（时间旅行）
    this._history = enableHistory ? [this._deepClone(this._state)] : null;
    this._historyIndex = enableHistory ? 0 : -1;

    // 缓存计算属性
    this._getterCache = new Map();
    this._getterDeps = new Map(); // getter 名 -> 依赖路径列表
    this._dirtyGetters = new Set();

    // 是否正在批量更新
    this._batchDepth = 0;
    this._batchQueue = [];

    // 冻结标记 — 防止外部直接修改
    this._frozen = false;

    // --- 初始化 ---
    this._initActions();
    this._initGetters();
    this._loadPersistedState();
  }

  // ================================================================
  //  公共 API
  // ================================================================

  /** 获取状态（返回冻结副本，防止直接修改） */
  get state() {
    return this._deepFreeze(this._deepClone(this._state));
  }

  /** 获取原始状态（内部使用） */
  _getRawState() {
    return this._state;
  }

  /** 派发 action */
  dispatch(actionName, ...payload) {
    const actionFn = this._actions[actionName];
    if (!actionFn) {
      throw new Error(`[SimpleStore] Action "${actionName}" 未定义`);
    }

    // 构建 action 对象
    const action = { type: actionName, payload };

    // --- 中间件链 (before) ---
    const middlewareContext = {
      action,
      state: this._deepClone(this._state),
      store: this,
      cancelled: false,
    };

    // 运行前置中间件
    for (const mw of this._middlewares) {
      if (mw.before) {
        mw.before(middlewareContext);
      }
      if (middlewareContext.cancelled) {
        return Promise.reject(new Error(`[SimpleStore] Action "${actionName}" 被中间件取消`));
      }
    }

    // 如果开启了历史记录，在执行前保存快照
    if (this._enableHistory) {
      this._snapshot();
    }

    // 执行 action（支持同步和异步）
    const prevState = this._deepClone(this._state);
    let result;
    try {
      result = actionFn({
        state: this._state,
        dispatch: this.dispatch.bind(this),
        getState: () => this._deepClone(this._state),
      }, ...payload);
    } catch (err) {
      // 运行错误中间件
      for (const mw of this._middlewares) {
        if (mw.onError) {
          mw.onError({ action, error: err, store: this });
        }
      }
      throw err;
    }

    const resolveResult = (finalResult) => {
      // 标记所有 getter 为脏，重新计算
      this._markAllGettersDirty();

      // --- 中间件链 (after) ---
      const afterContext = {
        action,
        prevState,
        nextState: this._deepClone(this._state),
        result: finalResult,
        store: this,
      };
      for (const mw of this._middlewares) {
        if (mw.after) {
          mw.after(afterContext);
        }
      }

      // 持久化
      this._persist();

      // 通知订阅者
      this._notifySubscribers('', prevState, this._state);
      this._notifyPathSubscribers(prevState, this._state);

      return finalResult;
    };

    // 支持异步 action
    if (result instanceof Promise) {
      return result.then(resolveResult);
    }
    return resolveResult(result);
  }

  /** 订阅状态变化 */
  subscribe(listenerOrPath, listener) {
    if (typeof listenerOrPath === 'function') {
      // subscribe(fn) — 全局订阅
      this._globalSubscribers.add(listenerOrPath);
      return () => this._globalSubscribers.delete(listenerOrPath);
    }

    if (typeof listenerOrPath === 'string' && listener) {
      // subscribe('path.to.key', fn) — 路径订阅
      if (!this._subscribers.has(listenerOrPath)) {
        this._subscribers.set(listenerOrPath, new Set());
      }
      this._subscribers.get(listenerOrPath).add(listener);
      return () => {
        const subs = this._subscribers.get(listenerOrPath);
        if (subs) {
          subs.delete(listener);
          if (subs.size === 0) this._subscribers.delete(listenerOrPath);
        }
      };
    }

    throw new Error('[SimpleStore] subscribe 参数错误。使用 subscribe(fn) 或 subscribe(path, fn)');
  }

  /** 获取计算属性值 */
  get(getterName) {
    if (this._dirtyGetters.has(getterName)) {
      this._recomputeGetter(getterName);
    }
    return this._getterCache.get(getterName);
  }

  /** 批量更新 — 将多次 dispatch 合并为一次通知 */
  batch(fn) {
    this._batchDepth++;
    try {
      fn();
    } finally {
      this._batchDepth--;
      if (this._batchDepth === 0) {
        // 触发合并后的通知
        for (const [path, prev, next] of this._batchQueue) {
          this._notify(path, prev, next);
        }
        this._batchQueue = [];
      }
    }
  }

  /** 重置状态 */
  reset(newState = {}) {
    const prevState = this._deepClone(this._state);
    this._state = this._deepClone(newState);
    this._markAllGettersDirty();
    this._persist();
    this._notifySubscribers('', prevState, this._state);
    this._notifyPathSubscribers(prevState, this._state);
  }

  /** 注册中间件 */
  use(middleware) {
    this._middlewares.push(middleware);
    return this;
  }

  // ================================================================
  //  时间旅行 (Time Travel)
  // ================================================================

  /** 撤销上一步 */
  undo() {
    if (!this._enableHistory || this._historyIndex <= 0) return false;
    this._historyIndex--;
    this._restoreHistory();
    return true;
  }

  /** 重做 */
  redo() {
    if (!this._enableHistory || this._historyIndex >= this._history.length - 1) return false;
    this._historyIndex++;
    this._restoreHistory();
    return true;
  }

  /** 跳转到指定历史索引 */
  goToHistory(index) {
    if (!this._enableHistory || index < 0 || index >= this._history.length) return false;
    this._historyIndex = index;
    this._restoreHistory();
    return true;
  }

  /** 获取历史记录列表 */
  getHistory() {
    return this._enableHistory ? this._history.map(s => this._deepClone(s)) : [];
  }

  // ================================================================
  //  内部方法
  // ================================================================

  /** 初始化 actions — 绑定 this */
  _initActions() {
    for (const key of Object.keys(this._actions)) {
      const original = this._actions[key];
      // 保持原始引用不动，dispatch 时直接调用
    }
  }

  /** 初始化 getters */
  _initGetters() {
    for (const key of Object.keys(this._getterDefs)) {
      // 初始计算
      this._recomputeGetter(key);
    }
  }

  /** 重新计算某个 getter */
  _recomputeGetter(name) {
    const fn = this._getterDefs[name];
    if (!fn) return;
    const value = fn(this._deepClone(this._state), {
      get: this.get.bind(this),
      dispatch: this.dispatch.bind(this),
    });
    this._getterCache.set(name, value);
    this._dirtyGetters.delete(name);
  }

  /** 标记所有 getter 为脏 */
  _markAllGettersDirty() {
    for (const key of Object.keys(this._getterDefs)) {
      this._dirtyGetters.add(key);
    }
  }

  /** 对路径订阅者发送通知 */
  _notifyPathSubscribers(prevState, nextState) {
    for (const [path, listeners] of this._subscribers) {
      const prevVal = this._getNestedValue(prevState, path);
      const nextVal = this._getNestedValue(nextState, path);
      if (!this._shallowEqual(prevVal, nextVal)) {
        if (this._batchDepth > 0) {
          this._batchQueue.push([path, prevState, nextState]);
        } else {
          for (const listener of listeners) {
            try {
              listener(nextVal, prevVal, path);
            } catch (e) {
              console.error(`[SimpleStore] 路径订阅者 "${path}" 出错:`, e);
            }
          }
        }
      }
    }
  }

  /** 通知订阅者 */
  _notifySubscribers(prefix, prevState, nextState) {
    if (this._batchDepth > 0) {
      this._batchQueue.push([prefix, prevState, nextState]);
      return;
    }
    this._notify(prefix, prevState, nextState);
  }

  _notify(prefix, prevState, nextState) {
    for (const listener of this._globalSubscribers) {
      try {
        listener(this._deepClone(this._state), this._deepClone(prevState));
      } catch (e) {
        console.error('[SimpleStore] 全局订阅者出错:', e);
      }
    }
  }

  /** 快照（用于时间旅行） */
  _snapshot() {
    // 如果当前不在历史末尾，截断后面的记录
    if (this._historyIndex < this._history.length - 1) {
      this._history = this._history.slice(0, this._historyIndex + 1);
    }
    this._history.push(this._deepClone(this._state));
    this._historyIndex++;

    // 限制历史长度，防止内存溢出
    const MAX_HISTORY = 50;
    if (this._history.length > MAX_HISTORY) {
      this._history.shift();
      this._historyIndex--;
    }
  }

  /** 从历史记录恢复状态 */
  _restoreHistory() {
    const prevState = this._deepClone(this._state);
    this._state = this._deepClone(this._history[this._historyIndex]);
    this._markAllGettersDirty();
    this._persist();
    this._notifySubscribers('', prevState, this._state);
    this._notifyPathSubscribers(prevState, this._state);
  }

  /** 持久化 — 保存状态到 localStorage */
  _persist() {
    if (!this._persistConfig) return;
    const { key = 'store', paths = [] } = this._persistConfig;
    try {
      if (paths.length === 0) {
        // 保存全部
        localStorage.setItem(key, JSON.stringify(this._state));
      } else {
        // 只保存指定路径
        const partial = {};
        for (const p of paths) {
          this._setNestedValue(partial, p, this._deepClone(this._getNestedValue(this._state, p)));
        }
        localStorage.setItem(key, JSON.stringify(partial));
      }
    } catch (e) {
      console.warn('[SimpleStore] 持久化失败:', e);
    }
  }

  /** 加载持久化的状态 */
  _loadPersistedState() {
    if (!this._persistConfig) return;
    const { key = 'store', paths = [] } = this._persistConfig;
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (paths.length === 0) {
        // 合并全部
        this._state = { ...this._state, ...saved };
      } else {
        for (const p of paths) {
          const val = this._getNestedValue(saved, p);
          if (val !== undefined) {
            this._setNestedValue(this._state, p, val);
          }
        }
      }
    } catch (e) {
      console.warn('[SimpleStore] 加载持久化状态失败:', e);
    }
  }

  // ================================================================
  //  工具方法
  // ================================================================

  _getNestedValue(obj, path) {
    return path.split('.').reduce((current, key) => {
      return current != null ? current[key] : undefined;
    }, obj);
  }

  _setNestedValue(obj, path, value) {
    const keys = path.split('.');
    let current = obj;
    for (let i = 0; i < keys.length - 1; i++) {
      if (!(keys[i] in current)) current[keys[i]] = {};
      current = current[keys[i]];
    }
    current[keys[keys.length - 1]] = value;
  }

  _deepClone(obj) {
    if (obj === null || typeof obj !== 'object') return obj;
    if (obj instanceof Date) return new Date(obj);
    if (obj instanceof RegExp) return new RegExp(obj);
    if (Array.isArray(obj)) return obj.map(item => this._deepClone(item));
    const cloned = {};
    for (const key of Object.keys(obj)) {
      cloned[key] = this._deepClone(obj[key]);
    }
    return cloned;
  }

  _deepFreeze(obj) {
    if (Object.isFrozen(obj)) return obj;
    if (obj === null || typeof obj !== 'object') return obj;
    const propNames = Object.getOwnPropertyNames(obj);
    for (const name of propNames) {
      const value = obj[name];
      if (value && typeof value === 'object') {
        this._deepFreeze(value);
      }
    }
    return Object.freeze(obj);
  }

  _shallowEqual(a, b) {
    if (a === b) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (const key of keysA) {
      if (a[key] !== b[key]) return false;
    }
    return true;
  }
}

// ================================================================
//  内置中间件
// ================================================================

/** 日志中间件 — 打印每次 action 的信息 */
const loggerMiddleware = {
  before(context) {
    const { action, state } = context;
    console.groupCollapsed(`[SimpleStore] %c${action.type}`, 'color:#7c3aed;font-weight:bold');
    console.log('%c  prev state', 'color:#999', state);
    console.log('%c  action', 'color:#3b82f6', action);
  },
  after(context) {
    const { nextState, result } = context;
    console.log('%c  next state', 'color:#22c55e', nextState);
    console.log('%c  result', 'color:#f59e0b', result);
    console.groupEnd();
  },
  onError({ action, error }) {
    console.error(`[SimpleStore] Action "${action.type}" 出错:`, error);
  },
};

/** 性能监控中间件 — 记录 action 执行耗时 */
const perfMiddleware = {
  before(context) {
    context._startTime = performance.now();
  },
  after(context) {
    const elapsed = performance.now() - context._startTime;
    if (elapsed > 10) {
      console.warn(`[SimpleStore] Action "${context.action.type}" 耗时 ${elapsed.toFixed(2)}ms`);
    }
  },
};

/** 防抖中间件 — 防止同一 action 在短时间内被多次触发 */
function debounceMiddleware(delay = 300) {
  const timers = {};
  return {
    before(context) {
      const { action } = context;
      if (timers[action.type]) {
        clearTimeout(timers[action.type]);
        context.cancelled = true;
        console.log(`[SimpleStore] Action "${action.type}" 被防抖取消`);
      }
      timers[action.type] = setTimeout(() => {
        delete timers[action.type];
      }, delay);
    },
  };
}

// ================================================================
//  createStore 便捷工厂函数
// ================================================================

function createStore(options = {}) {
  return new SimpleStore(options);
}

// ================================================================
//  导出
// ================================================================

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { SimpleStore, createStore, loggerMiddleware, perfMiddleware, debounceMiddleware };
}

// ================================================================
//  使用示例（浏览器环境直接运行）
// ================================================================

/*
// ---------- 基本用法 ----------
const store = createStore({
  state: {
    user: { name: 'Alice', age: 25 },
    todos: [
      { id: 1, text: '学习状态管理', done: false },
    ],
    theme: 'light',
  },
  actions: {
    // 同步 action
    updateUser({ state, dispatch }, userData) {
      Object.assign(state.user, userData);
    },
    // 异步 action
    async fetchTodos({ state, dispatch }, userId) {
      const res = await fetch(`/api/todos?userId=${userId}`);
      const data = await res.json();
      state.todos = data;
    },
    toggleTodo({ state }, todoId) {
      const todo = state.todos.find(t => t.id === todoId);
      if (todo) todo.done = !todo.done;
    },
    addTodo({ state }, text) {
      state.todos.push({
        id: Date.now(),
        text,
        done: false,
      });
    },
  },
  getters: {
    completedCount: (state) => state.todos.filter(t => t.done).length,
    activeTodos: (state) => state.todos.filter(t => !t.done),
    userDisplayName: (state) => `${state.user.name} (${state.user.age}岁)`,
  },
  middlewares: [loggerMiddleware],
  enableHistory: true,
  persist: { key: 'my-app-store', paths: ['theme', 'user'] },
});

// 订阅
store.subscribe((newState, prevState) => {
  console.log('状态变了:', newState);
});

store.subscribe('todos', (todos, prevTodos) => {
  console.log('todos 更新了:', todos);
});

// 使用
store.dispatch('updateUser', { age: 26 });
console.log(store.get('userDisplayName')); // Alice (26岁)
console.log(store.get('completedCount'));  // 0

// 撤销
store.undo();

// ---------- React 集成示例 ----------
function useStore(store, selector = state => state) {
  const [snapshot, setSnapshot] = React.useState(() => selector(store.state));

  React.useEffect(() => {
    const unsub = store.subscribe((newState) => {
      const selected = selector(newState);
      setSnapshot(selected);
    });
    return unsub;
  }, [store, selector]);

  return snapshot;
}
*/