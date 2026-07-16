/**
 * 统计分析器
 *
 * 提供 A/B 测试所需的统计检验方法，不依赖外部统计库。
 * 核心算法：
 * - Welch's t-test（不需要等方差假设）
 * - Cohen's d 效应量
 * - 置信区间计算
 * - Bonferroni 校正（多指标时控制族错误率）
 *
 * 数学参考：
 * - Welch's t-test: https://en.wikipedia.org/wiki/Welch%27s_t-test
 * - Cohen's d: https://en.wikipedia.org/wiki/Effect_size#Cohen's_d
 * - Bonferroni correction: https://en.wikipedia.org/wiki/Bonferroni_correction
 *
 * @module ab-test/statistics
 */

import type { StatisticalResult, MetricType, MetricDirection } from './types.js'

// ─── 基础统计函数 ─────────────────────────────────────────

/**
 * 计算样本均值
 *
 * @param values - 数值数组
 * @returns 均值，空数组返回 0
 */
export function mean(values: number[]): number {
  if (values.length === 0) return 0
  return values.reduce((sum, v) => sum + v, 0) / values.length
}

/**
 * 计算样本方差（无偏估计，分母 n-1）
 *
 * @param values - 数值数组
 * @returns 方差，少于 2 个元素返回 0
 */
export function variance(values: number[]): number {
  if (values.length < 2) return 0
  const m = mean(values)
  const sumSquaredDiff = values.reduce((sum, v) => sum + (v - m) ** 2, 0)
  return sumSquaredDiff / (values.length - 1)
}

/**
 * 计算样本标准差
 *
 * @param values - 数值数组
 * @returns 标准差
 */
export function standardDeviation(values: number[]): number {
  return Math.sqrt(variance(values))
}

/**
 * 计算标准误差
 *
 * @param values - 数值数组
 * @returns 标准误差
 */
export function standardError(values: number[]): number {
  if (values.length === 0) return 0
  return standardDeviation(values) / Math.sqrt(values.length)
}

// ─── 特殊函数 ─────────────────────────────────────────────

/**
 * 伽马函数（Lanczos 近似）
 *
 * 用于计算 t 分布的 CDF。
 * 近似精度约 15 位有效数字。
 *
 * P2-18 修复：将 z < 0.5 时的递归改为迭代实现，
 * 防止大量连续递归调用导致栈溢出。
 *
 * @param z - 输入值
 * @returns Γ(z) 的近似值
 */
export function gammaFunction(z: number): number {
  // Lanczos 系数
  const g = 7
  const coefficients = [
    0.99999999999980993,
    676.5203681218851,
    -1259.1392167224028,
    771.32342877765313,
    -176.61502916214059,
    12.507343278686905,
    -0.13857109526572012,
    9.9843695780195716e-6,
    1.5056327351493116e-7,
  ]

  // P2-18 修复：对 z < 0.5 使用迭代实现替代递归
  // 反射公式：Γ(z) = π / (sin(πz) * Γ(1-z))
  // 当 z 很小时，1-z 可能仍然 < 0.5，需要多次迭代
  let currentZ = z
  let reflectionFactor = 1.0

  while (currentZ < 0.5) {
    // 累积反射因子：Γ(z) = π / (sin(πz) * Γ(1-z))
    // 多次反射时：Γ(z) = π / (sin(πz)) * 1/Γ(1-z)
    // Γ(1-z) 如果仍 < 0.5，继续反射
    reflectionFactor *= Math.PI / Math.sin(Math.PI * currentZ)
    currentZ = 1 - currentZ
    // 下一次迭代需要 1/Γ(currentZ)，所以取倒数
    // 但我们继续循环直到 currentZ >= 0.5
    // 最终结果 = reflectionFactor / lanczosGamma(currentZ)
  }

  // Lanczos 近似
  const x = currentZ - 1
  let a = coefficients[0]!
  const t = x + g + 0.5

  for (let i = 1; i < g + 2; i++) {
    a += coefficients[i]! / (x + i)
  }

  const sqrtTwoPi = Math.sqrt(2 * Math.PI)
  const lanczosResult = sqrtTwoPi * Math.pow(t, x + 0.5) * Math.exp(-t) * a

  // 如果进行了反射，需要除以反射因子
  if (z < 0.5) {
    return reflectionFactor / lanczosResult
  }

  return lanczosResult
}

