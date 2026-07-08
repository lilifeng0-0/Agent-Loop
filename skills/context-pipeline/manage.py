"""
manage.py — 四层渐进式上下文管理管道

从 stdin 读取 JSON 上下文，根据上下文使用率依次触发四层压缩策略：
  层1: Snip — 裁剪旧消息（零成本）
  层2: Microcompact — 缓存编辑，删除旧工具结果（零成本）
  层3: Context Collapse — 消息分组折叠（零成本）
  层4: Autocompact — LLM 摘要压缩（1 次 API 调用）

输出 EnforcementOutput 格式的 JSON 到 stdout。
仅使用 Python 标准库。
"""

from __future__ import annotations

import json
import sys

# 将当前目录加入模块搜索路径，以便导入 compact 模块
import os

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from compact import (
    calculate_snip_count,
    calculate_tool_result_budget,
    calculate_usage_ratio,
    find_cached_deletions,
    find_collapse_groups,
)


# ── 默认阈值配置 ──────────────────────────────────────────────
DEFAULT_SNIP_THRESHOLD = 0.5
DEFAULT_MICROCOMPACT_THRESHOLD = 0.6
DEFAULT_COLLAPSE_THRESHOLD = 0.75
DEFAULT_AUTOCOMPACT_THRESHOLD = 0.85

# ── Autocompact 保留参数 ─────────────────────────────────────
AUTOCOMPACT_KEEP_RECENT_TURNS = 5
AUTOCOMPACT_KEEP_RECENT_FILES = 3


def read_input() -> dict:
    """
    从 stdin 读取 JSON 输入。

    期望的输入格式：
    {
        "messages": [...],
        "tokenUsage": {"promptTokens": ..., "completionTokens": ..., "totalTokens": ...},
        "modelConfig": {"model": "...", "maxTokens": ...},
        "params": {"snipThreshold": 0.5, ...}
    }

    Returns:
        dict: 解析后的输入数据

    Raises:
        SystemExit: 输入为空或 JSON 解析失败时，输出错误信息并退出
    """
    raw = sys.stdin.read()
    if not raw.strip():
        output_error("stdin 为空，未收到任何输入数据")
        sys.exit(1)

    try:
        return json.loads(raw)
    except json.JSONDecodeError as e:
        output_error(f"JSON 解析失败: {e}")
        sys.exit(1)


def output_error(message: str) -> None:
    """
    输出错误格式的 EnforcementOutput JSON。

    Args:
        message: 错误信息
    """
    result = {
        "decision": "error",
        "reason": message,
        "modifiedData": None,
    }
    print(json.dumps(result, ensure_ascii=False))


def output_result(decision: str, reason: str, modified_data: dict | None) -> None:
    """
    输出 EnforcementOutput 格式的 JSON 到 stdout。

    Args:
        decision: 决策类型（pass / modify / error）
        reason: 决策原因说明
        modified_data: 修改后的数据（modify 时必填）
    """
    result = {
        "decision": decision,
        "reason": reason,
        "modifiedData": modified_data,
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))


