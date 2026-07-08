"""
agent_lib.py — 工作流核心 Python 库

提供与 MiMo Code 原生 Dynamic Workflows 兼容的 agent()/parallel()/phase()/log() 函数，
以及 Journal 重放机制。

Journal 机制：
  - Journal 文件为 .journal.jsonl，每行一个 JSON 对象
  - 每个 journal 条目格式：{"prompt": "...", "label": "...", "schema_hash": "...", "result": ...}
  - agent() 调用时先查 journal 缓存（按 prompt + label + schema_hash 匹配），命中则直接返回
  - 未命中则抛出 AgentNeeded 异常，由外部（LLM）执行后回传结果
"""

from __future__ import annotations

import glob as _glob
import hashlib
import json
import os
import sys
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional


# ---------------------------------------------------------------------------
# 异常类
# ---------------------------------------------------------------------------

class AgentNeeded(Exception):
    """单个 agent 请求未命中 journal 缓存时抛出。

    Attributes:
        prompt: 发送给 agent 的提示文本
        schema: 期望的结构化输出 schema（可选）
        label: 请求标签，用于 journal 查找和调试
    """

    def __init__(
        self,
        prompt: str,
        schema: Optional[Dict[str, Any]] = None,
        label: Optional[str] = None,
    ) -> None:
        self.prompt = prompt
        self.schema = schema
        self.label = label
        super().__init__(
            f"AgentNeeded(label={label!r}, prompt={prompt[:80]}...)"
        )


class AgentsNeeded(Exception):
    """多个并行 agent 请求未全部命中 journal 缓存时抛出。

    Attributes:
        agents: 所有未命中的 agent 请求列表，每项为 dict(prompt, schema, label)
    """

    def __init__(self, agents: List[Dict[str, Any]]) -> None:
        self.agents = agents
        super().__init__(
            f"AgentsNeeded(count={len(agents)})"
        )


# ---------------------------------------------------------------------------
# 全局状态
# ---------------------------------------------------------------------------

_journal_path: Optional[str] = None
_workspace_root: Optional[str] = None
_journal_cache: Optional[List[Dict[str, Any]]] = None


# ---------------------------------------------------------------------------
# 内部工具函数
# ---------------------------------------------------------------------------

def _compute_schema_hash(schema: Optional[Dict[str, Any]]) -> str:
    """计算 schema 的确定性哈希值。

    Args:
        schema: 结构化输出的 schema 字典，可为 None

    Returns:
        schema 的 SHA-256 哈希前 16 位十六进制字符串；
        schema 为 None 时返回 "none"
    """
    if schema is None:
        return "none"
    canonical = json.dumps(schema, sort_keys=True, ensure_ascii=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]


def _load_journal() -> List[Dict[str, Any]]:
    """加载 journal 文件到内存缓存。

    Returns:
        journal 条目列表，每项为 dict(prompt, label, schema_hash, result)

    Raises:
        ValueError: journal 文件中某行 JSON 解析失败
    """
    global _journal_cache
    if _journal_cache is not None:
        return _journal_cache

    if _journal_path is None:
        raise RuntimeError("agent_lib 未初始化，请先调用 init()")

    entries: List[Dict[str, Any]] = []
    journal_file = Path(_journal_path)

    if journal_file.exists():
        try:
            raw = journal_file.read_text(encoding="utf-8")
        except OSError as exc:
            raise RuntimeError(f"无法读取 journal 文件: {exc}") from exc

        for line_no, line in enumerate(raw.splitlines(), start=1):
            line = line.strip()
            if not line:
                continue
            try:
                entry = json.loads(line)
            except json.JSONDecodeError as exc:
                raise ValueError(
                    f"Journal 文件第 {line_no} 行 JSON 解析失败: {exc}"
                ) from exc
            # 基本字段校验
            if not isinstance(entry, dict) or "prompt" not in entry:
                raise ValueError(
                    f"Journal 文件第 {line_no} 行缺少必要字段 'prompt'"
                )
            entries.append(entry)

    _journal_cache = entries
    return entries


