/**
 * Router - 轻量级 JavaScript 路由系统
 *
 * 特性：
 * - 支持 GET / POST / PUT / DELETE / PATCH 等方法
 * - 支持路径参数（如 /users/:id）
 * - 支持通配符匹配（如 /files/*）
 * - 查询参数自动解析
 * - 中间件支持
 * - 命名路由与 URL 生成
 * - 可同时用于浏览器端和 Node.js 服务端
 * - 错误处理中间件
 */

class Router {
  constructor(options = {}) {
    this.routes = [];
    this.middlewares = [];
    this.errorHandlers = [];
    this.namedRoutes = new Map();
    this.options = {
      strict: false,       // 是否严格匹配尾部斜杠
      caseSensitive: false, // 是否大小写敏感
      ...options,
    };
  }

  // ──────────────────────────────
  //  HTTP 方法快捷注册
  // ──────────────────────────────

  get(path, ...handlers) {
    return this.register('GET', path, handlers);
  }

  post(path, ...handlers) {
    return this.register('POST', path, handlers);
  }

  put(path, ...handlers) {
    return this.register('PUT', path, handlers);
  }

  delete(path, ...handlers) {
    return this.register('DELETE', path, handlers);
  }

  patch(path, ...handlers) {
    return this.register('PATCH', path, handlers);
  }

  head(path, ...handlers) {
    return this.register('HEAD', path, handlers);
  }

  options(path, ...handlers) {
    return this.register('OPTIONS', path, handlers);
  }

  /**
   * 匹配所有 HTTP 方法
   */
  all(path, ...handlers) {
    return this.register('ALL', path, handlers);
  }

  // ──────────────────────────────
  //  中间件
  // ──────────────────────────────

  /**
   * 注册全局中间件
   * 中间件接收 (ctx, next) => { await next() }
   */
  use(...handlers) {
    this.middlewares.push(...handlers);
    return this;
  }

  /**
   * 注册错误处理中间件
   * 错误处理中间件接收 (err, ctx, next) => { ... }
   */
  onError(handler) {
    this.errorHandlers.push(handler);
    return this;
  }

  // ──────────────────────────────
  //  路由注册核心
  // ──────────────────────────────

  /**
   * 注册路由
   * @param {string} method  HTTP 方法
   * @param {string} path    路径模式
   * @param {Array} handlers 处理器函数数组
   * @param {string} name    路由名称（可选，用于命名路由）
   */
  register(method, path, handlers, name) {
    const { pattern, paramNames } = this._compilePath(path);

    const route = {
      method: method.toUpperCase(),
      path,
      pattern,
      paramNames,
      handlers: handlers.flat(),
      name: name || null,
    };

    this.routes.push(route);

    if (route.name) {
      this.namedRoutes.set(route.name, route);
    }

    return this;
  }

  /**
   * 注册命名路由
   * router.get('user.show', '/users/:id', handler)
   */
  registerNamed(name, method, path, ...handlers) {
    return this.register(method, path, handlers, name);
  }

  // ──────────────────────────────
  //  路径编译
  // ──────────────────────────────

  /**
   * 将路径模式编译为正则表达式
   * 支持：
   *   /users/:id          -> { id: '123' }
   *   /users/:id/posts/:postId
   *   /files/*            -> { wildcard: 'path/to/file' }
   *   /posts/:id(\\d+)    -> 自定义正则约束
   */
  _compilePath(path) {
    const paramNames = [];
    let regexStr = '^';

    // 处理可选的尾部斜杠
    const trailingSlash = this.options.strict ? '' : '/?';

    // 按 / 分割路径段
    const segments = path.split('/');

    for (const segment of segments) {
      if (segment === '') continue;

      regexStr += '/';

      if (segment === '*') {
        // 通配符：匹配剩余路径
        paramNames.push('wildcard');
        regexStr += '(.*)';
      } else if (segment.startsWith(':')) {
        // 路径参数：:paramName 或 :paramName(regex)
        const colonIdx = segment.indexOf(':');
        const rest = segment.slice(colonIdx + 1);
        const parenIdx = rest.indexOf('(');

        let paramName, customRegex;

        if (parenIdx !== -1) {
          paramName = rest.slice(0, parenIdx);
          customRegex = rest.slice(parenIdx + 1, rest.lastIndexOf(')'));
        } else {
          paramName = rest;
          customRegex = null;
        }

        paramNames.push(paramName);
        regexStr += customRegex ? `(${customRegex})` : '([^/]+)';
      } else {
        // 普通路径段
        regexStr += this.options.caseSensitive ? segment : segment.toLowerCase();
      }
    }

    regexStr += trailingSlash + '$';

    return {
      pattern: new RegExp(regexStr, this.options.caseSensitive ? '' : 'i'),
      paramNames,
    };
  }

