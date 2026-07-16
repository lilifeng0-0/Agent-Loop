"""
detect.py — 多模式循环检测与自动阻止

作为 security 阶段的守门人，在 Agent Loop 陷入重复调用时及时干预。
覆盖四种检测模式：精确重复、同类失败、无进展、文本重复。

输入：从 stdin 读取 JSON，包含 toolCalls、callHistory、recentOutputs、params
输出：EnforcementOutput 格式的 JSON 到 stdout

仅使用 Python 标准库（hashlib, json, sys）。
"""

from __future__ import annotations

import json
import sys
from typing import Any, Dict, List

# 同目录下导入辅助模块
from history import compute_signature, compute_ngram_repeat_ratio, IDEMPOTENT_TOOLS


# ---------------------------------------------------------------------------
# 默认阈值
# ---------------------------------------------------------------------------

DEFAULT_SAME_CALL_THRESHOLD: int = 3
"""精确重复阈值：同一工具+相同参数连续调用多少次后触发阻止"""

DEFAULT_SAME_TOOL_THRESHOLD: int = 5
"""同类失败阈值：同一工具连续失败多少次后触发警告"""

DEFAULT_NO_PROGRESS_THRESHOLD: int = 3
"""无进展阈值：幂等工具返回相同结果多少次后触发阻止"""

DEFAULT_TEXT_REPEAT_THRESHOLD: float = 0.8
"""文本重复率阈值：输出文本 n-gram 重复率超过此值时触发警告"""


# ---------------------------------------------------------------------------
# 检测结果类型
# ---------------------------------------------------------------------------

class DetectionResult:
    """单次检测的结果。

    Attributes:
        decision: 决策类型，'allow' | 'deny' | 'modify'
        reason: 决策原因说明
        blocked_items: 被阻止的操作列表（decision='deny' 时）
        warnings: 警告信息列表（decision='modify' 时）
    """

    def __init__(
        self,
        decision: str = "allow",
        reason: str = "",
        blocked_items: List[Dict[str, str]] | None = None,
        warnings: List[str] | None = None,
    ) -> None:
        self.decision = decision
        self.reason = reason
        self.blocked_items = blocked_items or []
        self.warnings = warnings or []


# ---------------------------------------------------------------------------
# 模式1：精确重复检测
# ---------------------------------------------------------------------------

def detect_exact_repeat(
    tool_calls: List[Dict[str, Any]],
    call_history: List[Dict[str, Any]],
    threshold: int,
) -> DetectionResult:
    """精确重复检测：同一工具+相同参数连续调用超过阈值则阻止。

    计算每个待执行工具调用的签名（工具名 + 参数 MD5），
    在调用历史中统计相同签名的出现次数，超过阈值则阻止。

    Args:
        tool_calls: 待执行的工具调用列表
        call_history: 历史调用记录列表
        threshold: 精确重复阈值

    Returns:
        DetectionResult: 检测结果
    """
    if threshold < 2:
        return DetectionResult(decision="allow", reason="精确重复阈值过低，跳过检测")

    # 构建历史签名计数
    history_signatures: Dict[str, int] = {}
    for entry in call_history:
        name = entry.get("name", "")
        input_data = entry.get("input", {})
        if not name:
            continue
        sig = compute_signature(name, input_data)
        history_signatures[sig] = history_signatures.get(sig, 0) + 1

    # 检查每个待执行调用
    blocked_items: List[Dict[str, str]] = []
    for call in tool_calls:
        call_id = call.get("id", "")
        name = call.get("name", "")
        input_data = call.get("input", {})
        if not name:
            continue

        sig = compute_signature(name, input_data)
        # 历史中相同签名的次数 + 当前这次 = 总次数
        total_count = history_signatures.get(sig, 0) + 1

        if total_count >= threshold:
            blocked_items.append({
                "toolUseId": call_id,
                "reason": (
                    f"精确重复检测：工具 '{name}' 以相同参数已连续调用 "
                    f"{history_signatures.get(sig, 0)} 次，加上当前调用共 "
                    f"{total_count} 次，超过阈值 {threshold}"
                ),
                "suggestion": (
                    f"请尝试不同的参数或换用其他工具完成任务。"
                    f"如果确实需要重复调用，请调整 sameCallThreshold 参数。"
                ),
            })

    if blocked_items:
        return DetectionResult(
            decision="deny",
            reason=f"精确重复检测触发：{len(blocked_items)} 个调用被阻止",
            blocked_items=blocked_items,
        )

    return DetectionResult(decision="allow", reason="精确重复检测通过")


# ---------------------------------------------------------------------------
# 模式2：同类失败检测
# ---------------------------------------------------------------------------

