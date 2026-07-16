#!/usr/bin/env python3
"""
简单的命令行参数解析器
支持：位置参数、可选参数、短选项、类型转换、默认值、帮助信息
"""

import sys
import textwrap
from typing import Any, Callable, Optional


# ============================================================
# 自定义异常
# ============================================================

class ArgumentError(Exception):
    """参数解析错误"""
    pass


# ============================================================
# 动作定义：存储参数元信息
# ============================================================

class Action:
    """单个参数的定义"""

    def __init__(
        self,
        option_strings: list[str],
        dest: str,
        nargs: Optional[int] = None,
        const: Any = None,
        default: Any = None,
        type_func: Optional[Callable] = None,
        help_text: str = "",
        required: bool = False,
        positional: bool = False,
    ):
        self.option_strings = option_strings      # ['-f', '--file']
        self.dest = dest                           # 目标属性名
        self.nargs = nargs                         # 取值个数
        self.const = const                         # store_const 的固定值
        self.default = default                     # 默认值
        self.type_func = type_func                 # 类型转换函数
        self.help_text = help_text                 # 帮助文本
        self.required = required                   # 是否必需
        self.positional = positional               # 是否为位置参数

    @property
    def long_option(self) -> str:
        """返回长选项名（如 --file）"""
        for s in self.option_strings:
            if s.startswith("--"):
                return s
        return self.option_strings[0]

    def __repr__(self) -> str:
        return f"<Action {self.option_strings} -> {self.dest}>"


# ============================================================
# 核心解析器
# ============================================================

