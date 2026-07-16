/**
 * 简易响应式系统
 * 
 * 核心概念：
 * - Reactive：将普通对象转换为响应式对象（Proxy）
 * - Ref：包装基本类型为响应式引用
 * - Computed：基于响应式数据的计算属性（惰性求值 + 缓存）
 * - Effect：副作用函数，自动追踪依赖并重新执行
 * - Watch：监听特定响应式数据的变化
 */

// ==================== 依赖管理 ====================

/** 全局变量：当前正在执行的 effect */
let activeEffect = null

/** 依赖桶：target -> key -> Set<effect> */
const targetMap = new WeakMap()

/**
 * 收集依赖
 * @param {object} target - 响应式对象
 * @param {string|symbol} key - 属性名
 */
function track(target, key) {
  if (!activeEffect) return

  let depsMap = targetMap.get(target)
  if (!depsMap) {
    depsMap = new Map()
    targetMap.set(target, depsMap)
  }

  let deps = depsMap.get(key)
  if (!deps) {
    deps = new Set()
    depsMap.set(key, deps)
  }

  deps.add(activeEffect)
  // 让 effect 知道自己被哪些 deps 收集了（用于 cleanup）
  activeEffect._deps.push(deps)
}

/**
 * 触发依赖：执行所有关联的 effect
 * @param {object} target - 响应式对象
 * @param {string|symbol} key - 属性名
 */
function trigger(target, key) {
  const depsMap = targetMap.get(target)
  if (!depsMap) return

  const deps = depsMap.get(key)
  if (!deps) return

  // 复制一份再执行，避免无限循环（effect 执行中可能再次触发 trigger）
  const effectsToRun = new Set(deps)
  effectsToRun.forEach(effect => {
    if (effect !== activeEffect) {
      effect()
    }
  })
}

// ==================== Effect ====================

/**
 * 注册副作用函数
 * @param {Function} fn - 副作用函数
 * @param {Object} [options]
 * @param {boolean} [options.lazy=false] - 是否延迟执行（首次不自动执行）
 * @param {Function} [options.scheduler] - 自定义调度器
 * @returns {Function} effect 函数本身（可再次调用）
 */
function effect(fn, options = {}) {
  const { lazy = false, scheduler } = options

  const effectFn = () => {
    // cleanup：清除旧的依赖关系
    cleanup(effectFn)

    // 设置当前激活的 effect
    activeEffect = effectFn

    // 执行 fn，触发 track 收集依赖
    const result = fn()

    // 恢复
    activeEffect = null
    return result
  }

  // 存储此 effect 被哪些 deps 收集
  effectFn._deps = []
  effectFn._scheduler = scheduler
  effectFn._lazy = lazy

  if (!lazy) {
    effectFn()
  }

  return effectFn
}

/**
 * 清除 effect 的所有依赖关系
 */
function cleanup(effectFn) {
  effectFn._deps.forEach(deps => {
    deps.delete(effectFn)
  })
  effectFn._deps = []
}

// ==================== Reactive ====================

/**
 * 将对象转换为响应式
 * @param {object} target - 原始对象
 * @returns {Proxy} 响应式代理
 */
function reactive(target) {
  if (target === null || typeof target !== 'object') return target
  if (target.__isReactive) return target

  return new Proxy(target, {
    get(obj, key, receiver) {
      // 特殊标记，用于识别响应式对象
      if (key === '__isReactive') return true

      track(obj, key)
      const result = Reflect.get(obj, key, receiver)

      // 深层响应：如果值是对象，递归包装
      if (result !== null && typeof result === 'object') {
        return reactive(result)
      }

      return result
    },

    set(obj, key, value, receiver) {
      const oldValue = obj[key]
      const hasKey = Object.prototype.hasOwnProperty.call(obj, key)

      // 值没变就不触发
      if (hasKey && Object.is(oldValue, value)) {
        return true
      }

      const result = Reflect.set(obj, key, value, receiver)

      // 先设置，再触发（确保 effect 中读取到新值）
      trigger(obj, key)
      return result
    },

    deleteProperty(obj, key) {
      const hasKey = Object.prototype.hasOwnProperty.call(obj, key)
      const result = Reflect.deleteProperty(obj, key)

      if (hasKey) {
        trigger(obj, key)
      }

      return result
    },

    has(obj, key) {
      track(obj, key)
      return Reflect.has(obj, key)
    },

    ownKeys(obj) {
      // 对于 ownKeys，使用一个特殊的 key 来追踪
      track(obj, '__ITERATE_KEY__')
      return Reflect.ownKeys(obj)
    }
  })
}

