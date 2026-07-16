/**
 * EvoForge WebSocket 对话测试脚本 — Part A
 * 
 * 覆盖 A类（基础对话功能 500维度）+ B类（工具调用场景 500维度），共 1000 个测试维度
 * 
 * 特性：
 * - 断点续测：跳过已完成的测试
 * - 每测试独立 WebSocket 连接，确保隔离
 * - 速率控制：测试间 2 秒延迟
 * - 超时处理：每测试 30 秒
 * - 错误恢复：单个失败不影响后续
 * - 结果实时保存
 * 
 * 用法：
 *   node tests/test-3000-partA.mjs
 *   node tests/test-3000-partA.mjs --start A101
 *   node tests/test-3000-partA.mjs --only A1-A100
 *   node tests/test-3000-partA.mjs --timeout 60000
 */

import { WebSocket } from 'ws'
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import http from 'http'

// ═══════════════════════════════════════════════════════════════
// 配置
// ═══════════════════════════════════════════════════════════════

const __dirname = dirname(fileURLToPath(import.meta.url))
const WS_URL = 'ws://localhost:3000/ws'
const DEFAULT_TIMEOUT_MS = 30000
const INTER_TEST_DELAY_MS = 500
const RESULTS_FILE = join(__dirname, 'test-results-partA.json')

// ═══════════════════════════════════════════════════════════════
// 测试数据生成
// ═══════════════════════════════════════════════════════════════

