/**
 * Simple Template Engine
 * 一个轻量级、功能完整的 JavaScript 模板引擎
 *
 * 语法：
 *   {{ variable }}          - 变量输出（自动转义 HTML）
 *   {{{ variable }}}        - 变量输出（不转义 HTML）
 *   {% if cond %}...{% endif %}          - 条件判断
 *   {% if cond %}...{% else %}...{% endif %}
 *   {% for item in list %}...{% endfor %} - 循环
 *   {% include "template" %}             - 模板包含
 *   {{ "string" | upper }}               - 过滤器
 *   {% comment %}...{% endcomment %}     - 注释
 */

class TemplateEngine {
  /**
   * @param {Object} options
   * @param {Object} [options.filters] - 自定义过滤器
   * @param {Object} [options.templates] - 预注册的模板（用于 include）
   * @param {boolean} [options.autoEscape=true] - 是否自动转义 HTML
   * @param {string} [options.cachePrefix='__tmpl_cache_'] - 缓存前缀
   */
  constructor(options = {}) {
    this.filters = {
      upper: (s) => String(s).toUpperCase(),
      lower: (s) => String(s).toLowerCase(),
      capitalize: (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1).toLowerCase(),
      trim: (s) => String(s).trim(),
      escape: (s) => this._escapeHtml(String(s)),
      default: (s, def) => (s == null || s === '' ? def : s),
      json: (s) => JSON.stringify(s, null, 2),
      join: (s, sep = ',') => Array.isArray(s) ? s.join(sep) : String(s),
      first: (s) => Array.isArray(s) ? s[0] : String(s)[0],
      last: (s) => Array.isArray(s) ? s[s.length - 1] : String(s)[String(s).length - 1],
      length: (s) => (s != null ? (Array.isArray(s) ? s.length : String(s).length) : 0),
      ...options.filters,
    };

    this.templates = { ...options.templates };
    this.autoEscape = options.autoEscape !== false;
    this._cachePrefix = options.cachePrefix || '__tmpl_cache_';
    this._cache = new Map();

    // 编译缓存
    this._compiledCache = new Map();
  }

  // ============ 公共 API ============

  /**
   * 渲染模板
   * @param {string} template - 模板字符串
   * @param {Object} data - 数据对象
   * @returns {string} 渲染结果
   */
  render(template, data = {}) {
    if (typeof template !== 'string' || !template) return '';
    const compiled = this._compile(template);
    return compiled(data);
  }

  /**
   * 注册一个模板（用于 {% include %}）
   * @param {string} name - 模板名称
   * @param {string} template - 模板内容
   */
  registerTemplate(name, template) {
    this.templates[name] = template;
    // 清除已编译的缓存
    const cacheKey = `${this._cachePrefix}${name}`;
    this._compiledCache.delete(cacheKey);
  }

  /**
   * 注册自定义过滤器
   * @param {string} name - 过滤器名称
   * @param {Function} fn - 过滤器函数
   */
  registerFilter(name, fn) {
    this.filters[name] = fn;
    // 清除所有编译缓存，因为过滤器变化影响所有模板
    this._compiledCache.clear();
  }

  /**
   * 清空编译缓存
   */
  clearCache() {
    this._compiledCache.clear();
  }

  // ============ HTML 转义 ============