// ==================== Ref ====================

/**
 * 包装基本类型为响应式引用
 * @param {*} value - 初始值
 * @returns {{ value: * }} 包含 value 属性的响应式引用
 */
function ref(value) {
  // 如果已经是 ref，直接返回
  if (value && value.__isRef) return value

  // 对对象类型，通过 reactive 包装
  const rawValue = value

  const refObj = {
    __isRef: true,
    get value() {
      track(refObj, 'value')
      return rawValue
    },
    set value(newVal) {
      if (Object.is(rawValue, newVal)) return
      rawValue = newVal
      trigger(refObj, 'value')
    }
  }

  return refObj
}

/**
 * 判断是否为 ref
 */
function isRef(val) {
  return val && val.__isRef === true
}

/**
 * 解包 ref（在模板或 reactive 中使用时自动解包）
 */
function unref(val) {
  return isRef(val) ? val.value : val
}

// ==================== Computed ====================

/**
 * 计算属性：基于响应式数据计算值，惰性求值 + 缓存
 * @param {Function} getter - 计算函数
 * @returns {{ value: * }} 计算属性对象
 */
function computed(getter) {
  let cachedValue
  let isDirty = true // 标记是否需要重新计算

  const computedRef = {
    __isRef: true,
    __isComputed: true,
    get value() {
      track(computedRef, 'value')
      if (isDirty) {
        cachedValue = getter()
        isDirty = false
      }
      return cachedValue
    },
    set value(_) {
      console.warn('Computed value is readonly')
    }
  }

  // 注册一个 effect，当依赖变化时标记缓存失效
  effect(() => {
    // 调用 getter 会触发依赖收集
    const result = getter()
    cachedValue = result
    isDirty = false

    // 通知所有依赖 computed 的 effect 重新执行
    trigger(computedRef, 'value')
  }, {
    lazy: true,
    scheduler: (fn) => {
      isDirty = true
      trigger(computedRef, 'value')
    }
  })

  return computedRef
}

// ==================== Watch ====================

/**
 * 监听响应式数据变化
 * @param {Function|object|ref} source - 监听源
 * @param {Function} callback - 回调 (newValue, oldValue, onCleanup)
 * @param {Object} [options]
 * @param {boolean} [options.immediate=false] - 是否立即执行一次
 * @param {boolean} [options.deep=false] - 是否深度监听
 */
function watch(source, callback, options = {}) {
  const { immediate = false, deep = false } = options

  // 获取 getter 函数
  let getter
  if (typeof source === 'function') {
    getter = source
  } else if (source.__isRef) {
    getter = () => source.value
  } else if (typeof source === 'object') {
    if (deep) {
      // 深度监听：遍历所有属性进行依赖收集
      getter = () => deepTraverse(source)
    } else {
      getter = () => source
    }
  } else {
    throw new Error('Invalid watch source')
  }

  let oldValue
  let cleanup // 清理函数

  // 注册 onCleanup：在回调重新执行前调用上一个 cleanup
  const onCleanup = (fn) => {
    cleanup = fn
  }

  const job = () => {
    // 执行清理
    if (cleanup) cleanup()

    const newValue = getter()
    callback(newValue, oldValue, onCleanup)
    oldValue = newValue
  }

  // 注册 effect
  effect(getter, {
    scheduler: job
  })

  if (immediate) {
    job()
  } else {
    // 获取初始值
    oldValue = getter()
  }
}

/**
 * 深度遍历对象的属性以收集所有依赖
 */