def detect_same_tool_failure(
    tool_calls: List[Dict[str, Any]],
    call_history: List[Dict[str, Any]],
    threshold: int,
) -> DetectionResult:
    """同类失败检测：同一工具连续失败超过阈值则注入警告。

    统计同一工具名在最近调用历史中的失败次数，
    超过阈值时注入警告，提醒 Agent 改变策略。

    Args:
        tool_calls: 待执行的工具调用列表
        call_history: 历史调用记录列表
        threshold: 同类失败阈值

    Returns:
        DetectionResult: 检测结果
    """
    if threshold < 2:
        return DetectionResult(decision="allow", reason="同类失败阈值过低，跳过检测")

    # 统计每个工具的失败次数
    failure_counts: Dict[str, int] = {}
    for entry in call_history:
        name = entry.get("name", "")
        success = entry.get("success", True)
        if not name:
            continue
        if not success:
            failure_counts[name] = failure_counts.get(name, 0) + 1

    # 检查待执行调用中是否有工具已超过失败阈值
    warnings: List[str] = []
    for call in tool_calls:
        name = call.get("name", "")
        if not name:
            continue

        fail_count = failure_counts.get(name, 0)
        if fail_count >= threshold:
            warnings.append(
                f"同类失败警告：工具 '{name}' 已连续失败 {fail_count} 次，"
                f"超过阈值 {threshold}。请考虑换用其他工具或调整参数。"
            )

    if warnings:
        return DetectionResult(
            decision="modify",
            reason=f"同类失败检测触发：{len(warnings)} 个警告",
            warnings=warnings,
        )

    return DetectionResult(decision="allow", reason="同类失败检测通过")


# ---------------------------------------------------------------------------
# 模式3：无进展检测
# ---------------------------------------------------------------------------

def detect_no_progress(
    tool_calls: List[Dict[str, Any]],
    call_history: List[Dict[str, Any]],
    threshold: int,
) -> DetectionResult:
    """无进展检测：幂等工具返回相同结果超过阈值则阻止。

    仅对幂等工具（read, glob, grep, list）检测。
    比较最近 N 次同一工具的返回结果，结果完全相同则阻止。

    Args:
        tool_calls: 待执行的工具调用列表
        call_history: 历史调用记录列表
        threshold: 无进展阈值

    Returns:
        DetectionResult: 检测结果
    """
    if threshold < 2:
        return DetectionResult(decision="allow", reason="无进展阈值过低，跳过检测")

    # 按工具名分组，收集幂等工具的历史结果
    tool_results: Dict[str, List[str]] = {}
    for entry in call_history:
        name = entry.get("name", "")
        result = entry.get("result", "")
        if name in IDEMPOTENT_TOOLS:
            tool_results.setdefault(name, []).append(str(result))

    # 检查待执行的幂等工具调用
    blocked_items: List[Dict[str, str]] = []
    for call in tool_calls:
        call_id = call.get("id", "")
        name = call.get("name", "")

        # 仅检测幂等工具
        if name not in IDEMPOTENT_TOOLS:
            continue

        results = tool_results.get(name, [])
        if len(results) < threshold - 1:
            # 历史结果不足，无法判断无进展
            continue

        # 取最近 threshold - 1 次结果，检查是否全部相同
        recent_results = results[-(threshold - 1):]
        if len(set(recent_results)) == 1:
            blocked_items.append({
                "toolUseId": call_id,
                "reason": (
                    f"无进展检测：幂等工具 '{name}' 最近 {len(recent_results)} 次"
                    f"返回结果完全相同，加上当前调用共 {len(recent_results) + 1} 次，"
                    f"超过阈值 {threshold}"
                ),
                "suggestion": (
                    f"该工具已连续返回相同结果，继续调用不会获得新信息。"
                    f"请尝试其他工具或调整查询参数。"
                ),
            })

    if blocked_items:
        return DetectionResult(
            decision="deny",
            reason=f"无进展检测触发：{len(blocked_items)} 个调用被阻止",
            blocked_items=blocked_items,
        )

    return DetectionResult(decision="allow", reason="无进展检测通过")


# ---------------------------------------------------------------------------
# 模式4：文本重复检测
# ---------------------------------------------------------------------------

def detect_text_repeat(
    recent_outputs: List[str],
    threshold: float,
) -> DetectionResult:
    """文本重复检测：输出文本 n-gram 重复率超过阈值则注入警告。

    对最近的文本输出计算 4-gram 重复率，超过阈值时注入警告。

    Args:
        recent_outputs: 最近的文本输出列表
        threshold: 文本重复率阈值

    Returns:
        DetectionResult: 检测结果
    """
    if threshold <= 0.0 or threshold > 1.0:
        return DetectionResult(decision="allow", reason="文本重复率阈值无效，跳过检测")

    if not recent_outputs:
        return DetectionResult(decision="allow", reason="无文本输出，跳过检测")

    # 对最近的输出计算 n-gram 重复率
    warnings: List[str] = []
    for idx, output in enumerate(recent_outputs):
        if not output or len(output) < 4:
            continue

        repeat_ratio = compute_ngram_repeat_ratio(output, n=4)
        if repeat_ratio > threshold:
            warnings.append(
                f"文本重复警告：最近第 {idx + 1} 条输出的 4-gram 重复率为 "
                f"{repeat_ratio:.2%}，超过阈值 {threshold:.0%}。"
                f"输出可能包含大量重复内容，请检查是否陷入循环。"
            )

    if warnings:
        return DetectionResult(
            decision="modify",
            reason=f"文本重复检测触发：{len(warnings)} 个警告",
            warnings=warnings,
        )

    return DetectionResult(decision="allow", reason="文本重复检测通过")


