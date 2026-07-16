/**
 * 事件发布订阅系统 (EventEmitter)
 * 
 * 功能特点：
 * - 支持普通事件订阅/取消订阅/触发
 * - 支持一次性事件 (once)
 * - 支持通配符事件 (wildcard '*')
 * - 支持异步事件
 * - 支持优先级订阅
 * - 支持事件拦截
 * - 完备的错误处理
 * - TypeScript 友好 (JSDoc 类型注释)
 */

class EventEmitter {
  constructor() {
    /** @type {Map<string, Map<symbol, { listener: Function, once: boolean, priority: number }>>} */
    this._events = new Map();
    /** @type {number} 最大监听器数量，0 表示不限制 */
    this._maxListeners = 0;
    /** @type {Array<Function>} 错误处理函数列表 */
    this._errorHandlers = [];
  }

  /**
   * 设置最大监听器数量
   * @param {number} n
   * @returns {EventEmitter}
   */
  setMaxListeners(n) {
    this._maxListeners = n;
    return this;
  }

  /**
   * 注册事件监听器
   * @param {string|string[]} event - 事件名称或事件名称数组
   * @param {Function} listener - 监听器函数
   * @param {object} [options] - 可选参数
   * @param {boolean} [options.once=false] - 是否只触发一次
   * @param {number} [options.priority=0] - 优先级，数值越高越先执行
   * @returns {Function} 取消订阅的函数
   */
  on(event, listener, options = {}) {
    const { once = false, priority = 0 } = options;

    if (Array.isArray(event)) {
      const offs = event.map(e => this.on(e, listener, options));
      return () => offs.forEach(fn => fn());
    }

    // 验证 listener 是函数
    if (typeof listener !== 'function') {
      throw new TypeError('listener 必须是函数');
    }

    if (!this._events.has(event)) {
      this._events.set(event, new Map());
    }

    const listeners = this._events.get(event);
    const key = Symbol();

    // 检查监听器数量限制
    if (this._maxListeners > 0 && listeners.size >= this._maxListeners) {
      const warning = `可能的内存泄漏: "${event}" 事件已添加 ${listeners.size + 1} 个监听器，上限为 ${this._maxListeners}`;
      console.warn(warning);
    }

    listeners.set(key, { listener, once, priority });

    // 返回取消订阅函数
    return () => {
      if (this._events.has(event)) {
        this._events.get(event).delete(key);
        if (this._events.get(event).size === 0) {
          this._events.delete(event);
        }
      }
    };
  }

  /**
   * 注册一次性事件监听器
   * @param {string|string[]} event
   * @param {Function} listener
   * @param {object} [options]
   * @param {number} [options.priority=0]
   * @returns {Function}
   */
  once(event, listener, options = {}) {
    return this.on(event, listener, { ...options, once: true });
  }

  /**
   * 别名：addListener
   */
  addListener(event, listener, options = {}) {
    return this.on(event, listener, options);
  }

  /**
   * 移除特定事件的某个监听器
   * @param {string} event - 事件名称
   * @param {Function} listener - 要移除的监听器函数
   * @returns {EventEmitter}
   */
  off(event, listener) {
    if (!this._events.has(event)) return this;

    const listeners = this._events.get(event);
    for (const [key, entry] of listeners) {
      if (entry.listener === listener) {
        listeners.delete(key);
        break;
      }
    }

    if (listeners.size === 0) {
      this._events.delete(event);
    }

    return this;
  }

  /**
   * 移除事件的所有监听器，或移除指定事件
   * @param {string} [event] - 可选，不传则移除所有事件
   * @returns {EventEmitter}
   */
  removeAllListeners(event) {
    if (event) {
      this._events.delete(event);
    } else {
      this._events.clear();
    }
    return this;
  }

  /**
   * 别名：removeListener
   */
  removeListener(event, listener) {
    return this.off(event, listener);
  }