def _append_journal(entry: Dict[str, Any]) -> None:
    """向 journal 文件追加一条记录，并更新内存缓存。

    Args:
        entry: journal 条目，应包含 prompt, label, schema_hash, result
    """
    global _journal_cache
    if _journal_path is None:
        raise RuntimeError("agent_lib 未初始化，请先调用 init()")

    line = json.dumps(entry, ensure_ascii=False)
    try:
        with open(_journal_path, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError as exc:
        raise RuntimeError(f"无法写入 journal 文件: {exc}") from exc

    # 同步更新内存缓存
    if _journal_cache is None:
        _journal_cache = []
    _journal_cache.append(entry)


def _lookup_journal(
    prompt: str,
    label: Optional[str],
    schema_hash: str,
) -> Optional[Any]:
    """在 journal 缓存中查找匹配的条目。

    匹配规则：prompt + label + schema_hash 三者完全一致。

    Args:
        prompt: agent 提示文本
        label: 请求标签
        schema_hash: schema 的哈希值

    Returns:
        命中时返回 result 值；未命中返回 None
    """
    entries = _load_journal()
    for entry in entries:
        if (
            entry.get("prompt") == prompt
            and entry.get("label") == label
            and entry.get("schema_hash") == schema_hash
        ):
            return entry.get("result")
    return None


def _safe_path(relative_path: str) -> str:
    """将相对路径 jail 到 workspace 根目录，防止路径逃逸。

    Args:
        relative_path: 相对于 workspace 根目录的路径

    Returns:
        安全的绝对路径字符串

    Raises:
        ValueError: 路径中包含 '..' 或尝试绝对路径逃逸
        RuntimeError: agent_lib 未初始化
    """
    if _workspace_root is None:
        raise RuntimeError("agent_lib 未初始化，请先调用 init()")

    # 不允许绝对路径
    if os.path.isabs(relative_path):
        raise ValueError(f"不允许使用绝对路径: {relative_path}")

    # 不允许 '..' 组件
    parts = Path(relative_path).parts
    if ".." in parts:
        raise ValueError(f"路径中不允许包含 '..': {relative_path}")

    resolved = os.path.normpath(os.path.join(_workspace_root, relative_path))

    # 二次校验：解析后的路径必须在 workspace 内
    if not resolved.startswith(os.path.normpath(_workspace_root)):
        raise ValueError(f"路径逃逸: {relative_path}")

    return resolved


# ---------------------------------------------------------------------------
# 公开 API
# ---------------------------------------------------------------------------

def init(journal_path: str, workspace_root: str) -> None:
    """初始化 agent_lib 全局状态。

    必须在脚本开始时调用一次。设置 journal 文件路径和 workspace 根目录，
    并清空内存缓存以便重新加载。

    Args:
        journal_path: journal 文件的绝对路径（.journal.jsonl）
        workspace_root: workspace 根目录的绝对路径，文件操作将 jail 到此目录
    """
    global _journal_path, _workspace_root, _journal_cache
    _journal_path = journal_path
    _workspace_root = os.path.normpath(workspace_root)
    _journal_cache = None  # 清空缓存，下次访问时重新加载


def agent(
    prompt: str,
    schema: Optional[Dict[str, Any]] = None,
    label: Optional[str] = None,
) -> Any:
    """发起单个 agent 请求，优先从 journal 缓存获取结果。

    工作流程：
      1. 计算 schema_hash
      2. 在 journal 中查找 (prompt, label, schema_hash) 匹配的条目
      3. 命中 → 直接返回 result
      4. 未命中 → 抛出 AgentNeeded 异常

    Args:
        prompt: 发送给 agent 的提示文本
        schema: 期望的结构化输出 schema（可选）
        label: 请求标签，用于 journal 查找和调试（可选）

    Returns:
        journal 缓存中的 result 值

    Raises:
        AgentNeeded: journal 中未找到匹配条目，需要外部执行
    """
    schema_hash = _compute_schema_hash(schema)
    cached = _lookup_journal(prompt, label, schema_hash)
    if cached is not None:
        return cached

    raise AgentNeeded(prompt=prompt, schema=schema, label=label)


def parallel(thunks: List[Callable[[], Any]]) -> List[Any]:
    """并行发起多个 agent 请求。

    先收集所有 agent 请求（通过 try/except AgentNeeded），
    然后检查 journal 缓存：
      - 全部命中 → 返回结果列表
      - 部分或全部未命中 → 抛出 AgentsNeeded

    Args:
        thunks: 返回 agent 请求结果的 callable 列表。
                每个 thunk 内部应调用 agent() 函数。

    Returns:
        所有请求的结果列表，顺序与 thunks 一致

    Raises:
        AgentsNeeded: 存在未命中 journal 缓存的请求
    """
    results: List[Any] = []
    missed: List[Dict[str, Any]] = []

    for thunk in thunks:
        try:
            result = thunk()
            results.append(result)
        except AgentNeeded as e:
            missed.append({
                "prompt": e.prompt,
                "schema": e.schema,
                "label": e.label,
            })
            results.append(None)  # 占位

    if missed:
        raise AgentsNeeded(missed)

    return results


def phase(title: str) -> None:
    """输出阶段标记到 stderr。

    不影响 stdout 的 JSON 输出，用于展示工作流进度。

    Args:
        title: 阶段标题
    """
    print(f"[PHASE] {title}", file=sys.stderr)


def log(message: str) -> None:
    """输出日志消息到 stderr。

    不影响 stdout 的 JSON 输出，用于调试和信息记录。

    Args:
        message: 日志消息内容
    """
    print(f"[LOG] {message}", file=sys.stderr)


def readFile(relative_path: str) -> str:
    """读取 workspace 内的文件内容。

    路径将 jail 到 workspace 根目录，不允许 '..' 或绝对路径逃逸。

    Args:
        relative_path: 相对于 workspace 根目录的文件路径

    Returns:
        文件的文本内容

    Raises:
        ValueError: 路径不安全
        FileNotFoundError: 文件不存在
        RuntimeError: agent_lib 未初始化
    """
    safe = _safe_path(relative_path)
    if not os.path.isfile(safe):
        raise FileNotFoundError(f"文件不存在: {relative_path}")
    try:
        with open(safe, "r", encoding="utf-8") as f:
            return f.read()
    except OSError as exc:
        raise RuntimeError(f"读取文件失败: {exc}") from exc


def writeFile(relative_path: str, content: str) -> None:
    """写入文件到 workspace 内。

    路径将 jail 到 workspace 根目录，不允许 '..' 或绝对路径逃逸。
    如果父目录不存在，会自动创建。

    Args:
        relative_path: 相对于 workspace 根目录的文件路径
        content: 要写入的文本内容

    Raises:
        ValueError: 路径不安全
        RuntimeError: agent_lib 未初始化或写入失败
    """
    safe = _safe_path(relative_path)
    parent = os.path.dirname(safe)
    try:
        os.makedirs(parent, exist_ok=True)
        with open(safe, "w", encoding="utf-8") as f:
            f.write(content)
    except OSError as exc:
        raise RuntimeError(f"写入文件失败: {exc}") from exc


def glob(pattern: str) -> List[str]:
    """在 workspace 内按 glob 模式搜索文件。

    路径将 jail 到 workspace 根目录。

    Args:
        pattern: glob 匹配模式（如 "**/*.py"）

    Returns:
        匹配的文件路径列表（相对于 workspace 根目录）

    Raises:
        ValueError: 模式不安全
        RuntimeError: agent_lib 未初始化
    """
    safe = _safe_path(pattern)
    root_norm = os.path.normpath(_workspace_root)  # type: ignore[arg-type]
    matched = _glob.glob(safe, recursive=True)

    # 转换为相对路径
    results: List[str] = []
    for path in matched:
        rel = os.path.relpath(path, root_norm)
        # 仅返回文件（跳过目录）
        if os.path.isfile(path):
            results.append(rel.replace("\\", "/"))
    return results


def exists(relative_path: str) -> bool:
    """检查 workspace 内的文件或目录是否存在。

    路径将 jail 到 workspace 根目录。

    Args:
        relative_path: 相对于 workspace 根目录的路径

    Returns:
        存在返回 True，否则 False

    Raises:
        ValueError: 路径不安全
        RuntimeError: agent_lib 未初始化
    """
    safe = _safe_path(relative_path)
    return os.path.exists(safe)


# ---------------------------------------------------------------------------
# Journal 写入辅助（供 workflow_cli.py 使用）
# ---------------------------------------------------------------------------

def write_agent_result(
    prompt: str,
    label: Optional[str],
    schema: Optional[Dict[str, Any]],
    result: Any,
) -> None:
    """将 agent 执行结果写入 journal。

    此函数主要供 workflow_cli.py 在 continue 命令中调用，
    将 LLM 返回的结果持久化到 journal 文件。

    Args:
        prompt: agent 提示文本
        label: 请求标签
        schema: 结构化输出 schema
        result: agent 返回的结果
    """
    schema_hash = _compute_schema_hash(schema)
    entry = {
        "prompt": prompt,
        "label": label,
        "schema_hash": schema_hash,
        "result": result,
    }
    _append_journal(entry)


def get_journal_path() -> Optional[str]:
    """获取当前 journal 文件路径。

    Returns:
        journal 文件路径，未初始化时返回 None
    """
    return _journal_path


def get_workspace_root() -> Optional[str]:
    """获取当前 workspace 根目录。

    Returns:
        workspace 根目录路径，未初始化时返回 None
    """
    return _workspace_root