/**
 * 自然对数的伽马函数
 *
 * 避免大数溢出的伽马函数对数版本。
 *
 * @param z - 输入值
 * @returns ln(Γ(z))
 */
export function logGamma(z: number): number {
  // Stirling 级数近似（对 z > 0 有效）
  if (z <= 0) return 0

  const c = [
    1.0 / 12.0,
    -1.0 / 360.0,
    1.0 / 1260.0,
    -1.0 / 1680.0,
    1.0 / 1188.0,
    -691.0 / 360360.0,
    1.0 / 156.0,
    -3617.0 / 122400.0,
  ]

  let result = 0.5 * Math.log(2 * Math.PI) + (z - 0.5) * Math.log(z) - z

  let zPow = z
  for (const coeff of c) {
    result += coeff / zPow
    zPow *= z * z
  }

  return result
}

/**
 * 正则化不完全贝塔函数 I_x(a, b)
 *
 * 用于计算 t 分布的 CDF。
 * 使用连分数展开（Lentz 算法）。
 *
 * @param x - 参数（0 到 1）
 * @param a - 形状参数 a
 * @param b - 形状参数 b
 * @returns I_x(a, b)
 */
export function regularizedIncompleteBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0
  if (x >= 1) return 1

  // 利用对称性 I_x(a,b) = 1 - I_{1-x}(b,a) 提高收敛速度
  if (x > (a + 1) / (a + b + 2)) {
    return 1 - regularizedIncompleteBeta(1 - x, b, a)
  }

  const lnBeta = logGamma(a) + logGamma(b) - logGamma(a + b)
  const prefix = Math.exp(a * Math.log(x) + b * Math.log(1 - x) - lnBeta) / a

  // 修正连分数展开（Lentz 算法）
  const maxIter = 200
  const eps = 1e-10
  const tiny = 1e-30

  let f = tiny
  let c = tiny
  let d = 0

  for (let n = 0; n < maxIter; n++) {
    const m = Math.floor(n / 2)
    let numerator: number

    if (n === 0) {
      numerator = 1
    } else if (n % 2 === 0) {
      // 偶数项
      numerator = (m * (b - m) * x) / ((a + 2 * m - 1) * (a + 2 * m))
    } else {
      // 奇数项
      numerator = -((a + m) * (a + b + m) * x) / ((a + 2 * m) * (a + 2 * m + 1))
    }

    d = 1 + numerator * d
    if (Math.abs(d) < tiny) d = tiny
    d = 1 / d

    c = 1 + numerator / c
    if (Math.abs(c) < tiny) c = tiny

    f *= c * d

    if (Math.abs(c * d - 1) < eps) break
  }

  return prefix * f
}

/**
 * t 分布的累积分布函数（CDF）
 *
 * 计算 P(T ≤ t)，其中 T 服从自由度 df 的 t 分布。
 *
 * @param t - t 值
 * @param df - 自由度
 * @returns 累积概率
 */
export function tDistributionCDF(t: number, df: number): number {
  const x = df / (df + t * t)
  const a = df / 2
  const b = 0.5

  // P(T ≤ t) = 1 - 0.5 * I_x(a, b)  当 t > 0
  // P(T ≤ t) = 0.5 * I_x(a, b)       当 t ≤ 0
  const beta = regularizedIncompleteBeta(x, a, b)

  if (t > 0) {
    return 1 - 0.5 * beta
  } else {
    return 0.5 * beta
  }
}

// ─── 核心统计检验 ─────────────────────────────────────────

/**
 * Welch's t-test
 *
 * 不需要等方差假设的两样本 t 检验。
 * 当两组方差不等时，比 Student's t-test 更可靠。
 *
 * 零假设 H0：两组均值相等
 * 备择假设 H1：两组均值不等
 *
 * @param sampleA - 对照组样本
 * @param sampleB - 实验组样本
 * @param alpha - 显著性水平（默认 0.05）
 * @returns 统计检验结果
 */