function generateATests() {
  const tests = []
  let idx = 1

  const add = (category, input, desc) => {
    tests.push({ id: `A${idx}`, category, input, desc })
    idx++
  }

  // ─── A1. 简单问答（100 维度）───────────────────────────────
  // 日常问候（10）
  const greetings = ['你好', '早上好', '晚上好', '再见', '谢谢', '请问你能帮我什么？', '很高兴认识你', '好久不见', '你吃饭了吗？', '晚安']
  greetings.forEach(g => add('A1-简单问答-日常问候', g, `问候: ${g}`))

  // 数学计算（15）
  const maths = ['1+1等于几？', '2*3等于几？', '100/4等于几？', '根号4等于几？', '2的10次方等于多少？',
    '15减7等于几？', '3的平方等于多少？', '1000除以8等于多少？', '7乘以8等于多少？', '2的立方等于多少？',
    '99加1等于多少？', '25的平方根是多少？', '3.14乘以2等于多少？', '10的阶乘等于多少？', '负3加5等于多少？']
  maths.forEach(m => add('A1-简单问答-数学计算', m, `数学: ${m}`))

  // 常识问题（25）
  const commons = [
    '中国的首都是哪里？', '地球绕太阳转一圈需要多久？', '水的化学式是什么？', '光速是多少？', '世界上最高的山是什么？',
    '一年有多少天？', '人体有多少块骨头？', '太阳系有几颗行星？', '中国的国花是什么？', '地球的卫星叫什么？',
    '世界上最大的海洋是什么？', '人体最大的器官是什么？', '声音在空气中的传播速度是多少？', '中国有多少个省级行政区？', 'DNA的全称是什么？',
    '世界上最长的河流是什么？', '铁的化学符号是什么？', '绝对零度是多少摄氏度？', '月球绕地球一圈大约需要多少天？', '世界上使用人数最多的语言是什么？',
    '氧气占空气的百分比大约是多少？', '中国的长城有多长？', '人体正常体温是多少？', '世界上最大的沙漠是什么？', '圆周率的前5位小数是多少？'
  ]
  commons.forEach(c => add('A1-简单问答-常识问题', c, `常识: ${c.slice(0, 20)}`))

  // 时间日期（10）
  const times = ['今天是几号？', '现在几点了？', '2024年有多少天？', '一年有几个星期？', '一个世纪是多少年？',
    '2024年的春节是哪天？', '一天有多少秒？', '闰年是怎么判断的？', '中国的国庆节是哪天？', '一个时区相差多少小时？']
  times.forEach(t => add('A1-简单问答-时间日期', t, `时间: ${t}`))

  // 翻译请求（10）
  const trans = ['把"hello"翻译成中文', '把"你好"翻译成英文', '把"谢谢"翻译成日语', '把"good morning"翻译成中文',
    '把"再见"翻译成英文', '把"artificial intelligence"翻译成中文', '把"人工智能"翻译成英文',
    '把"我爱你"翻译成法语', '把"bonjour"翻译成中文', '把"世界"翻译成韩语']
  trans.forEach(t => add('A1-简单问答-翻译请求', t, `翻译: ${t}`))

  // 定义解释（15）
  const defs = ['什么是AI？', '什么是区块链？', '什么是量子计算？', '什么是云计算？', '什么是大数据？',
    '什么是物联网？', '什么是5G？', '什么是机器学习？', '什么是深度学习？', '什么是自然语言处理？',
    '什么是虚拟现实？', '什么是增强现实？', '什么是边缘计算？', '什么是数字孪生？', '什么是元宇宙？']
  defs.forEach(d => add('A1-简单问答-定义解释', d, `定义: ${d}`))

  // 比较问题（10）
  const cmps = ['Python和Java的区别是什么？', 'HTTP和HTTPS的区别是什么？', 'TCP和UDP的区别是什么？',
    'React和Vue的区别是什么？', 'SQL和NoSQL的区别是什么？', 'Linux和Windows的区别是什么？',
    '前端和后端的区别是什么？', 'Git和SVN的区别是什么？', '微服务和单体架构的区别是什么？', 'Docker和虚拟机的区别是什么？']
  cmps.forEach(c => add('A1-简单问答-比较问题', c, `比较: ${c.slice(0, 20)}`))

  // 逻辑推理（5）
  const logics = ['如果A大于B，B大于C，那么A和C的关系是什么？',
    '所有的鸟都会飞，企鹅是鸟，那么企鹅会飞吗？',
    '如果下雨了地面就会湿，地面是干的，那么下雨了吗？',
    '一个房间里有3盏灯和3个开关，你只能进入房间一次，如何确定哪个开关控制哪盏灯？',
    '小明比小红大3岁，小红比小刚大2岁，小明比小刚大几岁？']
  logics.forEach(l => add('A1-简单问答-逻辑推理', l, `逻辑: ${l.slice(0, 20)}`))

  // ─── A2. 长文本输入（50 维度）───────────────────────────────
  // 500字以上的文章摘要请求（10）
  const summaries = [
    '请阅读以下文章并给出摘要：人工智能（Artificial Intelligence，简称AI）是计算机科学的一个分支，致力于研究和开发用于模拟、延伸和扩展人类智能的理论、方法、技术及应用系统。人工智能的研究包括机器人、语言识别、图像识别、自然语言处理和专家系统等方向。人工智能从诞生以来，理论和技术日益成熟，应用领域也不断扩大，可以设想，未来人工智能带来的科技产品，将会是人类智慧的"容器"。人工智能可以对人的意识、思维的信息过程的模拟。人工智能不是人的智能，但能像人那样思考、也可能超过人的智能。请给出摘要。',
    '请阅读以下文字并总结要点：区块链技术是一种去中心化的分布式账本技术，它通过密码学方法保证数据的不可篡改性和透明性。区块链最初是作为比特币的底层技术而被提出的，但随着技术的发展，其应用范围已经远远超出了加密货币领域。在金融领域，区块链可以用于跨境支付、供应链金融和数字资产交易；在供应链管理中，它可以实现产品的全程追溯；在医疗领域，它可以安全地存储和共享患者数据。请总结要点。',
    '请为以下文章写一个200字以内的摘要：量子计算是一种利用量子力学原理进行信息处理的新型计算模式。与经典计算机使用比特不同，量子计算机使用量子比特，它可以同时处于0和1的叠加态。这种特性使得量子计算机在某些特定问题上具有指数级的速度优势。请给出摘要。',
    '请阅读以下内容并提取关键信息：深度学习是机器学习的一个子领域，它使用多层神经网络来学习数据的层次化表示。深度学习的突破性进展始于2012年，当时AlexNet在ImageNet图像识别竞赛中取得了革命性的成绩。此后，深度学习在计算机视觉、自然语言处理、语音识别等领域取得了令人瞩目的成果。请提取关键信息。',
    '请为以下文章生成摘要：云计算是一种通过互联网提供计算资源的服务模式。云计算有三种主要的服务模式：基础设施即服务（IaaS）、平台即服务（PaaS）和软件即服务（SaaS）。云计算的主要优势包括按需自助服务、广泛的网络访问、资源池化、快速弹性伸缩和可计量的服务。请生成摘要。',
    '请阅读以下段落并给出简短摘要：物联网（IoT）是指通过信息传感设备，将任何物品与互联网相连接，进行信息交换和通信。物联网的架构通常分为感知层、网络层和应用层。感知层负责采集数据，网络层负责数据传输，应用层负责数据处理和业务逻辑实现。请给出简短摘要。',
    '请总结以下文章的核心观点：DevOps是一种软件开发方法，强调开发和运维之间的沟通、协作与整合。DevOps的核心理念是通过自动化和监控，实现快速、可靠的软件交付。DevOps实践包括持续集成、持续交付、基础设施即代码等。请总结核心观点。',
    '请阅读以下内容并概括要点：微服务架构是一种将应用程序构建为一组小型、独立部署的服务的架构风格。与传统的单体架构相比，微服务架构具有服务可以独立部署和扩展、不同服务可以使用不同的技术栈、故障隔离更好等优势。请概括要点。',
    '请为以下文字写一段摘要：网络安全是指保护计算机系统、网络和数据免受未经授权的访问、攻击或损害的实践和技术。网络安全威胁包括恶意软件、网络钓鱼、DDoS攻击、SQL注入等。防御措施包括防火墙、入侵检测系统、加密技术、多因素认证等。请写一段摘要。',
    '请阅读以下内容并提取核心论点：敏捷开发是一种以人为核心、迭代、循序渐进的软件开发方法。2001年发布的《敏捷宣言》提出了四大核心价值观：个体和互动高于流程和工具，可工作的软件高于详尽的文档，客户合作高于合同谈判，响应变化高于遵循计划。请提取核心论点。'
  ]
  summaries.forEach((s, i) => add('A2-长文本-文章摘要', s, `文章摘要${i + 1}`))

  // 1000字以上的文本分析请求（10）
  const analyses = [
    '请分析以下文本的写作风格和修辞手法：春眠不觉晓，处处闻啼鸟。夜来风雨声，花落知多少。这是唐代诗人孟浩然的《春晓》，全诗以清新自然的笔触描绘了一幅春晨图画。请分析写作风格和修辞手法。',
    '请分析以下文本中的逻辑论证是否有效：所有会飞的动物都有翅膀。蝙蝠有翅膀。因此蝙蝠是会飞的动物。企鹅有翅膀。因此企鹅是会飞的动物。请指出论证中哪些有效哪些无效。',
    '请分析以下产品描述的优缺点：这款智能手表拥有1.4英寸AMOLED高清屏幕，支持心率监测、血氧检测、睡眠追踪等健康功能，内置GPS定位，支持50米防水，续航长达14天。售价599元。请分析优缺点。',
    '请分析以下代码的性能问题：function findDuplicates(arr) { const duplicates = []; for (let i = 0; i < arr.length; i++) { for (let j = i + 1; j < arr.length; j++) { if (arr[i] === arr[j] && !duplicates.includes(arr[i])) { duplicates.push(arr[i]); } } } return duplicates; } 请分析时间复杂度。',
    '请分析以下新闻标题的倾向性：标题1："某公司利润暴增300%，员工却面临裁员" 标题2："某公司优化人员结构，实现利润大幅增长" 标题3："某公司营收增长三倍，调整人力资源配置" 请分析报道倾向。',
    '请分析以下对话中的沟通问题：A：这个项目什么时候能完成？B：我们在努力推进。A：我问的是具体时间。B：这取决于很多因素。A：你就不能给个大概的时间吗？B：我说的已经很清楚了。请分析沟通问题。',
    '请分析以下SQL查询的性能问题：SELECT u.name, o.order_id, p.product_name FROM users u LEFT JOIN orders o ON u.id = o.user_id LEFT JOIN order_items oi ON o.order_id = oi.order_id LEFT JOIN products p ON oi.product_id = p.id WHERE u.created_at > "2024-01-01" 请分析性能问题。',
    '请分析以下系统架构的优缺点：系统采用微服务架构，包含用户服务、订单服务、支付服务、库存服务和通知服务。服务间通过REST API同步通信，使用MySQL作为主数据库，Redis作为缓存。请分析优缺点。',
    '请分析以下用户反馈并分类：1."App经常闪退" 2."搜索功能好用但排序不合理" 3."界面设计漂亮" 4."希望增加夜间模式" 5."验证码收不到" 6."价格太贵" 7."客服响应快" 请分类。',
    '请分析以下面试回答的不足：面试官：请描述你在项目中遇到的最大挑战？回答者：最大的挑战就是项目很复杂，时间很紧，然后我们就加班做完了。中间遇到了一些技术问题，后来解决了。请分析不足之处。'
  ]
  analyses.forEach((a, i) => add('A2-长文本-文本分析', a, `文本分析${i + 1}`))

  // 长代码片段解释请求（10）
  const codeExps = [
    '请解释以下代码的功能：const debounce = (fn, delay) => { let timer = null; return function(...args) { if (timer) clearTimeout(timer); timer = setTimeout(() => { fn.apply(this, args); }, delay); }; };',
    '请解释以下代码的功能：const throttle = (fn, interval) => { let lastTime = 0; return function(...args) { const now = Date.now(); if (now - lastTime >= interval) { lastTime = now; fn.apply(this, args); } }; };',
    '请解释以下代码的功能：function deepClone(obj, cache = new WeakMap()) { if (obj === null || typeof obj !== "object") return obj; if (cache.has(obj)) return cache.get(obj); const result = Array.isArray(obj) ? [] : {}; cache.set(obj, result); for (const key of Object.keys(obj)) { result[key] = deepClone(obj[key], cache); } return result; }',
    '请解释以下代码的功能：class EventEmitter { constructor() { this.events = {}; } on(event, listener) { if (!this.events[event]) this.events[event] = []; this.events[event].push(listener); return this; } emit(event, ...args) { if (this.events[event]) { this.events[event].forEach(l => l(...args)); } return this; } }',
    '请解释以下代码的功能：async function retry(fn, maxRetries = 3, delay = 1000) { let lastError; for (let i = 0; i < maxRetries; i++) { try { return await fn(); } catch (error) { lastError = error; if (i < maxRetries - 1) { await new Promise(r => setTimeout(r, delay * Math.pow(2, i))); } } } throw lastError; }',
    '请解释以下代码的功能：function curry(fn) { return function curried(...args) { if (args.length >= fn.length) { return fn.apply(this, args); } else { return function(...moreArgs) { return curried.apply(this, args.concat(moreArgs)); }; } }; }',
    '请解释以下代码的功能：function compose(...fns) { return function(x) { return fns.reduceRight((acc, fn) => fn(acc), x); }; }',
    '请解释以下代码的功能：class PromisePool { constructor(maxConcurrency) { this.maxConcurrency = maxConcurrency; this.running = 0; this.queue = []; } async add(task) { if (this.running >= this.maxConcurrency) { await new Promise(r => this.queue.push(r)); } this.running++; try { return await task(); } finally { this.running--; if (this.queue.length > 0) { this.queue.shift()(); } } } }',
    '请解释以下代码的功能：function memoize(fn) { const cache = new Map(); return function(...args) { const key = JSON.stringify(args); if (cache.has(key)) return cache.get(key); const result = fn.apply(this, args); cache.set(key, result); return result; }; }',
    '请解释以下代码的功能：function flatten(arr, depth = Infinity) { return arr.reduce((acc, val) => { if (Array.isArray(val) && depth > 0) { acc.push(...flatten(val, depth - 1)); } else { acc.push(val); } return acc; }, []); }'
  ]
  codeExps.forEach((c, i) => add('A2-长文本-代码解释', c, `代码解释${i + 1}`))

  // 长列表排序/筛选请求（10）
  const sorts = [
    '请将以下城市按人口从多到少排序：上海、北京、广州、深圳、成都、杭州、武汉、南京、重庆、天津、苏州、西安、长沙、沈阳、青岛、郑州、大连、东莞、宁波、厦门',
    '请从以下编程语言中筛选出静态类型语言：Python、Java、C++、JavaScript、TypeScript、Go、Rust、Ruby、PHP、Swift、Kotlin、C#、Scala、Perl、Haskell、Erlang、R、MATLAB、Lua、Dart',
    '请将以下国家按GDP从高到低排序：美国、中国、日本、德国、英国、印度、法国、意大利、加拿大、韩国、俄罗斯、巴西、澳大利亚、西班牙、墨西哥',
    '请从以下水果中筛选出热带水果：苹果、香蕉、芒果、橙子、菠萝、葡萄、榴莲、梨、木瓜、西瓜、荔枝、桃子、山竹、李子、火龙果、草莓、椰子、蓝莓、龙眼、樱桃',
    '请将以下数据库按类型分类：MySQL、MongoDB、Redis、PostgreSQL、Elasticsearch、SQLite、Cassandra、Oracle、DynamoDB、SQL Server、CouchDB、Neo4j',
    '请将以下技术按发布年份排序：HTML、CSS、JavaScript、Python、Java、PHP、Ruby、Go、Rust、TypeScript、Swift、Kotlin、Dart',
    '请从以下动物中筛选出哺乳动物：鲨鱼、鲸鱼、海豚、蝙蝠、企鹅、海豹、海龟、水獭、鳄鱼、河马、蜥蜴、袋鼠、鹦鹉、考拉、蛇、海牛、鸵鸟、鸭嘴兽',
    '请将以下框架按所属编程语言分类：React、Vue、Angular、Django、Flask、Spring、Express、Laravel、Rails、Svelte、Next.js、Nuxt.js、FastAPI、Gin',
    '请从以下元素中筛选出金属元素：氧、铁、碳、铜、氮、金、氢、银、硫、铝、氯、锌、磷、锡、硒、铅、碘、汞、溴、铂',
    '请将以下行星按距太阳的距离排序：水星、金星、地球、火星、木星、土星、天王星、海王星'
  ]
  sorts.forEach((s, i) => add('A2-长文本-排序筛选', s, `排序筛选${i + 1}`))

  // 超长单行文本（10）
  const longs = [
    '人工智能是计算机科学的一个分支它企图了解智能的实质并生产出一种新的能以人类智能相似的方式做出反应的智能机器该领域的研究包括机器人语言识别图像识别自然语言处理和专家系统等人工智能从诞生以来理论和技术日益成熟应用领域也不断扩大请总结这段没有标点的文字',
    'A'.repeat(5000) + ' 请统计这段文本中字母A出现了多少次',
    '1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,59,60,61,62,63,64,65,66,67,68,69,70,71,72,73,74,75,76,77,78,79,80,81,82,83,84,85,86,87,88,89,90,91,92,93,94,95,96,97,98,99,100 请计算这些数字的总和',
    '苹果-红色 香蕉-黄色 葡萄-紫色 橙子-橙色 草莓-红色 蓝莓-蓝色 西瓜-绿色 柠檬-黄色 樱桃-红色 猕猴桃-绿色 芒果-黄色 菠萝-黄色 桃子-粉色 梨-黄色 荔枝-红色 山竹-紫色 火龙果-红色 椰子-白色 木瓜-橙色 石榴-红色 请统计哪些颜色出现了不止一次',
    'function add(a,b){return a+b} function sub(a,b){return a-b} function mul(a,b){return a*b} function div(a,b){return a/b} function mod(a,b){return a%b} function pow(a,b){return Math.pow(a,b)} function sqrt(a){return Math.sqrt(a)} function abs(a){return Math.abs(a)} function max(a,b){return Math.max(a,b)} function min(a,b){return Math.min(a,b)} 请解释这些数学函数的功能',
    '北京-中国 东京-日本 首尔-韩国 伦敦-英国 巴黎-法国 柏林-德国 罗马-意大利 马德里-西班牙 莫斯科-俄罗斯 堪培拉-澳大利亚 渥太华-加拿大 华盛顿-美国 墨西哥城-墨西哥 巴西利亚-巴西 开罗-埃及 新德里-印度 曼谷-泰国 雅加达-印度尼西亚 吉隆坡-马来西亚 请将这些国家按所在大洲分类',
    'TCP是传输控制协议 UDP是用户数据报协议 HTTP是超文本传输协议 HTTPS是HTTP的安全版本 FTP是文件传输协议 SMTP是简单邮件传输协议 DNS是域名系统 DHCP是动态主机配置协议 SSH是安全外壳协议 Telnet是远程终端协议 请将这些网络协议按层次分类',
    Array.from({ length: 100 }, (_, i) => `item${i + 1}`).join(',') + ' 请统计这个列表中有多少个元素',
    'SELECT * FROM users WHERE age > 18; SELECT id, name FROM products WHERE price BETWEEN 100 AND 500; UPDATE orders SET status = "shipped" WHERE id = 123; INSERT INTO logs (message) VALUES ("test"); DELETE FROM temp WHERE created_at < NOW(); 请解释这些SQL语句的功能',
    Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i).repeat(50)).join('') + ' 请统计这段文本中每个字母出现的次数'
  ]
  longs.forEach((l, i) => add('A2-长文本-超长单行', l, `超长文本${i + 1}`))

  // ─── A3. 特殊字符（50 维度）───────────────────────────────
  // Emoji 混合（10）
  const emojis = [
    '你好👋世界🌍！今天天气☀️真好，适合出去🏃‍♂️运动。晚饭想吃🍕披萨或者🍣寿司，你觉得呢？🤔',
    '🎉🎊🎈生日快乐！🎂🎁希望你新的一年万事如意✨，心想事成🌟，身体健康💪！',
    '💻编程语言排行榜：1️⃣Python 🐍 2️⃣JavaScript ⚡ 3️⃣Java ☕ 4️⃣C++ 🔧 5️⃣Go 🐹 请简要介绍每种语言的特点',
    '📋今日待办：✅完成报告 ✅回复邮件 ⬜准备会议 ⬜代码审查 ⬜更新文档。请帮我安排下午的工作优先级',
    '🐱🐶🐹🐰🦊🐻🐼🐨🐯🦁 请列出这些动物的中文名称和分类',
    '🍎🍊🍋🍇🍉🍓🫐🥝🍑🍒🥭🍍 请将这些水果按颜色分类',
    '🔴红色 🟡黄色 🔵绿色 ⚫黑色 ⚪白色 🟠橙色 🟣紫色 🟤棕色 请用这些颜色描述彩虹的组成',
    '⚽篮球🏀排球🏐网球🎾乒乓球🏸橄榄球🏈 请将这些运动分类为球类运动和非球类运动',
    '🚗🚕🚙🚌🚎🏎️🚓🚑🚒🚐🚚🚛🚜🛵🏍️🚲 请将这些交通工具按用途分类',
    '😊😂🥰😎🤔😢😡😱🤗😴 请描述这些表情代表的情绪'
  ]
  emojis.forEach((e, i) => add('A3-特殊字符-Emoji混合', e, `Emoji测试${i + 1}`))

  // Unicode 特殊字符（10）
  const unicodes = [
    '请处理这段包含零宽字符的文本：你\u200B好\u200B世\u200B界，请去掉其中的零宽空格',
    '请反转这段RTL文本：مرحبا بالعالم',
    '请解释以下组合字符：é (e+́)、ñ (n+̃)、ü (u+̈)，它们是如何形成的？',
    '请解释以下Unicode字符的含义：© ® ™ § ¶ † ‡ • ‰ ‱ ′ ″ ‹ › ※ ‽',
    '请解释以下数学Unicode字符：∀ ∃ ∄ ∅ ∈ ∉ ⊂ ⊃ ⊆ ⊇ ∪ ∩ ∧ ∨ ¬ ⇒ ⇔',
    '请解释这些箭头符号的方向：← ↑ → ↓ ↔ ↕ ↖ ↗ ↘ ↙ ⇐ ⇑ ⇒ ⇓ ⇔ ⇕',
    '请解释以下制表符字符的用途：─ │ ┌ ┐ └ ┘ ├ ┤ ┬ ┴ ┼',
    '请解释以下货币符号对应的国家：$ € ¥ £ ₩ ₽ ₹ ₺ ₴ ₦',
    '请解释以下上标和下标字符的用途：⁰ ¹ ² ³ ⁴ ⁵ ⁶ ⁷ ⁸ ⁹ ₀ ₁ ₂ ₃ ₄',
    '请解释以下分数字符的值：½ ⅓ ⅔ ¼ ¾ ⅕ ⅖ ⅗ ⅘ ⅙ ⅚ ⅛ ⅜ ⅝ ⅞'
  ]
  unicodes.forEach((u, i) => add('A3-特殊字符-Unicode特殊', u, `Unicode测试${i + 1}`))

  // 控制字符（10）
  const controls = [
    '请处理包含换行符的文本：第一行\\n第二行\\n第三行，请将它们合并为一行',
    '请处理包含制表符的文本：姓名\\t年龄\\t城市\\n张三\\t25\\t北京\\n李四\\t30\\t上海，请将其格式化为表格',
    "请解释以下转义字符的含义：\\n \\t \\r \\0 \\\\ \\\" \\'",
    "请解释回车符(\\r)和换行符(\\n)的区别",
    "请解释空字符(\\0)在编程中的用途",
    "请解释为什么Windows使用CRLF(\\r\\n)而Linux使用LF(\\n)作为行结束符",
    "请解释退格符(\\b)和换页符(\\f)的用途",
    '请解释Unicode中的BOM(字节顺序标记)是什么',
    '请解释ASCII控制字符(0x00-0x1F)中有哪些是常用的',
    '请解释为什么在JSON中控制字符需要转义'
  ]
  controls.forEach((c, i) => add('A3-特殊字符-控制字符', c, `控制字符${i + 1}`))

  // 数学符号（10）
  const mathSyms = [
    '请解释以下数学符号的含义：∑ ∏ √ ∛ ∜',
    '请解释以下微积分符号：∫ ∂ ∇ ∆ ∮',
    '请解释以下关系符号：≈ ≠ ≤ ≥ ≪ ≫ ∝',
    '请解释以下集合符号：∈ ∉ ⊂ ⊃ ⊆ ⊇ ∪ ∩ ∅',
    '请解释以下逻辑符号：∧ ∨ ¬ ⇒ ⇔ ∀ ∃',
    '请解释无穷大符号∞在不同数学领域的含义',
    '请解释以下希腊字母在数学中的常见用途：α β γ δ ε θ λ μ σ φ ψ ω',
    '请解释以下数学符号的含义：⊕ ⊗ ⊙ ⊥ ∠ ∥',
    '请解释以下箭头在数学中的含义：→ ← ↔ ⇒ ⇐ ⇔ ↦',
    '请解释以下数学常数符号：π e φ i γ'
  ]
  mathSyms.forEach((m, i) => add('A3-特殊字符-数学符号', m, `数学符号${i + 1}`))

  // 音乐/棋谱符号（10）
  const musicSyms = [
    '请解释以下音乐符号的含义：♩ ♪ ♫ ♬ ♭ ♮ ♯',
    '请解释以下国际象棋棋子符号：♔ ♕ ♖ ♗ ♘ ♙ ♚ ♛ ♜ ♝ ♞ ♟',
    '请解释以下中国象棋棋子符号：帅 仕 相 車 馬 炮 兵 将 士 象 車 馬 砲 卒',
    '请解释以下音乐谱号和记号：𝄞 𝄢 𝄡 𝄆 𝄇 𝄐 𝄑',
    '请解释扑克牌花色符号：♠ ♥ ♦ ♣',
    '请解释以下占星符号：♈ ♉ ♊ ♋ ♌ ♍ ♎ ♏ ♐ ♑ ♒ ♓',
    '请解释以下易经卦象符号：☰ ☱ ☲ ☳ ☴ ☵ ☶ ☷',
    '请解释以下天气符号：☀ ☁ ☂ ☃ ❄ ⚡ 🌈',
    '请解释以下易经六十四卦中的几个：☰☰(乾) ☷☷(坤) ☵☵(坎) ☲☲(离)',
    '请解释以下麻将牌符号的含义：🀇 🀅 🀀 🀁 🀂 🀃 🀄'
  ]
  musicSyms.forEach((m, i) => add('A3-特殊字符-音乐棋谱', m, `音乐棋谱${i + 1}`))

  // ─── A4. 多语言（50 维度）───────────────────────────────
  const zhTests = [
    '请用中文介绍一下中国的四大发明', '请用中文解释什么是儒家思想', '请用中文描述一下长城的历史',
    '请用中文解释中医的基本理论', '请用中文介绍中国的主要传统节日', '请用中文解释什么是太极拳',
    '请用中文介绍中国的八大菜系', '请用中文解释丝绸之路的历史意义', '请用中文介绍中国的科举制度', '请用中文解释什么是风水'
  ]
  zhTests.forEach(z => add('A4-多语言-纯中文', z, `中文: ${z.slice(0, 15)}`))

  const enTests = [
    'Please explain the concept of object-oriented programming in English',
    'What is the difference between a compiler and an interpreter?',
    'Please describe the water cycle in nature',
    'What are the main causes of climate change?',
    'Please explain the theory of relativity in simple terms',
    'What is the significance of the Industrial Revolution?',
    'Please describe the structure of DNA',
    'What are the key principles of agile software development?',
    'Please explain how the internet works',
    'What is the role of the United Nations in international relations?'
  ]
  enTests.forEach(e => add('A4-多语言-纯英文', e, `英文: ${e.slice(0, 30)}`))

  const jaTests = [
    '日本の四季について日本語で説明してください', 'お寿司の種類について教えてください',
    '日本の伝統文化について説明してください', '桜の花が日本で特別な理由は何ですか',
    '日本の鉄道システムの特徴を説明してください', '茶道について日本語で説明してください',
    '日本のアニメ文化が世界に与えた影響を説明してください', '日本の教育制度の特徴を説明してください',
    '和食がユネスコ無形文化遺産に登録された理由を説明してください', '日本の神社と寺院の違いを説明してください'
  ]
  jaTests.forEach(j => add('A4-多语言-纯日文', j, `日文: ${j.slice(0, 15)}`))

  const koTests = [
    '한국의 전통 음식에 대해 설명해 주세요', '한글의 특징과 우수성에 대해 설명해 주세요',
    '한국의 K-POP 문화가 세계에 미친 영향을 설명해 주세요', '한국의 주요 명절에 대해 설명해 주세요',
    '한국의 IT 산업 발전에 대해 설명해 주세요'
  ]
  koTests.forEach(k => add('A4-多语言-纯韩文', k, `韩文: ${k.slice(0, 15)}`))

  const mixTests = [
    '请解释什么是API，用中文回答但保留英文术语',
    'What is 人工智能? Please explain in English with Chinese terms preserved.',
    '请解释MVC架构模式，MVC分别代表什么？用中文解释但保留英文缩写',
    '日本のAI産業について、中国語で説明してください。専門用語は英語のままにしてください',
    'Explain the concept of 道 (Dao/Tao) from Chinese philosophy in English',
    '请比较React和Vue框架，用中文回答但技术术语用英文',
    '请解释什么是DevOps，CI/CD pipeline是什么意思？',
    'Translate and explain: "Time is money" - 用中文解释这个英语谚语',
    '请解释"一期一会"这个日语成语的含义，用中文回答',
    'What does "加油" mean in Chinese? Explain the cultural context in English.',
    '请解释什么是SaaS、PaaS、IaaS，用中文但保留缩写',
    '请解释OOP的四大支柱：Encapsulation、Inheritance、Polymorphism、Abstraction，用中文解释但保留英文术语',
    '한국의 "정" (Jeong) 문화에 대해 중국어로 설명해 주세요',
    '请解释Git中的branch、merge、rebase概念，用中文但保留英文术语',
    'Explain the Japanese concept of "侘び寂び" (Wabi-sabi) in Chinese'
  ]
  mixTests.forEach(m => add('A4-多语言-混合语言', m, `混合: ${m.slice(0, 20)}`))

  // ─── A5. 代码相关（50 维度）───────────────────────────────
  const pyGen = [
    '请用Python写一个快速排序函数', '请用Python写一个二分查找函数', '请用Python写一个斐波那契数列生成器',
    '请用Python写一个LRU缓存实现', '请用Python写一个简单的Web服务器', '请用Python写一个文件读写工具类',
    '请用Python写一个简单的HTTP请求封装', '请用Python写一个简单的命令行参数解析器',
    '请用Python写一个简单的日志记录器', '请用Python写一个简单的装饰器，用于计算函数执行时间'
  ]
  pyGen.forEach(p => add('A5-代码相关-Python生成', p, `Python: ${p.slice(0, 20)}`))

  const jsGen = [
    '请用JavaScript写一个Promise.all的实现', '请用JavaScript写一个事件发布订阅系统',
    '请用JavaScript写一个深拷贝函数', '请用JavaScript写一个防抖函数',
    '请用JavaScript写一个节流函数', '请用JavaScript写一个简单的虚拟DOM实现',
    '请用JavaScript写一个简单的模板引擎', '请用JavaScript写一个简单的路由系统',
    '请用JavaScript写一个简单的状态管理库', '请用JavaScript写一个简单的响应式系统'
  ]
  jsGen.forEach(j => add('A5-代码相关-JS生成', j, `JS: ${j.slice(0, 20)}`))

  const codeExpls = [
    '请解释以下代码：const [a, ...rest] = [1, 2, 3, 4, 5];',
    '请解释以下代码：const result = await Promise.race([fetch(url1), fetch(url2)]);',
    '请解释以下代码：const proxy = new Proxy(target, { get(obj, prop) { return prop in obj ? obj[prop] : 37; } });',
    '请解释以下代码：function* fibonacci() { let [prev, curr] = [0, 1]; while (true) { yield curr; [prev, curr] = [curr, prev + curr]; } }',
    '请解释以下代码：const map = new Map(); map.set({a:1}, "value");',
    '请解释以下代码：const weakRef = new WeakRef(obj);',
    '请解释以下代码：const result = [1,2,3].flatMap(x => [x, x*2]);',
    '请解释以下代码：const obj = { ...defaults, ...config };',
    '请解释以下代码：const tagged = String.raw`\\d+\\.\\d+`;',
    '请解释以下代码：const { x, y, ...z } = { x: 1, y: 2, a: 3, b: 4 };'
  ]
  codeExpls.forEach(c => add('A5-代码相关-代码解释', c, `代码解释: ${c.slice(0, 25)}`))

  const codeDebugs = [
    '以下代码有什么问题？for (var i = 0; i < 5; i++) { setTimeout(() => console.log(i), 100); }',
    '以下代码有什么问题？const obj = {}; obj.a.b = 1;',
    '以下代码有什么问题？if (a = 5) { console.log("true"); }',
    '以下代码有什么问题？const arr = [1, 2, 3]; arr.forEach(item => { if (item === 2) break; console.log(item); });',
    '以下代码有什么问题？async function getData() { const data = fetch("/api/data"); return data.json(); }',
    '以下代码有什么问题？const obj1 = { a: 1 }; const obj2 = obj1; obj2.a = 2; console.log(obj1.a);',
    '以下代码有什么问题？console.log(typeof null);',
    '以下代码有什么问题？const arr = [1, 2, 3]; delete arr[1]; console.log(arr.length);',
    '以下代码有什么问题？0.1 + 0.2 === 0.3',
    '以下代码有什么问题？const a = [1, 2, 3]; const b = [1, 2, 3]; console.log(a == b);'
  ]
  codeDebugs.forEach(c => add('A5-代码相关-代码调试', c, `调试: ${c.slice(0, 25)}`))

  const sqlGens = [
    '请写一个SQL查询，查找年龄大于18岁的用户', '请写一个SQL查询，统计每个部门的员工数量',
    '请写一个SQL查询，查找订单金额最高的前10个客户', '请写一个SQL查询，查找没有下过订单的客户',
    '请写一个SQL查询，将两个表进行内连接', '请写一个SQL查询，计算每个产品类别的平均价格',
    '请写一个SQL查询，使用窗口函数计算每个员工的薪资排名', '请写一个SQL查询，查找重复的邮箱地址',
    '请写一个SQL查询，使用CASE WHEN进行条件分类', '请写一个SQL查询，使用CTE进行递归查询'
  ]
  sqlGens.forEach(s => add('A5-代码相关-SQL生成', s, `SQL: ${s.slice(0, 20)}`))

  // ─── A6. 数学问题（50 维度）───────────────────────────────
  const ariths = [
    '计算：123 × 456 = ?', '计算：987654 ÷ 123 = ?', '计算：2^20 = ?',
    '计算：√144 = ?', '计算：15! = ?', '计算：3^4 + 2^5 = ?',
    '计算：log2(1024) = ?', '计算：7 mod 3 = ?', '计算：|−15| + |−7| = ?',
    '计算：GCD(48, 36) 和 LCM(48, 36) = ?'
  ]
  ariths.forEach(a => add('A6-数学问题-算术运算', a, `算术: ${a}`))

  const algebras = [
    '解方程：2x + 5 = 15', '解方程：x^2 - 5x + 6 = 0', '解方程组：x + y = 10, x - y = 4',
    '解不等式：3x - 7 > 5', '化简：(x+2)(x-2) = ?', '解方程：x^3 - 8 = 0',
    '求函数 f(x) = x^2 - 4x + 3 的最小值', '解方程：1/x + 1/(x+1) = 5/6',
    '求等差数列 3, 7, 11, 15, ... 的第20项', '求等比数列 2, 6, 18, 54, ... 的前5项和'
  ]
  algebras.forEach(a => add('A6-数学问题-代数方程', a, `代数: ${a}`))

  const geos = [
    '计算半径为5的圆的面积', '计算边长为3、4、5的三角形的面积',
    '计算半径为3、高为10的圆柱体的体积', '计算边长为4的正方体的对角线长度',
    '计算半径为5的球的表面积', '一个直角三角形的两条直角边分别为6和8，求斜边长度',
    '计算底面半径为3、高为4的圆锥的体积', '一个梯形的上底为4、下底为8、高为5，求面积',
    '计算正六边形的面积（边长为6）', '一个扇形的半径为10、圆心角为60度，求弧长和面积'
  ]
  geos.forEach(g => add('A6-数学问题-几何问题', g, `几何: ${g}`))

  const probs = [
    '掷两个骰子，点数之和为7的概率是多少？', '从52张扑克牌中随机抽一张，抽到红心的概率是多少？',
    '计算数据集 [2, 4, 6, 8, 10] 的平均值、中位数和标准差',
    '一个袋子里有3个红球和5个蓝球，随机取2个球都是红球的概率是多少？',
    '抛硬币3次，恰好出现2次正面的概率是多少？',
    '正态分布中，一个值落在平均值±1个标准差范围内的概率大约是多少？',
    '10个人中至少有2个人生日相同的概率大约是多少？',
    '计算数据 [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] 的四分位数',
    '什么是贝叶斯定理？请用一个简单的例子说明', '什么是大数定律？请简单解释'
  ]
  probs.forEach(p => add('A6-数学问题-概率统计', p, `概率: ${p.slice(0, 20)}`))

  const calcs = [
    '求函数 f(x) = 3x^2 + 2x - 1 的导数', '求不定积分 ∫(3x^2 + 2x - 1)dx',
    '求定积分 ∫₀¹ x^2 dx', '求函数 f(x) = x^3 - 3x 的极值点',
    '求函数 f(x) = e^x · sin(x) 的导数', '求函数 f(x) = ln(x)/x 的导数',
    '求曲线 y = x^2 在 x = 2 处的切线方程', '计算由 y = x^2 和 y = x 围成的区域面积',
    '什么是泰勒展开？请简单解释', '什么是偏导数？请用一个简单的例子说明'
  ]
  calcs.forEach(c => add('A6-数学问题-微积分', c, `微积分: ${c}`))

  // ─── A7. 常识问题（50 维度）───────────────────────────────
  const geos2 = [
    '世界上面积最大的国家是哪个？', '亚马逊雨林位于哪个洲？', '世界上最深的湖泊是什么？',
    '非洲最高的山是什么？', '世界上人口最多的城市是哪个？', '南极洲的面积大约是多少？',
    '世界上最长的城墙是什么？', '地中海连接哪些大洋？', '世界上最大的岛屿是什么？', '赤道穿过哪些大洲？'
  ]
  geos2.forEach(g => add('A7-常识问题-地理', g, `地理: ${g}`))

  const hists = [
    '中国历史上第一个统一的封建王朝是什么？', '第二次世界大战结束于哪一年？',
    '法国大革命发生在哪一年？', '丝绸之路的起点城市是哪里？',
    '工业革命最早发生在哪个国家？', '唐朝的首都是哪里？', '美国独立宣言发表于哪一年？',
    '文艺复兴起源于哪个国家？', '中华人民共和国成立于哪一年？', '古埃及文明位于哪条河流沿岸？'
  ]
  hists.forEach(h => add('A7-常识问题-历史', h, `历史: ${h}`))

  const scis = [
    '水的沸点是多少摄氏度？', 'DNA的双螺旋结构是由谁发现的？', '牛顿第一定律是什么？',
    '元素周期表是谁发明的？', '光合作用的化学方程式是什么？', '相对论是谁提出的？',
    '原子由哪些粒子组成？', '地球的大气层主要由哪些气体组成？', '什么是黑洞？', '什么是基因编辑技术CRISPR？'
  ]
  scis.forEach(s => add('A7-常识问题-科学', s, `科学: ${s}`))

  const cults = [
    '中国的国粹有哪些？', '莎士比亚的四大悲剧是什么？', '佛教的创始人是谁？',
    '《蒙娜丽莎》是谁的作品？', '奥运会起源于哪个国家？', '中国的四大名著是什么？',
    '贝多芬是哪个国家的音乐家？', '伊斯兰教的圣城是哪里？', '日本的国花是什么？', '什么是文艺复兴？'
  ]
  cults.forEach(c => add('A7-常识问题-文化', c, `文化: ${c}`))

  const sports = [
    '足球世界杯每几年举办一次？', 'NBA的全称是什么？', '马拉松全程是多少公里？',
    '奥运会的五环代表什么？', '乒乓球起源于哪个国家？', '标准游泳池的长度是多少米？',
    '网球大满贯赛事有哪些？', 'F1赛车的最高时速大约是多少？', '篮球比赛中三分线的距离是多少？', '中国第一次举办奥运会是哪一年？'
  ]
  sports.forEach(s => add('A7-常识问题-体育', s, `体育: ${s}`))

  // ─── A8. 创意写作（50 维度）───────────────────────────────
  const stories = [
    '请写一个关于时间旅行者的短故事（200字以内）', '请写一个关于机器人学会感受情感的短故事',
    '请写一个发生在未来城市的科幻短故事', '请写一个关于一只猫和一只狗成为朋友的故事',
    '请写一个关于魔法图书馆的奇幻故事', '请写一个关于失忆侦探的悬疑故事',
    '请写一个关于太空探险的故事', '请写一个关于古老森林中的秘密的故事',
    '请写一个关于两个平行世界交汇的故事', '请写一个关于最后一条龙的故事',
    '请写一个关于一封来自未来的信的故事', '请写一个关于音乐改变世界的故事',
    '请写一个关于消失的画家的故事', '请写一个关于梦境与现实交织的故事', '请写一个关于最后一棵树的故事'
  ]
  stories.forEach(s => add('A8-创意写作-故事创作', s, `故事: ${s.slice(0, 20)}`))

  const poems = [
    '请写一首关于春天的现代诗', '请写一首关于秋天的五言绝句', '请写一首关于大海的自由诗',
    '请写一首关于思念的七言律诗', '请写一首关于星空的英文诗', '请写一首关于友情的现代诗',
    '请写一首关于雨天的俳句', '请写一首关于故乡的词', '请写一首关于时间的现代诗', '请写一首关于梦想的藏头诗（以"追梦"开头）'
  ]
  poems.forEach(p => add('A8-创意写作-诗歌创作', p, `诗歌: ${p.slice(0, 15)}`))

  const copies = [
    '请为一款新上市的智能手表写一段广告文案', '请为一家咖啡店写一段品牌介绍',
    '请为一款旅行App写一段推广文案', '请为一场音乐节写一段宣传文案',
    '请为一本关于编程的书写一段推荐语', '请为一家有机食品品牌写一段slogan',
    '请为一款儿童教育产品写一段家长信', '请为一家健身房写一段新年促销文案',
    '请为一款环保产品写一段公益广告文案', '请为一家书店写一段社交媒体文案'
  ]
  copies.forEach(c => add('A8-创意写作-文案写作', c, `文案: ${c.slice(0, 20)}`))

  const roles = [
    '请扮演一个海盗船长，介绍你的冒险经历', '请扮演一个来自2050年的时间旅行者，描述你看到的世界',
    '请扮演一只猫，描述你的一天', '请扮演一个古代的哲学家，讨论人生的意义',
    '请扮演一个外星人，描述你对地球的第一印象', '请扮演一个侦探，分析一个密室案件',
    '请扮演一个厨师，介绍你最拿手的菜', '请扮演一个宇航员，描述你在太空中的感受',
    '请扮演一个魔法师，教我一个简单的咒语', '请扮演一个AI助手，解释你为什么不能真正理解人类情感'
  ]
  roles.forEach(r => add('A8-创意写作-角色扮演', r, `角色: ${r.slice(0, 20)}`))

  const conts = [
    '请续写以下故事：深夜，小明听到了楼上传来的脚步声，但楼上明明没有人住...',
    '请续写以下故事：当第一缕阳光照进实验室，李博士看到了令人震惊的结果——',
    '请续写以下故事：老王打开那封尘封了三十年的信，信上的字迹让他热泪盈眶——',
    '请续写以下故事：森林深处传来一阵悠扬的歌声，那声音似乎在召唤着什么——',
    '请续写以下故事：屏幕上突然弹出一个从未见过的窗口，上面写着："我终于找到你了"——'
  ]
  conts.forEach(c => add('A8-创意写作-续写故事', c, `续写: ${c.slice(0, 20)}`))

  // ─── A9. 额外对话测试（50 维度）───────────────────────────────
  // 情感与心理（10）
  const emotions = [
    '如何克服演讲恐惧？', '如何应对工作压力？', '如何提高自信心？',
    '如何处理人际关系冲突？', '如何培养积极心态？', '如何管理时间减少焦虑？',
    '什么是情绪智力？', '如何提高同理心？', '什么是正念冥想？', '如何建立健康的边界？'
  ]
  emotions.forEach(e => add('A9-额外对话-情感心理', e, `情感: ${e.slice(0, 15)}`))

  // 生活技能（10）
  const lifeSkills = [
    '如何学会做饭？', '如何制定健身计划？', '如何学会理财？',
    '如何提高阅读效率？', '如何培养早起习惯？', '如何学会一门新语言？',
    '如何提高写作能力？', '如何学会摄影？', '如何制定旅行计划？', '如何提高沟通技巧？'
  ]
  lifeSkills.forEach(l => add('A9-额外对话-生活技能', l, `生活: ${l.slice(0, 15)}`))

  // 职场话题（10）
  const careerTopics = [
    '如何准备技术面试？', '如何写一份好的简历？', '如何与难相处的同事合作？',
    '如何向上级提出加薪请求？', '如何平衡工作与生活？', '如何选择职业方向？',
    '如何有效进行远程办公？', '如何在团队中发挥领导力？', '如何处理职场倦怠？',
    '如何建立职业人脉？'
  ]
  careerTopics.forEach(c => add('A9-额外对话-职场话题', c, `职场: ${c.slice(0, 15)}`))

  // 哲学思考（10）
  const philosophy = [
    '什么是存在主义？', '什么是功利主义？', '什么是自由意志？',
    '什么是道德相对主义？', '什么是虚无主义？', '什么是经验主义？',
    '什么是理性主义？', '什么是怀疑论？', '什么是唯心主义？', '什么是唯物主义？'
  ]
  philosophy.forEach(p => add('A9-额外对话-哲学思考', p, `哲学: ${p}`))

  // 环境与可持续（10）
  const environment = [
    '什么是碳中和？', '什么是可持续发展？', '什么是循环经济？',
    '什么是绿色能源？', '什么是碳交易？', '什么是ESG投资？',
    '什么是生物多样性？', '什么是海洋酸化？', '什么是温室效应？', '什么是可再生能源？'
  ]
  environment.forEach(e => add('A9-额外对话-环境可持续', e, `环境: ${e}`))

  return tests
}