class ArgumentParser:
    """命令行参数解析器"""

    def __init__(self, prog: Optional[str] = None, description: str = ""):
        self.prog = prog or sys.argv[0]
        self.description = description
        self._actions: list[Action] = []
        self._positional_actions: list[Action] = []

    # ---- 注册参数 ----

    def add_argument(
        self,
        *args: str,
        dest: Optional[str] = None,
        nargs: Optional[int] = None,
        const: Any = None,
        default: Any = None,
        type_func: Optional[Callable] = None,
        help: str = "",
        required: bool = False,
    ):
        """
        注册一个参数。

        用法：
            parser.add_argument("name", help="姓名")          # 位置参数
            parser.add_argument("-f", "--file", help="文件")  # 可选参数
            parser.add_argument("--verbose", action="store_true", help="详细输出")
            parser.add_argument("--count", type=int, default=1, help="数量")
        """
        option_strings = list(args)

        # --- 检测是否为 store_true/store_false 模式 ---
        is_store_true = False
        if const is not None:
            is_store_true = True

        # --- 确定目标属性名 ---
        if dest is None:
            # 从长选项或第一个选项名提取
            for s in option_strings:
                if s.startswith("--"):
                    dest = s[2:].replace("-", "_")
                    break
            if dest is None:
                # 位置参数：直接使用第一个参数名
                dest = option_strings[0].lstrip("-").replace("-", "_")

        # --- 判断是否为位置参数 ---
        is_positional = not any(s.startswith("-") for s in option_strings)

        action = Action(
            option_strings=option_strings,
            dest=dest,
            nargs=nargs,
            const=const,
            default=default,
            type_func=type_func,
            help_text=help,
            required=required,
            positional=is_positional,
        )

        if is_positional:
            self._positional_actions.append(action)
        else:
            self._actions.append(action)

    # ---- 解析 ----

    def parse_args(self, args: Optional[list[str]] = None) -> object:
        """
        解析命令行参数，返回一个命名空间对象。
        """
        if args is None:
            args = sys.argv[1:]

        # 初始化命名空间（所有参数设默认值）
        namespace = Namespace()
        for action in self._actions + self._positional_actions:
            setattr(namespace, action.dest, action.default)

        # 分离位置参数和可选参数
        remaining = list(args)
        positional_values: list[str] = []

        i = 0
        used_indices = set()
        while i < len(remaining):
            arg = remaining[i]

            if arg == "--":
                # -- 之后全部视为位置参数
                positional_values.extend(remaining[i + 1:])
                break

            if arg.startswith("-"):
                # 尝试匹配可选参数
                matched = self._consume_option(arg, remaining, i, namespace)
                if matched is None:
                    raise ArgumentError(f"未知选项: {arg}")
                # 标记已消费的索引
                for j in range(i, i + matched):
                    used_indices.add(j)
                i += matched
            else:
                positional_values.append(arg)
                used_indices.add(i)
                i += 1

        # --- 解析位置参数 ---
        pos_idx = 0
        for action in self._positional_actions:
            if pos_idx >= len(positional_values):
                if action.default is not None:
                    continue
                raise ArgumentError(
                    f"缺少必需的位置参数: {action.option_strings[0]}"
                )
            raw = positional_values[pos_idx]
            value = self._convert_type(raw, action)
            setattr(namespace, action.dest, value)
            pos_idx += 1

        # 多余的位置参数报错
        if pos_idx < len(positional_values):
            extra = " ".join(positional_values[pos_idx:])
            raise ArgumentError(f"多余的参数: {extra}")

        # --- 检查必需的可选参数 ---
        for action in self._actions:
            if action.required:
                val = getattr(namespace, action.dest)
                if val is None or val is action.default:
                    raise ArgumentError(
                        f"缺少必需的选项: {action.long_option}"
                    )

        return namespace

    def _consume_option(
        self, arg: str, all_args: list[str], idx: int, namespace: object
    ) -> Optional[int]:
        """
        尝试消费一个可选参数及其值。
        返回消费的参数个数（含选项本身），失败返回 None。
        """
        # 处理 --name=value 形式
        if "=" in arg:
            opt, raw_value = arg.split("=", 1)
            action = self._find_action(opt)
            if action is None:
                return None
            if action.const is not None:
                # store_true / store_const 不接受值
                raise ArgumentError(f"{opt} 不接受值")
            value = self._convert_type(raw_value, action)
            setattr(namespace, action.dest, value)
            return 1

        action = self._find_action(arg)
        if action is None:
            return None

        # store_true / store_const
        if action.const is not None:
            setattr(namespace, action.dest, action.const)
            return 1

        # 需要从后续参数取值
        if action.nargs is not None:
            # 固定个数
            needed = action.nargs
            values = []
            for j in range(needed):
                pos = idx + 1 + j
                if pos >= len(all_args) or all_args[pos].startswith("-"):
                    raise ArgumentError(f"{arg} 需要 {needed} 个参数，但参数不足")
                values.append(self._convert_type(all_args[pos], action))
            if needed == 1:
                setattr(namespace, action.dest, values[0])
            else:
                setattr(namespace, action.dest, values)
            return 1 + needed
        else:
            # 从下一个参数取值
            if idx + 1 >= len(all_args) or all_args[idx + 1].startswith("-"):
                # 没有提供值，使用 const；若没有 const 则报错
                if action.default is not None:
                    return 1
                raise ArgumentError(f"{arg} 需要一个值")
            raw_value = all_args[idx + 1]
            value = self._convert_type(raw_value, action)
            setattr(namespace, action.dest, value)
            return 2

    def _find_action(self, opt: str) -> Optional[Action]:
        """通过选项字符串查找 Action"""
        for action in self._actions:
            if opt in action.option_strings:
                return action
        return None

    def _convert_type(self, raw: str, action: Action) -> Any:
        """类型转换"""
        if action.type_func is None:
            return raw
        try:
            return action.type_func(raw)
        except ValueError:
            raise ArgumentError(
                f"参数 '{action.long_option}' 的值 '{raw}' 无法转换为 {action.type_func.__name__}"
            )

    # ---- 帮助信息 ----

    def print_help(self) -> None:
        """打印帮助信息"""
        lines = []

        # 用法行
        usage_parts = [f"用法: {self.prog}"]
        for a in self._positional_actions:
            if a.default is not None:
                usage_parts.append(f"[{a.option_strings[0]}]")
            else:
                usage_parts.append(a.option_strings[0])
        if self._actions:
            usage_parts.append("[选项]")
        lines.append(" ".join(usage_parts))
        lines.append("")

        if self.description:
            lines.append(self.description)
            lines.append("")

        # 位置参数
        if self._positional_actions:
            lines.append("位置参数:")
            for a in self._positional_actions:
                meta = a.option_strings[0]
                if a.type_func:
                    meta = f"{meta}:{a.type_func.__name__}"
                default_info = f" (默认: {a.default})" if a.default is not None else ""
                lines.append(f"  {meta:<20}{a.help_text}{default_info}")
            lines.append("")

        # 可选参数
        if self._actions:
            lines.append("选项:")
            for a in self._actions:
                opt_str = ", ".join(a.option_strings)
                if a.type_func:
                    opt_str += f" {a.type_func.__name__}"
                help_line = a.help_text
                parts = []
                if a.required:
                    parts.append("[必需]")
                if a.default is not None:
                    parts.append(f"(默认: {a.default})")
                if parts:
                    help_line += " " + " ".join(parts)
                lines.append(f"  {opt_str:<25}{help_line}")
            lines.append("")

        # store_true 特殊说明
        lines.append("提示: 使用 --flag 形式的布尔选项不需要跟值。")
        lines.append("      使用 --key=value 或 --key value 传递值。")

        print("\n".join(lines))

    # ---- 快捷方法 ----

    def add_positional(self, name: str, help: str = "", type_func: Optional[Callable] = None, default: Any = None):
        """快捷添加位置参数"""
        self.add_argument(name, dest=name, help=help, type_func=type_func, default=default)

    def add_flag(self, *args: str, dest: Optional[str] = None, help: str = ""):
        """快捷添加布尔标志（store_true）"""
        self.add_argument(*args, dest=dest, const=True, help=help, default=False)

    def add_option(self, *args: str, dest: Optional[str] = None, type_func: Optional[Callable] = None,
                   default: Any = None, help: str = "", required: bool = False):
        """快捷添加带值的可选参数"""
        self.add_argument(*args, dest=dest, type_func=type_func, default=default, help=help, required=required)


