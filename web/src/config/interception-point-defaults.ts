/**
 * 拦截点默认 Skill 配置
 *
 * 将硬编码的 defaultSkillIds 提取到配置文件中，
 * 便于维护和扩展。后端 API 也可动态覆盖这些默认值。
 *
 * @module config/interception-point-defaults
 */

/**
 * 拦截点默认 Skill 映射
 *
 * key: 拦截点 ID
 * value: 默认挂载的 Skill ID 列表
 */
export const DEFAULT_SKILL_IDS: Record<string, string[]> = {
  preprocess: [
    'cache-guard',
    'context-pipeline',
    'prompt-assembly',
    'prompt-cache',
    'context-hygiene-system',
    'compression',
    'system-prompt',
    'prompt-optimize',
  ],
  security: [
    'permission-guard',
    'loop-guard',
    'behavior-institutionalization',
    'blast-radius-permission',
    'permission',
  ],
  llm: [],
  execute: [
    'hook-governance',
    'tool-runtime-pipeline',
    'tool-execution',
    'blast-radius-permission',
    'permission',
    'skill-workflow',
  ],
  postprocess: [
    'message-postprocess',
  ],
  decide: [
    'behavior-institutionalization',
  ],
  output: [
    'multi-agent-orchestration',
    'agent-lifecycle',
    'mcp-integration',
    'verification-agent',
  ],
  'error-recovery': [
    'error-recovery',
  ],
}