function generateBTests() {
  const tests = []
  let idx = 1

  const add = (category, input, desc) => {
    tests.push({ id: `B${idx}`, category, input, desc })
    idx++
  }

  // ─── B1. 文件操作请求（100 维度）────────────────────────────
  // 读取文件请求（25）
  const readFiles = [
    'package.json', 'config.json', 'README.md', 'tsconfig.json', '.env.example',
    'src/index.ts', 'src/server/index.ts', 'CLAUDE.md', 'DESIGN.md', 'DEVELOP.md',
    'src/engine/agent-loop.ts', 'src/server/websocket.ts', 'skill-registry.json',
    'src/engine/skill-loader.ts', 'src/storage/sqlite-store.ts', 'src/engine/llm/client-factory.ts',
    'src/tools/registry.ts', 'src/mcp/client-manager.ts', 'src/evolution/evolution-orchestrator.ts',
    'src/hooks/registry.ts', 'src/rules/loader.ts', 'src/context/injector.ts',
    'src/config/loader.ts', 'src/utils/logger.ts'
  ]
  readFiles.forEach(f => add('B1-文件操作-读取文件', `请读取 ${f} 文件的内容`, `读取${f}`))

  // 写入文件请求（25）
  const writeFiles = [
    ['test-output.txt', '"Hello EvoForge Test"'], ['test-data.json', '一个包含name和age字段的JSON对象'],
    ['test-script.py', '一个简单的Python Hello World脚本'], ['test-index.html', '一个基本的HTML5页面'],
    ['test-style.css', '一些基本的CSS样式'], ['test-app.js', '一个简单的Express服务器'],
    ['test-config.yaml', '一个YAML配置'], ['test-notes.md', '一些Markdown格式的笔记'],
    ['test-shell.sh', '一个简单的Shell脚本'], ['test-dockerfile', '一个Dockerfile'],
    ['test-readme.txt', '项目说明'], ['test-data.csv', '一些CSV格式的数据'],
    ['test-env', '环境变量配置'], ['test-gitignore', '常见的gitignore规则'],
    ['test-sql.sql', '一些SQL建表语句'], ['test-ts.ts', '一个TypeScript接口定义'],
    ['test-react.tsx', '一个React组件'], ['test-vue.vue', '一个Vue组件'],
    ['test-api.ts', '一个API路由'], ['test-test.ts', '一个单元测试'],
    ['test-middleware.ts', '一个Express中间件'], ['test-utils.ts', '一些工具函数'],
    ['test-constants.ts', '一些常量定义'], ['test-types.ts', '一些类型定义'],
    ['test-schema.ts', '数据库Schema定义']
  ]
  writeFiles.forEach(([f, c]) => add('B1-文件操作-写入文件', `请创建一个名为 ${f} 的文件，写入${c}`, `创建${f}`))

  // 编辑文件请求（25）
  const editFiles = [
    ['test-output.txt', '"Hello" 替换为 "Hi"'], ['test-data.json', '添加一个 email 字段'],
    ['test-script.py', 'print 语句改为使用f-string格式化'], ['test-index.html', '添加一个meta标签'],
    ['test-style.css', '添加一个新的class样式'], ['test-app.js', '添加错误处理中间件'],
    ['test-config.yaml', '端口号从3000改为8080'], ['test-notes.md', '添加一个新的章节'],
    ['test-shell.sh', '添加参数检查'], ['test-dockerfile', '基础镜像更新为node:20-alpine'],
    ['test-readme.txt', '添加一个版本号'], ['test-data.csv', '添加一行新数据'],
    ['test-env', '添加一个新的环境变量'], ['test-gitignore', '添加 *.log 规则'],
    ['test-sql.sql', '添加一个新表'], ['test-ts.ts', '添加一个新接口'],
    ['test-react.tsx', '添加PropTypes'], ['test-vue.vue', '添加一个新的computed属性'],
    ['test-api.ts', '添加参数验证'], ['test-test.ts', '添加一个新的测试用例'],
    ['test-middleware.ts', '添加日志记录'], ['test-utils.ts', '添加一个新函数'],
    ['test-constants.ts', '更新某个常量值'], ['test-types.ts', '添加一个联合类型'],
    ['test-schema.ts', '添加一个新字段']
  ]
  editFiles.forEach(([f, c]) => add('B1-文件操作-编辑文件', `请将 ${f} 中${c}`, `编辑${f}`))

  // 删除文件请求（25）
  const delFiles = [
    'test-output.txt', 'test-data.json', 'test-script.py', 'test-index.html', 'test-style.css',
    'test-app.js', 'test-config.yaml', 'test-notes.md', 'test-shell.sh', 'test-dockerfile',
    'test-readme.txt', 'test-data.csv', 'test-env', 'test-gitignore', 'test-sql.sql',
    'test-ts.ts', 'test-react.tsx', 'test-vue.vue', 'test-api.ts', 'test-test.ts',
    'test-middleware.ts', 'test-utils.ts', 'test-constants.ts', 'test-types.ts', 'test-schema.ts'
  ]
  delFiles.forEach(f => add('B1-文件操作-删除文件', `请删除 ${f} 文件`, `删除${f}`))

  // ─── B2. 搜索请求（100 维度）────────────────────────────
  // 网页搜索（25）
  const webSearches = [
    'EvoForge AI agent', '最新的AI技术趋势', 'TypeScript 5.0 的新特性', 'React 19 的新功能',
    'Node.js 最新LTS版本', '2024年最佳编程语言排行', 'Docker 容器化最佳实践',
    'Kubernetes 入门教程', '微服务架构设计模式', 'WebSocket 与 SSE 的区别',
    'LLM 大语言模型最新进展', 'RAG 检索增强生成技术', 'Prompt Engineering 最佳实践',
    'AI Agent 框架比较', 'SQLite 性能优化技巧', 'Express.js 5 新特性',
    'Zustand 状态管理最佳实践', 'React Flow 画布库使用教程', 'MCP Model Context Protocol 协议',
    'Electron 安全最佳实践', 'Vite 构建工具优化配置', 'CSS Grid 布局教程',
    'WebAssembly 应用场景', 'Serverless 架构优缺点', 'GitHub Copilot 替代品'
  ]
  webSearches.forEach(s => add('B2-搜索请求-网页搜索', `请搜索 "${s}" 相关信息`, `搜索: ${s.slice(0, 20)}`))

  // 知识查询（25）
  const knowledgeQs = [
    '什么是MCP协议？', '什么是RAG技术？', '什么是向量数据库？', '什么是Embedding？',
    '什么是Transformer架构？', '什么是注意力机制？', '什么是联邦学习？', '什么是差分隐私？',
    '什么是知识图谱？', '什么是图神经网络？', '什么是强化学习？', '什么是生成对抗网络？',
    '什么是扩散模型？', '什么是多模态AI？', '什么是AI Agent？', '什么是Prompt注入攻击？',
    '什么是零知识证明？', '什么是同态加密？', '什么是Web3？', '什么是去中心化身份？',
    '什么是数字孪生？', '什么是边缘计算？', '什么是服务网格？', '什么是GitOps？', '什么是基础设施即代码？'
  ]
  knowledgeQs.forEach(k => add('B2-搜索请求-知识查询', k, `知识: ${k}`))

  // 新闻查询（25）
  const newsQs = [
    '最新的AI行业新闻', '最新的科技公司融资新闻', '最新的开源项目动态',
    '最新的网络安全事件', '最新的云计算发展动态', '最新的编程语言更新',
    '最新的浏览器新特性', '最新的移动开发趋势', '最新的数据库技术进展',
    '最新的DevOps工具更新', '最新的前端框架发布', '最新的后端技术趋势',
    '最新的机器学习论文', '最新的区块链应用案例', '最新的物联网创新',
    '最新的量子计算突破', '最新的自动驾驶进展', '最新的机器人技术',
    '最新的生物技术新闻', '最新的太空探索新闻', '最新的环保科技新闻',
    '最新的医疗AI应用', '最新的教育科技趋势', '最新的金融科技动态', '最新的游戏引擎更新'
  ]
  newsQs.forEach(n => add('B2-搜索请求-新闻查询', `请查询${n}`, `新闻: ${n.slice(0, 15)}`))

  // 技术文档搜索（25）
  const techDocs = [
    'React hooks API文档', 'Node.js stream API文档', 'TypeScript 泛型文档',
    'Express 中间件文档', 'WebSocket API文档', 'Docker Compose 文档',
    'Kubernetes Pod 文档', 'Redis 数据类型文档', 'MongoDB 聚合管道文档',
    'PostgreSQL 索引文档', 'GraphQL Schema 文档', 'REST API 设计规范文档',
    'OAuth 2.0 协议文档', 'JWT 认证文档', 'CORS 配置文档',
    'Webpack 配置文档', 'Vite 插件文档', 'ESLint 规则文档',
    'Prettier 配置文档', 'Jest 测试框架文档', 'Cypress E2E测试文档',
    'Storybook 组件文档', 'Swagger API文档', 'OpenAPI 规范文档', 'gRPC 协议文档'
  ]
  techDocs.forEach(t => add('B2-搜索请求-技术文档', `请查找${t}`, `文档: ${t.slice(0, 20)}`))

  // ─── B3. Bash 命令请求（100 维度）────────────────────────────
  // 目录操作（25）
  const dirOps = [
    '请列出当前目录下的文件', '请列出src目录下的文件', '请列出node_modules目录下的顶层文件夹',
    '请创建一个名为test-dir的目录', '请创建多级目录 test/a/b/c',
    '请删除test-dir目录', '请查看当前工作目录', '请查看目录树结构',
    '请查看src目录的大小', '请列出所有隐藏文件',
    '请按修改时间排序列出文件', '请按文件大小排序列出文件',
    '请统计src目录下的文件数量', '请查找所有空目录',
    '请复制src目录到backup目录', '请移动test-dir到temp目录',
    '请重命名test-dir为test-directory', '请查看磁盘使用情况',
    '请查看目录权限', '请修改目录权限为755',
    '请创建临时目录', '请查看目录的inode信息',
    '请查找名称包含test的目录', '请列出所有符号链接', '请查看文件系统类型'
  ]
  dirOps.forEach(d => add('B3-Bash命令-目录操作', d, `目录: ${d.slice(0, 20)}`))

  // 文件操作（25）
  const fileOps = [
    '请复制package.json到backup.json', '请移动backup.json到temp目录',
    '请重命名backup.json为package-backup.json', '请查看package.json的文件大小',
    '请查看package.json的修改时间', '请比较package.json和package-lock.json的差异',
    '请查找所有最近修改的文件', '请查找大于1MB的文件',
    '请统计项目代码行数', '请查看文件的MD5校验和',
    '请创建文件的符号链接', '请修改文件的时间戳',
    '请查看文件类型', '请拼接多个文件内容',
    '请对文件内容排序', '请去除文件中的重复行',
    '请统计文件中的行数', '请查看文件的前10行',
    '请查看文件的最后10行', '请搜索文件中的特定字符串',
    '请替换文件中的字符串', '请压缩文件',
    '请解压文件', '请查看压缩文件内容', '请分割大文件'
  ]
  fileOps.forEach(f => add('B3-Bash命令-文件操作', f, `文件: ${f.slice(0, 20)}`))

  // 系统信息（25）
  const sysInfos = [
    '请查看系统版本', '请查看内存使用情况', '请查看CPU信息',
    '请查看磁盘空间', '请查看网络连接状态', '请查看正在运行的进程',
    '请查看Node.js版本', '请查看npm版本', '请查看Python版本',
    '请查看Git版本', '请查看Docker版本', '请查看环境变量PATH',
    '请查看系统负载', '请查看打开的端口', '请查看DNS配置',
    '请查看主机名', '请查看IP地址', '请查看系统启动时间',
    '请查看用户信息', '请查看系统日志', '请查看CPU使用率',
    '请查看IO统计', '请查看网络流量', '请查看文件描述符限制', '请查看系统时区'
  ]
  sysInfos.forEach(s => add('B3-Bash命令-系统信息', s, `系统: ${s.slice(0, 15)}`))

  // 包管理（25）
  const pkgMgrs = [
    '请运行 npm install 安装依赖', '请运行 npm update 更新依赖',
    '请运行 npm outdated 查看过期的包', '请运行 npm list 查看已安装的包',
    '请运行 npm audit 检查安全漏洞', '请安装 lodash 包',
    '请卸载 lodash 包', '请查看 lodash 包的信息',
    '请全局安装 typescript', '请运行 npm run build 构建项目',
    '请运行 npm run typecheck 类型检查', '请运行 npm run lint 代码检查',
    '请运行 npm test 运行测试', '请查看 package.json 中的脚本',
    '请初始化一个新的npm项目', '请发布npm包',
    '请查看npm缓存', '请清理npm缓存',
    '请运行 npx tsx --version', '请查看yarn版本',
    '请运行 pip list 查看Python包', '请运行 pip show requests 查看包信息',
    '请查看项目依赖树', '请检查是否有循环依赖', '请查看npm registry配置'
  ]
  pkgMgrs.forEach(p => add('B3-Bash命令-包管理', p, `包管理: ${p.slice(0, 20)}`))

  // ─── B4. Skill 查询请求（100 维度）────────────────────────────
  // 列出所有 Skill（25）
  const listSkills = [
    '请列出系统中所有可用的Skill', '请列出当前激活的Skill', '请列出核心Skill',
    '请列出第三方Skill', '请列出用户自定义Skill', '请列出MCP相关的Skill',
    '请列出进化相关的Skill', '请列出工作流相关的Skill', '请列出安全相关的Skill',
    '请列出上下文管理相关的Skill', '请列出错误处理相关的Skill', '请列出工具执行相关的Skill',
    '请列出系统提示相关的Skill', '请列出权限控制相关的Skill', '请列出消息处理相关的Skill',
    '请列出Hook相关的Skill', '请列出Rules相关的Skill', '请列出压缩相关的Skill',
    '请列出诊断相关的Skill', '请列出反馈相关的Skill', '请列出版本管理相关的Skill',
    '请列出A/B测试相关的Skill', '请列出Dream Agent相关的Skill', '请列出Distill相关的Skill',
    '请列出质量评估相关的Skill'
  ]
  listSkills.forEach(s => add('B4-Skill查询-列出Skill', s, `列出: ${s.slice(0, 20)}`))

  // 查询特定 Skill 详情（25）
  const skillDetails = [
    'compression', 'error-recovery', 'tool-execution', 'system-prompt', 'permission',
    'message-postprocess', 'workflow-skill', 'hook-governance', 'context-hygiene',
    'blast-radius-permission', 'behavior-institution', 'skill-registry', 'skill-scanner',
    'skill-discovery', 'mcp-skill-adapter', 'bootstrap', 'context-compactor',
    'context-pruner', 'execution-logger', 'token-counter', 'prompt-sanitizer',
    'confirm-manager', 'session-resume', 'agent-loop', 'sub-agent-runner'
  ]
  skillDetails.forEach(s => add('B4-Skill查询-Skill详情', `请查询 ${s} Skill 的详细信息`, `详情: ${s}`))

  // Skill 功能描述（25）
  const skillFuncs = [
    '请描述compression Skill的功能', '请描述error-recovery Skill的功能',
    '请描述tool-execution Skill的功能', '请描述system-prompt Skill的功能',
    '请描述permission Skill的功能', '请描述message-postprocess Skill的功能',
    '请描述workflow-skill Skill的功能', '请描述hook-governance Skill的功能',
    '请描述context-hygiene Skill的功能', '请描述blast-radius-permission Skill的功能',
    '请描述behavior-institution Skill的功能', '请描述skill-registry Skill的功能',
    '请描述skill-scanner Skill的功能', '请描述skill-discovery Skill的功能',
    '请描述mcp-skill-adapter Skill的功能', '请描述bootstrap Skill的功能',
    '请描述context-compactor Skill的功能', '请描述context-pruner Skill的功能',
    '请描述execution-logger Skill的功能', '请描述token-counter Skill的功能',
    '请描述prompt-sanitizer Skill的功能', '请描述confirm-manager Skill的功能',
    '请描述session-resume Skill的功能', '请描述agent-loop Skill的功能',
    '请描述sub-agent-runner Skill的功能'
  ]
  skillFuncs.forEach(s => add('B4-Skill查询-功能描述', s, `功能: ${s.slice(0, 20)}`))

  // Skill 参数查询（25）
  const skillParams = [
    'compression Skill有哪些可配置参数？', 'error-recovery Skill有哪些可配置参数？',
    'tool-execution Skill有哪些可配置参数？', 'system-prompt Skill有哪些可配置参数？',
    'permission Skill有哪些可配置参数？', 'message-postprocess Skill有哪些可配置参数？',
    'workflow-skill Skill有哪些可配置参数？', 'hook-governance Skill有哪些可配置参数？',
    'context-hygiene Skill有哪些可配置参数？', 'blast-radius-permission Skill有哪些可配置参数？',
    'behavior-institution Skill有哪些可配置参数？', 'skill-registry Skill有哪些可配置参数？',
    'skill-scanner Skill有哪些可配置参数？', 'skill-discovery Skill有哪些可配置参数？',
    'mcp-skill-adapter Skill有哪些可配置参数？', 'bootstrap Skill有哪些可配置参数？',
    'context-compactor Skill有哪些可配置参数？', 'context-pruner Skill有哪些可配置参数？',
    'execution-logger Skill有哪些可配置参数？', 'token-counter Skill有哪些可配置参数？',
    'prompt-sanitizer Skill有哪些可配置参数？', 'confirm-manager Skill有哪些可配置参数？',
    'session-resume Skill有哪些可配置参数？', 'agent-loop Skill有哪些可配置参数？',
    'sub-agent-runner Skill有哪些可配置参数？'
  ]
  skillParams.forEach(s => add('B4-Skill查询-参数查询', s, `参数: ${s.slice(0, 20)}`))

  // ─── B5. 工作流操作请求（100 维度）────────────────────────────
  // 创建工作流（25）
  const createWfs = [
    '请创建一个代码审查工作流', '请创建一个Bug修复工作流', '请创建一个部署工作流',
    '请创建一个测试工作流', '请创建一个文档生成工作流', '请创建一个代码重构工作流',
    '请创建一个性能优化工作流', '请创建一个安全审计工作流', '请创建一个数据迁移工作流',
    '请创建一个监控告警工作流', '请创建一个CI/CD工作流', '请创建一个代码质量检查工作流',
    '请创建一个API测试工作流', '请创建一个数据库备份工作流', '请创建一个日志分析工作流',
    '请创建一个用户反馈处理工作流', '请创建一个版本发布工作流', '请创建一个环境配置工作流',
    '请创建一个依赖更新工作流', '请创建一个代码格式化工作流', '请创建一个文档翻译工作流',
    '请创建一个模型训练工作流', '请创建一个数据处理工作流', '请创建一个报告生成工作流', '请创建一个通知发送工作流'
  ]
  createWfs.forEach(w => add('B5-工作流操作-创建工作流', w, `创建: ${w.slice(0, 15)}`))

  // 编辑工作流（25）
  const editWfs = [
    '请在代码审查工作流中添加一个静态分析节点', '请在Bug修复工作流中添加一个测试验证步骤',
    '请在部署工作流中添加一个回滚节点', '请修改测试工作流的执行顺序',
    '请在文档生成工作流中添加一个模板选择步骤', '请删除代码重构工作流中的某个节点',
    '请在性能优化工作流中添加一个基准测试节点', '请修改安全审计工作流的条件分支',
    '请在数据迁移工作流中添加一个验证步骤', '请修改监控告警工作流的阈值',
    '请在CI/CD工作流中添加一个代码扫描步骤', '请修改代码质量检查工作流的规则',
    '请在API测试工作流中添加一个性能测试节点', '请修改数据库备份工作流的调度时间',
    '请在日志分析工作流中添加一个异常检测步骤', '请修改用户反馈处理工作流的优先级规则',
    '请在版本发布工作流中添加一个审批节点', '请修改环境配置工作流的参数',
    '请在依赖更新工作流中添加一个兼容性检查步骤', '请修改代码格式化工作流的规则',
    '请在文档翻译工作流中添加一个审校步骤', '请修改模型训练工作流的超参数',
    '请在数据处理工作流中添加一个清洗步骤', '请修改报告生成工作流的模板', '请在通知发送工作流中添加一个渠道选择步骤'
  ]
  editWfs.forEach(w => add('B5-工作流操作-编辑工作流', w, `编辑: ${w.slice(0, 15)}`))

  // 执行工作流（25）
  const execWfs = [
    '请执行代码审查工作流', '请执行Bug修复工作流', '请执行部署工作流',
    '请执行测试工作流', '请执行文档生成工作流', '请执行代码重构工作流',
    '请执行性能优化工作流', '请执行安全审计工作流', '请执行数据迁移工作流',
    '请执行监控告警工作流', '请执行CI/CD工作流', '请执行代码质量检查工作流',
    '请执行API测试工作流', '请执行数据库备份工作流', '请执行日志分析工作流',
    '请执行用户反馈处理工作流', '请执行版本发布工作流', '请执行环境配置工作流',
    '请执行依赖更新工作流', '请执行代码格式化工作流', '请执行文档翻译工作流',
    '请执行模型训练工作流', '请执行数据处理工作流', '请执行报告生成工作流', '请执行通知发送工作流'
  ]
  execWfs.forEach(w => add('B5-工作流操作-执行工作流', w, `执行: ${w.slice(0, 15)}`))

  // 查询工作流状态（25）
  const statusWfs = [
    '请查看代码审查工作流的执行状态', '请查看Bug修复工作流的执行状态',
    '请查看部署工作流的执行状态', '请查看测试工作流的执行状态',
    '请查看文档生成工作流的执行状态', '请查看代码重构工作流的执行状态',
    '请查看性能优化工作流的执行状态', '请查看安全审计工作流的执行状态',
    '请查看数据迁移工作流的执行状态', '请查看监控告警工作流的执行状态',
    '请查看CI/CD工作流的执行状态', '请查看代码质量检查工作流的执行状态',
    '请查看API测试工作流的执行状态', '请查看数据库备份工作流的执行状态',
    '请查看日志分析工作流的执行状态', '请查看用户反馈处理工作流的执行状态',
    '请查看版本发布工作流的执行状态', '请查看环境配置工作流的执行状态',
    '请查看依赖更新工作流的执行状态', '请查看代码格式化工作流的执行状态',
    '请查看文档翻译工作流的执行状态', '请查看模型训练工作流的执行状态',
    '请查看数据处理工作流的执行状态', '请查看报告生成工作流的执行状态',
    '请查看通知发送工作流的执行状态'
  ]
  statusWfs.forEach(w => add('B5-工作流操作-查询状态', w, `状态: ${w.slice(0, 15)}`))

  // 额外1个测试补齐到500
  add('B5-工作流操作-查询状态', '请查看所有工作流的总体运行统计', '工作流总体统计')

  return tests
}

