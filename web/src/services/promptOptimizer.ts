import { wsClient } from './ws-client'

const OPTIMIZE_EVENT = 'prompt:optimize'

/** API 基础路径 */
const API_BASE = import.meta.env.VITE_API_BASE || ''

export async function optimizePrompt(content: string): Promise<string> {
  // 优先使用 HTTP API（服务端使用 prompt-optimize 技能进行深度优化）
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), 30000)
  try {
    const res = await fetch(`${API_BASE}/api/templates/optimize-input`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: content }),
      signal: controller.signal,
    })
    if (res.ok) {
      const data = await res.json() as { optimized?: string; unchanged?: boolean; error?: string }
      // 后端明确标记未变更，视为优化失败，回退到本地优化
      if (data.unchanged) {
        // 回退到本地优化
      } else if (data.optimized && data.optimized.trim() && data.optimized.trim() !== content) {
        return data.optimized.trim()
      }
      // optimized 为空或与原文相同，回退到本地优化
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      // 请求超时，回退到本地优化
    }
    // 其他错误，回退到本地优化
  } finally {
    clearTimeout(timeoutId)
  }

  // 回退：尝试 WebSocket
  // P1-5 修复：为每个请求生成唯一 ID，handler 中校验请求 ID，防止并发竞态
  if (wsClient.connected) {
    const requestId = `optimize-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    return new Promise((resolve) => {
      const handler = (data: unknown) => {
        const d = data as { optimized: string; requestId?: string }
        // P1-5 修复：校验请求 ID，只消费属于自己的响应
        if (d.requestId && d.requestId !== requestId) {
          // 不是自己的响应，忽略（让对应的 handler 处理）
          return
        }
        wsClient.off(OPTIMIZE_EVENT, handler)
        resolve(d.optimized)
      }
      wsClient.on(OPTIMIZE_EVENT, handler)
      // P1-5 修复：发送时携带 requestId
      wsClient.send(OPTIMIZE_EVENT, { content, requestId })

      setTimeout(() => {
        wsClient.off(OPTIMIZE_EVENT, handler)
        resolve(applyLocalOptimization(content))
      }, 5000)
    })
  }

  return applyLocalOptimization(content)
}

/**
 * 客户端本地优化（不依赖 LLM）
 *
 * 基于 prompt-optimize 技能的诊断协议，对用户输入进行结构化优化：
 * 1. 识别输入类型（描述性文本 vs 提示词）
 * 2. 补充基础结构（角色、任务、格式）
 * 3. 具体化模糊表述
 * 4. 添加输出格式要求
 */
function applyLocalOptimization(content: string): string {
  const text = content.trim()
  if (!text) return text

  // 检测输入类型
  const isDescription = isLikelyDescription(text)
  const hasRole = /^(你|You|作为|Act as|你是)/.test(text)
  const hasFormat = /(格式|format|JSON|XML|列表|表格|markdown)/i.test(text)
  const hasTask = /(请|分析|列出|总结|写|生成|翻译|解释|比较|提取|设计|创建|编写|描述|评估)/.test(text)

  const parts: string[] = []

  // 1. 角色定义（如果缺少）
  if (!hasRole) {
    const role = inferRole(text)
    parts.push(`你是一个${role}。`)
  }

  // 2. 任务描述
  if (isDescription && !hasTask) {
    // 描述性文本 → 转化为提示词
    parts.push(`请根据以下描述生成详细的内容：\n\n${text}`)
  } else if (!hasTask) {
    parts.push(`请完成以下任务：\n\n${text}`)
  } else {
    parts.push(text)
  }

  // 3. 输出格式（如果缺少）
  if (!hasFormat) {
    const format = inferFormat(text)
    parts.push(`\n\n输出要求：\n- 格式：${format}\n- 语言：中文\n- 请直接给出结果，跳过不必要的前言`)
  }

  return parts.join('\n\n')
}

/**
 * 判断输入是否为描述性文本（而非提示词）
 */
function isLikelyDescription(text: string): boolean {
  // 没有祈使句标记，且包含描述性词汇
  const hasImperative = /^(请|帮我|给我|写|做|生成|创建|设计|分析|列出|总结|翻译|解释)/.test(text)
  if (hasImperative) return false

  // 短文本且无标点结构，通常是描述
  if (text.length < 50 && !text.includes('\n') && !text.includes('：')) return true

  return false
}

/**
 * 根据内容推断角色
 */
function inferRole(text: string): string {
  if (/(代码|编程|函数|bug|debug|API|程序|开发|软件)/i.test(text)) return '资深软件工程师'
  if (/(数据|统计|分析|报表|指标|趋势)/i.test(text)) return '数据分析专家'
  if (/(文章|文案|写作|博客|内容|描述|故事)/i.test(text)) return '专业文案撰写师'
  if (/(设计|UI|界面|用户体验|交互|视觉)/i.test(text)) return 'UI/UX 设计专家'
  if (/(翻译|英文|中文|语言)/i.test(text)) return '专业翻译'
  if (/(画|图|图片|图像|绘画|插画|少女|风景|人物|河边|海边|森林|轻纱|古风|唯美|写实|油画|水彩|素描|肖像|山水)/i.test(text)) return '数字绘画大师，擅长细腻的光影和色彩表现'
  if (/(商业|策略|营销|市场|产品)/i.test(text)) return '商业策略顾问'
  return '专业助手'
}

/**
 * 根据内容推断输出格式
 */
function inferFormat(text: string): string {
  if (/(列表|清单|要点|步骤)/.test(text)) return '编号列表'
  if (/(比较|对比|差异)/.test(text)) return '对比表格'
  if (/(代码|函数|实现|编程)/.test(text)) return '代码块 + 注释说明'
  if (/(画|图|图片|图像|绘画|插画|少女|风景|人物|河边|海边|森林|轻纱|古风|唯美|写实|油画|水彩|素描|肖像|山水)/i.test(text)) return '详细的画面描述（含人物、场景、光线、色调、画风参数）'
  if (/(分析|评估|报告)/.test(text)) return '结构化报告（摘要 + 详细分析 + 结论）'
  return '结构化文本（标题 + 正文 + 总结）'
}