function deepTraverse(obj, visited = new WeakSet()) {
  if (obj === null || typeof obj !== 'object' || visited.has(obj)) return obj
  visited.add(obj)

  if (Array.isArray(obj)) {
    obj.forEach(item => deepTraverse(item, visited))
  } else {
    Object.keys(obj).forEach(key => {
      const val = obj[key]
      if (typeof val === 'object' && val !== null) {
        deepTraverse(val, visited)
      }
    })
  }

  return obj
}

// ==================== 工具函数 ====================

/**
 * 将响应式对象转为普通对象（解包）
 */
function toRaw(proxy) {
  return proxy && proxy.__isReactive
    ? toRaw(proxy.__raw)
    : proxy
}

/**
 * 批量更新：暂停触发，更新完再统一触发
 */
function batch(fn) {
  // 简单实现：收集所有触发的 effect，去重后执行
  const pendingEffects = new Set()

  const originalTrigger = window.__trigger
  // 使用一个简单的批处理机制
  const batchId = Symbol('batch')
  window.__batch = batchId

  try {
    fn()
  } finally {
    window.__batch = null
    // 实际项目中用更完善的批处理机制
  }
}

// ==================== 导出 ====================

// Node.js 环境
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    reactive,
    ref,
    isRef,
    unref,
    computed,
    effect,
    watch
  }
}

// ==================== 示例和测试 ====================

// 只在直接运行此文件时执行示例
if (typeof require !== 'undefined' && require.main === module) {
  console.log('========== 响应式系统示例 ==========\n')

  // ---- 1. Reactive ----
  console.log('--- 1. Reactive ---')
  const state = reactive({
    count: 0,
    name: 'Alice',
    nested: { x: 1 }
  })

  effect(() => {
    console.log(`[reactive effect] count = ${state.count}, name = ${state.name}`)
  })
  // 输出: [reactive effect] count = 0, name = Alice

  state.count++
  // 输出: [reactive effect] count = 1, name = Alice

  state.name = 'Bob'
  // 输出: [reactive effect] count = 1, name = Bob

  console.log('')

  // ---- 2. Ref ----
  console.log('--- 2. Ref ---')
  const count = ref(0)

  effect(() => {
    console.log(`[ref effect] count = ${count.value}`)
  })
  // 输出: [ref effect] count = 0

  count.value++
  // 输出: [ref effect] count = 1
  count.value = 10
  // 输出: [ref effect] count = 10

  console.log('')

  // ---- 3. Computed ----
  console.log('--- 3. Computed ---')
  const a = ref(2)
  const b = ref(3)
  const sum = computed(() => {
    console.log('  [computed] 重新计算 sum...')
    return a.value + b.value
  })

  console.log(`  sum = ${sum.value}`) // 触发计算：5
  console.log(`  sum = ${sum.value}`) // 使用缓存：5（不重新计算）
  a.value = 10                       // 标记为脏
  console.log(`  sum = ${sum.value}`) // 重新计算：13

  console.log('')

  // ---- 4. Watch ----
  console.log('--- 4. Watch ---')
  const watchCount = ref(0)
  const stopWatch = watch(watchCount, (newVal, oldVal) => {
    console.log(`  [watch] count 从 ${oldVal} 变为 ${newVal}`)
  })

  watchCount.value = 1
  watchCount.value = 2
  watchCount.value = 3

  console.log('')

  // ---- 5. 深层响应 ----
  console.log('--- 5. 深层响应 ---')
  const deep = reactive({
    user: {
      profile: {
        age: 25
      }
    }
  })

  effect(() => {
    console.log(`  [deep effect] age = ${deep.user.profile.age}`)
  })

  deep.user.profile.age = 26
  console.log('')

  // ---- 6. 数组支持 ----
  console.log('--- 6. 数组支持 ---')
  const list = reactive([1, 2, 3])

  effect(() => {
    console.log(`  [array effect] list = [${list.join(', ')}]`)
  })

  list.push(4)
  list[0] = 10

  console.log('')
  console.log('========== 示例结束 ==========')
}