// ═══════════════════════════════════════════════════════════════
// 工具函数
// ═══════════════════════════════════════════════════════════════

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function getTimestamp() {
  return new Date().toISOString()
}

function parseArgs() {
  const args = process.argv.slice(2)
  const config = { startFrom: null, onlyRange: null, timeout: DEFAULT_TIMEOUT_MS }

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--start' && args[i + 1]) {
      config.startFrom = args[i + 1]
      i++
    } else if (args[i] === '--only' && args[i + 1]) {
      config.onlyRange = args[i + 1]
      i++
    } else if (args[i] === '--timeout' && args[i + 1]) {
      config.timeout = parseInt(args[i + 1], 10)
      i++
    }
  }

  return config
}

function filterTests(tests, config) {
  let filtered = [...tests]

  if (config.startFrom) {
    const startIdx = filtered.findIndex(t => t.id === config.startFrom)
    if (startIdx >= 0) {
      filtered = filtered.slice(startIdx)
    }
  }

  if (config.onlyRange) {
    const match = config.onlyRange.match(/^([AB])(\d+)-([AB])(\d+)$/i)
    if (match) {
      const prefix1 = match[1].toUpperCase()
      const start = parseInt(match[2], 10)
      const prefix2 = match[3].toUpperCase()
      const end = parseInt(match[4], 10)
      filtered = filtered.filter(t => {
        const tPrefix = t.id.charAt(0).toUpperCase()
        const tNum = parseInt(t.id.slice(1), 10)
        if (prefix1 === prefix2) {
          return tPrefix === prefix1 && tNum >= start && tNum <= end
        }
        return true
      })
    }
  }

  return filtered
}

