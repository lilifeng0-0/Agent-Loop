/**
 * 节点 Tooltip 描述数据配置
 *
 * 定义所有拦截点、Entry/Exit、CLI 工具节点的完整 tooltip 内容，
 * 包含节点名称、作用描述和使用方法说明。
 *
 * @module config/node-tooltip-descriptions
 */

/** 节点 Tooltip 内容 */
export interface NodeTooltipContent {
  /** 节点标题 */
  title: string
  /** 节点作用描述 */
  purpose: string
  /** 使用方法说明 */
  usage: string
}

/** 拦截点 tooltip 映射（key 为拦截点 id） */
export const INTERCEPTION_POINT_TOOLTIPS: Record<string, NodeTooltipContent> = {
  preprocess: {
    title: '预处理',
    purpose:
      'Agent Loop 迭代的第一步，负责组装发送给 LLM 的完整 prompt。包括系统提示注入、上下文记忆加载、对话历史压缩、Prompt 优化等。确保 LLM 收到的请求包含所有必要信息且在 Token 预算内。',
    usage:
      '将预处理类 Skill（如上下文压缩、系统提示、Prompt 组装等）拖拽到此拦截点上挂载。Agent Loop 每轮迭代开始时自动执行此拦截点上的所有 Skill。',
  },
  llm: {
    title: 'LLM 调用',
    purpose:
      '负责与 LLM 服务的通信，发送组装好的 prompt 并接收流式响应。此拦截点通常不挂载额外 Skill，LLM 调用本身由引擎核心处理。',
    usage:
      '此拦截点为 LLM 调用的核心通道，通常无需额外配置。可在设置面板中选择使用的模型。',
  },
  security: {
    title: '权限与安全',
    purpose:
      '在工具执行前进行权限检查和安全防护。包括权限守卫（确认用户授权）、爆炸半径权限（限制工具执行的影响范围）、行为制度化（防止异常行为）、循环守卫（防止无限循环）等。',
    usage:
      '将安全类 Skill 拖拽到此拦截点上。当 Agent Loop 需要执行工具时，会先经过此拦截点进行权限审核，未通过的操作将被拒绝。',
  },
  execute: {
    title: '执行',
    purpose:
      '执行 LLM 请求的工具调用。包括工具运行管道（管理工具的执行流程）、Hook 治理（执行前后钩子）、工具执行核心、Skill 工作流（组合多个工具调用）等。',
    usage:
      '将执行类 Skill 拖拽到此拦截点上。当 LLM 返回工具调用请求时，此拦截点负责调度和执行对应工具，并将结果返回给 LLM。',
  },
  postprocess: {
    title: '后处理',
    purpose:
      '对 LLM 响应和工具执行结果进行后处理。包括消息格式化、内容清理、检查点写入等。确保输出内容符合预期格式和质量标准。',
    usage:
      '将后处理类 Skill 拖拽到此拦截点上。Agent Loop 每轮迭代结束时自动执行此拦截点上的 Skill，对输出内容进行最终处理。',
  },
  decide: {
    title: '判定',
    purpose:
      '决定 Agent Loop 是否继续下一轮迭代。根据 LLM 响应判断是否还需要执行更多操作（如还有未完成的工具调用），或者任务已完成可以结束循环。',
    usage:
      '此拦截点控制循环的终止条件。可配置最大迭代次数和循环条件。行为制度化 Skill 会在此拦截点判断是否应继续循环。',
  },
  output: {
    title: '输出',
    purpose:
      '处理最终输出和多 Agent 协作。包括多 Agent 编排（协调多个 Agent 协同工作）、Agent 生命周期管理、MCP 集成（外部工具服务连接）、验证 Agent（检查输出质量）等。',
    usage:
      '将输出类 Skill 拖拽到此拦截点上。当 Agent Loop 完成循环后，此拦截点负责最终输出的处理和验证。',
  },
  'error-recovery': {
    title: '错误恢复',
    purpose:
      '处理执行过程中的错误和异常。包括错误检测、自动重试、降级策略、Fork Agent 分支恢复等。确保 Agent Loop 在遇到错误时能够优雅恢复而非直接崩溃。',
    usage:
      '将错误恢复类 Skill 拖拽到此拦截点上。当任何拦截点执行出错时，错误会被路由到此拦截点进行处理。',
  },
}

/** 非 Skill 节点 tooltip 映射（key 为 subType） */
export const NON_SKILL_NODE_TOOLTIPS: Record<string, NodeTooltipContent> = {
  entry: {
    title: '入口',
    purpose:
      '工作流的起点，接收用户输入的消息。入口节点是 Agent Loop 处理用户请求的入口，将用户消息传递给预处理拦截点。',
    usage:
      '拖拽到画布作为工作流的起始节点。每个工作流至少需要一个入口节点。入口节点自动连接到预处理拦截点。',
  },
  exit: {
    title: '出口',
    purpose:
      '工作流的终点，将 Agent Loop 的最终输出展示到对话框。出口节点接收后处理拦截点的输出，完成整个处理流程。',
    usage:
      '拖拽到画布作为工作流的终止节点。每个工作流至少需要一个出口节点。出口节点自动接收输出拦截点的结果。',
  },
  cli: {
    title: 'CLI 工具',
    purpose:
      '执行外部 CLI 命令（如 claude code）。支持配置命令、参数、工作目录和环境变量，并提供实时输出查看。',
    usage:
      '拖拽到画布后，点击节点配置要执行的 CLI 命令和参数。支持设置工作目录和环境变量。执行后可在节点内查看实时输出。',
  },
}

/**
 * Skill 通用使用方法模板（用于动态 Skill）
 *
 * @param label - Skill 显示名称
 * @param description - Skill 功能描述
 * @param interceptionPointLabel - 所属拦截点名称
 * @returns 组装好的 NodeTooltipContent
 */
export function getSkillTooltip(
  label: string,
  description: string,
  interceptionPointLabel: string,
): NodeTooltipContent {
  return {
    title: label,
    purpose: description,
    usage: `此 Skill 挂载在「${interceptionPointLabel}」拦截点上。拖拽到画布即可使用，可在节点配置面板中调整参数。`,
  }
}