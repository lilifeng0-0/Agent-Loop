#!/usr/bin/env python3
"""
enforce.py — 缓存经济学守卫核心脚本

强制执行系统提示词字节级缓存稳定性。
首轮记录哈希，后续轮次比较哈希，非压缩触发时自动回滚到缓存版本。

输入：从 stdin 读取 JSON 上下文
输出：向 stdout 写入 EnforcementOutput 格式的 JSON

仅使用 Python 标准库（hashlib, json, os, sys, time）。
"""

import json
import sys
import time

from cache_store import compute_hash, read_cache, write_cache

# 动态边界标记——此标记之后的系统提示词内容被视为动态区域
DYNAMIC_BOUNDARY_MARKER = "SYSTEM_PROMPT_DYNAMIC_BOUNDARY"


def _split_by_boundary(text: str) -> tuple[str, str]:
    """
    按动态边界标记将系统提示词分割为静态前缀和动态尾部。

    Args:
        text: 系统提示词全文

    Returns:
        tuple[str, str]: (静态前缀, 动态尾部)
        如果没有边界标记，动态尾部为空字符串
    """
    if DYNAMIC_BOUNDARY_MARKER in text:
        idx = text.index(DYNAMIC_BOUNDARY_MARKER)
        prefix = text[:idx]
        tail = text[idx:]
        return prefix, tail
    return text, ""


def _build_output(
    decision: str,
    reason: str,
    cached_prompt: str | None = None,
    cache_data: dict | None = None,
) -> dict:
    """
    构建 EnforcementOutput 格式的输出字典。

    Args:
        decision: 决策结果，'pass' 或 'modify'
        reason: 决策原因说明
        cached_prompt: modify 时返回的缓存 prompt
        cache_data: 当前缓存数据（用于附加元信息）

    Returns:
        dict: EnforcementOutput 格式的输出
    """
    output = {
        "decision": decision,
        "reason": reason,
    }

    if decision == "modify" and cached_prompt is not None:
        output["systemPrompt"] = cached_prompt

    # 附加缓存元信息（如有）
    if cache_data:
        output["cacheInfo"] = {
            "cached_hash": cache_data.get("prompt_hash"),
            "cached_at": cache_data.get("created_at"),
            "turn_count": cache_data.get("turn_count", 0),
        }

    return output


