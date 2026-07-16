/**
 * Mining 模块导出
 *
 * 失败轨迹聚类 (Weakness Mining) — 从 Self-Harness 论文借鉴
 * 将执行轨迹按失败模式聚类，避免为孤立偶发错误生成不必要的 Patch。
 *
 * @module evolution/mining
 */

export { FailureClusterer } from './failure-clusterer.js'
export type {
  FailureCluster,
  EvidenceBundle,
  FailureClustererConfig,
} from './failure-clusterer.js'