  // ──────────────────────────────
  //  生成 URL（命名路由反向解析）
  // ──────────────────────────────

  /**
   * 根据路由名称和参数生成 URL
   * @param {string} name 路由名称
   * @param {Object} params 路径参数
   * @param {Object} query 查询参数
   * @returns {string}
   */
  url(name, params = {}, query = {}) {
    const route = this.namedRoutes.get(name);
    if (!route) {
      throw new Error(`Route "${name}" not found`);
    }

    let url = route.path;

    for (const [key, value] of Object.entries(params)) {
      url = url.replace(`:${key}`, encodeURIComponent(String(value)));
    }

    // 替换通配符
    if (params.wildcard) {
      url = url.replace('*', encodeURIComponent(String(params.wildcard)));
    }

    // 添加查询参数
    const queryKeys = Object.keys(query);
    if (queryKeys.length > 0) {
      const qs = queryKeys
        .map(k => `${encodeURIComponent(k)}=${encodeURIComponent(String(query[k]))}`)
        .join('&');
      url += '?' + qs;
    }

    return url;
  }

  // ──────────────────────────────
  //  路由匹配
  // ──────────────────────────────

  /**
   * 根据方法和路径查找匹配的路由
   * @param {string} method HTTP 方法
   * @param {string} path   请求路径
   * @returns {Object|null} 匹配结果 { route, params }
   */
  match(method, path) {
    const normalizedPath = this._normalizePath(path);

    for (const route of this.routes) {
      // 方法匹配
      if (route.method !== 'ALL' && route.method !== method.toUpperCase()) {
        continue;
      }

      const match = normalizedPath.match(route.pattern);
      if (!match) continue;

      // 提取路径参数
      const params = {};
      for (let i = 0; i < route.paramNames.length; i++) {
        const value = match[i + 1];
        if (value !== undefined) {
          params[route.paramNames[i]] = decodeURIComponent(value);
        }
      }

      return { route, params };
    }

    return null;
  }

  /**
   * 标准化路径
   */
  _normalizePath(path) {
    let normalized = path || '/';

    // 去掉 query string
    const qIndex = normalized.indexOf('?');
    if (qIndex !== -1) {
      normalized = normalized.slice(0, qIndex);
    }

    // 去掉 hash
    const hIndex = normalized.indexOf('#');
    if (hIndex !== -1) {
      normalized = normalized.slice(0, hIndex);
    }

    // 确保以 / 开头
    if (!normalized.startsWith('/')) {
      normalized = '/' + normalized;
    }

    // 压缩连续 /
    normalized = normalized.replace(/\/+/g, '/');

    // 去掉尾部斜杠（除非是根路径）
    if (!this.options.strict && normalized.length > 1 && normalized.endsWith('/')) {
      normalized = normalized.slice(0, -1);
    }

    return normalized;
  }

  // ──────────────────────────────
  //  请求处理
  // ──────────────────────────────

  /**
   * 处理请求（通用接口）
   * @param {Object} req 请求对象 { method, path, query?, body?, headers? }
   * @returns {Promise<Object>} 处理结果
   */
  async handle(req) {
    const ctx = this._createContext(req);
    const pipeline = this._buildPipeline();

    try {
      await pipeline(ctx);
      return ctx;
    } catch (err) {
      ctx.error = err;
      await this._runErrorHandlers(err, ctx);
      return ctx;
    }
  }

  /**
   * 创建上下文对象
   */
  _createContext(req) {
    const method = (req.method || 'GET').toUpperCase();
    const rawPath = req.path || req.url || '/';
    const qIndex = rawPath.indexOf('?');
    const pathOnly = qIndex !== -1 ? rawPath.slice(0, qIndex) : rawPath;

    // 解析查询参数
    const queryString = qIndex !== -1 ? rawPath.slice(qIndex + 1) : (req.queryString || '');
    const query = this._parseQuery(queryString);

    const ctx = {
      method,
      path: this._normalizePath(pathOnly),
      originalPath: rawPath,
      query,
      body: req.body || null,
      headers: req.headers || {},
      params: {},
      route: null,
      state: {},        // 用户自定义状态
      error: null,
      response: {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json' },
        body: null,
      },
      // 快捷方法
      send: (body, statusCode = 200) => {
        ctx.response.statusCode = statusCode;
        ctx.response.body = body;
      },
      json: (data, statusCode = 200) => {
        ctx.response.headers['Content-Type'] = 'application/json';
        ctx.response.statusCode = statusCode;
        ctx.response.body = JSON.stringify(data);
      },
      status: (code) => {
        ctx.response.statusCode = code;
        return ctx;
      },
      setHeader: (name, value) => {
        ctx.response.headers[name] = value;
      },
    };

    return ctx;
  }

