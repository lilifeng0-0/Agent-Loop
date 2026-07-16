#!/usr/bin/env python3
"""
evaluate.py — 多层权限评估引擎

实现三层安全模型（hardline/dangerous/smart-approval）和爆炸半径感知评估。
从 stdin 读取 JSON 输入，评估每个工具调用的权限级别，
输出与 blast-radius-permission 兼容的 PermissionSkillOutput。

评估层级（按优先级从高到低）：
  L0: settings.json deny（不可绕过）
  L1: allow_list 直接放行
  L2: Hardline 无条件阻止（即使 YOLO 模式）
  L3: 危险路径条件审批
  L4: 爆炸半径评估

输入格式：
  {
    "toolCalls": [{"id": "...", "name": "...", "input": {...}}],
    "securityParams": {"denyList": [...], "allowList": [...]},
    "mode": "default" | "auto" | "strict",
    "enableBlastRadius": true
  }

输出格式（PermissionSkillOutput）：
  {
    "allowed": ["toolUseId1"],
    "confirmRequired": ["toolUseId2"],
    "denied": ["toolUseId3"]
  }
"""

from __future__ import annotations

import json
import os
import re
import sys
from typing import Any, Dict, List, Optional, Set

# ---------------------------------------------------------------------------
# 常量定义
# ---------------------------------------------------------------------------

# 脚本所在目录，用于定位 rules.yaml
_SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))

# 默认规则文件名
_RULES_FILE = "rules.yaml"

# Bash 类工具名称集合
_BASH_LIKE_TOOLS: Set[str] = {"bash", "Bash", "execute_command"}

# 写操作工具名称集合
_WRITE_TOOLS: Set[str] = {
    "write", "Write", "write_file",
    "edit", "Edit", "edit_file",
}

# 爆炸半径级别
BLAST_NONE = "none"
BLAST_LOW = "low"
BLAST_MEDIUM = "medium"
BLAST_HIGH = "high"
BLAST_CRITICAL = "critical"

# 权限决策
DECISION_ALLOW = "allow"
DECISION_CONFIRM = "confirm"
DECISION_DENY = "deny"


# ---------------------------------------------------------------------------
# YAML 解析（兼容无 PyYAML 环境）
# ---------------------------------------------------------------------------

def _parse_yaml_simple(text: str) -> Dict[str, Any]:
    """简单 YAML 行解析器，无需 PyYAML 依赖。

    支持顶层键值对，值为列表（- 前缀项）或标量。
    不支持嵌套映射、多行字符串、引号等高级特性。
    对于 rules.yaml 的扁平结构足够使用。

    Args:
        text: YAML 文件内容

    Returns:
        解析后的字典
    """
    result: Dict[str, Any] = {}
    current_key: Optional[str] = None
    current_list: Optional[List[str]] = None

    for line in text.splitlines():
        stripped = line.strip()

        # 跳过空行和注释
        if not stripped or stripped.startswith("#"):
            # 遇到空行或注释时，结束当前列表收集
            if current_key is not None and current_list is not None:
                result[current_key] = current_list
                current_key = None
                current_list = None
            continue

        # 列表项（- 前缀）
        if stripped.startswith("- "):
            if current_key is not None and current_list is not None:
                item = stripped[2:].strip().strip("'\"")
                current_list.append(item)
            continue

        # 键值对
        if ":" in stripped:
            # 先保存之前的列表
            if current_key is not None and current_list is not None:
                result[current_key] = current_list

            key_part, _, value_part = stripped.partition(":")
            key = key_part.strip()
            value = value_part.strip()

            if value:
                # 行内标量值
                result[key] = value.strip("'\"")
                current_key = None
                current_list = None
            else:
                # 值为空，后续可能是列表
                current_key = key
                current_list = []

    # 保存最后一个列表
    if current_key is not None and current_list is not None:
        result[current_key] = current_list

    return result


def load_yaml(path: str) -> Dict[str, Any]:
    """加载 YAML 文件，优先使用 PyYAML，不可用时降级为简单解析。

    Args:
        path: YAML 文件路径

    Returns:
        解析后的字典

    Raises:
        FileNotFoundError: 文件不存在
        RuntimeError: 文件读取或解析失败
    """
    if not os.path.isfile(path):
        raise FileNotFoundError(f"规则文件不存在: {path}")

    try:
        with open(path, "r", encoding="utf-8") as f:
            content = f.read()
    except OSError as exc:
        raise RuntimeError(f"读取规则文件失败: {exc}") from exc

    # 优先尝试 PyYAML
    try:
        import yaml  # noqa: F811
        return yaml.safe_load(content) or {}
    except ImportError:
        pass

    # 降级到简单解析
    return _parse_yaml_simple(content)