  /**
   * 触发事件
   * @param {string} event - 事件名称
   * @param {...any} args - 传递给监听器的参数
   * @returns {boolean} 是否有监听器被执行
   */
  emit(event, ...args) {
    // 收集要触发的监听器列表
    const listenersToCall = [];

    // 1. 收集特定事件的监听器
    if (this._events.has(event)) {
      const listeners = this._events.get(event);
      for (const [key, entry] of listeners) {
        listenersToCall.push({ key, ...entry });
        if (entry.once) {
          listeners.delete(key);
        }
      }
    }

    // 2. 收集通配符 '*' 的监听器
    if (event !== '*' && this._events.has('*')) {
      const wildcardListeners = this._events.get('*');
      for (const [key, entry] of wildcardListeners) {
        listenersToCall.push({ key, event, ...entry });
        if (entry.once) {
          wildcardListeners.delete(key);
        }
      }
    }

    // 清理空的事件 Map
    if (this._events.has(event) && this._events.get(event).size === 0) {
      this._events.delete(event);
    }
    if (this._events.has('*') && this._events.get('*').size === 0) {
      this._events.delete('*');
    }

    // 如果没有监听器，检查是否有 error 事件
    if (listenersToCall.length === 0) {
      if (event === 'error' && this._errorHandlers.length === 0) {
        // 触发 error 事件但没有监听器且没有错误处理器 => 抛出错误
        const err = args[0];
        if (err instanceof Error) {
          throw err;
        }
      }
      return false;
    }

    // 按优先级排序（从高到低）
    listenersToCall.sort((a, b) => b.priority - a.priority);

    // 逐个执行监听器
    for (const entry of listenersToCall) {
      try {
        entry.listener(...args);
      } catch (error) {
        this._handleError(error, event, args);
      }
    }

    return true;
  }

  /**
   * 异步触发事件 - 等待所有监听器执行完毕
   * @param {string} event - 事件名称
   * @param {...any} args - 传递给监听器的参数
   * @returns {Promise<boolean>} 是否有监听器被执行
   */
  async emitAsync(event, ...args) {
    const listenersToCall = [];

    // 收集特定事件的监听器
    if (this._events.has(event)) {
      const listeners = this._events.get(event);
      for (const [key, entry] of listeners) {
        listenersToCall.push({ key, ...entry });
        if (entry.once) {
          listeners.delete(key);
        }
      }
    }

    // 收集通配符监听器
    if (event !== '*' && this._events.has('*')) {
      const wildcardListeners = this._events.get('*');
      for (const [key, entry] of wildcardListeners) {
        listenersToCall.push({ key, event, ...entry });
        if (entry.once) {
          wildcardListeners.delete(key);
        }
      }
    }

    if (this._events.has(event) && this._events.get(event).size === 0) {
      this._events.delete(event);
    }
    if (this._events.has('*') && this._events.get('*').size === 0) {
      this._events.delete('*');
    }

    if (listenersToCall.length === 0) {
      if (event === 'error' && this._errorHandlers.length === 0) {
        const err = args[0];
        if (err instanceof Error) {
          throw err;
        }
      }
      return false;
    }

    listenersToCall.sort((a, b) => b.priority - a.priority);

    // 串行执行，确保 async listener 完成
    for (const entry of listenersToCall) {
      try {
        await entry.listener(...args);
      } catch (error) {
        this._handleError(error, event, args);
      }
    }

    return true;
  }

  /**
   * 注册错误处理函数
   * @param {Function} handler
   * @returns {EventEmitter}
   */
  onError(handler) {
    this._errorHandlers.push(handler);
    return this;
  }

  /**
   * 内部错误处理
   * @param {Error} error
   * @param {string} event
   * @param {Array} args
   */
  _handleError(error, event, args) {
    // 先尝试调用 errorHandlers
    for (const handler of this._errorHandlers) {
      try {
        handler(error, event, args);
      } catch (_) {
        // 防止错误处理器自身抛出异常
      }
    }

    // 如果有 error 事件的监听器，触发它
    if (this._events.has('error')) {
      this.emit('error', error, event, args);
    }
  }

  /**
   * 获取指定事件的监听器数量
   * @param {string} event
   * @returns {number}
   */
  listenerCount(event) {
    return this._events.has(event) ? this._events.get(event).size : 0;
  }

  /**
   * 获取所有已注册的事件名称（不含 '*'）
   * @returns {string[]}
   */
  eventNames() {
    return Array.from(this._events.keys()).filter(e => e !== '*');
  }

  /**
   * 获取指定事件的所有监听器
   * @param {string} event
   * @returns {Function[]}
   */
  listeners(event) {
    if (!this._events.has(event)) return [];
    return Array.from(this._events.get(event).values()).map(entry => entry.listener);
  }

  /**
   * 获取指定事件的原始监听器条目
   * @param {string} event
   * @returns {Array<{ listener: Function, once: boolean, priority: number }>}
   */
  rawListeners(event) {
    if (!this._events.has(event)) return [];
    return Array.from(this._events.get(event).values());
  }