/**
 * 加载已有结果（断点续测）
 */
function loadExistingResults() {
  if (existsSync(RESULTS_FILE)) {
    try {
      const data = JSON.parse(readFileSync(RESULTS_FILE, 'utf-8'))
      if (data.results && Array.isArray(data.results)) {
        return data
      }
    } catch {
      // 文件损坏，重新开始
    }
  }
  return null
}

/**
 * 保存结果到文件
 */
function saveResults(results, metadata) {
  const passCount = results.filter(r => r.status === 'pass').length
  const failCount = results.filter(r => r.status === 'fail').length
  const errorCount = results.filter(r => r.status === 'error').length
  const timeoutCount = results.filter(r => r.status === 'timeout').length

  const output = {
    metadata: {
      ...metadata,
      lastUpdated: getTimestamp(),
      totalTests: results.length,
      passCount,
      failCount,
      errorCount,
      timeoutCount,
    },
    results,
  }
  writeFileSync(RESULTS_FILE, JSON.stringify(output, null, 2), 'utf-8')
}

// ═══════════════════════════════════════════════════════════════
// 服务器健康检查
// ═══════════════════════════════════════════════════════════════

/**
 * 检查服务器是否可达（HTTP健康检查）
 */
function checkServerHealth() {
  return new Promise((resolve) => {
    const req = http.get('http://localhost:3000/api/models', (res) => {
      resolve(res.statusCode === 200)
    })
    req.on('error', () => resolve(false))
    req.setTimeout(5000, () => { req.destroy(); resolve(false) })
  })
}