  /**
   * 解析查询字符串
   */
  _parseQuery(queryString) {
    if (!queryString) return {};

    const params = {};
    const pairs = queryString.split('&');

    for (const pair of pairs) {
      if (!pair) continue;
      const eqIdx = pair.indexOf('=');
      let key, value;

      if (eqIdx === -1) {
        key = decodeURIComponent(pair);
        value = '';
      } else {
        key = decodeURIComponent(pair.slice(0, eqIdx));
        value = decodeURIComponent(pair.slice(eqIdx + 1));
      }

      // 支持数组参数：?key=1&key=2
      if (Object.prototype.hasOwnProperty.call(params, key)) {
        params[key] = [].concat(params[key], value);
      } else {
        params[key] = value;
      }
    }

    return params;
  }

  /**
   * 构建中间件+路由处理管线
   */
  _buildPipeline() {
    // 收集所有中间件
    const stack = [...this.middlewares];

    const dispatch = async (ctx) => {
      // 匹配路由
      const matchResult = this.match(ctx.method, ctx.path);

      if (matchResult) {
        ctx.route = matchResult.route;
        ctx.params = matchResult.params;

        // 执行路由处理器
        for (const handler of matchResult.route.handlers) {
          await handler(ctx);
        }
      } else {
        // 404
        ctx.response.statusCode = 404;
        ctx.response.body = JSON.stringify({
          error: 'Not Found',
          message: `No route matched: ${ctx.method} ${ctx.path}`,
        });
      }
    };

    // 将路由处理器压入中间件栈
    stack.push(dispatch);

    // 构建洋葱模型执行链
    const chain = stack.reduceRight((next, handler) => {
      return async (ctx) => {
        let called = false;
        const nextFn = async () => {
          if (called) throw new Error('next() called multiple times');
          called = true;
          await next(ctx);
        };
        await handler(ctx, nextFn);
      };
    });

    return chain;
  }

  /**
   * 运行错误处理中间件
   */
  async _runErrorHandlers(err, ctx) {
    const stack = [...this.errorHandlers];

    if (stack.length === 0) {
      // 默认错误处理
      ctx.response.statusCode = 500;
      ctx.response.body = JSON.stringify({
        error: 'Internal Server Error',
        message: err.message,
      });
      return;
    }

    const chain = stack.reduceRight((next, handler) => {
      return async (e, c) => {
        let called = false;
        const nextFn = async () => {
          if (called) throw new Error('next() called multiple times in error handler');
          called = true;
          await next(e, c);
        };
        await handler(e, c, nextFn);
      };
    });

    await chain(err, ctx);
  }

  // ──────────────────────────────
  //  Node.js HTTP Server 适配
  // ──────────────────────────────