  /**
   * 将事件转发到另一个 EventEmitter
   * @param {EventEmitter} target - 目标 EventEmitter
   * @param {string|RegExp} [filter] - 事件名过滤器
   * @returns {Function} 取消转发的函数
   */
  pipe(target, filter) {
    const handler = (event, ...args) => {
      if (filter) {
        if (filter instanceof RegExp && !filter.test(event)) return;
        if (typeof filter === 'string' && event !== filter) return;
      }
      target.emit(event, ...args);
    };

    this.on('*', (event, ...args) => handler(event, ...args));

    return () => {
      this.off('*', handler);
    };
  }

  /**
   * 创建事件拦截器 - 可以拦截并修改事件参数
   * @param {string} event - 事件名称
   * @param {Function} interceptor - 拦截函数 (args) => modifiedArgs
   * @returns {Function} 取消拦截的函数
   */
  intercept(event, interceptor) {
    const originalListeners = new Map();

    if (!this._events.has(event)) return () => {};

    const listeners = this._events.get(event);
    for (const [key, entry] of listeners) {
      const originalListener = entry.listener;
      originalListeners.set(key, originalListener);

      // 包装原始监听器，通过拦截器处理参数
      entry.listener = (...args) => {
        const modifiedArgs = interceptor(args);
        return originalListener(...modifiedArgs);
      };
    }

    return () => {
      if (!this._events.has(event)) return;
      const currentListeners = this._events.get(event);
      for (const [key, originalListener] of originalListeners) {
        if (currentListeners.has(key)) {
          currentListeners.get(key).listener = originalListener;
        }
      }
    };
  }

  /**
   * 延迟触发事件（在指定毫秒后触发）
   * @param {number} delay - 延迟毫秒数
   * @param {string} event - 事件名称
   * @param {...any} args
   * @returns {Promise<void>}
   */
  emitDelayed(delay, event, ...args) {
    return new Promise((resolve) => {
      setTimeout(() => {
        this.emit(event, ...args);
        resolve();
      }, delay);
    });
  }

  /**
   * 创建一个派生事件 - 从现有事件映射出新事件
   * @param {string} sourceEvent - 源事件
   * @param {string} derivedEvent - 派生事件
   * @param {Function} transform - 转换函数 (args) => newArgs
   * @returns {Function} 取消派生的函数
   */
  derive(sourceEvent, derivedEvent, transform) {
    const handler = (...args) => {
      const newArgs = transform(args);
      this.emit(derivedEvent, ...newArgs);
    };
    this.on(sourceEvent, handler);
    return () => this.off(sourceEvent, handler);
  }

  /**
   * 创建一个 Promise，在指定事件触发时 resolve
   * @param {string} event - 事件名称
   * @param {Function} [predicate] - 可选的条件函数
   * @param {number} [timeout] - 超时毫秒数，超时返回 rejected
   * @returns {Promise<any[]>} 事件参数
   */
  waitFor(event, predicate, timeout) {
    return new Promise((resolve, reject) => {
      const off = this.once(event, (...args) => {
        if (predicate && !predicate(...args)) return;
        offTimeout && clearTimeout(offTimeout);
        resolve(args);
      });

      let offTimeout;
      if (timeout !== undefined) {
        offTimeout = setTimeout(() => {
          off();
          reject(new Error(`等待事件 "${event}" 超时 (${timeout}ms)`));
        }, timeout);
      }
    });
  }

  /**
   * 创建一个 throttled 事件 - 限制触发频率
   * @param {string} event - 原始事件
   * @param {string} throttledEvent - 节流后的事件
   * @param {number} interval - 节流间隔（毫秒）
   * @returns {Function} 取消节流的函数
   */
  throttle(event, throttledEvent, interval) {
    let lastCallTime = 0;
    let timer = null;
    let lastArgs = null;

    const handler = (...args) => {
      const now = Date.now();
      lastArgs = args;

      if (now - lastCallTime >= interval) {
        lastCallTime = now;
        this.emit(throttledEvent, ...args);
      } else if (!timer) {
        timer = setTimeout(() => {
          timer = null;
          lastCallTime = Date.now();
          if (lastArgs) {
            this.emit(throttledEvent, ...lastArgs);
          }
        }, interval - (now - lastCallTime));
      }
    };

    this.on(event, handler);
    return () => this.off(event, handler);
  }