export function welchTTest(
  sampleA: number[],
  sampleB: number[],
  alpha: number = 0.05,
): StatisticalResult {
  const n1 = sampleA.length
  const n2 = sampleB.length

  // 边界情况处理
  if (n1 < 2 || n2 < 2) {
    return {
      pValue: 1,
      effectSize: 0,
      confidenceInterval: [0, 0],
      isSignificant: false,
      method: "Welch's t-test (insufficient data)",
    }
  }

  const mean1 = mean(sampleA)
  const mean2 = mean(sampleB)
  const var1 = variance(sampleA)
  const var2 = variance(sampleB)

  // Welch's t 统计量
  const se1 = var1 / n1
  const se2 = var2 / n2
  const seSum = se1 + se2

  // 如果两组方差都为 0（所有值相同），无法进行检验
  if (seSum === 0) {
    return {
      pValue: mean1 === mean2 ? 1 : 0,
      effectSize: mean1 === mean2 ? 0 : Infinity,
      confidenceInterval: [0, 0],
      isSignificant: mean1 !== mean2,
      method: "Welch's t-test (zero variance)",
    }
  }

  const tStatistic = (mean1 - mean2) / Math.sqrt(seSum)

  // Welch-Satterthwaite 自由度
  const dfNumerator = seSum * seSum
  const dfDenominator = (se1 * se1) / (n1 - 1) + (se2 * se2) / (n2 - 1)
  const df = dfDenominator > 0 ? dfNumerator / dfDenominator : 1

  // 双侧 p 值
  const pValue = 2 * (1 - tDistributionCDF(Math.abs(tStatistic), df))

  // Cohen's d 效应量
  const d = cohensD(sampleA, sampleB)

  // 置信区间
  const ci = confidenceInterval(mean1 - mean2, seSum, df, alpha)

  return {
    pValue,
    effectSize: d,
    confidenceInterval: ci,
    isSignificant: pValue < alpha,
    method: "Welch's t-test",
  }
}

/**
 * Cohen's d 效应量
 *
 * 衡量两组之间差异的标准化大小。
 * 解释：
 * - |d| < 0.2：微小效应
 * - 0.2 ≤ |d| < 0.5：小效应
 * - 0.5 ≤ |d| < 0.8：中等效应
 * - |d| ≥ 0.8：大效应
 *
 * 使用合并标准差（pooled standard deviation）计算。
 *
 * @param sampleA - 对照组样本
 * @param sampleB - 实验组样本
 * @returns Cohen's d（正值表示 A > B）
 */
export function cohensD(sampleA: number[], sampleB: number[]): number {
  const n1 = sampleA.length
  const n2 = sampleB.length

  if (n1 < 2 || n2 < 2) return 0

  const mean1 = mean(sampleA)
  const mean2 = mean(sampleB)
  const var1 = variance(sampleA)
  const var2 = variance(sampleB)

  // 合并标准差
  const pooledVariance = ((n1 - 1) * var1 + (n2 - 1) * var2) / (n1 + n2 - 2)
  const pooledSD = Math.sqrt(pooledVariance)

  if (pooledSD === 0) return 0

  return (mean1 - mean2) / pooledSD
}

/**
 * 均值差异的置信区间
 *
 * 基于 t 分布计算均值差异的 (1-alpha) 置信区间。
 *
 * @param diff - 均值差异
 * @param varianceOfDiff - 差异的方差
 * @param df - 自由度
 * @param alpha - 显著性水平
 * @returns [下限, 上限]
 */
export function confidenceInterval(
  diff: number,
  varianceOfDiff: number,
  df: number,
  alpha: number = 0.05,
): [number, number] {
  // 通过二分法求 t 分布的临界值
  const tCritical = findTCritical(df, 1 - alpha / 2)
  const se = Math.sqrt(varianceOfDiff)

  return [
    diff - tCritical * se,
    diff + tCritical * se,
  ]
}