  _escapeHtml(str) {
    const htmlEscapes = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
      '`': '&#x60;',
    };
    return String(str).replace(/[&<>"'`]/g, (ch) => htmlEscapes[ch]);
  }

  // ============ 值解析 ============

  /**
   * 从数据对象中安全地解析变量路径，支持点号嵌套
   * 例如：resolveValue({ a: { b: 1 } }, 'a.b') => 1
   */
  _resolveValue(data, path) {
    if (path === '.') return data;
    if (path === '..') return undefined;

    const parts = path.split('.');
    let current = data;

    for (const part of parts) {
      if (current == null || typeof current !== 'object') return undefined;
      // 支持数组索引: items.0.name
      if (Array.isArray(current) && /^\d+$/.test(part)) {
        current = current[parseInt(part, 10)];
      } else {
        current = current[part];
      }
    }
    return current;
  }

  /**
   * 解析表达式中的值（处理字面量和变量引用）
   */
  _resolveExpression(expr, data) {
    const trimmed = expr.trim();

    // 字符串字面量：单引号或双引号
    if (
      (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
      (trimmed.startsWith('"') && trimmed.endsWith('"'))
    ) {
      return trimmed.slice(1, -1);
    }

    // 数字字面量
    if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
      return parseFloat(trimmed);
    }

    // 布尔/null/undefined 字面量
    if (trimmed === 'true') return true;
    if (trimmed === 'false') return false;
    if (trimmed === 'null') return null;
    if (trimmed === 'undefined') return undefined;

    // 变量引用
    return this._resolveValue(data, trimmed);
  }

  /**
   * 解析过滤器链： "var | filter1 | filter2:arg"
   * 返回 { variable, filters: [{ name, args }] }
   */
  _parseFilterChain(expression) {
    const parts = expression.split('|').map((s) => s.trim());
    const variable = parts[0];
    const filters = [];

    for (let i = 1; i < parts.length; i++) {
      const filterPart = parts[i];
      const match = filterPart.match(/^(\w+)(?:\s*:\s*(.+))?$/);
      if (match) {
        const args = match[2]
          ? match[2].split(',').map((a) => a.trim())
          : [];
        filters.push({ name: match[1], args });
      }
    }

    return { variable, filters };
  }

  /**
   * 应用过滤器链到一个值
   */
  _applyFilters(value, filters, data) {
    let result = value;
    for (const filter of filters) {
      const filterFn = this.filters[filter.name];
      if (typeof filterFn === 'function') {
        const resolvedArgs = filter.args.map((arg) =>
          this._resolveExpression(arg, data)
        );
        result = filterFn(result, ...resolvedArgs);
      } else {
        throw new Error(`Unknown filter: "${filter.name}"`);
      }
    }
    return result;
  }

  // ============ 表达式求值（用于 if 条件） ============

  /**
   * 求值一个条件表达式
   * 支持：==, ===, !=, !==, >, <, >=, <=, &&, ||, !, ()
   */
  _evaluateCondition(expr, data) {
    const trimmed = expr.trim();

    // 简单真值判断
    if (!trimmed) return false;

    // 处理括号分组
    if (trimmed.startsWith('(') && trimmed.endsWith(')')) {
      return this._evaluateCondition(trimmed.slice(1, -1), data);
    }

    // 逻辑或 - 从左到右
    const orParts = this._splitByOp(trimmed, '||');
    if (orParts.length > 1) {
      return orParts.some((part) => this._evaluateCondition(part.trim(), data));
    }

    // 逻辑与
    const andParts = this._splitByOp(trimmed, '&&');
    if (andParts.length > 1) {
      return andParts.every((part) => this._evaluateCondition(part.trim(), data));
    }

    // 比较运算符
    const compOps = [
      { op: '>=', fn: (a, b) => a >= b },
      { op: '<=', fn: (a, b) => a <= b },
      { op: '!==', fn: (a, b) => a !== b },
      { op: '===', fn: (a, b) => a === b },
      { op: '!=', fn: (a, b) => a != b },
      { op: '==', fn: (a, b) => a == b },
      { op: '>', fn: (a, b) => a > b },
      { op: '<', fn: (a, b) => a < b },
    ];

    for (const { op, fn: opFn } of compOps) {
      const parts = this._splitByOp(trimmed, op);
      if (parts.length >= 2) {
        const left = this._resolveExpression(parts[0].trim(), data);
        const right = this._resolveExpression(
          parts.slice(1).join(op).trim(),
          data
        );
        return opFn(left, right);
      }
    }

    // 一元非运算符
    if (trimmed.startsWith('!')) {
      return !this._evaluateCondition(trimmed.slice(1).trim(), data);
    }

    // 默认：解析为值并判断真值
    return !!this._resolveExpression(trimmed, data);
  }

  /**
   * 按操作符分割，但忽略括号内的操作符
   */
  _splitByOp(str, op) {
    const parts = [];
    let depth = 0;
    let last = 0;

    for (let i = 0; i < str.length; i++) {
      if (str[i] === '(') depth++;
      if (str[i] === ')') depth--;

      if (depth === 0 && str.startsWith(op, i)) {
        parts.push(str.slice(last, i));
        i += op.length - 1;
        last = i + 1;
      }
    }
    parts.push(str.slice(last));
    return parts;
  }

  // ============ 模板编译 ============

  /**
   * 将模板字符串编译为渲染函数
   * @param {string} template - 模板字符串
   * @returns {Function} 渲染函数
   */
  _compile(template) {
    // 检查缓存
    if (this._compiledCache.has(template)) {
      return this._compiledCache.get(template);
    }

    const tokens = this._tokenize(template);
    const fnBody = this._generateFunctionBody(tokens);
    const renderFn = new Function('data', 'engine', fnBody);

    this._compiledCache.set(template, renderFn);
    return renderFn;
  }

  /**
   * 词法分析：将模板字符串拆分为 tokens
   */
  _tokenize(template) {
    const tokens = [];
    let i = 0;
    let textBuffer = '';

    const flushText = () => {
      if (textBuffer) {
        tokens.push({ type: 'text', value: textBuffer });
        textBuffer = '';
      }
    };

    while (i < template.length) {
      // 注释: {% comment %}...{% endcomment %}
      if (template.startsWith('{% comment %}', i)) {
        flushText();
        const endIdx = template.indexOf('{% endcomment %}', i + 14);
        if (endIdx === -1) {
          textBuffer += template.slice(i);
          break;
        }
        tokens.push({ type: 'comment', value: template.slice(i + 14, endIdx) });
        i = endIdx + 17;
        continue;
      }

      // 不转义变量: {{{ var }}}
      if (template.startsWith('{{{', i)) {
        flushText();
        const endIdx = template.indexOf('}}}', i + 3);
        if (endIdx === -1) {
          textBuffer += template.slice(i);
          break;
        }
        const expr = template.slice(i + 3, endIdx).trim();
        tokens.push({ type: 'raw', value: expr });
        i = endIdx + 3;
        continue;
      }

      // 转义变量: {{ var }}
      if (template.startsWith('{{', i)) {
        // 确保不是 {{{ 
        if (template[i + 2] === '{') {
          textBuffer += '{{';
          i += 2;
          continue;
        }
        flushText();
        const endIdx = template.indexOf('}}', i + 2);
        if (endIdx === -1) {
          textBuffer += template.slice(i);
          break;
        }
        const expr = template.slice(i + 2, endIdx).trim();
        tokens.push({ type: 'variable', value: expr });
        i = endIdx + 2;
        continue;
      }

      // 标签: {% ... %}
      if (template.startsWith('{%', i)) {
        flushText();
        const endIdx = template.indexOf('%}', i + 2);
        if (endIdx === -1) {
          textBuffer += template.slice(i);
          break;
        }
        const tagContent = template.slice(i + 2, endIdx).trim();
        this._parseTag(tagContent, tokens);
        i = endIdx + 2;
        continue;
      }

      textBuffer += template[i];
      i++;
    }

    flushText();
    return tokens;
  }

  /**
   * 解析标签内容
   */
  _parseTag(content, tokens) {
    // if
    const ifMatch = content.match(/^if\s+(.+)$/);
    if (ifMatch) {
      tokens.push({ type: 'if', condition: ifMatch[1].trim() });
      return;
    }

    // elif
    const elifMatch = content.match(/^elif\s+(.+)$/);
    if (elifMatch) {
      tokens.push({ type: 'elif', condition: elifMatch[1].trim() });
      return;
    }

    // else
    if (content === 'else') {
      tokens.push({ type: 'else' });
      return;
    }

    // endif
    if (content === 'endif') {
      tokens.push({ type: 'endif' });
      return;
    }

    // for
    const forMatch = content.match(/^for\s+(\w+)\s+in\s+(.+)$/);
    if (forMatch) {
      tokens.push({
        type: 'for',
        variable: forMatch[1].trim(),
        iterable: forMatch[2].trim(),
      });
      return;
    }

    // endfor
    if (content === 'endfor') {
      tokens.push({ type: 'endfor' });
      return;
    }

    // include
    const includeMatch = content.match(/^include\s+(.+)$/);
    if (includeMatch) {
      const name = includeMatch[1].trim();
      // 支持引号包裹的模板名
      const cleanName = name.replace(/^['"]|['"]$/g, '');
      tokens.push({ type: 'include', name: cleanName });
      return;
    }

    // set
    const setMatch = content.match(/^set\s+(\w+)\s*=\s*(.+)$/);
    if (setMatch) {
      tokens.push({
        type: 'set',
        variable: setMatch[1].trim(),
        expression: setMatch[2].trim(),
      });
      return;
    }

    // 未知标签，当作文本
    tokens.push({ type: 'text', value: `{% ${content} %}` });
  }

  // ============ 代码生成 ============

  /**
   * 从 tokens 生成渲染函数体
   */
  _generateFunctionBody(tokens) {
    const code = [];
    code.push('const __parts = [];');
    code.push('const __push = (v) => { if (v != null) __parts.push(v); };');

    // 辅助函数
    code.push(`
      const __escape = engine._escapeHtml.bind(engine);
      const __resolve = (path) => engine._resolveValue(data, path);
      const __applyFilters = (val, filters, d) => engine._applyFilters(val, filters, d);
      const __evalCond = (expr) => engine._evaluateCondition(expr, data);
      const __parseFilter = (expr) => engine._parseFilterChain(expr);
    `);

    // 作用域栈（用于 for 循环中的变量遮蔽）
    code.push('let __scope = data;');

    this._generateCodeFromTokens(tokens, code, 0);

    code.push('return __parts.join("");');
    return code.join('\n');
  }

  /**
   * 递归生成代码
   */
  _generateCodeFromTokens(tokens, code, startIndex) {
    let i = startIndex;

    while (i < tokens.length) {
      const token = tokens[i];

      switch (token.type) {
        case 'text':
          code.push(`__push(${JSON.stringify(token.value)});`);
          i++;
          break;

        case 'variable': {
          const { variable, filters } = this._parseFilterChain(token.value);
          const safeVar = JSON.stringify(variable);
          if (filters.length > 0) {
            const filtersJson = JSON.stringify(filters);
            code.push(
              `__push(__escape(String(__applyFilters(__resolve(${safeVar}), ${filtersJson}, data))));`
            );
          } else {
            code.push(`__push(__escape(String(__resolve(${safeVar}) ?? '')));`);
          }
          i++;
          break;
        }

        case 'raw': {
          const { variable, filters } = this._parseFilterChain(token.value);
          const safeVar = JSON.stringify(variable);
          if (filters.length > 0) {
            const filtersJson = JSON.stringify(filters);
            code.push(
              `__push(String(__applyFilters(__resolve(${safeVar}), ${filtersJson}, data)));`
            );
          } else {
            code.push(`__push(String(__resolve(${safeVar}) ?? ''));`);
          }
          i++;
          break;
        }

        case 'if': {
          const cond = JSON.stringify(token.condition);
          code.push(`if (__evalCond(${cond})) {`);
          i = this._generateCodeFromTokens(tokens, code, i + 1);
          code.push('}');

          // 处理 elif / else / endif
          while (i < tokens.length) {
            const t = tokens[i];
            if (t.type === 'elif') {
              const elifCond = JSON.stringify(t.condition);
              code.push(`else if (__evalCond(${elifCond})) {`);
              i = this._generateCodeFromTokens(tokens, code, i + 1);
              code.push('}');
            } else if (t.type === 'else') {
              code.push('else {');
              i = this._generateCodeFromTokens(tokens, code, i + 1);
              code.push('}');
            } else if (t.type === 'endif') {
              i++;
              return i;
            } else {
              break;
            }
          }
          break;
        }

        case 'for': {
          const iterable = JSON.stringify(token.iterable);
          const varName = token.variable;
          // 保存旧变量
          code.push(`const __iter = __resolve(${iterable});`);
          code.push(`if (__iter != null && typeof __iter[Symbol.iterator] === 'function') {`);
          code.push(`  let __idx = 0;`);
          code.push(`  for (const __item of __iter) {`);
          // 创建循环上下文
          code.push(`    data['forloop'] = { first: __idx === 0, last: __idx === __iter.length - 1, index: __idx + 1, count: __iter.length };`);
          code.push(`    data[${JSON.stringify(varName)}] = __item;`);
          code.push(`    __idx++;`);

          i = this._generateCodeFromTokens(tokens, code, i + 1);

          code.push(`  }`);
          code.push(`  delete data[${JSON.stringify(varName)}];`);
          code.push(`  delete data['forloop'];`);
          code.push(`}`);
          break;
        }

        case 'endfor':
          // 返回给上层 for 处理
          return i + 1;

        case 'endif':
        case 'else':
        case 'elif':
          // 返回给上层 if 处理
          return i;

        case 'include': {
          const name = JSON.stringify(token.name);
          code.push(`if (engine.templates[${name}]) {`);
          code.push(`  __push(engine.render(engine.templates[${name}], data));`);
          code.push(`} else {`);
          code.push(`  __push("[Missing template: " + ${name} + "]");`);
          code.push(`}`);
          i++;
          break;
        }

        case 'set': {
          const varName = token.variable;
          const expr = JSON.stringify(token.expression);
          code.push(`data[${JSON.stringify(varName)}] = __evalCond(${expr}) || __resolve(${expr});`);
          i++;
          break;
        }

        case 'comment':
          // 注释内容不生成任何代码
          i++;
          break;

        default:
          i++;
          break;
      }
    }

    return i;
  }
}

// ============ 导出 ============

// Node.js
if (typeof module !== 'undefined' && module.exports) {
  module.exports = TemplateEngine;
}

// 浏览器全局
if (typeof window !== 'undefined') {
  window.TemplateEngine = TemplateEngine;
}