  /**
   * 创建一个 debounced 事件 - 防抖
   * @param {string} event - 原始事件
   * @param {string} debouncedEvent - 防抖后的事件
   * @param {number} delay - 防抖延迟（毫秒）
   * @returns {Function} 取消防抖的函数
   */
  debounce(event, debouncedEvent, delay) {
    let timer = null;
    let count = 0;

    const handler = (...args) => {
      count++;
      const currentCount = count;

      if (timer) clearTimeout(timer);

      timer = setTimeout(() => {
        if (currentCount === count) {
          this.emit(debouncedEvent, ...args);
          timer = null;
        }
      }, delay);
    };

    this.on(event, handler);
    return () => this.off(event, handler);
  }

  /**
   * 获取所有事件的快照（用于调试）
   * @returns {object}
   */
  snapshot() {
    const result = {};
    for (const [event, listeners] of this._events) {
      result[event] = Array.from(listeners.values()).map(entry => ({
        once: entry.once,
        priority: entry.priority,
        listener: entry.listener.toString().substring(0, 100),
      }));
    }
    return result;
  }

  /**
   * 清除所有监听器并重置状态
   */
  destroy() {
    this._events.clear();
    this._errorHandlers = [];
    this._maxListeners = 0;
  }
}

// ============================================================
// 使用示例
// ============================================================

function demo() {
  console.log('=== EventEmitter 演示 ===\n');

  // 1. 基本用法
  const emitter = new EventEmitter();

  const off = emitter.on('greet', (name) => {
    console.log(`你好，${name}！`);
  });

  emitter.emit('greet', '小明');  // 输出: 你好，小明！
  off();  // 取消订阅
  emitter.emit('greet', '小红');  // 不会输出

  // 2. once - 一次性事件
  emitter.once('welcome', (msg) => {
    console.log(`[once] ${msg}`);
  });

  emitter.emit('welcome', '第一次');   // 输出
  emitter.emit('welcome', '第二次');   // 不会输出

  // 3. 优先级
  emitter.on('order', () => console.log('优先级 0'), { priority: 0 });
  emitter.on('order', () => console.log('优先级 100'), { priority: 100 });
  emitter.on('order', () => console.log('优先级 50'), { priority: 50 });

  console.log('\n按优先级执行:');
  emitter.emit('order');
  // 输出顺序: 优先级 100 → 优先级 50 → 优先级 0

  // 4. 通配符 *
  emitter.on('*', (event, ...args) => {
    console.log(`[通配符] 监听到事件: ${event}`, args);
  });

  emitter.emit('任意事件', '参数1', '参数2');

  // 5. 错误处理
  emitter.onError((error, event) => {
    console.error(`[错误处理器] 事件 "${event}" 出错:`, error.message);
  });

  emitter.on('risky', () => { throw new Error('出错了！'); });
  emitter.emit('risky');  // 错误被 errorHandler 捕获，不会崩溃

  // 6. 异步事件
  (async () => {
    const asyncEmitter = new EventEmitter();

    asyncEmitter.on('asyncTask', async (data) => {
      await new Promise(r => setTimeout(r, 100));
      console.log(`[异步] 处理数据: ${data}`);
    });

    await asyncEmitter.emitAsync('asyncTask', 'Hello Async!');
    console.log('[异步] 所有监听器执行完毕');
  })();

  // 7. 拦截器
  emitter.on('data', (x, y) => {
    console.log(`[拦截] 收到数据: x=${x}, y=${y}`);
  });

  const cancelIntercept = emitter.intercept('data', (args) => {
    return [args[0] * 2, args[1] * 2];
  });

  emitter.emit('data', 5, 10);  // 输出: x=10, y=20（被拦截器翻倍）
  cancelIntercept();
  emitter.emit('data', 5, 10);  // 输出: x=5, y=10（恢复正常）

  // 8. waitFor - 等待事件
  (async () => {
    setTimeout(() => {
      emitter.emit('ready', '准备好了！');
    }, 500);

    const [msg] = await emitter.waitFor('ready', undefined, 2000);
    console.log(`[waitFor] ${msg}`);
  })();
}

// 允许 Node.js 和浏览器环境使用
if (typeof module !== 'undefined' && module.exports) {
  module.exports = EventEmitter;
}

// 如果直接运行此文件，执行演示
if (typeof require !== 'undefined' && require.main === module) {
  demo();
}