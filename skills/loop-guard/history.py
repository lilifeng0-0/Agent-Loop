"""
history.py — 循环检测守卫的辅助模块

提供工具调用签名计算、n-gram 重复率计算和幂等工具常量。
仅使用 Python 标准库（hashlib, json）。
"""

import hashlib
import json
from typing import Dict, List, Any


# ---------------------------------------------------------------------------
# 幂等工具列表
# ---------------------------------------------------------------------------

IDEMPOTENT_TOOLS: List[str] = [
    "read",
    "glob",
    "grep",
    "list",
]
"""幂等工具名称列表。

这些工具对相同输入总是返回相同结果，适合做无进展检测。
写操作工具（write, edit, bash 等）不在其中，因为即使结果
相同也不构成循环（可能有副作用）。"""


# ---------------------------------------------------------------------------
# 签名计算
# ---------------------------------------------------------------------------

def compute_signature(tool_name: str, tool_input: Dict[str, Any]) -> str:
    """计算工具调用的签名（工具名 + 参数 JSON 的 MD5）。

    签名用于精确重复检测：相同工具名 + 相同参数 = 相同签名。
    参数 JSON 使用 sort_keys=True 保证字典顺序不影响签名。

    Args:
        tool_name: 工具名称，如 "bash"、"read" 等
        tool_input: 工具输入参数字典

    Returns:
        str: 签名字符串，格式为 "{tool_name}:{md5hex}"

    Examples:
        >>> compute_signature("bash", {"command": "ls"})
        'bash:a5d7c7e8b3f2...'
        >>> compute_signature("bash", {"command": "ls -la"})
        'bash:c9e1d3f4a5b2...'
    """
    # 将参数序列化为确定性 JSON（排序键保证一致性）
    canonical_input = json.dumps(tool_input, sort_keys=True, ensure_ascii=False)
    input_md5 = hashlib.md5(canonical_input.encode("utf-8")).hexdigest()
    return f"{tool_name}:{input_md5}"


# ---------------------------------------------------------------------------
# n-gram 重复率计算
# ---------------------------------------------------------------------------

def compute_ngram_repeat_ratio(text: str, n: int = 4) -> float:
    """计算文本的 n-gram 重复率。

    重复率定义为：重复出现的 n-gram 数量 / 总 n-gram 数量。
    当文本长度不足 n 个字符时，返回 0.0（无法构成 n-gram）。

    算法：
      1. 将文本按字符切分为所有长度为 n 的子串（n-gram）
      2. 统计每个 n-gram 的出现次数
      3. 重复 n-gram 数 = 出现次数 > 1 的 n-gram 的（出现次数 - 1）之和
      4. 重复率 = 重复 n-gram 数 / 总 n-gram 数

    Args:
        text: 待检测的文本内容
        n: n-gram 的长度，默认为 4

    Returns:
        float: 重复率，范围 [0.0, 1.0]
               0.0 表示无重复或文本过短
               1.0 表示所有 n-gram 都重复出现

    Examples:
        >>> compute_ngram_repeat_ratio("aaaa", n=2)
        0.5  # 3 个 2-gram: "aa","aa","aa"，重复 2 个，比率 2/3 ≈ 0.67
        >>> compute_ngram_repeat_ratio("abcdef", n=4)
        0.0  # 无重复
    """
    if not text or len(text) < n:
        return 0.0

    # 提取所有 n-gram
    ngrams: List[str] = [text[i:i + n] for i in range(len(text) - n + 1)]
    total_count = len(ngrams)

    if total_count == 0:
        return 0.0

    # 统计每个 n-gram 的出现次数
    freq: Dict[str, int] = {}
    for gram in ngrams:
        freq[gram] = freq.get(gram, 0) + 1

    # 计算重复 n-gram 数量（出现次数 - 1 的总和）
    repeat_count = sum(count - 1 for count in freq.values() if count > 1)

    return repeat_count / total_count