/**
 * 通过二分法求 t 分布的临界值
 *
 * 给定自由度 df 和累积概率 p，求 t 使得 CDF(t) = p。
 *
 * @param df - 自由度
 * @param p - 目标累积概率
 * @param maxIter - 最大迭代次数
 * @param tolerance - 收敛容差
 * @returns t 临界值
 */
export function findTCritical(
  df: number,
  p: number,
  maxIter: number = 100,
  tolerance: number = 1e-8,
): number {
  // 初始搜索范围
  let lo = -100
  let hi = 100

  for (let i = 0; i < maxIter; i++) {
    const mid = (lo + hi) / 2
    const cdf = tDistributionCDF(mid, df)

    if (Math.abs(cdf - p) < tolerance) {
      return mid
    }

    if (cdf < p) {
      lo = mid
    } else {
      hi = mid
    }
  }

  return (lo + hi) / 2
}

/**
 * Bonferroni 校正
 *
 * 在多指标检验时控制族错误率（Family-Wise Error Rate）。
 * 校正后的显著性水平 = α / m，其中 m 为检验次数。
 *
 * 这是最保守的多重比较校正方法，
 * 适用于指标数量较少的场景。
 *
 * @param alpha - 原始显著性水平
 * @param numTests - 检验次数（指标数）
 * @returns 校正后的显著性水平
 */
export function bonferroniCorrection(alpha: number, numTests: number): number {
  if (numTests <= 0) return alpha
  return Math.min(alpha / numTests, 1)
}

// ─── 综合统计分析 ─────────────────────────────────────────

/**
 * 判断指标是否为二值型（0/1 数据）
 *
 * 二值指标（如 success_rate、error_rate）不适合使用 t 检验，
 * 应使用卡方检验或 Fisher 精确检验。
 *
 * @param metricName - 指标名称
 * @returns 是否为二值型指标
 */
export function isBinaryMetric(metricName: MetricType): boolean {
  return metricName === 'success_rate' || metricName === 'error_rate'
}

/**
 * 卡方检验（2×2 列联表）
 *
 * 适用于二值数据（0/1）的统计检验。
 * 比对二值数据使用 Welch's t-test 更合适，
 * 因为 t 检验假设数据服从正态分布，而二值数据不满足此假设。
 *
 * 列联表结构：
 * |        | 组A | 组B |
 * |--------|-----|-----|
 * | 成功   |  a  |  b  |
 * | 失败   |  c  |  d  |
 *
 * 卡方统计量：χ² = N(ad - bc)² / [(a+b)(c+d)(a+c)(b+d)]
 * Yates 校正：χ² = N(|ad - bc| - N/2)² / [(a+b)(c+d)(a+c)(b+d)]
 *
 * @param sampleA - 对照组样本（0/1 值数组）
 * @param sampleB - 实验组样本（0/1 值数组）
 * @param alpha - 显著性水平（默认 0.05）
 * @returns 统计检验结果
 */