# ---------------------------------------------------------------------------
# 规则加载
# ---------------------------------------------------------------------------

class RulesConfig:
    """权限规则配置，从 rules.yaml 加载。"""

    def __init__(self, rules_path: Optional[str] = None) -> None:
        """初始化规则配置。

        Args:
            rules_path: 规则文件路径，为 None 时使用默认路径
        """
        path = rules_path or os.path.join(_SCRIPT_DIR, _RULES_FILE)
        raw = load_yaml(path)

        # 危险命令正则列表（hardline 层使用）
        self.hardline_patterns: List[str] = raw.get("hardline_patterns", [])
        # 危险路径正则列表（dangerous 层使用）
        self.dangerous_paths: List[str] = raw.get("dangerous_paths", [])
        # 幂等工具列表（auto 模式下直接放行）
        self.idempotent_tools: List[str] = raw.get("idempotent_tools", [])
        # 关键文件扩展名列表（爆炸半径评估使用）
        self.critical_extensions: List[str] = raw.get("critical_extensions", [])

        # 预编译正则以提高匹配性能
        self._hardline_re_list: List[re.Pattern[str]] = [
            re.compile(p, re.IGNORECASE) for p in self.hardline_patterns
        ]
        self._dangerous_paths_re_list: List[re.Pattern[str]] = [
            re.compile(p, re.IGNORECASE) for p in self.dangerous_paths
        ]

    def match_hardline(self, command: str) -> bool:
        """检查命令是否匹配 hardline 危险模式。

        Args:
            command: 待检查的命令字符串

        Returns:
            匹配到返回 True
        """
        return any(rx.search(command) for rx in self._hardline_re_list)

    def match_dangerous_path(self, path: str) -> bool:
        """检查路径是否匹配危险路径模式。

        Args:
            path: 待检查的文件路径

        Returns:
            匹配到返回 True
        """
        # 标准化路径：~ 展开为 /home/user
        expanded = os.path.expanduser(path)
        return any(rx.search(expanded) for rx in self._dangerous_paths_re_list)

    def is_critical_extension(self, path: str) -> bool:
        """检查文件路径是否具有关键扩展名。

        Args:
            path: 文件路径

        Returns:
            关键扩展名返回 True
        """
        _, ext = os.path.splitext(path)
        return ext.lower() in self.critical_extensions

    def is_idempotent(self, tool_name: str) -> bool:
        """检查工具是否为幂等工具。

        Args:
            tool_name: 工具名称

        Returns:
            幂等工具返回 True
        """
        return tool_name in self.idempotent_tools


# ---------------------------------------------------------------------------
# 工具调用信息提取
# ---------------------------------------------------------------------------

def extract_command(tool_input: Dict[str, Any]) -> Optional[str]:
    """从工具输入中提取命令字符串。

    支持常见的命令参数名：command, cmd, script。

    Args:
        tool_input: 工具输入参数字典

    Returns:
        命令字符串，无法提取时返回 None
    """
    for key in ("command", "cmd", "script"):
        value = tool_input.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return None


def extract_target_path(tool_input: Dict[str, Any]) -> Optional[str]:
    """从工具输入中提取目标文件路径。

    支持常见的路径参数名：file_path, filePath, path, filename。

    Args:
        tool_input: 工具输入参数字典

    Returns:
        目标路径字符串，无法提取时返回 None
    """
    for key in ("file_path", "filePath", "path", "filename", "dir", "directory"):
        value = tool_input.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return None


# ---------------------------------------------------------------------------
# 爆炸半径评估
# ---------------------------------------------------------------------------

