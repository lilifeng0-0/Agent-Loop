"""
simple_logger - 一个简单实用的 Python 日志记录器

特点：
- 支持多种日志级别：DEBUG, INFO, WARNING, ERROR, CRITICAL
- 彩色输出（终端支持时自动启用）
- 支持输出到文件和控制台
- 支持调用者信息（文件名、行号）
- 简单易用，无需复杂配置

用法：
    from logger import get_logger
    
    log = get_logger("my_app")
    log.info("应用启动成功")
    log.debug("调试信息")
    log.warning("资源不足")
    log.error("操作失败", exc_info=True)
    log.critical("系统崩溃")
"""

import sys
import os
import traceback
from datetime import datetime
from typing import Optional, TextIO


# 日志级别
DEBUG = 10
INFO = 20
WARNING = 30
ERROR = 40
CRITICAL = 50

_LEVEL_NAMES = {
    DEBUG: "DEBUG",
    INFO: "INFO",
    WARNING: "WARNING",
    ERROR: "ERROR",
    CRITICAL: "CRITICAL",
}

# ANSI 颜色代码（终端彩色输出）
_COLORS = {
    DEBUG: "\033[36m",      # 青色
    INFO: "\033[32m",       # 绿色
    WARNING: "\033[33m",    # 黄色
    ERROR: "\033[31m",      # 红色
    CRITICAL: "\033[35m",   # 紫色
    "RESET": "\033[0m",     # 重置
}


def _supports_color(stream: TextIO) -> bool:
    """判断是否支持彩色输出"""
    if not hasattr(stream, "isatty"):
        return False
    if not stream.isatty():
        return False
    # Windows 上需要检查环境变量
    if os.name == "nt":
        return "TERM" in os.environ or "ANSICON" in os.environ
    return True


class Logger:
    """简单日志记录器"""

    def __init__(
        self,
        name: str = "root",
        level: int = DEBUG,
        log_file: Optional[str] = None,
        use_color: Optional[bool] = None,
    ):
        self.name = name
        self.level = level
        
        # 判断是否使用颜色
        if use_color is None:
            self.use_color = _supports_color(sys.stdout)
        else:
            self.use_color = use_color

        # 文件句柄（如果指定了日志文件）
        self._file_handle: Optional[TextIO] = None
        if log_file:
            os.makedirs(os.path.dirname(log_file) or ".", exist_ok=True)
            self._file_handle = open(log_file, "a", encoding="utf-8")

    def _format_message(
        self, level: int, message: str, caller_info: Optional[str] = None
    ) -> str:
        """格式化日志消息"""
        now = datetime.now().strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]
        level_name = _LEVEL_NAMES.get(level, "UNKNOWN")
        
        parts = [now, f"[{level_name:>7}]", f"[{self.name}]"]
        if caller_info:
            parts.append(f"[{caller_info}]")
        parts.append(message)
        
        return " ".join(parts)

    def _colorize(self, level: int, text: str) -> str:
        """给文本添加颜色"""
        if not self.use_color:
            return text
        color = _COLORS.get(level, _COLORS["RESET"])
        reset = _COLORS["RESET"]
        return f"{color}{text}{reset}"

    def _log(self, level: int, message: str, *args, exc_info: bool = False):
        """核心日志方法"""
        if level < self.level:
            return

        # 格式化消息（支持 % 格式化风格）
        if args:
            message = message % args

        # 获取调用者信息
        caller_info = None
        try:
            import inspect
            frame = inspect.currentframe()
            if frame:
                # 向上回溯两层：_log -> 具体方法 (info/debug/...) -> 调用者
                frame = frame.f_back
                if frame:
                    frame = frame.f_back
                    if frame:
                        filename = os.path.basename(frame.f_code.co_filename)
                        lineno = frame.f_lineno
                        caller_info = f"{filename}:{lineno}"
        except Exception:
            pass

        # 构建日志行
        log_line = self._format_message(level, message, caller_info)

        # 如果是 ERROR 或 CRITICAL，附加异常堆栈
        exc_text = ""
        if exc_info:
            exc_text = "\n" + traceback.format_exc().rstrip()

        # 输出到控制台
        colored = self._colorize(level, log_line)
        stream = sys.stderr if level >= ERROR else sys.stdout
        print(f"{colored}{exc_text}", file=stream)

        # 输出到文件（不含颜色）
        if self._file_handle:
            print(f"{log_line}{exc_text}", file=self._file_handle)
            self._file_handle.flush()

    def debug(self, message: str, *args, **kwargs):
        """输出 DEBUG 级别日志"""
        self._log(DEBUG, message, *args, **kwargs)

    def info(self, message: str, *args, **kwargs):
        """输出 INFO 级别日志"""
        self._log(INFO, message, *args, **kwargs)

    def warning(self, message: str, *args, **kwargs):
        """输出 WARNING 级别日志"""
        self._log(WARNING, message, *args, **kwargs)

    def error(self, message: str, *args, **kwargs):
        """输出 ERROR 级别日志"""
        self._log(ERROR, message, *args, **kwargs)

    def critical(self, message: str, *args, **kwargs):
        """输出 CRITICAL 级别日志"""
        self._log(CRITICAL, message, *args, **kwargs)

    def set_level(self, level: int):
        """动态修改日志级别"""
        self.level = level

    def close(self):
        """关闭文件句柄"""
        if self._file_handle:
            self._file_handle.close()
            self._file_handle = None

    def __del__(self):
        self.close()


# ========== 全局缓存，方便复用 ==========
_loggers: dict[str, Logger] = {}


def get_logger(
    name: str = "root",
    level: int = DEBUG,
    log_file: Optional[str] = None,
    use_color: Optional[bool] = None,
) -> Logger:
    """
    获取（或创建）一个日志记录器。
    
    相同 name 返回同一个实例，避免重复配置。
    
    参数:
        name: 日志记录器名称
        level: 日志级别（DEBUG/INFO/WARNING/ERROR/CRITICAL）
        log_file: 日志文件路径（可选）
        use_color: 是否使用彩色输出（默认自动检测）
    
    返回:
        Logger 实例
    """
    if name not in _loggers:
        _loggers[name] = Logger(name, level, log_file, use_color)
    return _loggers[name]


# ========== 便捷函数 ==========
def set_default_level(level: int):
    """修改默认日志记录器的级别"""
    get_logger().set_level(level)


# ========== 使用示例 ==========
if __name__ == "__main__":
    # 示例：创建两个不同模块的日志记录器
    log = get_logger("my_app", level=DEBUG)
    
    log.debug("这是一条调试信息：x = %d, y = %s", 42, "hello")
    log.info("应用启动成功")
    log.warning("磁盘空间不足，剩余 1.2GB")
    
    try:
        1 / 0
    except ZeroDivisionError:
        log.error("捕获到异常", exc_info=True)
    
    log.critical("系统遇到不可恢复错误！")
    
    print("\n--- 带文件输出的日志示例 ---")
    file_log = get_logger("file_logger", level=INFO, log_file="logs/app.log")
    file_log.info("这条日志会同时写入文件和控制台")
    file_log.warning("文件日志示例")
    file_log.close()
    print(f"已写入 logs/app.log")