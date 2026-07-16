"""
计时装饰器 - 计算函数执行时间
"""
import time
import functools


def timeit(func):
    """计算函数执行时间的装饰器"""
    @functools.wraps(func)
    def wrapper(*args, **kwargs):
        start = time.perf_counter()      # 高精度计时开始
        result = func(*args, **kwargs)   # 执行原函数
        elapsed = time.perf_counter() - start  # 计算耗时
        print(f"[{func.__name__}] 耗时: {elapsed:.6f} 秒")
        return result
    return wrapper


# ========== 使用示例 ==========

@timeit
def slow_sum(n):
    """计算 1 到 n 的累加和（模拟耗时）"""
    time.sleep(0.5)
    return sum(range(1, n + 1))


@timeit
def fast_fib(n):
    """递归计算斐波那契数列（性能对比用）"""
    if n <= 1:
        return n
    return fast_fib(n - 1) + fast_fib(n - 2)


if __name__ == "__main__":
    print("=== 简单函数 ===")
    result = slow_sum(1_000_000)
    print(f"结果: {result}\n")

    print("=== 递归函数 ===")
    result = fast_fib(30)
    print(f"结果: {result}\n")

    print("=== 多次调用统计 ===")
    for i in range(3):
        slow_sum(100)