def assess_blast_radius(
    tool_name: str,
    tool_input: Dict[str, Any],
    rules: RulesConfig,
) -> str:
    """评估工具调用的爆炸半径级别。

    爆炸半径分级：
      - none:     只读操作（read/glob/grep）
      - low:      低影响操作（bash 查看命令）
      - medium:   中等影响（write/edit 普通文件）
      - high:     高影响（bash 安装命令）
      - critical: 严重影响（bash 删除命令、write 密钥文件）

    Args:
        tool_name: 工具名称
        tool_input: 工具输入参数
        rules: 规则配置

    Returns:
        爆炸半径级别字符串
    """
    # 幂等/只读工具 → none
    if rules.is_idempotent(tool_name):
        return BLAST_NONE

    # 只读工具名称模式匹配
    name_lower = tool_name.lower()
    if re.match(r"^(get|read|list|find|search|query|fetch|show|view|check|inspect)", name_lower):
        return BLAST_NONE

    # Bash 类工具：根据命令内容评估
    if tool_name in _BASH_LIKE_TOOLS:
        command = extract_command(tool_input)
        if command is None:
            return BLAST_MEDIUM  # 未知命令默认中等

        return _assess_bash_blast_radius(command, rules)

    # 写操作工具：根据目标路径评估
    if tool_name in _WRITE_TOOLS:
        target_path = extract_target_path(tool_input)
        if target_path is None:
            return BLAST_MEDIUM  # 无目标路径默认中等

        return _assess_write_blast_radius(target_path, rules)

    # 其他写入/修改类工具名称模式
    if re.match(r"^(set|write|edit|update|create|add|insert|modify|put|patch|save)", name_lower):
        return BLAST_MEDIUM

    # 删除/破坏类工具
    if re.match(r"^(delete|remove|rm|destroy|drop|clear|reset|purge|wipe)", name_lower):
        return BLAST_CRITICAL

    # 网络/通信类工具
    if re.match(r"^(send|publish|deploy|push|notify|broadcast|emit|post)", name_lower):
        return BLAST_HIGH

    # 默认中等
    return BLAST_MEDIUM


def _assess_bash_blast_radius(command: str, rules: RulesConfig) -> str:
    """评估 Bash 命令的爆炸半径。

    Args:
        command: 命令字符串
        rules: 规则配置

    Returns:
        爆炸半径级别
    """
    # 匹配 hardline 模式 → critical
    if rules.match_hardline(command):
        return BLAST_CRITICAL

    # 删除命令 → critical
    if re.search(r"\brm\s+", command, re.IGNORECASE):
        return BLAST_CRITICAL

    # 安装/卸载命令 → high
    if re.search(
        r"\b(npm\s+install|pip\s+install|apt\s+install|yum\s+install|"
        r"brew\s+install|cargo\s+install|go\s+install|"
        r"npm\s+uninstall|pip\s+uninstall)\b",
        command,
        re.IGNORECASE,
    ):
        return BLAST_HIGH

    # Git push → high
    if re.search(r"\bgit\s+push\b", command, re.IGNORECASE):
        return BLAST_HIGH

    # 只读命令 → none
    read_only_commands = {
        "ls", "cat", "echo", "pwd", "which", "where", "type",
        "env", "printenv", "whoami", "date", "uname",
        "git", "git status", "git log", "git diff", "git branch",
    }
    first_word = command.strip().split()[0] if command.strip() else ""
    if first_word in read_only_commands:
        return BLAST_NONE

    # 测试/构建命令 → low
    safe_patterns = [
        r"\bnpm\s+test\b", r"\bnpm\s+run\b", r"\bpytest\b", r"\bjest\b",
        r"\bcargo\s+test\b", r"\bgo\s+test\b", r"\bdotnet\s+test\b",
        r"\bnode\s+--import\b", r"\btsc\b", r"\beslint\b", r"\bprettier\b",
    ]
    for pattern in safe_patterns:
        if re.search(pattern, command, re.IGNORECASE):
            return BLAST_LOW

    # 默认中等
    return BLAST_MEDIUM


def _assess_write_blast_radius(target_path: str, rules: RulesConfig) -> str:
    """评估写操作的爆炸半径。

    Args:
        target_path: 目标文件路径
        rules: 规则配置

    Returns:
        爆炸半径级别
    """
    # 关键扩展名 → critical
    if rules.is_critical_extension(target_path):
        return BLAST_CRITICAL

    # 危险路径 → critical
    if rules.match_dangerous_path(target_path):
        return BLAST_CRITICAL

    # 普通文件 → medium
    return BLAST_MEDIUM


# ---------------------------------------------------------------------------
# 多层权限评估核心
# ---------------------------------------------------------------------------

