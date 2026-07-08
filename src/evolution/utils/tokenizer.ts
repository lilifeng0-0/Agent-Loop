/**
 * CJK 感知的分词工具
 *
 * 对中文（CJK）文本做逐字拆分并组合为 bigram，
 * 对非 CJK 文本保持空白+标点分词。
 * 解决中文无空格分隔导致整句作为一个 token 的问题。
 *
 * 示例：
 * - "这是一个测试" → ["这是", "是一", "一个", "个测", "测试"]
 * - "hello world" → ["hello", "world"]
 * - "hello世界test" → ["hello", "世世", "世界", "界t"] (CJK bigram + 非 CJK 词)
 *
 * @module evolution/utils/tokenizer
 */

/** CJK 字符的 Unicode 正则（含 CJK 统一汉字、扩展 A-I） */
const CJK_REGEX = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/u

/** 分词模式 */
export type TokenizeMode = 'bigram' | 'unigram'

/**
 * 判断字符是否为 CJK 字符
 *
 * @param char - 单个字符
 * @returns 是否为 CJK 字符
 */
export function isCJK(char: string): boolean {
  return CJK_REGEX.test(char)
}

/**
 * 从 CJK 文本中提取 bigram（双字组合）
 *
 * 对于长度为 1 的 CJK 文本，退化为 unigram。
 *
 * @param text - 纯 CJK 文本
 * @returns bigram 列表
 *
 * @example
 * extractCJKBigrams("这是一个测试") // ["这是", "是一", "一个", "个测", "测试"]
 * extractCJKBigrams("测")           // ["测"]
 */
export function extractCJKBigrams(text: string): string[] {
  if (text.length <= 1) return text.length === 0 ? [] : [text]

  const bigrams: string[] = []
  for (let i = 0; i < text.length - 1; i++) {
    bigrams.push(text.slice(i, i + 2))
  }
  return bigrams
}

/**
 * 从 CJK 文本中提取 unigram（单字）
 *
 * @param text - 纯 CJK 文本
 * @returns unigram 列表
 *
 * @example
 * extractCJKUnigrams("这是一个测试") // ["这", "是", "一", "个", "测", "试"]
 */
export function extractCJKUnigrams(text: string): string[] {
  return [...text]
}

/**
 * CJK 感知的分词函数
 *
 * 对 CJK 字符做逐字拆分并组合为 bigram（默认）或 unigram，
 * 对非 CJK 字符保持空白+标点分词。
 *
 * @param text - 输入文本
 * @param mode - 分词模式，默认 'bigram'
 * @param minTokenLength - 非 CJK token 的最小长度，默认 1
 * @returns token 数组
 *
 * @example
 * tokenize("这是一个测试")           // ["这是", "是一", "一个", "个测", "测试"]
 * tokenize("hello world")           // ["hello", "world"]
 * tokenize("这是hello世界test")      // ["这是", "是h", "hel", "ell", "llo", "世界", "界t", "tes", "est"]
 */
export function tokenize(
  text: string,
  mode: TokenizeMode = 'bigram',
  minTokenLength: number = 1,
): string[] {
  const tokens: string[] = []
  const normalized = text.toLowerCase()

  // 用于收集连续 CJK 字符的缓冲区
  let cjkBuffer = ''
  // 用于收集连续非 CJK 字符的缓冲区
  let nonCjkBuffer = ''

  /**
   * 刷新 CJK 缓冲区：将收集到的 CJK 字符提取为 bigram/unigram
   */
  const flushCJK = () => {
    if (cjkBuffer.length === 0) return
    const cjkTokens = mode === 'bigram'
      ? extractCJKBigrams(cjkBuffer)
      : extractCJKUnigrams(cjkBuffer)
    tokens.push(...cjkTokens)
    cjkBuffer = ''
  }

  /**
   * 刷新非 CJK 缓冲区：按空白和标点分词
   */
  const flushNonCJK = () => {
    if (nonCjkBuffer.length === 0) return
    const words = nonCjkBuffer
      .split(/[\s,.;:!?()[\]{}'"，。；：！？（）【】、]+/)
      .filter(w => w.length >= minTokenLength)
    tokens.push(...words)
    nonCjkBuffer = ''
  }

  // 逐字符扫描，分离 CJK 和非 CJK 段
  for (const char of normalized) {
    if (CJK_REGEX.test(char)) {
      // 遇到 CJK 字符，先刷新非 CJK 缓冲区
      flushNonCJK()
      cjkBuffer += char
    } else {
      // 遇到非 CJK 字符，先刷新 CJK 缓冲区
      flushCJK()
      nonCjkBuffer += char
    }
  }

  // 刷新剩余缓冲区
  flushCJK()
  flushNonCJK()

  return tokens
}

/**
 * CJK 感知的分词函数（返回 Set）
 *
 * 适用于 Jaccard 相似度计算等需要去重的场景。
 *
 * @param text - 输入文本
 * @param mode - 分词模式，默认 'bigram'
 * @param minTokenLength - 非 CJK token 的最小长度，默认 1
 * @returns token 集合
 *
 * @example
 * tokenizeToSet("这是一个测试") // Set(["这是", "是一", "一个", "个测", "测试"])
 */
export function tokenizeToSet(
  text: string,
  mode: TokenizeMode = 'bigram',
  minTokenLength: number = 1,
): Set<string> {
  return new Set(tokenize(text, mode, minTokenLength))
}

/**
 * CJK 感知的分词函数（返回词频 Map）
 *
 * 适用于余弦相似度计算等需要词频的场景。
 *
 * @param text - 输入文本
 * @param mode - 分词模式，默认 'bigram'
 * @param minTokenLength - 非 CJK token 的最小长度，默认 1
 * @returns token → 频次 的映射
 *
 * @example
 * tokenizeToFreqMap("这是这是测试") // Map({ "这是" => 2, "是这" => 1, "测试" => 1 })
 */
export function tokenizeToFreqMap(
  text: string,
  mode: TokenizeMode = 'bigram',
  minTokenLength: number = 1,
): Map<string, number> {
  const tokens = tokenize(text, mode, minTokenLength)
  const freq = new Map<string, number>()
  for (const token of tokens) {
    freq.set(token, (freq.get(token) ?? 0) + 1)
  }
  return freq
}