def enforce(context: dict) -> dict:
    """
    执行缓存经济学强制检查的核心逻辑。

    流程：
    1. 首轮（turnIndex === 0）：记录 system prompt 哈希，写入缓存
    2. 非首轮：计算当前 system prompt 哈希，与缓存比较
    3. 哈希不同时：检查是否是压缩触发
    4. 压缩触发 → 允许，更新缓存
    5. 非压缩触发 → 返回 decision: 'modify'，使用缓存的 prompt

    Args:
        context: 输入上下文，包含 sessionId、turnIndex、systemPrompt、params、fields 等

    Returns:
        dict: EnforcementOutput 格式的输出
    """
    session_id = context.get("sessionId", "unknown")
    turn_index = context.get("turnIndex", 0)
    system_prompt = context.get("systemPrompt", "")
    params = context.get("params", {})
    fields = context.get("fields", {})

    # 读取管道状态：如果 context-pipeline 已触发压缩，允许压缩引起的系统提示词变化
    pipeline_state = params.get("pipelineState", {})

    # 读取配置
    strict_mode = fields.get("strictMode", True)
    allow_dynamic_tail = fields.get("allowDynamicTail", True)

    # ---- 首轮：记录哈希并写入缓存 ----
    if turn_index == 0:
        prompt_hash = compute_hash(system_prompt)
        cache_data = {
            "prompt_hash": prompt_hash,
            "created_at": time.strftime("%Y-%m-%d", time.localtime()),
            "turn_count": 0,
            "cached_prompt_prefix": system_prompt[:1000],
            "cached_prompt": system_prompt,
        }
        write_cache(session_id, cache_data)

        return _build_output(
            decision="pass",
            reason="首轮记录系统提示词哈希，缓存已建立",
            cache_data=cache_data,
        )

    # ---- 非首轮：比较哈希 ----
    cache_data = read_cache(session_id)

    # 缓存丢失——无法比较，放行但发出警告
    if cache_data is None:
        prompt_hash = compute_hash(system_prompt)
        new_cache_data = {
            "prompt_hash": prompt_hash,
            "created_at": time.strftime("%Y-%m-%d", time.localtime()),
            "turn_count": turn_index,
            "cached_prompt_prefix": system_prompt[:1000],
            "cached_prompt": system_prompt,
        }
        write_cache(session_id, new_cache_data)

        return _build_output(
            decision="pass",
            reason="缓存文件丢失，已重新建立缓存（无法验证缓存稳定性）",
            cache_data=new_cache_data,
        )

    # 计算当前哈希
    current_hash = compute_hash(system_prompt)
    cached_hash = cache_data.get("prompt_hash", "")

    # 哈希相同 → 放行
    if current_hash == cached_hash:
        # 更新轮次计数
        cache_data["turn_count"] = turn_index
        write_cache(session_id, cache_data)

        return _build_output(
            decision="pass",
            reason="系统提示词哈希与缓存一致，缓存稳定性验证通过",
            cache_data=cache_data,
        )

    # ---- 哈希不同：检查变更原因 ----

    # 检查是否是压缩触发
    triggered_by_compaction = params.get("triggeredByCompaction", False)

    # 管道状态注入：如果 context-pipeline 已触发压缩，视为压缩触发
    if not triggered_by_compaction:
        context_pipeline_state = pipeline_state.get("context-pipeline", {})
        if context_pipeline_state.get("decision") == "modify":
            compaction_actions = params.get("compactionActions", [])
            if any(a.get("type") == "autocompact" for a in compaction_actions):
                triggered_by_compaction = True

    if triggered_by_compaction:
        # 压缩触发 → 允许变更，更新缓存
        cache_data["prompt_hash"] = current_hash
        cache_data["created_at"] = time.strftime("%Y-%m-%d", time.localtime())
        cache_data["turn_count"] = turn_index
        cache_data["cached_prompt_prefix"] = system_prompt[:1000]
        cache_data["cached_prompt"] = system_prompt
        write_cache(session_id, cache_data)

        return _build_output(
            decision="pass",
            reason="压缩触发系统提示词变更，已更新缓存",
            cache_data=cache_data,
        )

    # ---- 非压缩触发的变更 ----

    # 严格模式：任何变更都被阻止
    if strict_mode:
        cached_prompt = cache_data.get("cached_prompt", system_prompt)
        # 更新轮次计数（使用缓存的 prompt）
        cache_data["turn_count"] = turn_index
        write_cache(session_id, cache_data)

        return _build_output(
            decision="modify",
            reason="严格模式下，非压缩触发的系统提示词变更被阻止，已回滚到缓存版本",
            cached_prompt=cached_prompt,
            cache_data=cache_data,
        )

    # 非严格模式：检查是否仅动态尾部变化
    if allow_dynamic_tail:
        cached_prompt = cache_data.get("cached_prompt", "")

        # 分割当前和缓存的系统提示词
        current_prefix, _ = _split_by_boundary(system_prompt)
        cached_prefix, _ = _split_by_boundary(cached_prompt)

        # 静态前缀相同 → 仅动态尾部变化，允许
        if compute_hash(current_prefix) == compute_hash(cached_prefix):
            # 更新缓存（保留新的动态尾部）
            cache_data["prompt_hash"] = current_hash
            cache_data["turn_count"] = turn_index
            cache_data["cached_prompt_prefix"] = system_prompt[:1000]
            cache_data["cached_prompt"] = system_prompt
            write_cache(session_id, cache_data)

            return _build_output(
                decision="pass",
                reason="仅动态尾部（SYSTEM_PROMPT_DYNAMIC_BOUNDARY 之后）发生变化，允许",
                cache_data=cache_data,
            )

        # 静态前缀也变了 → 阻止
        cache_data["turn_count"] = turn_index
        write_cache(session_id, cache_data)

        return _build_output(
            decision="modify",
            reason="非压缩触发且静态前缀区域发生变化，已回滚到缓存版本",
            cached_prompt=cached_prompt,
            cache_data=cache_data,
        )

    # 非严格模式 + 不允许动态尾部 → 阻止所有变更
    cached_prompt = cache_data.get("cached_prompt", system_prompt)
    cache_data["turn_count"] = turn_index
    write_cache(session_id, cache_data)

    return _build_output(
        decision="modify",
        reason="非压缩触发的系统提示词变更被阻止，已回滚到缓存版本",
        cached_prompt=cached_prompt,
        cache_data=cache_data,
    )


def main():
    """
    主入口：从 stdin 读取 JSON 上下文，执行强制检查，输出结果到 stdout。
    """
    try:
        # 从 stdin 读取 JSON 上下文
        input_data = sys.stdin.read()
        context = json.loads(input_data)
    except json.JSONDecodeError as e:
        # 输入解析失败——返回错误输出
        error_output = {
            "decision": "pass",
            "reason": f"输入 JSON 解析失败，放行以避免阻塞流程: {e}",
        }
        print(json.dumps(error_output, ensure_ascii=False))
        sys.exit(0)

    # 执行强制检查
    result = enforce(context)

    # 输出结果到 stdout
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()