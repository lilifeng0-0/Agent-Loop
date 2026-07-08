#!/usr/bin/env python3
"""
workflow_cli.py — 工作流 CLI 入口

用于启动、继续、查看状态、重置工作流。

命令：
  python workflow_cli.py run <script_module> [--args JSON]
  python workflow_cli.py continue <script_module> [--results JSON]
  python workflow_cli.py status <script_module>
  python workflow_cli.py reset <script_module>

所有输出到 stdout 的是严格 JSON，日志输出到 stderr。
"""

from __future__ import annotations

import argparse
import importlib
import json
import os
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

# 将 scripts 目录加入 sys.path，以便导入 agent_lib
_SCRIPTS_DIR = os.path.dirname(os.path.abspath(__file__))
if _SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, _SCRIPTS_DIR)

import agent_lib


# ---------------------------------------------------------------------------
# 辅助函数
# ---------------------------------------------------------------------------

def _output_json(data: Dict[str, Any]) -> None:
    """将 JSON 数据输出到 stdout（单行，紧凑格式）。"""
    print(json.dumps(data, ensure_ascii=False))


def _get_journal_path(script_module: str) -> str:
    """根据脚本模块名推算 journal 文件路径。

    Journal 文件放在 scripts/ 目录下，命名为 <module>.journal.jsonl

    Args:
        script_module: Python 模块名（如 deep_research）

    Returns:
        journal 文件的绝对路径
    """
    return os.path.join(_SCRIPTS_DIR, f"{script_module}.journal.jsonl")


def _get_workspace_root() -> str:
    """获取 workspace 根目录。

    默认为 scripts/ 的上级目录（workflow 目录），
    可通过环境变量 WORKSPACE_ROOT 覆盖。

    Returns:
        workspace 根目录的绝对路径
    """
    env_root = os.environ.get("WORKSPACE_ROOT")
    if env_root:
        return os.path.abspath(env_root)
    # 默认：workflow 目录
    return os.path.dirname(_SCRIPTS_DIR)


def _import_script(script_module: str):
    """动态导入脚本模块。

    Args:
        script_module: Python 模块名（如 deep_research）

    Returns:
        导入的模块对象

    Raises:
        ImportError: 模块不存在或导入失败
    """
    try:
        # 先尝试从 scripts 包导入
        return importlib.import_module(script_module)
    except ImportError:
        # 再尝试作为 scripts 子模块导入
        try:
            return importlib.import_module(f"scripts.{script_module}")
        except ImportError:
            raise ImportError(
                f"无法导入脚本模块 '{script_module}'，"
                f"请确保模块文件存在于 scripts/ 目录下"
            )


# ---------------------------------------------------------------------------
# 命令实现
# ---------------------------------------------------------------------------

def cmd_run(script_module: str, args_json: Optional[str]) -> None:
    """执行 run 命令：启动工作流。

    1. 动态导入 script_module
    2. 调用 agent_lib.init() 初始化
    3. 调用脚本的 run(args) 函数
    4. 捕获 AgentNeeded/AgentsNeeded 异常，输出 JSON
    5. 正常完成输出 {status: "completed", result: ...}

    Args:
        script_module: Python 模块名
        args_json: 传递给脚本 run() 的参数 JSON 字符串
    """
    journal_path = _get_journal_path(script_module)
    workspace_root = _get_workspace_root()

    # 解析 args
    args: Any = None
    if args_json:
        try:
            args = json.loads(args_json)
        except json.JSONDecodeError as exc:
            _output_json({"status": "error", "error": f"args JSON 解析失败: {exc}"})
            return

    # 初始化 agent_lib
    agent_lib.init(journal_path=journal_path, workspace_root=workspace_root)

    # 导入并执行脚本
    try:
        module = _import_script(script_module)
    except ImportError as exc:
        _output_json({"status": "error", "error": str(exc)})
        return

    if not hasattr(module, "run"):
        _output_json({
            "status": "error",
            "error": f"脚本模块 '{script_module}' 缺少 run() 函数",
        })
        return

    try:
        result = module.run(args)
        _output_json({"status": "completed", "result": result})
    except agent_lib.AgentNeeded as e:
        _output_json({
            "status": "need_agent",
            "prompt": e.prompt,
            "schema": e.schema,
            "label": e.label,
        })
    except agent_lib.AgentsNeeded as e:
        _output_json({
            "status": "need_agents",
            "agents": e.agents,
        })
    except Exception as exc:
        _output_json({"status": "error", "error": f"{type(exc).__name__}: {exc}"})