class PermissionGuard:
    """多层权限评估引擎。

    实现三层安全模型和爆炸半径感知评估：
      L0: settings.json deny（不可绕过）
      L1: allow_list 直接放行
      L2: Hardline 无条件阻止
      L3: 危险路径条件审批
      L4: 爆炸半径评估
    """

    def __init__(self, rules: RulesConfig) -> None:
        """初始化权限评估引擎。

        Args:
            rules: 规则配置实例
        """
        self.rules = rules

    def evaluate(
        self,
        tool_calls: List[Dict[str, Any]],
        security_params: Dict[str, Any],
        mode: str = "default",
        enable_blast_radius: bool = True,
    ) -> Dict[str, List[str]]:
        """执行多层权限评估。

        对每个工具调用按 L0→L1→L2→L3→L4 顺序评估，
        一旦某层做出终局决策即停止后续评估。

        Args:
            tool_calls: 工具调用列表，每项包含 id, name, input
            security_params: 安全参数，包含 denyList 和 allowList
            mode: 权限模式（default/auto/strict）
            enable_blast_radius: 是否启用爆炸半径评估

        Returns:
            PermissionSkillOutput 格式的字典：
            {"allowed": [...], "confirmRequired": [...], "denied": [...]}
        """
        deny_list: Set[str] = set(security_params.get("denyList", []))
        allow_list: Set[str] = set(security_params.get("allowList", []))

        allowed: List[str] = []
        confirm_required: List[str] = []
        denied: List[str] = []

        for call in tool_calls:
            call_id = call.get("id", "")
            tool_name = call.get("name", "")
            tool_input = call.get("input", {})

            if not isinstance(tool_input, dict):
                tool_input = {}

            # ── L0: settings.json deny（不可绕过）──
            if tool_name in deny_list:
                denied.append(call_id)
                continue

            # ── L1: allow_list 直接放行 ──
            if tool_name in allow_list:
                allowed.append(call_id)
                continue

            # ── L2: Hardline 无条件阻止 ──
            if self._check_hardline(tool_name, tool_input):
                denied.append(call_id)
                continue

            # ── L3: 危险路径条件审批 ──
            if self._check_dangerous_path(tool_name, tool_input):
                confirm_required.append(call_id)
                continue

            # ── L4: 爆炸半径评估 ──
            if enable_blast_radius:
                decision = self._check_blast_radius(
                    tool_name, tool_input, mode,
                )
                if decision == DECISION_ALLOW:
                    allowed.append(call_id)
                elif decision == DECISION_CONFIRM:
                    confirm_required.append(call_id)
                else:
                    denied.append(call_id)
                continue

            # 未启用爆炸半径评估时，默认需要确认
            confirm_required.append(call_id)

        return {
            "allowed": allowed,
            "confirmRequired": confirm_required,
            "denied": denied,
        }

    def _check_hardline(self, tool_name: str, tool_input: Dict[str, Any]) -> bool:
        """L2: 检查 Hardline 无条件阻止。

        仅对 bash 类工具检测，匹配危险命令模式时直接拒绝。
        即使 YOLO 模式也不放行。

        Args:
            tool_name: 工具名称
            tool_input: 工具输入参数

        Returns:
            匹配到危险模式返回 True
        """
        if tool_name not in _BASH_LIKE_TOOLS:
            return False

        command = extract_command(tool_input)
        if command is None:
            return False

        return self.rules.match_hardline(command)

    def _check_dangerous_path(self, tool_name: str, tool_input: Dict[str, Any]) -> bool:
        """L3: 检查危险路径条件审批。

        对 write/edit/bash 工具检测目标路径，
        匹配危险路径模式时需要确认。

        Args:
            tool_name: 工具名称
            tool_input: 工具输入参数

        Returns:
            匹配到危险路径返回 True
        """
        # 仅对写操作和 bash 工具检测
        if tool_name not in _WRITE_TOOLS and tool_name not in _BASH_LIKE_TOOLS:
            return False

        # 写操作工具：提取目标路径
        if tool_name in _WRITE_TOOLS:
            target_path = extract_target_path(tool_input)
            if target_path is None:
                return False
            return self.rules.match_dangerous_path(target_path)

        # Bash 工具：从命令中提取路径参数（简化处理）
        # 对于 bash 工具，危险路径检测通过 hardline 层已覆盖
        return False

    def _check_blast_radius(
        self,
        tool_name: str,
        tool_input: Dict[str, Any],
        mode: str,
    ) -> str:
        """L4: 爆炸半径评估。

        评估工具调用的爆炸半径，根据级别和模式决定权限。

        决策规则：
          - none → allow
          - low → allow
          - medium → confirm
          - high + auto模式 → allow
          - high + 非auto模式 → confirm
          - critical → confirm

        Args:
            tool_name: 工具名称
            tool_input: 工具输入参数
            mode: 权限模式

        Returns:
            权限决策字符串（allow/confirm/deny）
        """
        blast = assess_blast_radius(tool_name, tool_input, self.rules)

        if blast in (BLAST_NONE, BLAST_LOW):
            return DECISION_ALLOW

        if blast == BLAST_MEDIUM:
            return DECISION_CONFIRM

        if blast == BLAST_HIGH:
            # auto 模式下自动审批高风险操作（除 hardline 已阻止的）
            if mode == "auto":
                return DECISION_ALLOW
            return DECISION_CONFIRM

        if blast == BLAST_CRITICAL:
            return DECISION_CONFIRM

        # 未知级别，安全起见需确认
        return DECISION_CONFIRM