# ============================================================
# 命名空间
# ============================================================

class Namespace:
    """解析结果的命名空间"""

    def __init__(self, **kwargs):
        for k, v in kwargs.items():
            setattr(self, k, v)

    def __repr__(self) -> str:
        items = sorted(self.__dict__.items())
        parts = [f"{k}={v!r}" for k, v in items]
        return f"Namespace({', '.join(parts)})"


# ============================================================
# 使用示例
# ============================================================

def demo():
    """演示用法"""
    parser = ArgumentParser(
        prog="myapp",
        description="一个简易命令行工具 —— 演示参数解析"
    )

    # 位置参数
    parser.add_positional("input", help="输入文件路径")
    parser.add_positional("output", help="输出文件路径", default="output.txt")

    # 布尔标志
    parser.add_flag("-v", "--verbose", help="启用详细输出")
    parser.add_flag("--dry-run", help="试运行，不实际执行")

    # 带值的可选参数
    parser.add_option("-c", "--count", type_func=int, default=1, help="重复次数")
    parser.add_option("--mode", type_func=str, default="fast", help="运行模式 (fast/slow)")
    parser.add_option("--port", type_func=int, required=True, help="端口号 [必需]")

    # 解析
    try:
        args = parser.parse_args()
        print("✅ 解析成功!")
        print(f"   输入文件:     {args.input}")
        print(f"   输出文件:     {args.output}")
        print(f"   详细输出:     {args.verbose}")
        print(f"   试运行:       {args.dry_run}")
        print(f"   重复次数:     {args.count}")
        print(f"   运行模式:     {args.mode}")
        print(f"   端口:         {args.port}")
    except ArgumentError as e:
        print(f"❌ 错误: {e}")
        print()
        parser.print_help()


# ---- 命令行入口 ----

if __name__ == "__main__":
    # 如果直接运行本文件，启动 demo
    if len(sys.argv) > 1 and sys.argv[1] in ("-h", "--help"):
        demo = ArgumentParser(
            prog="python arg_parser.py",
            description="命令行参数解析器演示"
        )
        demo.add_argument("action", nargs="?", default="demo", help="要执行的动作")
        demo.add_argument("--test", help="测试参数")
        demo.print_help()
    else:
        demo()