export function chiSquareTest(
  sampleA: number[],
  sampleB: number[],
  alpha: number = 0.05,
): StatisticalResult {
  const n1 = sampleA.length
  const n2 = sampleB.length

  // 边界情况处理
  if (n1 < 2 || n2 < 2) {
    return {
      pValue: 1,
      effectSize: 0,
      confidenceInterval: [0, 0],
      isSignificant: false,
      method: 'Chi-square test (insufficient data)',
    }
  }

  // 构建 2×2 列联表
  const a = sampleA.filter(v => v === 1).length  // 组A成功数
  const c = sampleA.filter(v => v === 0).length  // 组A失败数
  const b = sampleB.filter(v => v === 1).length  // 组B成功数
  const d = sampleB.filter(v => v === 0).length  // 组B失败数

  const N = a + b + c + d

  // 如果任一边际和为 0，无法进行卡方检验
  if ((a + b) === 0 || (c + d) === 0 || (a + c) === 0 || (b + d) === 0) {
    // 退化为直接比较
    const rateA = n1 > 0 ? a / n1 : 0
    const rateB = n2 > 0 ? b / n2 : 0
    return {
      pValue: rateA === rateB ? 1 : 0,
      effectSize: rateB - rateA,
      confidenceInterval: [0, 0],
      isSignificant: rateA !== rateB,
      method: 'Chi-square test (zero marginal)',
    }
  }

  // Yates 校正的卡方统计量（对小样本更保守）
  const chiSquare = N * Math.pow(Math.abs(a * d - b * c) - N / 2, 2) /
    ((a + b) * (c + d) * (a + c) * (b + d))

  // 卡方分布的 CDF 近似（自由度=1）
  // P(χ² > x) = 1 - CDF_χ²(x, df=1)
  // 对于 df=1，CDF 可以用正态分布表示
  const pValue = chiSquarePValue(chiSquare, 1)

  // 效应量：Cramer's V（适用于 2×2 列联表，等于 Phi 系数）
  const cramersV = N > 0 ? Math.sqrt(chiSquare / N) : 0

  // 置信区间：使用比例差的正态近似
  const rateA = a / n1
  const rateB = b / n2
  const diff = rateB - rateA
  const seDiff = Math.sqrt(rateA * (1 - rateA) / n1 + rateB * (1 - rateB) / n2)
  const zCritical = 1.96 // 近似 α=0.05 的 z 临界值
  const ci: [number, number] = seDiff > 0
    ? [diff - zCritical * seDiff, diff + zCritical * seDiff]
    : [0, 0]

  return {
    pValue,
    effectSize: cramersV,
    confidenceInterval: ci,
    isSignificant: pValue < alpha,
    method: "Chi-square test (Yates' correction)",
  }
}

/**
 * 卡方分布的 p 值计算
 *
 * 计算 P(χ² ≥ x)，给定自由度 df。
 * 使用不完全伽马函数近似。
 *
 * @param x - 卡方统计量
 * @param df - 自由度
 * @returns p 值
 */
function chiSquarePValue(x: number, df: number): number {
  if (x <= 0) return 1

  // P(χ² ≥ x) = 1 - P(χ² < x) = 1 - γ(df/2, x/2) / Γ(df/2)
  // 使用正则化不完全伽马函数
  const a = df / 2
  const z = x / 2

  // 使用级数展开计算正则化不完全伽马函数
  const lnGammaA = logGamma(a)
  let sum = 0
  let term = 1 / a
  sum = term

  for (let n = 1; n < 200; n++) {
    term *= z / (a + n)
    sum += term
    if (Math.abs(term) < Math.abs(sum) * 1e-10) break
  }

  const lowerIncompleteGamma = Math.exp(-z + a * Math.log(z) - lnGammaA) * sum

  // P(χ² ≥ x) = 1 - lowerIncompleteGamma
  return Math.max(0, Math.min(1, 1 - lowerIncompleteGamma))
}

/**
 * 指标数据提取器
 *
 * 从 TaskResult 数组中提取指定指标的数值数组。
 *
 * @param results - 任务结果数组
 * @param metric - 指标类型
 * @returns 数值数组
 */
export function extractMetricValues(
  results: import('./types.js').TaskResult[],
  metric: MetricType,
): number[] {
  switch (metric) {
    case 'success_rate':
      // 成功=1，失败=0
      return results.map(r => r.success ? 1 : 0)

    case 'token_efficiency':
      // Token 使用量（越低越好）
      return results.map(r => r.tokenUsage.totalTokens)

    case 'tool_call_accuracy':
      // 工具调用准确率
      return results.map(r =>
        r.toolCallCount > 0 ? r.toolCallSuccessCount / r.toolCallCount : 1,
      )

    case 'error_rate':
      // 错误率（有错误=1，无错误=0）
      return results.map(r => r.errorMessages.length > 0 ? 1 : 0)

    case 'execution_time':
      // 执行时间（毫秒）
      return results.map(r => r.executionTime)

    case 'user_satisfaction':
      // 预留：当前用成功率近似
      return results.map(r => r.success ? 1 : 0)

    default:
      return []
  }
}

