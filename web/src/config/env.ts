/**
 * 前端环境配置
 *
 * 所有环境相关的配置集中在此管理，
 * 支持通过 Vite 环境变量覆盖。
 *
 * @module config/env
 */

/** API 基础地址 */
export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? '/api'

/** WebSocket 地址 */
export const WS_URL = import.meta.env.VITE_WS_URL ?? (() => {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${proto}//${location.host}/ws`
})()

/** Pipeline 默认 Base URL */
export const DEFAULT_PIPELINE_BASE_URL = import.meta.env.VITE_PIPELINE_BASE_URL ?? 'https://apihub.agnes-ai.com/v1'

/** Pipeline 默认模型名称 */
export const DEFAULT_PIPELINE_MODEL = import.meta.env.VITE_PIPELINE_MODEL ?? 'agnes-1.5-flash'

/** 是否为开发模式 */
export const IS_DEV = import.meta.env.DEV

/** 应用版本 */
export const APP_VERSION = import.meta.env.VITE_APP_VERSION ?? '0.1.0'