def cmd_continue(script_module: str, results_json: Optional[str]) -> None:
    """执行 continue 命令：回传 agent 结果并继续执行。

    1. 解析 results JSON
    2. 初始化 agent_lib
    3. 将 agent 结果写入 journal
    4. 重新运行脚本（journal 缓存会命中之前的调用）
    5. 捕获异常输出 JSON

    Args:
        script_module: Python 模块名
        results_json: agent 结果的 JSON 字符串
    """
    journal_path = _get_journal_path(script_module)
    workspace_root = _get_workspace_root()

    # 解析 results
    results: Any = None
    if results_json:
        try:
            results = json.loads(results_json)
        except json.JSONDecodeError as exc:
            _output_json({"status": "error", "error": f"results JSON 解析失败: {exc}"})
            return

    # 初始化 agent_lib
    agent_lib.init(journal_path=journal_path, workspace_root=workspace_root)

    # 将结果写入 journal
    if results is not None:
        # 单个 agent 结果
        if isinstance(results, dict) and "prompt" in results and "result" in results:
            try:
                agent_lib.write_agent_result(
                    prompt=results["prompt"],
                    label=results.get("label"),
                    schema=results.get("schema"),
                    result=results["result"],
                )
            except Exception as exc:
                _output_json({"status": "error", "error": f"写入 journal 失败: {exc}"})
                return
        # 多个 agent 结果（列表）
        elif isinstance(results, list):
            for item in results:
                if isinstance(item, dict) and "prompt" in item and "result" in item:
                    try:
                        agent_lib.write_agent_result(
                            prompt=item["prompt"],
                            label=item.get("label"),
                            schema=item.get("schema"),
                            result=item["result"],
                        )
                    except Exception as exc:
                        _output_json({
                            "status": "error",
                            "error": f"写入 journal 失败: {exc}",
                        })
                        return
        else:
            _output_json({
                "status": "error",
                "error": "results 格式不正确，应为 dict 或 list[dict]",
            })
            return

    # 重新运行脚本
    try:
        module = _import_script(script_module)
    except ImportError as exc:
        _output_json({"status": "error", "error": str(exc)})
        return

    if not hasattr(module, "run"):
        _output_json({
            "status": "error",
            "error": f"脚本模块 '{script_module}' 缺少 run() 函数",
        })
        return

    try:
        result = module.run(None)
        _output_json({"status": "completed", "result": result})
    except agent_lib.AgentNeeded as e:
        _output_json({
            "status": "need_agent",
            "prompt": e.prompt,
            "schema": e.schema,
            "label": e.label,
        })
    except agent_lib.AgentsNeeded as e:
        _output_json({
            "status": "need_agents",
            "agents": e.agents,
        })
    except Exception as exc:
        _output_json({"status": "error", "error": f"{type(exc).__name__}: {exc}"})


def cmd_status(script_module: str) -> None:
    """执行 status 命令：查看当前工作流状态。

    读取 journal 文件，输出已完成的步骤数和当前状态。

    Args:
        script_module: Python 模块名
    """
    journal_path = _get_journal_path(script_module)

    if not os.path.isfile(journal_path):
        _output_json({
            "status": "not_started",
            "journal": journal_path,
            "steps_completed": 0,
        })
        return

    # 初始化 agent_lib 以加载 journal
    workspace_root = _get_workspace_root()
    agent_lib.init(journal_path=journal_path, workspace_root=workspace_root)

    try:
        entries = agent_lib._load_journal()
    except (ValueError, RuntimeError) as exc:
        _output_json({"status": "error", "error": str(exc)})
        return

    _output_json({
        "status": "in_progress",
        "journal": journal_path,
        "steps_completed": len(entries),
        "labels": [e.get("label") for e in entries],
    })


def cmd_reset(script_module: str) -> None:
    """执行 reset 命令：重置工作流（删除 journal 文件）。

    Args:
        script_module: Python 模块名
    """
    journal_path = _get_journal_path(script_module)

    if not os.path.isfile(journal_path):
        _output_json({
            "status": "already_reset",
            "journal": journal_path,
            "message": "Journal 文件不存在，无需重置",
        })
        return

    try:
        os.remove(journal_path)
    except OSError as exc:
        _output_json({"status": "error", "error": f"删除 journal 文件失败: {exc}"})
        return

    _output_json({
        "status": "reset",
        "journal": journal_path,
        "message": "Journal 文件已删除",
    })


# ---------------------------------------------------------------------------
# CLI 入口
# ---------------------------------------------------------------------------

def main() -> None:
    """CLI 主入口，解析命令行参数并分发到对应命令。"""
    parser = argparse.ArgumentParser(
        prog="workflow_cli",
        description="MiMo Code Dynamic Workflow CLI — 启动、继续、查看状态、重置工作流",
    )
    subparsers = parser.add_subparsers(dest="command", help="可用命令")

    # run 命令
    run_parser = subparsers.add_parser(
        "run",
        help="启动工作流",
        description="动态导入脚本模块并执行 run() 函数",
    )
    run_parser.add_argument(
        "script_module",
        help="Python 模块名（如 deep_research）",
    )
    run_parser.add_argument(
        "--args",
        dest="args_json",
        default=None,
        help="传递给脚本 run() 的参数 JSON 字符串",
    )

    # continue 命令
    continue_parser = subparsers.add_parser(
        "continue",
        help="回传 agent 结果继续执行",
        description="将 agent 结果写入 journal 后重新运行脚本",
    )
    continue_parser.add_argument(
        "script_module",
        help="Python 模块名（如 deep_research）",
    )
    continue_parser.add_argument(
        "--results",
        dest="results_json",
        default=None,
        help="agent 结果的 JSON 字符串（单个 dict 或 list[dict]）",
    )

    # status 命令
    status_parser = subparsers.add_parser(
        "status",
        help="查看当前工作流状态",
        description="读取 journal 文件，输出已完成的步骤数",
    )
    status_parser.add_argument(
        "script_module",
        help="Python 模块名（如 deep_research）",
    )

    # reset 命令
    reset_parser = subparsers.add_parser(
        "reset",
        help="重置工作流（删除 journal）",
        description="删除 journal 文件以重置工作流状态",
    )
    reset_parser.add_argument(
        "script_module",
        help="Python 模块名（如 deep_research）",
    )

    args = parser.parse_args()

    if args.command is None:
        parser.print_help()
        sys.exit(1)

    if args.command == "run":
        cmd_run(args.script_module, args.args_json)
    elif args.command == "continue":
        cmd_continue(args.script_module, args.results_json)
    elif args.command == "status":
        cmd_status(args.script_module)
    elif args.command == "reset":
        cmd_reset(args.script_module)
    else:
        _output_json({"status": "error", "error": f"未知命令: {args.command}"})
        sys.exit(1)


if __name__ == "__main__":
    main()