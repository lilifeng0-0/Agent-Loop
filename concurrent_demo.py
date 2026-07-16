import asyncio
import time
from concurrent.futures import ThreadPoolExecutor, ProcessPoolExecutor


# ==================== 1. 多线程并发 ====================
def sync_task(task_id, duration):
    """模拟同步任务"""
    print(f"[Thread {task_id}] 开始执行，预计耗时 {duration}s")
    time.sleep(duration)
    print(f"[Thread {task_id}] 执行完成")
    return f"线程 {task_id} 结果"


def thread_pool_demo():
    """ThreadPoolExecutor 演示"""
    tasks = [(1, 2), (2, 1.5), (3, 1), (4, 2.5)]
    
    start = time.time()
    with ThreadPoolExecutor(max_workers=4) as executor:
        results = list(executor.map(sync_task, *[t[0] for t in tasks], *[t[1] for t in tasks]))
    elapsed = time.time() - start
    
    print(f"\n多线程结果: {results}")
    print(f"总耗时: {elapsed:.2f}s (串行需 {sum(t[1] for t in tasks):.2f}s)")
    return results


# ==================== 2. 多进程并发 ====================
def process_task(task_id, duration):
    """模拟CPU密集型任务"""
    print(f"[Process {task_id}] 开始计算")
    result = sum(i * i for i in range(1000000))
    print(f"[Process {task_id}] 计算完成")
    return f"进程 {task_id} 结果: {result}"


def process_pool_demo():
    """ProcessPoolExecutor 演示"""
    tasks = [(1, 1), (2, 1), (3, 1), (4, 1)]
    
    start = time.time()
    with ProcessPoolExecutor(max_workers=4) as executor:
        results = list(executor.map(
            lambda t: process_task(t[0], t[1]), 
            tasks
        ))
    elapsed = time.time() - start
    
    print(f"\n多进程结果: {results[:2]}...")  # 只显示部分
    print(f"总耗时: {elapsed:.2f}s")
    return results


# ==================== 3. asyncio 协程并发 ====================
async def async_task(task_id, duration):
    """模拟异步IO任务"""
    print(f"[Coroutine {task_id}] 开始执行")
    await asyncio.sleep(duration)
    print(f"[Coroutine {task_id}] 执行完成")
    return f"协程 {task_id} 结果"


async def asyncio_demo():
    """asyncio.gather 并发"""
    tasks = [
        async_task(1, 2),
        async_task(2, 1.5),
        async_task(3, 1),
        async_task(4, 2.5)
    ]
    
    start = time.time()
    results = await asyncio.gather(*tasks)
    elapsed = time.time() - start
    
    print(f"\n协程结果: {list(results)}")
    print(f"总耗时: {elapsed:.2f}s (理论最大值: {max([2, 1.5, 1, 2.5]):.2f}s)")
    return list(results)


# ==================== 4. 混合并发模式 ====================
async def hybrid_demo():
    """asyncio + ThreadPoolExecutor 混合"""
    async def io_bound_task(url_id):
        print(f"[Hybrid {url_id}] 模拟HTTP请求")
        await asyncio.sleep(1)  # 模拟网络延迟
        return f"请求 {url_id} 完成"
    
    start = time.time()
    # 并发10个任务
    tasks = [io_bound_task(i) for i in range(1, 6)]
    results = await asyncio.gather(*tasks)
    elapsed = time.time() - start
    
    print(f"\n混合模式结果: {list(results)}")
    print(f"总耗时: {elapsed:.2f}s (5个任务各1s, 并发执行)")
    return list(results)


# ==================== 5. 并发控制（信号量） ====================
async def semaphore_demo():
    """使用 Semaphore 限制并发数"""
    async def limited_task(task_id):
        async with asyncio.Semaphore(3):  # 最多3个并发
            print(f"[Sem {task_id}] 获得许可，开始执行")
            await asyncio.sleep(2)
            print(f"[Sem {task_id}] 执行完成")
        return task_id
    
    start = time.time()
    tasks = [limited_task(i) for i in range(1, 7)]  # 6个任务
    results = await asyncio.gather(*tasks)
    elapsed = time.time() - start
    
    print(f"\n信号量结果: {sorted(results)}")
    print(f"总耗时: {elapsed:.2f}s (6任务/3并发 = 约4s)")
    return sorted(results)


# ==================== 主入口 ====================
if __name__ == "__main__":
    print("=" * 60)
    print("           Python 并发编程演示")
    print("=" * 60)
    
    # 1. 多线程
    print("\n【1】ThreadPoolExecutor 演示")
    print("-" * 40)
    thread_pool_demo()
    
    # 2. 多进程
    print("\n【2】ProcessPoolExecutor 演示")
    print("-" * 40)
    process_pool_demo()
    
    # 3. asyncio
    print("\n【3】asyncio 协程演示")
    print("-" * 40)
    asyncio.run(asyncio_demo())
    
    # 4. 混合模式
    print("\n【4】混合并发模式")
    print("-" * 40)
    asyncio.run(hybrid_demo())
    
    # 5. 信号量
    print("\n【5】信号量并发控制")
    print("-" * 40)
    asyncio.run(semaphore_demo())
    
    print("\n" + "=" * 60)
    print("           所有演示完成！")
    print("=" * 60)