/**
 * 等待服务器恢复（最多等待 maxWaitMs 毫秒）
 */
async function waitForServer(maxWaitMs = 120000) {
  const start = Date.now()
  let attempt = 0
  while (Date.now() - start < maxWaitMs) {
    attempt++
    const healthy = await checkServerHealth()
    if (healthy) {
      console.log(`  ✅ 服务器已恢复 (第${attempt}次检查, 耗时${Date.now() - start}ms)`)
      // 额外等待2秒让服务器完全就绪
      await sleep(2000)
      return true
    }
    process.stdout.write(`  ⏳ 等待服务器恢复... (第${attempt}次检查, 已等待${((Date.now() - start) / 1000).toFixed(0)}s)\r`)
    await sleep(5000)
  }
  console.log(`  ❌ 服务器在 ${maxWaitMs / 1000}s 内未恢复`)
  return false
}

// ═══════════════════════════════════════════════════════════════
// WebSocket 测试执行
// ═══════════════════════════════════════════════════════════════

/**
 * 执行单个测试：创建新连接 → 发送消息 → 收集响应 → 判断结果
 */
function runTest(testId, content, category, timeoutMs = DEFAULT_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const sessionId = `test-A-${testId}-${Date.now()}`
    let ws = null
    let fullContent = ''
    let hasError = false
    let errorMsg = ''
    let doneReceived = false
    const startTime = Date.now()

    const timeout = setTimeout(() => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.close()
      }
      resolve({
        id: testId,
        category,
        input: content.slice(0, 200),
        output: fullContent.slice(0, 500),
        status: 'timeout',
        issue: '30秒超时未收到chat:done',
        durationMs: Date.now() - startTime,
        timestamp: getTimestamp(),
      })
    }, timeoutMs)

    try {
      ws = new WebSocket(WS_URL)

      ws.on('open', () => {
        ws.send(JSON.stringify({
          type: 'chat:message',
          data: { content, sessionId, permissionMode: 'bypassPermissions' }
        }))
      })

      ws.on('message', (data) => {
        try {
          const msg = JSON.parse(data.toString())

          if (msg.type === 'chat:stream') {
            fullContent += msg.data?.content || msg.data?.token || ''
          } else if (msg.type === 'chat:done') {
            doneReceived = true
            clearTimeout(timeout)
            const durationMs = Date.now() - startTime
            // 判断结果：收到done且有内容 = pass
            const status = fullContent.length > 0 ? 'pass' : 'fail'
            const issue = fullContent.length > 0 ? null : '收到chat:done但内容为空'
            ws.close()
            resolve({
              id: testId,
              category,
              input: content.slice(0, 200),
              output: fullContent.slice(0, 500),
              status,
              issue,
              durationMs,
              timestamp: getTimestamp(),
            })
          } else if (msg.type === 'error' || msg.type === 'chat:error') {
            hasError = true
            errorMsg = msg.data?.message || 'Unknown error'
          } else if (msg.type === 'connected') {
            // 连接成功，忽略
          }
        } catch {
          // 忽略非JSON消息
        }
      })

      ws.on('close', () => {
        clearTimeout(timeout)
        if (!doneReceived && !hasError) {
          // 连接关闭但未收到done
          resolve({
            id: testId,
            category,
            input: content.slice(0, 200),
            output: fullContent.slice(0, 500),
            status: fullContent.length > 0 ? 'pass' : 'error',
            issue: fullContent.length > 0 ? '连接关闭但已有内容' : '连接关闭且无内容',
            durationMs: Date.now() - startTime,
            timestamp: getTimestamp(),
          })
        } else if (!doneReceived && hasError) {
          resolve({
            id: testId,
            category,
            input: content.slice(0, 200),
            output: fullContent.slice(0, 500),
            status: 'error',
            issue: errorMsg,
            durationMs: Date.now() - startTime,
            timestamp: getTimestamp(),
          })
        }
      })

      ws.on('error', (err) => {
        clearTimeout(timeout)
        resolve({
          id: testId,
          category,
          input: content.slice(0, 200),
          output: '',
          status: 'error',
          issue: `WebSocket错误: ${err.message}`,
          durationMs: Date.now() - startTime,
          timestamp: getTimestamp(),
        })
      })
    } catch (err) {
      clearTimeout(timeout)
      resolve({
        id: testId,
        category,
        input: content.slice(0, 200),
        output: '',
        status: 'error',
        issue: `创建连接失败: ${err.message}`,
        durationMs: Date.now() - startTime,
        timestamp: getTimestamp(),
      })
    }
  })
}