/**
 * 多指标综合统计检验
 *
 * 对多个指标分别进行 Welch's t-test，
 * 并应用 Bonferroni 校正控制族错误率。
 *
 * @param resultsA - 对照组任务结果
 * @param resultsB - 实验组任务结果
 * @param metrics - 要检验的指标列表
 * @param alpha - 原始显著性水平
 * @returns 各指标的统计检验结果
 */
export function multiMetricTest(
  resultsA: import('./types.js').TaskResult[],
  resultsB: import('./types.js').TaskResult[],
  metrics: MetricType[],
  alpha: number = 0.05,
): Map<MetricType, StatisticalResult> {
  const correctedAlpha = bonferroniCorrection(alpha, metrics.length)
  const resultMap = new Map<MetricType, StatisticalResult>()

  for (const metric of metrics) {
    const valuesA = extractMetricValues(resultsA, metric)
    const valuesB = extractMetricValues(resultsB, metric)

    // 对二值指标使用卡方检验，对连续指标使用 t 检验
    let result: StatisticalResult
    if (isBinaryMetric(metric)) {
      result = chiSquareTest(valuesA, valuesB, correctedAlpha)
      result.method = `Chi-square test (Bonferroni α=${correctedAlpha.toFixed(4)})`
    } else {
      result = welchTTest(valuesA, valuesB, correctedAlpha)
      result.method = `Welch's t-test (Bonferroni α=${correctedAlpha.toFixed(4)})`
    }

    resultMap.set(metric, result)
  }

  return resultMap
}

/**
 * 综合评估建议
 *
 * 根据多指标统计检验结果，给出综合建议。
 *
 * 决策规则：
 * - adopt：至少一个关键指标显著改善，且无指标显著退化
 * - reject：至少一个关键指标显著退化
 * - inconclusive：无显著差异
 *
 * @param metricResults - 各指标的统计检验结果
 * @param metrics - 指标方向信息
 * @returns 综合建议
 */
export function makeRecommendation(
  metricResults: Map<MetricType, StatisticalResult>,
  metrics: Array<{ type: MetricType; direction: MetricDirection }>,
): import('./types.js').TestRecommendation {
  let hasImprovement = false
  let hasRegression = false

  for (const { type, direction } of metrics) {
    const result = metricResults.get(type)
    if (!result) continue

    if (!result.isSignificant) continue

    // 判断效应量的方向是否为改进
    const isPositiveEffect =
      (direction === 'higher_is_better' && result.effectSize < 0) ||  // B > A
      (direction === 'lower_is_better' && result.effectSize > 0)      // B < A（A > B，B 更低）

    const isNegativeEffect =
      (direction === 'higher_is_better' && result.effectSize > 0) ||  // A > B（B 更差）
      (direction === 'lower_is_better' && result.effectSize < 0)      // B > A（B 更高，更差）

    if (isPositiveEffect) {
      hasImprovement = true
    }
    if (isNegativeEffect) {
      hasRegression = true
    }
  }

  if (hasRegression) return 'reject'
  if (hasImprovement) return 'adopt'
  return 'inconclusive'
}

/**
 * 计算综合置信度
 *
 * 基于统计显著性和效应量计算置信度（0-1）。
 * 置信度越高，说明结果越可靠。
 *
 * @param metricResults - 各指标的统计检验结果
 * @returns 置信度
 */
export function computeConfidence(
  metricResults: Map<MetricType, StatisticalResult>,
): number {
  if (metricResults.size === 0) return 0

  let totalConfidence = 0
  let count = 0

  for (const result of metricResults.values()) {
    // 基于 p 值和效应量计算单项置信度
    // p 值越小越可信，效应量越大越有意义
    const pConfidence = 1 - result.pValue
    const dConfidence = Math.min(Math.abs(result.effectSize) / 2, 1) // 标准化到 0-1

    // 综合置信度 = p 值置信度 * 0.6 + 效应量置信度 * 0.4
    const confidence = pConfidence * 0.6 + dConfidence * 0.4
    totalConfidence += confidence
    count++
  }

  return count > 0 ? totalConfidence / count : 0
}