def run_pipeline(data: dict) -> None:
    """
    执行四层渐进式上下文管理管道。

    按阈值从低到高依次检查四层管道的触发条件，
    收集所有触发的压缩动作，计算工具结果预算，
    最终输出 EnforcementOutput JSON。

    Args:
        data: 从 stdin 解析的输入数据
    """
    # ── 提取输入字段 ──
    messages = data.get("messages", [])
    token_usage = data.get("tokenUsage", {})
    model_config = data.get("modelConfig", {})
    params = data.get("params", {})

    # ── 读取管道状态：如果 cache-guard 检测到缓存违反，加大压缩力度 ──
    pipeline_state = params.get("pipelineState", {})
    cache_violation = pipeline_state.get("cache-guard", {}).get("decision") == "modify"

    # ── 读取阈值参数（带默认值兜底） ──
    snip_threshold = params.get("snipThreshold", DEFAULT_SNIP_THRESHOLD)
    microcompact_threshold = params.get("microcompactThreshold", DEFAULT_MICROCOMPACT_THRESHOLD)
    collapse_threshold = params.get("collapseThreshold", DEFAULT_COLLAPSE_THRESHOLD)
    autocompact_threshold = params.get("autocompactThreshold", DEFAULT_AUTOCOMPACT_THRESHOLD)

    # 如果 cache-guard 检测到缓存违反，降低阈值以加大压缩力度
    if cache_violation:
        snip_threshold = min(snip_threshold, 0.4)
        microcompact_threshold = min(microcompact_threshold, 0.5)
        collapse_threshold = min(collapse_threshold, 0.65)
        autocompact_threshold = min(autocompact_threshold, 0.75)

    # ── 计算上下文使用率 ──
    usage_ratio = calculate_usage_ratio(token_usage, model_config)

    # ── 收集压缩动作 ──
    compaction_actions: list[dict] = []

    # ── 层1: Snip — 裁剪旧消息 ──
    if usage_ratio > snip_threshold:
        snip_count = calculate_snip_count(messages, usage_ratio)
        if snip_count > 0:
            # 生成裁剪比例说明
            if usage_ratio < 0.6:
                ratio_desc = "1/8"
            elif usage_ratio < 0.8:
                ratio_desc = "1/4"
            else:
                ratio_desc = "1/3"

            compaction_actions.append({
                "type": "snip",
                "count": snip_count,
                "reason": f"使用率 {usage_ratio:.0%} 超过阈值 {snip_threshold:.0%}，裁剪 {ratio_desc} 旧消息（共 {snip_count} 条）",
            })

    # ── 层2: Microcompact — 缓存编辑（删除旧工具结果） ──
    if usage_ratio > microcompact_threshold:
        deletions = find_cached_deletions(messages, threshold_turns=5)
        if deletions:
            compaction_actions.append({
                "type": "microcompact",
                "deletions": deletions,
                "reason": f"使用率 {usage_ratio:.0%} 超过阈值 {microcompact_threshold:.0%}，删除 {len(deletions)} 条超过 5 轮的旧工具结果",
            })

    # ── 层3: Context Collapse — 消息分组折叠 ──
    if usage_ratio > collapse_threshold:
        collapse_groups = find_collapse_groups(messages, min_group_size=3)
        if collapse_groups:
            total_collapsed = sum(len(g) for g in collapse_groups)
            compaction_actions.append({
                "type": "collapse",
                "groups": collapse_groups,
                "reason": f"使用率 {usage_ratio:.0%} 超过阈值 {collapse_threshold:.0%}，折叠 {len(collapse_groups)} 组共 {total_collapsed} 条连续助手消息",
            })

    # ── 层4: Autocompact — LLM 摘要压缩 ──
    if usage_ratio > autocompact_threshold:
        compaction_actions.append({
            "type": "autocompact",
            "keepRecentTurns": AUTOCOMPACT_KEEP_RECENT_TURNS,
            "keepRecentFiles": AUTOCOMPACT_KEEP_RECENT_FILES,
            "reason": f"使用率 {usage_ratio:.0%} 超过阈值 {autocompact_threshold:.0%}，触发 LLM 摘要压缩（保留最近 {AUTOCOMPACT_KEEP_RECENT_TURNS} 轮对话、{AUTOCOMPACT_KEEP_RECENT_FILES} 个编辑文件）",
        })

    # ── 计算工具结果预算 ──
    max_tokens = model_config.get("maxTokens", 200000)
    tool_result_budget = calculate_tool_result_budget(max_tokens, usage_ratio)

    # ── 生成输出 ──
    if not compaction_actions:
        # 无需压缩，直接放行
        output_result(
            decision="pass",
            reason=f"上下文使用率 {usage_ratio:.0%}，未触发任何压缩阈值",
            modified_data=None,
        )
    else:
        # 有压缩动作，返回修改指令
        output_result(
            decision="modify",
            reason=f"上下文管道：{len(compaction_actions)} 个动作，使用率 {usage_ratio:.0%}",
            modified_data={
                "compactionActions": compaction_actions,
                "toolResultBudget": tool_result_budget,
                "usageRatio": round(usage_ratio, 4),
            },
        )


def main() -> None:
    """
    脚本入口函数。

    读取 stdin 输入，执行上下文管理管道，输出结果到 stdout。
    捕获未预期的异常并输出错误格式的 EnforcementOutput。
    """
    try:
        data = read_input()
        run_pipeline(data)
    except Exception as e:
        output_error(f"上下文管道执行异常: {e}")
        sys.exit(1)


if __name__ == "__main__":
    main()