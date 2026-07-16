"""
compact.py — 上下文管理管道的辅助计算模块

提供上下文使用率计算、裁剪数量计算、可删除工具结果查找、
可折叠消息组查找和工具结果预算计算等辅助函数。
仅使用 Python 标准库。
"""

from __future__ import annotations


def calculate_usage_ratio(token_usage: dict, model_config: dict) -> float:
    """
    计算上下文使用率。

    使用 promptTokens 与模型 maxTokens 的比值来衡量上下文窗口压力。
    如果 maxTokens 为 0 或缺失，返回 1.0 表示满载（安全兜底）。

    Args:
        token_usage: token 使用情况字典，包含 promptTokens 字段
        model_config: 模型配置字典，包含 maxTokens 字段

    Returns:
        float: 上下文使用率，范围 [0.0, 1.0+]
    """
    prompt_tokens = token_usage.get("promptTokens", 0)
    max_tokens = model_config.get("maxTokens", 0)

    if max_tokens <= 0:
        return 1.0

    return prompt_tokens / max_tokens


def calculate_snip_count(messages: list, ratio: float) -> int:
    """
    根据上下文使用率计算需要裁剪的旧消息数量。

    裁剪比例随使用率递增：
    - ratio < 0.5: 不裁剪（0）
    - 0.5 <= ratio < 0.6: 裁剪 1/8
    - 0.6 <= ratio < 0.8: 裁剪 1/4
    - ratio >= 0.8: 裁剪 1/3

    只统计可裁剪的消息（user 和 assistant 角色），
    排除 system 消息和 tool_result 消息。

    Args:
        messages: 消息列表
        ratio: 当前上下文使用率

    Returns:
        int: 需要裁剪的消息数量（向下取整，最少为 0）
    """
    if ratio < 0.5:
        return 0

    # 确定裁剪比例
    if ratio < 0.6:
        fraction = 1 / 8
    elif ratio < 0.8:
        fraction = 1 / 4
    else:
        fraction = 1 / 3

    # 统计可裁剪的消息数量（user 和 assistant 角色）
    snippable_count = 0
    for msg in messages:
        role = msg.get("role", "")
        if role in ("user", "assistant"):
            snippable_count += 1

    # 计算裁剪数量，向下取整
    snip_count = int(snippable_count * fraction)
    return max(snip_count, 0)


def find_cached_deletions(messages: list, threshold_turns: int = 5) -> list[int]:
    """
    查找可删除的旧工具结果消息索引。

    遍历消息列表，找到角色为 tool（工具结果）且距离当前已超过
    threshold_turns 轮的消息，将其索引加入删除列表。

    "轮"的定义：从该消息位置向后数，每遇到一个 user 消息算一轮。
    如果该工具结果消息之后不足 threshold_turns 个 user 消息，
    说明它还比较新，不应删除。

    Args:
        messages: 消息列表
        threshold_turns: 距离当前的最少轮数阈值，默认 5

    Returns:
        list[int]: 可删除的消息索引列表
    """
    deletions: list[int] = []
    total = len(messages)

    for i, msg in enumerate(messages):
        # 只处理工具结果消息
        if msg.get("role") != "tool":
            continue

        # 从该消息之后向后统计 user 消息数量（即经过的轮数）
        turns_after = 0
        for j in range(i + 1, total):
            if messages[j].get("role") == "user":
                turns_after += 1

        # 如果之后经过的轮数 >= 阈值，说明该工具结果足够旧，可删除
        if turns_after >= threshold_turns:
            deletions.append(i)

    return deletions


def find_collapse_groups(messages: list, min_group_size: int = 3) -> list[list[int]]:
    """
    查找可折叠的连续纯文本 assistant 消息组。

    遍历消息列表，找到连续的、内容为纯文本（无 tool_use 块）的
    assistant 消息，当连续数量 >= min_group_size 时，将这些消息的
    索引作为一个折叠组返回。

    Args:
        messages: 消息列表
        min_group_size: 最小折叠组大小，默认 3

    Returns:
        list[list[int]]: 折叠组列表，每个组是消息索引的列表
    """
    collapse_groups: list[list[int]] = []
    current_group: list[int] = []

    for i, msg in enumerate(messages):
        # 检查是否为纯文本 assistant 消息
        if msg.get("role") != "assistant":
            # 非助手消息，结束当前组
            if len(current_group) >= min_group_size:
                collapse_groups.append(current_group)
            current_group = []
            continue

        # 检查是否包含 tool_use 块（有工具调用则不可折叠）
        content = msg.get("content", "")
        has_tool_use = False

        if isinstance(content, list):
            # content 是内容块列表，检查是否有 tool_use 类型
            for block in content:
                if isinstance(block, dict) and block.get("type") == "tool_use":
                    has_tool_use = True
                    break

        if has_tool_use:
            # 包含工具调用，结束当前组
            if len(current_group) >= min_group_size:
                collapse_groups.append(current_group)
            current_group = []
            continue

        # 纯文本 assistant 消息，加入当前组
        current_group.append(i)

    # 处理末尾的组
    if len(current_group) >= min_group_size:
        collapse_groups.append(current_group)

    return collapse_groups


def calculate_tool_result_budget(max_tokens: int, ratio: float) -> int | None:
    """
    根据上下文使用率计算工具结果预算。

    预算规则：
    - ratio < 0.5: 无限制（返回 None）
    - 0.5 <= ratio < 0.85: 最多 50000 token
    - ratio >= 0.85: 最多 20000 token

    Args:
        max_tokens: 模型最大 token 数
        ratio: 当前上下文使用率

    Returns:
        int | None: 工具结果预算（token 数），None 表示无限制
    """
    if ratio < 0.5:
        return None

    if ratio < 0.85:
        return 50000

    return 20000