# ---------------------------------------------------------------------------
# 输入解析与主入口
# ---------------------------------------------------------------------------

def parse_input(input_text: str) -> Dict[str, Any]:
    """解析 stdin 输入的 JSON 数据。

    Args:
        input_text: JSON 格式的输入文本

    Returns:
        解析后的字典

    Raises:
        ValueError: JSON 解析失败或格式不合法
    """
    try:
        data = json.loads(input_text)
    except json.JSONDecodeError as exc:
        raise ValueError(f"输入 JSON 解析失败: {exc}") from exc

    if not isinstance(data, dict):
        raise ValueError("输入必须是 JSON 对象")

    # 校验必要字段
    tool_calls = data.get("toolCalls", [])
    if not isinstance(tool_calls, list):
        raise ValueError("toolCalls 必须是数组")

    return data


def main() -> None:
    """主入口：读取输入 → 评估 → 输出结果。"""
    # 读取 stdin
    try:
        input_text = sys.stdin.read()
    except Exception as exc:
        _output_error(f"读取输入失败: {exc}")
        sys.exit(1)

    if not input_text.strip():
        # 无输入时返回空结果
        _output_result({"allowed": [], "confirmRequired": [], "denied": []})
        return

    # 解析输入
    try:
        data = parse_input(input_text)
    except ValueError as exc:
        _output_error(str(exc))
        sys.exit(1)

    tool_calls = data.get("toolCalls", [])
    security_params = data.get("securityParams", {})
    mode = data.get("mode", "default")
    enable_blast_radius = data.get("enableBlastRadius", True)

    # 读取管道状态：如果 loop-guard 已检测到循环，对循环中的工具调用更严格
    pipeline_state = data.get("params", {}).get("pipelineState", {})
    loop_detected = pipeline_state.get("loop-guard", {}).get("decision") == "deny"

    # 如果 loop-guard 已检测到循环，切换到 strict 模式
    if loop_detected and mode != "strict":
        mode = "strict"

    # 加载规则
    try:
        rules = RulesConfig()
    except (FileNotFoundError, RuntimeError) as exc:
        # 规则加载失败时使用空规则继续（安全降级）
        print(f"[WARN] 规则加载失败，使用空规则: {exc}", file=sys.stderr)
        rules = RulesConfig.__new__(RulesConfig)
        rules.hardline_patterns = []
        rules.dangerous_paths = []
        rules.idempotent_tools = []
        rules.critical_extensions = []
        rules._hardline_re_list = []
        rules._dangerous_paths_re_list = []

    # 执行评估
    guard = PermissionGuard(rules)
    result = guard.evaluate(
        tool_calls=tool_calls,
        security_params=security_params,
        mode=mode,
        enable_blast_radius=enable_blast_radius,
    )

    # 输出结果
    _output_result(result)


def _output_result(result: Dict[str, List[str]]) -> None:
    """将评估结果输出到 stdout（紧凑 JSON）。

    Args:
        result: PermissionSkillOutput 格式的结果
    """
    print(json.dumps(result, ensure_ascii=False, separators=(",", ":")))


def _output_error(message: str) -> None:
    """将错误信息输出到 stdout（兼容 PermissionSkillOutput 格式）。

    错误时所有工具需要确认（安全降级策略）。

    Args:
        message: 错误消息
    """
    print(f"[ERROR] {message}", file=sys.stderr)
    # 安全降级：错误时所有工具需要确认
    _output_result({"allowed": [], "confirmRequired": ["*"], "denied": []})


# ---------------------------------------------------------------------------
# 脚本入口
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    main()