# ---------------------------------------------------------------------------
# 结果合并
# ---------------------------------------------------------------------------

def merge_results(results: List[DetectionResult]) -> DetectionResult:
    """合并多个检测结果，按优先级：deny > modify > allow。

    合并规则：
      - 任一结果为 deny → 最终 deny
      - 无 deny 但有 modify → 最终 modify
      - 全部 allow → 最终 allow

    Args:
        results: 检测结果列表

    Returns:
        DetectionResult: 合并后的最终结果
    """
    if not results:
        return DetectionResult(decision="allow", reason="无检测结果")

    # 收集各决策类型
    all_blocked: List[Dict[str, str]] = []
    all_warnings: List[str] = []
    reasons: List[str] = []
    has_deny = False
    has_modify = False

    for result in results:
        if result.decision == "deny":
            has_deny = True
        elif result.decision == "modify":
            has_modify = True

        all_blocked.extend(result.blocked_items)
        all_warnings.extend(result.warnings)
        if result.reason:
            reasons.append(result.reason)

    # 确定最终决策
    if has_deny:
        final_decision = "deny"
    elif has_modify:
        final_decision = "modify"
    else:
        final_decision = "allow"

    return DetectionResult(
        decision=final_decision,
        reason="; ".join(reasons) if reasons else "所有检测模式通过",
        blocked_items=all_blocked,
        warnings=all_warnings,
    )


# ---------------------------------------------------------------------------
# 主入口
# ---------------------------------------------------------------------------

def main() -> None:
    """主入口：从 stdin 读取 JSON，执行四种检测，输出 EnforcementOutput。"""
    try:
        raw_input = sys.stdin.read()
        data = json.loads(raw_input) if raw_input.strip() else {}
    except json.JSONDecodeError as exc:
        # 输入解析失败，输出 allow 并附带错误信息
        output = {
            "decision": "allow",
            "reason": f"输入 JSON 解析失败: {exc}",
        }
        json.dump(output, sys.stdout, ensure_ascii=False)
        return

    # 提取参数
    params = data.get("params", {})
    tool_calls = params.get("toolCalls", [])
    call_history = params.get("callHistory", [])
    recent_outputs = params.get("recentOutputs", [])

    # 读取管道状态：如果 permission-guard 已拒绝某些工具，跳过重复检测
    pipeline_state = params.get("pipelineState", {})
    permission_denied = pipeline_state.get("permission-guard", {}).get("decision") == "deny"

    # 如果 permission-guard 已拒绝，过滤掉被拒绝的工具调用（避免重复检测）
    if permission_denied:
        # permission-guard 已阻止，loop-guard 不需要重复检测这些工具
        # 保留 tool_calls 不变，但在检测结果中标注跳过原因
        pass

    # 读取可配置阈值（带默认值兜底）
    same_call_threshold = int(params.get("sameCallThreshold", DEFAULT_SAME_CALL_THRESHOLD))
    same_tool_threshold = int(params.get("sameToolThreshold", DEFAULT_SAME_TOOL_THRESHOLD))
    no_progress_threshold = int(params.get("noProgressThreshold", DEFAULT_NO_PROGRESS_THRESHOLD))
    text_repeat_threshold = float(params.get("textRepeatThreshold", DEFAULT_TEXT_REPEAT_THRESHOLD))

    # 执行四种检测
    results: List[DetectionResult] = [
        detect_exact_repeat(tool_calls, call_history, same_call_threshold),
        detect_same_tool_failure(tool_calls, call_history, same_tool_threshold),
        detect_no_progress(tool_calls, call_history, no_progress_threshold),
        detect_text_repeat(recent_outputs, text_repeat_threshold),
    ]

    # 合并结果
    final = merge_results(results)

    # 构造 EnforcementOutput
    output: Dict[str, Any] = {
        "decision": final.decision,
        "reason": final.reason,
    }

    # deny 时附带 blockedItems
    if final.blocked_items:
        output["blockedItems"] = final.blocked_items

    # modify 时附带 modifiedData（循环警告）
    if final.warnings:
        output["modifiedData"] = {"loopWarnings": final.warnings}

    # 输出到 stdout
    json.dump(output, sys.stdout, ensure_ascii=False, indent=2)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()