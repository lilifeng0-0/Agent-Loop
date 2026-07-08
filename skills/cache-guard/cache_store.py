"""
cache_store.py — 缓存经济学守卫的辅助模块

提供缓存文件的读写、哈希计算和缓存目录管理功能。
仅使用 Python 标准库（hashlib, json, os, time）。
"""

import hashlib
import json
import os
import time


# 缓存根目录：~/.skill-canvas/cache/prompt-store
_CACHE_SUBDIR = os.path.join(".skill-canvas", "cache", "prompt-store")


def get_cache_dir() -> str:
    """
    获取缓存目录路径。

    返回 ~/.skill-canvas/cache/prompt-store 的绝对路径。
    如果目录不存在则自动创建。

    Returns:
        str: 缓存目录的绝对路径
    """
    home = os.path.expanduser("~")
    cache_dir = os.path.join(home, _CACHE_SUBDIR)
    os.makedirs(cache_dir, exist_ok=True)
    return cache_dir


def compute_hash(text: str) -> str:
    """
    计算文本的 SHA-256 哈希值。

    对输入文本进行 UTF-8 编码后计算 SHA-256，返回十六进制摘要。
    用于系统提示词的字节级缓存稳定性比较。

    Args:
        text: 待计算哈希的文本内容

    Returns:
        str: SHA-256 哈希的十六进制字符串（64 字符）
    """
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _cache_path(session_id: str) -> str:
    """
    根据会话 ID 构建缓存文件的完整路径。

    Args:
        session_id: 会话唯一标识符

    Returns:
        str: 缓存文件的绝对路径
    """
    # 对 session_id 做安全处理，防止路径遍历
    safe_id = session_id.replace("/", "_").replace("\\", "_").replace("..", "_")
    return os.path.join(get_cache_dir(), f"{safe_id}.json")


def write_cache(session_id: str, data: dict) -> None:
    """
    将缓存数据写入文件。

    缓存文件格式：
    {
        "prompt_hash": "sha256hex",
        "created_at": "2026-07-03",
        "turn_count": 5,
        "cached_prompt_prefix": "前1000字符..."
    }

    时间戳只精确到日期（与 Hermes Agent 一致，保证跨轮缓存）。

    Args:
        session_id: 会话唯一标识符
        data: 缓存数据字典，包含 prompt_hash、created_at、turn_count、cached_prompt_prefix
    """
    path = _cache_path(session_id)

    # 确保时间戳只精确到日期
    if "created_at" not in data:
        data["created_at"] = time.strftime("%Y-%m-%d", time.localtime())

    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)


def read_cache(session_id: str) -> dict | None:
    """
    从文件读取缓存数据。

    如果缓存文件不存在或内容格式错误，返回 None。

    Args:
        session_id: 会话唯一标识符

    Returns:
        dict | None: 缓存数据字典，文件不存在或解析失败时返回 None
    """
    path = _cache_path(session_id)

    if not os.path.exists(path):
        return None

    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except (json.JSONDecodeError, OSError):
        return None