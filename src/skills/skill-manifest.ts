/**
 * SkillManifest — Skill 元数据清单
 *
 * 从 SKILL.md 的 YAML front matter 解析而来，
 * 作为 Skill 注册、前端展示、配置面板的核心数据载体。
 *
 * @module skills/skill-manifest
 */

import type { SkillId } from '../types/skill.js'

/**
 * Agent Loop 阶段枚举
 *
 * 内置 Skill 在 Agent Loop 执行流程中所处的逻辑阶段，
 * 包括请求预处理、权限与安全、工具执行、后处理、协作与验证五个阶段。
 */
export type AgentLoopPhase = 'preprocess' | 'security' | 'tool-execution' | 'postprocess' | 'collaboration'

/**
 * Skill 配置面板字段定义
 *
 * 描述 Skill 在前端配置面板中暴露的可配置字段，
 * 支持多种输入类型（toggle、select、slider 等）。
 */
export interface SkillConfigField {
  /** 字段键名（唯一标识） */
  key: string
  /** 前端显示名称 */
  label: string
  /** 输入控件类型 */
  type: 'toggle' | 'select' | 'slider' | 'text' | 'textarea' | 'number'
  /** 默认值 */
  defaultValue: unknown
  /** 字段描述说明 */
  description?: string
  /** select 类型的选项列表 */
  options?: Array<{ label: string; value: unknown }>
  /** slider/number 类型的最小值 */
  min?: number
  /** slider/number 类型的最大值 */
  max?: number
  /** slider/number 类型的步进值 */
  step?: number
  /** 数值单位（如 "ms"、"%"） */
  unit?: string
}

/**
 * Skill 元数据清单 — 从 SKILL.md front matter 解析
 *
 * 每个 Skill 目录下的 SKILL.md 文件头部可包含 YAML front matter，
 * 用于声明该 Skill 的元数据信息。若 front matter 不存在，
 * 则由 SkillScanner 从标题和内容推断部分字段。
 */
export interface SkillManifest {
  /** Skill 唯一标识（kebab-case，对应目录名） */
  id: SkillId
  /** 版本号 */
  version: number
  /** 策略类型：提示词策略、规则策略 或 脚本策略 */
  type: 'prompt' | 'rules' | 'script'
  /** 前端显示名称 */
  label: string
  /** 功能描述 */
  description: string
  /** 节点分类 */
  category: 'strategy' | 'function' | 'entry' | 'exit'
  /** 图标标识（对应前端 iconMap 中的 key） */
  icon?: string
  /** 子策略目录路径（相对于 Skill 目录） */
  strategiesDir?: string
  /** 提示词段落组装顺序 */
  sectionOrder?: string[]
  /** 静态/动态边界标记 */
  boundaryMarker?: string
  /** 配置面板字段定义（可选，覆盖默认空数组） */
  fields?: SkillConfigField[]
  /** Agent Loop 阶段（可选，由内置阶段映射表或配置注入） */
  phase?: AgentLoopPhase
  /** 阶段内排序位置（可选，由内置阶段映射表或配置注入） */
  orderInPhase?: number
  /** S15: 条件激活路径模式列表（glob 模式，仅在这些路径下激活） */
  paths?: string[]
  /** 脚本入口文件路径（相对于 SKILL.md 所在目录，type='script' 时必填） */
  script?: string
  /** 脚本运行时（默认 'python3'） */
  runtime?: string
  /** 脚本超时毫秒数（默认 30000） */
  timeout?: number
}