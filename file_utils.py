"""
文件读写工具类
支持文本文件、二进制文件、JSON、CSV、YAML、Pickle 等多种格式
支持上下文管理器、异常处理、编码检测等功能
"""

import os
import json
import csv
import pickle
import codecs
import chardet
from pathlib import Path
from typing import (
    Any, BinaryIO, Callable, Dict, Iterator, List,
    Optional, TextIO, Tuple, TypeVar, Union, overload
)

T = TypeVar('T')


class FileUtilsError(Exception):
    """文件操作基础异常类"""
    pass


class FileNotFoundError(FileUtilsError):
    """文件不存在异常"""
    pass


class FilePermissionError(FileUtilsError):
    """文件权限异常"""
    pass


class FileEncodingError(FileUtilsError):
    """文件编码异常"""
    pass


class FileFormatError(FileUtilsError):
    """文件格式异常"""
    pass


class FileUtils:
    """
    文件读写工具类
    提供丰富的文件操作方法，支持多种格式和高级特性
    """

    # ==================== 基础读写 ====================

    @staticmethod
    def read_text(
        file_path: Union[str, Path],
        encoding: Optional[str] = None,
        detect_encoding: bool = False,
        errors: str = 'replace'
    ) -> str:
        """
        读取文本文件内容

        Args:
            file_path: 文件路径
            encoding: 编码方式，None 时自动检测或使用系统默认编码
            detect_encoding: 是否自动检测编码（基于 chardet）
            errors: 编码错误处理方式

        Returns:
            文件内容字符串

        Raises:
            FileNotFoundError: 文件不存在
            FileEncodingError: 编码检测/解码失败
        """
        path = Path(file_path)
        FileUtils._check_file_exists(path)

        if detect_encoding and encoding is None:
            encoding = FileUtils.detect_encoding(path)
            if encoding and encoding.lower() == 'utf-8':
                # 尝试先以 UTF-8 读取，检查 BOM
                raw = path.read_bytes()
                if raw.startswith(codecs.BOM_UTF8):
                    encoding = 'utf-8-sig'

        try:
            if encoding:
                return path.read_text(encoding=encoding, errors=errors)
            return path.read_text(errors=errors)
        except UnicodeDecodeError as e:
            raise FileEncodingError(f"文件编码错误: {e}") from e
        except PermissionError as e:
            raise FilePermissionError(f"无权限读取文件: {e}") from e

    @staticmethod
    def write_text(
        file_path: Union[str, Path],
        content: str,
        encoding: str = 'utf-8',
        append: bool = False,
        ensure_dir: bool = True
    ) -> int:
        """
        写入文本内容到文件

        Args:
            file_path: 文件路径
            content: 要写入的内容
            encoding: 编码方式
            append: 是否追加模式
            ensure_dir: 是否自动创建父目录

        Returns:
            写入的字符数

        Raises:
            FilePermissionError: 无权限写入
        """
        path = Path(file_path)
        if ensure_dir:
            path.parent.mkdir(parents=True, exist_ok=True)

        mode = 'a' if append else 'w'
        try:
            with path.open(mode, encoding=encoding) as f:
                return f.write(content)
        except PermissionError as e:
            raise FilePermissionError(f"无权限写入文件: {e}") from e

    @staticmethod
    def read_binary(file_path: Union[str, Path]) -> bytes:
        """
        读取二进制文件内容

        Args:
            file_path: 文件路径

        Returns:
            文件内容字节串
        """
        path = Path(file_path)
        FileUtils._check_file_exists(path)
        try:
            return path.read_bytes()
        except PermissionError as e:
            raise FilePermissionError(f"无权限读取文件: {e}") from e

    @staticmethod
    def write_binary(
        file_path: Union[str, Path],
        content: bytes,
        append: bool = False,
        ensure_dir: bool = True
    ) -> int:
        """
        写入二进制内容到文件

        Args:
            file_path: 文件路径
            content: 要写入的字节内容
            append: 是否追加模式
            ensure_dir: 是否自动创建父目录

        Returns:
            写入的字节数
        """
        path = Path(file_path)
        if ensure_dir:
            path.parent.mkdir(parents=True, exist_ok=True)

        mode = 'ab' if append else 'wb'
        try:
            with path.open(mode) as f:
                return f.write(content)
        except PermissionError as e:
            raise FilePermissionError(f"无权限写入文件: {e}") from e

    # ==================== 按行读写 ====================

    @staticmethod
    def read_lines(
        file_path: Union[str, Path],
        encoding: str = 'utf-8',
        strip: bool = True,
        skip_empty: bool = False,
        errors: str = 'replace'
    ) -> List[str]:
        """
        按行读取文件

        Args:
            file_path: 文件路径
            encoding: 编码方式
            strip: 是否去除行尾换行符和空白
            skip_empty: 是否跳过空行
            errors: 编码错误处理方式

        Returns:
            行列表
        """
        path = Path(file_path)
        FileUtils._check_file_exists(path)

        lines = []
        try:
            with path.open('r', encoding=encoding, errors=errors) as f:
                for line in f:
                    if strip:
                        line = line.rstrip('\r\n')
                    if skip_empty and not line:
                        continue
                    lines.append(line)
            return lines
        except PermissionError as e:
            raise FilePermissionError(f"无权限读取文件: {e}") from e

    @staticmethod
    def write_lines(
        file_path: Union[str, Path],
        lines: List[str],
        encoding: str = 'utf-8',
        append: bool = False,
        line_ending: str = '\n',
        ensure_dir: bool = True
    ) -> int:
        """
        写入多行到文件

        Args:
            file_path: 文件路径
            lines: 行列表
            encoding: 编码方式
            append: 是否追加模式
            line_ending: 行结束符
            ensure_dir: 是否自动创建父目录

        Returns:
            写入的总字符数
        """
        content = line_ending.join(lines)
        if lines:
            content += line_ending
        return FileUtils.write_text(file_path, content, encoding, append, ensure_dir)

    # ==================== JSON ====================

    @staticmethod
    def read_json(
        file_path: Union[str, Path],
        encoding: str = 'utf-8',
        **kwargs: Any
    ) -> Any:
        """
        读取 JSON 文件

        Args:
            file_path: 文件路径
            encoding: 编码方式
            **kwargs: 传递给 json.load 的额外参数

        Returns:
            反序列化后的 Python 对象
        """
        path = Path(file_path)
        FileUtils._check_file_exists(path)
        try:
            with path.open('r', encoding=encoding) as f:
                return json.load(f, **kwargs)
        except json.JSONDecodeError as e:
            raise FileFormatError(f"JSON 解析失败: {e}") from e
        except PermissionError as e:
            raise FilePermissionError(f"无权限读取文件: {e}") from e

    @staticmethod
    def write_json(
        file_path: Union[str, Path],
        data: Any,
        encoding: str = 'utf-8',
        indent: int = 2,
        ensure_ascii: bool = False,
        ensure_dir: bool = True,
        **kwargs: Any
    ) -> int:
        """
        写入 JSON 文件

        Args:
            file_path: 文件路径
            data: 要序列化的数据
            encoding: 编码方式
            indent: 缩进空格数
            ensure_ascii: 是否确保 ASCII 编码
            ensure_dir: 是否自动创建父目录
            **kwargs: 传递给 json.dump 的额外参数

        Returns:
            写入的字符数
        """
        path = Path(file_path)
        if ensure_dir:
            path.parent.mkdir(parents=True, exist_ok=True)

        content = json.dumps(
            data, indent=indent, ensure_ascii=ensure_ascii, **kwargs
        )
        return FileUtils.write_text(path, content, encoding)

    @staticmethod
    def read_json_lines(
        file_path: Union[str, Path],
        encoding: str = 'utf-8',
        **kwargs: Any
    ) -> List[Any]:
        """
        读取 JSON Lines 文件（每行一个 JSON 对象）

        Args:
            file_path: 文件路径
            encoding: 编码方式
            **kwargs: 传递给 json.loads 的额外参数

        Returns:
            JSON 对象列表
        """
        path = Path(file_path)
        FileUtils._check_file_exists(path)

        results = []
        try:
            with path.open('r', encoding=encoding) as f:
                for line_num, line in enumerate(f, 1):
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        results.append(json.loads(line, **kwargs))
                    except json.JSONDecodeError as e:
                        raise FileFormatError(
                            f"第 {line_num} 行 JSON 解析失败: {e}"
                        ) from e
            return results
        except PermissionError as e:
            raise FilePermissionError(f"无权限读取文件: {e}") from e

    @staticmethod
    def write_json_lines(
        file_path: Union[str, Path],
        data_list: List[Any],
        encoding: str = 'utf-8',
        ensure_ascii: bool = False,
        ensure_dir: bool = True,
        **kwargs: Any
    ) -> int:
        """
        写入 JSON Lines 文件

        Args:
            file_path: 文件路径
            data_list: 数据对象列表
            encoding: 编码方式
            ensure_ascii: 是否确保 ASCII 编码
            ensure_dir: 是否自动创建父目录
            **kwargs: 传递给 json.dumps 的额外参数

        Returns:
            写入的总字符数
        """
        lines = [
            json.dumps(data, ensure_ascii=ensure_ascii, **kwargs)
            for data in data_list
        ]
        return FileUtils.write_lines(file_path, lines, encoding, ensure_dir=ensure_dir)

    # ==================== CSV ====================

    @staticmethod
    def read_csv(
        file_path: Union[str, Path],
        encoding: str = 'utf-8',
        delimiter: str = ',',
        has_header: bool = True,
        **kwargs: Any
    ) -> Tuple[List[str], List[Dict[str, str]]]:
        """
        读取 CSV 文件

        Args:
            file_path: 文件路径
            encoding: 编码方式
            delimiter: 分隔符
            has_header: 是否包含表头
            **kwargs: 传递给 csv.reader/DictReader 的额外参数

        Returns:
            (表头列表, 数据行列表[字典]) —— 若无表头则表头为空列表
        """
        path = Path(file_path)
        FileUtils._check_file_exists(path)

        try:
            with path.open('r', encoding=encoding, newline='') as f:
                if has_header:
                    reader = csv.DictReader(f, delimiter=delimiter, **kwargs)
                    headers = reader.fieldnames or []
                    rows = list(reader)
                    return headers, rows
                else:
                    reader = csv.reader(f, delimiter=delimiter, **kwargs)
                    headers = []
                    rows_data = []
                    for row in reader:
                        rows_data.append(
                            {str(i): val for i, val in enumerate(row)}
                        )
                    return headers, rows_data
        except PermissionError as e:
            raise FilePermissionError(f"无权限读取文件: {e}") from e

    @staticmethod
    def write_csv(
        file_path: Union[str, Path],
        headers: List[str],
        rows: List[Dict[str, Any]],
        encoding: str = 'utf-8',
        delimiter: str = ',',
        ensure_dir: bool = True,
        **kwargs: Any
    ) -> int:
        """
        写入 CSV 文件

        Args:
            file_path: 文件路径
            headers: 表头列表
            rows: 数据行字典列表
            encoding: 编码方式
            delimiter: 分隔符
            ensure_dir: 是否自动创建父目录
            **kwargs: 传递给 csv.DictWriter 的额外参数

        Returns:
            写入的记录数（行数）
        """
        path = Path(file_path)
        if ensure_dir:
            path.parent.mkdir(parents=True, exist_ok=True)

        try:
            with path.open('w', encoding=encoding, newline='') as f:
                writer = csv.DictWriter(
                    f, fieldnames=headers, delimiter=delimiter, **kwargs
                )
                writer.writeheader()
                writer.writerows(rows)
            return len(rows)
        except PermissionError as e:
            raise FilePermissionError(f"无权限写入文件: {e}") from e

    # ==================== Pickle ====================

    @staticmethod
    def read_pickle(file_path: Union[str, Path]) -> Any:
        """
        读取 Pickle 文件

        Args:
            file_path: 文件路径

        Returns:
            反序列化后的 Python 对象
        """
        path = Path(file_path)
        FileUtils._check_file_exists(path)
        try:
            with path.open('rb') as f:
                return pickle.load(f)
        except pickle.UnpicklingError as e:
            raise FileFormatError(f"Pickle 反序列化失败: {e}") from e

    @staticmethod
    def write_pickle(
        file_path: Union[str, Path],
        data: Any,
        protocol: int = pickle.HIGHEST_PROTOCOL,
        ensure_dir: bool = True
    ) -> None:
        """
        写入 Pickle 文件

        Args:
            file_path: 文件路径
            data: 要序列化的 Python 对象
            protocol: Pickle 协议版本
            ensure_dir: 是否自动创建父目录
        """
        path = Path(file_path)
        if ensure_dir:
            path.parent.mkdir(parents=True, exist_ok=True)

        try:
            with path.open('wb') as f:
                pickle.dump(data, f, protocol=protocol)
        except PermissionError as e:
            raise FilePermissionError(f"无权限写入文件: {e}") from e

    # ==================== 上下文管理器 ====================

    @staticmethod
    def open_text(
        file_path: Union[str, Path],
        mode: str = 'r',
        encoding: str = 'utf-8',
        errors: str = 'replace',
        **kwargs: Any
    ) -> TextIO:
        """
        打开文本文件并返回文件对象（需手动关闭）
        推荐使用 safe_open_text 替代

        Args:
            file_path: 文件路径
            mode: 打开模式 (r/w/a/r+/w+/a+)
            encoding: 编码方式
            errors: 编码错误处理方式
            **kwargs: 传递给 open 的额外参数

        Returns:
            文本文件对象
        """
        path = Path(file_path)
        if 'r' in mode:
            FileUtils._check_file_exists(path)
        return path.open(mode, encoding=encoding, errors=errors, **kwargs)

    @staticmethod
    def open_binary(
        file_path: Union[str, Path],
        mode: str = 'rb',
        **kwargs: Any
    ) -> BinaryIO:
        """
        打开二进制文件并返回文件对象（需手动关闭）
        推荐使用 safe_open_binary 替代

        Args:
            file_path: 文件路径
            mode: 打开模式 (rb/wb/ab/rb+/wb+/ab+)
            **kwargs: 传递给 open 的额外参数

        Returns:
            二进制文件对象
        """
        path = Path(file_path)
        if 'r' in mode:
            FileUtils._check_file_exists(path)
        return path.open(mode, **kwargs)

    # ==================== 安全上下文管理器 ====================

    @classmethod
    def safe_open_text(
        cls,
        file_path: Union[str, Path],
        mode: str = 'r',
        encoding: str = 'utf-8',
        errors: str = 'replace',
        ensure_dir: bool = True,
        **kwargs: Any
    ) -> Iterator[TextIO]:
        """
        安全打开文本文件的上下文管理器

        Args:
            file_path: 文件路径
            mode: 打开模式
            encoding: 编码方式
            errors: 编码错误处理方式
            ensure_dir: 写入时是否自动创建父目录
            **kwargs: 传递给 open 的额外参数

        Yields:
            文本文件对象

        Example:
            with FileUtils.safe_open_text('file.txt', 'r') as f:
                content = f.read()
        """
        path = Path(file_path)
        if 'r' in mode:
            cls._check_file_exists(path)
        if 'w' in mode or 'a' in mode:
            if ensure_dir:
                path.parent.mkdir(parents=True, exist_ok=True)

        f = path.open(mode, encoding=encoding, errors=errors, **kwargs)
        try:
            yield f
        finally:
            f.close()

    @classmethod
    def safe_open_binary(
        cls,
        file_path: Union[str, Path],
        mode: str = 'rb',
        ensure_dir: bool = True,
        **kwargs: Any
    ) -> Iterator[BinaryIO]:
        """
        安全打开二进制文件的上下文管理器

        Args:
            file_path: 文件路径
            mode: 打开模式
            ensure_dir: 写入时是否自动创建父目录
            **kwargs: 传递给 open 的额外参数

        Yields:
            二进制文件对象
        """
        path = Path(file_path)
        if 'r' in mode:
            cls._check_file_exists(path)
        if 'w' in mode or 'a' in mode:
            if ensure_dir:
                path.parent.mkdir(parents=True, exist_ok=True)

        f = path.open(mode, **kwargs)
        try:
            yield f
        finally:
            f.close()

    # ==================== 大文件处理 ====================

    @staticmethod
    def read_chunks(
        file_path: Union[str, Path],
        chunk_size: int = 8192,
        mode: str = 'rb'
    ) -> Iterator[Union[bytes, str]]:
        """
        分块读取大文件，避免内存溢出

        Args:
            file_path: 文件路径
            chunk_size: 每块字节数
            mode: 打开模式（'rb' 或 'r'）

        Yields:
            数据块
        """
        path = Path(file_path)
        FileUtils._check_file_exists(path)

        with path.open(mode) as f:
            while True:
                chunk = f.read(chunk_size)
                if not chunk:
                    break
                yield chunk

    @staticmethod
    def read_lines_lazy(
        file_path: Union[str, Path],
        encoding: str = 'utf-8',
        errors: str = 'replace'
    ) -> Iterator[str]:
        """
        惰性按行读取大文件，避免一次加载全部内容到内存

        Args:
            file_path: 文件路径
            encoding: 编码方式
            errors: 编码错误处理方式

        Yields:
            每一行（包含换行符）
        """
        path = Path(file_path)
        FileUtils._check_file_exists(path)

        with path.open('r', encoding=encoding, errors=errors) as f:
            yield from f

    # ==================== 编码检测 ====================

    @staticmethod
    def detect_encoding(file_path: Union[str, Path]) -> Optional[str]:
        """
        检测文件编码

        Args:
            file_path: 文件路径

        Returns:
            编码名称，如 'utf-8', 'gb2312' 等；检测失败返回 None
        """
        path = Path(file_path)
        FileUtils._check_file_exists(path)

        try:
            raw = path.read_bytes()
            result = chardet.detect(raw)
            return result.get('encoding')
        except Exception:
            return None

    # ==================== 文件信息查询 ====================

    @staticmethod
    def get_file_info(file_path: Union[str, Path]) -> Dict[str, Any]:
        """
        获取文件详细信息

        Args:
            file_path: 文件路径

        Returns:
            包含文件信息的字典：
            - path: 文件路径
            - name: 文件名
            - extension: 扩展名
            - size: 文件大小（字节）
            - size_human: 可读的文件大小
            - modified_time: 最后修改时间
            - created_time: 创建时间
            - is_file: 是否是文件
            - is_dir: 是否是目录
            - exists: 是否存在
            - encoding: 编码（文本文件）
        """
        path = Path(file_path)
        if not path.exists():
            return {
                'path': str(path),
                'exists': False,
                'error': '文件不存在'
            }

        stat = path.stat()
        info = {
            'path': str(path.absolute()),
            'name': path.name,
            'stem': path.stem,
            'extension': path.suffix,
            'size': stat.st_size,
            'size_human': FileUtils._format_size(stat.st_size),
            'modified_time': stat.st_mtime,
            'created_time': stat.st_ctime,
            'is_file': path.is_file(),
            'is_dir': path.is_dir(),
            'exists': True,
        }

        # 尝试检测编码
        if path.is_file():
            try:
                encoding = FileUtils.detect_encoding(path)
                info['encoding'] = encoding
            except Exception:
                info['encoding'] = None

        return info

    # ==================== 文件操作辅助 ====================

    @staticmethod
    def copy(
        src: Union[str, Path],
        dst: Union[str, Path],
        overwrite: bool = False,
        ensure_dir: bool = True
    ) -> None:
        """
        复制文件

        Args:
            src: 源文件路径
            dst: 目标文件路径
            overwrite: 是否覆盖已存在的目标文件
            ensure_dir: 是否自动创建目标父目录
        """
        src_path = Path(src)
        dst_path = Path(dst)
        FileUtils._check_file_exists(src_path)

        if dst_path.exists() and not overwrite:
            raise FileExistsError(f"目标文件已存在: {dst_path}")

        if ensure_dir:
            dst_path.parent.mkdir(parents=True, exist_ok=True)

        import shutil
        shutil.copy2(src_path, dst_path)

    @staticmethod
    def move(
        src: Union[str, Path],
        dst: Union[str, Path],
        overwrite: bool = False,
        ensure_dir: bool = True
    ) -> None:
        """
        移动/重命名文件

        Args:
            src: 源文件路径
            dst: 目标文件路径
            overwrite: 是否覆盖已存在的目标文件
            ensure_dir: 是否自动创建目标父目录
        """
        src_path = Path(src)
        dst_path = Path(dst)
        FileUtils._check_file_exists(src_path)

        if dst_path.exists() and not overwrite:
            raise FileExistsError(f"目标文件已存在: {dst_path}")

        if ensure_dir:
            dst_path.parent.mkdir(parents=True, exist_ok=True)

        import shutil
        shutil.move(str(src_path), str(dst_path))

    @staticmethod
    def delete(file_path: Union[str, Path], missing_ok: bool = False) -> None:
        """
        删除文件

        Args:
            file_path: 文件路径
            missing_ok: 文件不存在时是否不报错
        """
        path = Path(file_path)
        if not path.exists():
            if missing_ok:
                return
            raise FileNotFoundError(f"文件不存在: {path}")
        path.unlink()

    # ==================== 私有辅助方法 ====================

    @staticmethod
    def _check_file_exists(path: Path) -> None:
        """检查文件是否存在，不存在则抛出异常"""
        if not path.exists():
            raise FileNotFoundError(f"文件不存在: {path}")
        if not path.is_file():
            raise FileUtilsError(f"路径不是文件: {path}")

    @staticmethod
    def _format_size(size: int) -> str:
        """格式化文件大小为可读字符串"""
        for unit in ['B', 'KB', 'MB', 'GB', 'TB']:
            if size < 1024:
                return f"{size:.2f} {unit}"
            size /= 1024
        return f"{size:.2f} PB"

    # ==================== 便捷静态方法 ====================

    @staticmethod
    def exists(file_path: Union[str, Path]) -> bool:
        """检查文件是否存在"""
        return Path(file_path).exists()

    @staticmethod
    def is_file(file_path: Union[str, Path]) -> bool:
        """检查路径是否为文件"""
        return Path(file_path).is_file()

    @staticmethod
    def size(file_path: Union[str, Path]) -> int:
        """获取文件大小（字节）"""
        path = Path(file_path)
        FileUtils._check_file_exists(path)
        return path.stat().st_size

    @staticmethod
    def extension(file_path: Union[str, Path]) -> str:
        """获取文件扩展名"""
        return Path(file_path).suffix

    @staticmethod
    def filename(file_path: Union[str, Path]) -> str:
        """获取文件名（含扩展名）"""
        return Path(file_path).name

    @staticmethod
    def stem(file_path: Union[str, Path]) -> str:
        """获取文件名（不含扩展名）"""
        return Path(file_path).stem


