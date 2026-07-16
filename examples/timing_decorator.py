"""
计时装饰器 - 用于计算函数执行时间
"""
import time
import functools


def timer(func):
    """计算函数执行时间的装饰器"""
    @functools.wraps(func)
    def wrapper(*args, **kwargs):
        start_time = time.perf_counter()
        result = func(*args, **kwargs)
        end_time = time.perf_counter()
        elapsed = end_time - start_time
        print(f"[{func.__name__}] 执行耗时: {elapsed:.6f} 秒")
        return result
    return wrapper


# ===== 使用示例 =====

@timer
def slow_function(n):
    """模拟一个耗时函数"""
    total = 0
    for i in range(n):
        total += i ** 2
    return total


@timer
def sleep_function(seconds):
    """模拟 IO 等待"""
    time.sleep(seconds)
    return f"等待了 {seconds} 秒"


if __name__ == "__main__":
    # 测试
    result1 = slow_function(10_000_000)
    print(f"计算结果: {result1}\n")

    result2 = sleep_function(1.5)
    print(f"返回结果: {result2}\n")

    # 查看函数元信息（因为用了 @functools.wraps，所以函数名和文档字符串得以保留）
    print(f"函数名: {slow_function.__name__}")
    print(f"文档: {slow_function.__doc__}")