  /**
   * 创建适用于 Node.js http.createServer 的请求处理器
   * @returns {Function} (req, res) => void
   */
  handler() {
    return async (req, res) => {
      // 收集请求 body
      let body = '';
      const isMethodWithBody = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);

      const processRequest = async () => {
        const ctx = this._createContext({
          method: req.method,
          path: req.url,
          headers: req.headers,
          body: isMethodWithBody ? this._parseBody(body, req.headers) : null,
        });

        try {
          await this._buildPipeline()(ctx);
        } catch (err) {
          ctx.error = err;
          await this._runErrorHandlers(err, ctx);
        }

        // 写入响应
        const { statusCode, headers, body: responseBody } = ctx.response;
        res.writeHead(statusCode, headers);
        res.end(responseBody || '');
      };

      if (isMethodWithBody) {
        req.on('data', (chunk) => {
          body += chunk;
        });
        req.on('end', processRequest);
      } else {
        processRequest();
      }
    };
  }

  /**
   * 解析请求 body（简易版）
   */
  _parseBody(body, headers) {
    if (!body) return null;

    const contentType = (headers['content-type'] || '').toLowerCase();

    if (contentType.includes('application/json')) {
      try {
        return JSON.parse(body);
      } catch {
        return body;
      }
    }

    if (contentType.includes('application/x-www-form-urlencoded')) {
      return this._parseQuery(body);
    }

    return body;
  }

  // ──────────────────────────────
  //  浏览器端 Hash 路由适配
  // ──────────────────────────────

  /**
   * 创建 Hash 路由（浏览器端使用）
   * @param {HTMLElement|string} outlet 渲染容器
   * @returns {Object} { start, stop, navigate }
   */
  createHashRouter(outlet) {
    const container = typeof outlet === 'string'
      ? document.querySelector(outlet)
      : outlet;

    if (!container) {
      throw new Error('Router outlet element not found');
    }

    const hashRouter = {
      start: () => {
        const handleHash = () => {
          const hash = window.location.hash.slice(1) || '/';
          this.handle({ method: 'GET', path: hash })
            .then(ctx => {
              if (typeof ctx.response.body === 'function') {
                container.innerHTML = '';
                ctx.response.body(container);
              } else if (ctx.response.body !== null) {
                container.innerHTML = ctx.response.body;
              }
            })
            .catch(err => {
              container.innerHTML = `<div class="router-error">Error: ${err.message}</div>`;
            });
        };

        window.addEventListener('hashchange', handleHash);
        handleHash();
        this._cleanup = () => window.removeEventListener('hashchange', handleHash);
      },

      stop: () => {
        if (this._cleanup) this._cleanup();
      },

      navigate: (path) => {
        window.location.hash = '#' + path;
      },
    };

    return hashRouter;
  }

  /**
   * 创建 History 路由（浏览器端使用）
   * @param {HTMLElement|string} outlet 渲染容器
   * @returns {Object} { start, stop, navigate }
   */
  createHistoryRouter(outlet) {
    const container = typeof outlet === 'string'
      ? document.querySelector(outlet)
      : outlet;

    if (!container) {
      throw new Error('Router outlet element not found');
    }

    const historyRouter = {
      start: () => {
        const handleLocation = () => {
          const path = window.location.pathname || '/';
          this.handle({ method: 'GET', path })
            .then(ctx => {
              if (typeof ctx.response.body === 'function') {
                container.innerHTML = '';
                ctx.response.body(container);
              } else if (ctx.response.body !== null) {
                container.innerHTML = ctx.response.body;
              }
            })
            .catch(err => {
              container.innerHTML = `<div class="router-error">Error: ${err.message}</div>`;
            });
        };

        window.addEventListener('popstate', handleLocation);
        handleLocation();
        this._cleanup = () => window.removeEventListener('popstate', handleLocation);
      },

      stop: () => {
        if (this._cleanup) this._cleanup();
      },

      navigate: (path, replace = false) => {
        if (replace) {
          window.history.replaceState(null, '', path);
        } else {
          window.history.pushState(null, '', path);
        }
        // 手动触发 popstate
        window.dispatchEvent(new PopStateEvent('popstate'));
      },
    };

    return historyRouter;
  }

  // ──────────────────────────────
  //  工具方法
  // ──────────────────────────────

  /**
   * 列出所有注册的路由
   */
  listRoutes() {
    return this.routes.map(r => ({
      method: r.method,
      path: r.path,
      name: r.name,
      handlerCount: r.handlers.length,
    }));
  }

  /**
   * 清空所有路由和中间件
   */
  clear() {
    this.routes = [];
    this.middlewares = [];
    this.errorHandlers = [];
    this.namedRoutes.clear();
    return this;
  }

  /**
   * 路由分组（为多个路由添加统一前缀）
   * @param {string} prefix 路径前缀
   * @param {Function} callback (router) => { ... }
   */
  group(prefix, callback) {
    const subRouter = new Router(this.options);
    callback(subRouter);

    for (const route of subRouter.routes) {
      route.path = prefix + route.path;
      const { pattern, paramNames } = this._compilePath(route.path);
      route.pattern = pattern;
      route.paramNames = paramNames;
      this.routes.push(route);
      if (route.name) {
        this.namedRoutes.set(route.name, route);
      }
    }

    return this;
  }
}

// ──────────────────────────────
//  Express 风格 Router 实例工厂
// ──────────────────────────────

function createRouter(options = {}) {
  return new Router(options);
}

// ──────────────────────────────
//  导出
// ──────────────────────────────

export { Router, createRouter };
export default Router;