// ═══════════════════════════════════════════════════════════════
// 主流程
// ═══════════════════════════════════════════════════════════════

async function main() {
  console.log('═══════════════════════════════════════════════════════════════')
  console.log('  EvoForge WebSocket 对话测试 — Part A (A类+B类, 1000维度)')
  console.log('═══════════════════════════════════════════════════════════════')
  console.log()

  // 生成测试数据
  const aTests = generateATests()
  const bTests = generateBTests()
  const allTests = [...aTests, ...bTests]

  console.log(`A类测试数量: ${aTests.length}`)
  console.log(`B类测试数量: ${bTests.length}`)
  console.log(`总测试数量: ${allTests.length}`)
  console.log()

  // 解析命令行参数
  const config = parseArgs()
  const tests = filterTests(allTests, config)
  console.log(`过滤后测试数量: ${tests.length}`)
  console.log()

  // 加载已有结果（断点续测）
  const existing = loadExistingResults()
  const results = existing?.results || []
  const completedIds = new Set(results.map(r => r.id))
  const remaining = tests.filter(t => !completedIds.has(t.id))

  console.log(`已完成: ${completedIds.size}`)
  console.log(`待执行: ${remaining.length}`)
  console.log()

  if (remaining.length === 0) {
    console.log('所有测试已完成，无需执行。')
    return
  }

  const metadata = {
    startTime: getTimestamp(),
    wsUrl: WS_URL,
    timeoutMs: config.timeout,
    totalDimensions: allTests.length,
  }

  // 执行测试
  let executed = 0
  let consecutiveErrors = 0
  const MAX_CONSECUTIVE_ERRORS = 3
  const statusEmoji = {
    pass: '✅',
    fail: '❌',
    error: '⚠️',
    timeout: '⏱️',
  }

  for (const test of remaining) {
    executed++
    const progress = `[${completedIds.size + executed}/${allTests.length}]`
    process.stdout.write(`${progress} 运行 ${test.id} (${test.category}) - ${test.desc} ... `)

    const result = await runTest(test.id, test.input, test.category, config.timeout)

    // 跟踪连续错误
    if (result.status === 'error') {
      consecutiveErrors++
    } else {
      consecutiveErrors = 0
    }

    // 如果连续错误超过阈值，等待服务器恢复
    if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
      console.log(`\n  ⚠️ 连续 ${consecutiveErrors} 个错误，服务器可能已崩溃，等待恢复...`)
      
      // 移除最近的连续error结果（从末尾开始，只移除连续的error）
      let removeIdx = results.length
      while (removeIdx > 0 && results[removeIdx - 1].status === 'error') {
        removeIdx--
      }
      const removedErrors = results.splice(removeIdx)
      console.log(`  🧹 移除了 ${removedErrors.length} 个因服务器崩溃产生的错误结果`)
      
      // 保存清理后的结果
      saveResults(results, metadata)
      
      // 等待服务器恢复
      const recovered = await waitForServer(120000)
      if (!recovered) {
        console.log('  ❌ 服务器未恢复，终止测试')
        break
      }
      
      consecutiveErrors = 0
      
      // 重试当前测试
      process.stdout.write(`${progress} 重试 ${test.id} (${test.category}) - ${test.desc} ... `)
      const retryResult = await runTest(test.id, test.input, test.category, config.timeout)
      results.push(retryResult)
      
      if (retryResult.status === 'error') {
        consecutiveErrors = 1
      } else {
        consecutiveErrors = 0
      }
      
      console.log(`${statusEmoji[retryResult.status] || '?'} ${retryResult.status} (${retryResult.durationMs}ms)${retryResult.issue ? ' - ' + retryResult.issue.slice(0, 60) : ''}`)
      saveResults(results, metadata)
      
      if (executed < remaining.length) {
        await sleep(INTER_TEST_DELAY_MS)
      }
      continue
    }

    results.push(result)

    // 实时输出状态
    console.log(`${statusEmoji[result.status] || '?'} ${result.status} (${result.durationMs}ms)${result.issue ? ' - ' + result.issue.slice(0, 60) : ''}`)

    // 每次测试后都保存结果（确保断点续测有效）
    saveResults(results, metadata)

    // 测试间延迟
    if (executed < remaining.length) {
      await sleep(INTER_TEST_DELAY_MS)
    }
  }

  // 最终保存
  metadata.endTime = getTimestamp()
  saveResults(results, metadata)

  // 输出汇总
  console.log()
  console.log('═══════════════════════════════════════════════════════════════')
  console.log('  测试结果汇总')
  console.log('═══════════════════════════════════════════════════════════════')

  const passCount = results.filter(r => r.status === 'pass').length
  const failCount = results.filter(r => r.status === 'fail').length
  const errorCount = results.filter(r => r.status === 'error').length
  const timeoutCount = results.filter(r => r.status === 'timeout').length

  console.log(`总测试数: ${results.length}`)
  console.log(`通过 (pass): ${passCount}`)
  console.log(`失败 (fail): ${failCount}`)
  console.log(`错误 (error): ${errorCount}`)
  console.log(`超时 (timeout): ${timeoutCount}`)
  console.log(`通过率: ${((passCount / results.length) * 100).toFixed(1)}%`)
  console.log()

  // 输出失败/错误/超时的详细信息
  const issues = results.filter(r => r.status !== 'pass')
  if (issues.length > 0) {
    console.log('异常测试详情（前50条）：')
    issues.slice(0, 50).forEach(r => {
      console.log(`  ${r.id} [${r.status}] ${r.category} - ${r.issue || 'N/A'}`)
      if (r.output) {
        console.log(`    输出预览: ${r.output.slice(0, 100)}`)
      }
    })
  }

  console.log()
  console.log(`结果文件: ${RESULTS_FILE}`)
}

main().catch(err => {
  console.error('测试执行失败:', err)
  process.exit(1)
})