# ==================== 便捷函数别名 ====================

read_text = FileUtils.read_text
write_text = FileUtils.write_text
read_binary = FileUtils.read_binary
write_binary = FileUtils.write_binary
read_json = FileUtils.read_json
write_json = FileUtils.write_json
read_csv = FileUtils.read_csv
write_csv = FileUtils.write_csv


# ==================== 使用示例 ====================

if __name__ == '__main__':
    # ---- 文本文件读写 ----
    FileUtils.write_text('example.txt', '你好，世界！\nHello, World!')
    content = FileUtils.read_text('example.txt')
    print(f"文本内容: {content}")

    # ---- JSON 读写 ----
    data = {'name': '张三', 'age': 30, 'hobbies': ['读书', '编程']}
    FileUtils.write_json('data.json', data, ensure_ascii=False)
    loaded = FileUtils.read_json('data.json')
    print(f"JSON 数据: {loaded}")

    # ---- CSV 读写 ----
    headers = ['name', 'age', 'city']
    rows = [
        {'name': '张三', 'age': '30', 'city': '北京'},
        {'name': '李四', 'age': '25', 'city': '上海'},
    ]
    FileUtils.write_csv('data.csv', headers, rows)
    h, r = FileUtils.read_csv('data.csv')
    print(f"CSV 表头: {h}")
    print(f"CSV 数据: {r}")

    # ---- 文件信息 ----
    info = FileUtils.get_file_info('example.txt')
    print(f"文件信息: {info['size_human']}, 编码: {info.get('encoding')}")

    # ---- 上下文管理器用法 ----
    with FileUtils.safe_open_text('example.txt', 'r') as f:
        print(f"上下文管理器读取: {f.read()}")

    # ---- 清理示例文件 ----
    import os
    os.remove('example.txt')
    os.remove('data.json')
    os.remove('data.csv')

    print("\n✅ 所有示例运行完成！")