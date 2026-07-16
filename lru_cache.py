"""
LRU (Least Recently Used) 缓存实现
包含两种版本：
  1. 基于 OrderedDict（推荐生产使用，简洁高效）
  2. 基于 dict + 双向链表（展示底层原理，适合面试）
"""

from collections import OrderedDict
from typing import Any, Optional, TypeVar

K = TypeVar("K")
V = TypeVar("V")


# ============================================================
# 版本一：基于 OrderedDict（推荐生产使用）
# ============================================================

class LRUCacheOrdered:
    """
    基于 OrderedDict 的 LRU 缓存

    特点：
    - 代码简洁，Python 内置数据结构，性能稳定
    - 所有操作 O(1) 时间复杂度
    - 适合生产环境使用
    """

    def __init__(self, capacity: int):
        if capacity <= 0:
            raise ValueError("Capacity must be positive")
        self.capacity = capacity
        self.cache: OrderedDict[K, V] = OrderedDict()

    def get(self, key: K) -> Optional[V]:
        """
        获取 key 对应的 value，若不存在返回 None。
        访问后将该 key 标记为最近使用（移到末尾）。
        """
        if key not in self.cache:
            return None
        # 移动到末尾表示最近使用过
        self.cache.move_to_end(key)
        return self.cache[key]

    def put(self, key: K, value: V) -> None:
        """
        插入或更新 key-value 对。
        如果 key 已存在，更新值并标记为最近使用；
        如果缓存已满，移除最久未使用的项。
        """
        if key in self.cache:
            self.cache.move_to_end(key)
        self.cache[key] = value
        if len(self.cache) > self.capacity:
            # popitem(last=False) 移除并返回最早插入的项（即最久未使用的）
            self.cache.popitem(last=False)

    def remove(self, key: K) -> bool:
        """删除指定 key，不存在时返回 False"""
        if key in self.cache:
            del self.cache[key]
            return True
        return False

    def clear(self) -> None:
        """清空缓存"""
        self.cache.clear()

    def __len__(self) -> int:
        return len(self.cache)

    def __contains__(self, key: K) -> bool:
        return key in self.cache

    def __repr__(self) -> str:
        items = ", ".join(f"{k!r}: {v!r}" for k, v in self.cache.items())
        return f"LRUCacheOrdered({{{items}}})"


# ============================================================
# 版本二：手写双向链表 + 哈希表（展示底层原理）
# ============================================================

class _DLNode:
    """双向链表节点"""

    __slots__ = ("key", "value", "prev", "next")

    def __init__(self, key: K, value: V):
        self.key: K = key
        self.value: V = value
        self.prev: Optional["_DLNode"] = None
        self.next: Optional["_DLNode"] = None


class LRUCacheHandmade:
    """
    手写双向链表 + 哈希表的 LRU 缓存

    特点：
    - 展示 LRU 的底层实现原理
    - 所有操作 O(1) 时间复杂度
    - 适合学习和面试场景
    """

    def __init__(self, capacity: int):
        if capacity <= 0:
            raise ValueError("Capacity must be positive")
        self.capacity = capacity
        self._cache: dict[K, _DLNode] = {}

        # 虚拟头尾节点，避免边界判断
        self._head = _DLNode(None, None)  # 哨兵头（最近使用端）
        self._tail = _DLNode(None, None)  # 哨兵尾（最久未使用端）
        self._head.next = self._tail
        self._tail.prev = self._head

    # ---- 辅助方法 ----

    def _remove_node(self, node: _DLNode) -> None:
        """从链表中移除一个节点"""
        prev_node = node.prev
        next_node = node.next
        prev_node.next = next_node
        next_node.prev = prev_node

    def _add_to_head(self, node: _DLNode) -> None:
        """将节点添加到链表头部（最近使用端）"""
        node.prev = self._head
        node.next = self._head.next
        self._head.next.prev = node
        self._head.next = node

    def _move_to_head(self, node: _DLNode) -> None:
        """将节点移动到链表头部"""
        self._remove_node(node)
        self._add_to_head(node)

    def _pop_tail(self) -> _DLNode:
        """弹出链表尾部节点（最久未使用）"""
        node = self._tail.prev
        self._remove_node(node)
        return node

    # ---- 对外接口 ----

    def get(self, key: K) -> Optional[V]:
        """
        获取 key 对应的 value，若不存在返回 None。
        访问后将该 key 移动到链表头部（最近使用）。
        """
        node = self._cache.get(key)
        if node is None:
            return None
        self._move_to_head(node)
        return node.value

    def put(self, key: K, value: V) -> None:
        """
        插入或更新 key-value 对。
        如果 key 已存在，更新值并移动到头部；
        如果缓存已满，移除尾部节点。
        """
        node = self._cache.get(key)
        if node is not None:
            node.value = value
            self._move_to_head(node)
            return

        new_node = _DLNode(key, value)
        self._cache[key] = new_node
        self._add_to_head(new_node)

        if len(self._cache) > self.capacity:
            tail_node = self._pop_tail()
            del self._cache[tail_node.key]

    def remove(self, key: K) -> bool:
        """删除指定 key，不存在时返回 False"""
        node = self._cache.get(key)
        if node is None:
            return False
        self._remove_node(node)
        del self._cache[key]
        return True

    def clear(self) -> None:
        """清空缓存"""
        self._cache.clear()
        self._head.next = self._tail
        self._tail.prev = self._head

    def __len__(self) -> int:
        return len(self._cache)

    def __contains__(self, key: K) -> bool:
        return key in self._cache

    def __repr__(self) -> str:
        items = []
        node = self._head.next
        while node and node is not self._tail:
            items.append(f"{node.key!r}: {node.value!r}")
            node = node.next
        return f"LRUCacheHandmade({{{', '.join(items)}}})"


# ============================================================
# 版本三：装饰器版（便捷的函数缓存）
# ============================================================

from functools import wraps


def lru_cache(maxsize: int = 128):
    """
    函数级别的 LRU 缓存装饰器

    用法：
        @lru_cache(maxsize=64)
        def expensive_func(x):
            ...

    注意：Python 3.9+ 标准库自带 @functools.lru_cache，功能更强大。
         这里实现是为了展示原理，生产环境请使用标准库版本。
    """
    def decorator(func):
        cache = LRUCacheOrdered(maxsize)

        @wraps(func)
        def wrapper(*args, **kwargs):
            # 简单起见，只处理位置参数
            # 生产环境建议用标准库 @functools.lru_cache
            key = args + tuple(sorted(kwargs.items()))
            result = cache.get(key)
            if result is not None:
                return result
            result = func(*args, **kwargs)
            cache.put(key, result)
            return result

        wrapper.cache = cache
        wrapper.cache_info = lambda: {
            "maxsize": maxsize,
            "currsize": len(cache),
        }
        return wrapper

    return decorator


# ============================================================
# 单元测试
# ============================================================

def _test_lru(cache, name):
    """通用 LRU 测试套件"""
    print(f"\n{'='*60}")
    print(f"测试: {name}")
    print(f"{'='*60}")

    # 基础 put / get
    print("\n>> 基础 put / get")
    cache.put("a", 1)
    cache.put("b", 2)
    cache.put("c", 3)
    assert cache.get("a") == 1
    assert cache.get("b") == 2
    assert cache.get("c") == 3
    print("  OK")

    # 更新已有 key
    print("\n>> 更新已有 key")
    cache.put("a", 100)
    assert cache.get("a") == 100
    print("  OK")

    # 缓存淘汰（容量=3，加第4个）
    print("\n>> 缓存淘汰")
    cache.put("d", 4)
    # "b" 是最久未使用的（因为 A 被更新了，C 被访问过）
    assert cache.get("b") is None, f"Expected None, got {cache.get('b')}"
    assert cache.get("d") == 4
    print("  OK")

    # 访问使项变"新"
    print("\n>> 访问使项变新")
    cache.put("e", 5)  # 应该淘汰 c，因为 d 刚加入，a 被更新过
    assert cache.get("c") is None, f"Expected None, got {cache.get('c')}"
    assert cache.get("e") == 5
    print("  OK")

    # remove
    print("\n>> 删除")
    cache.put("x", 99)
    assert cache.remove("x") is True
    assert cache.get("x") is None
    assert cache.remove("non_exist") is False
    print("  OK")

    # clear
    print("\n>> 清空")
    cache.clear()
    assert len(cache) == 0
    assert cache.get("a") is None
    print("  OK")

    # 边界：容量为1
    print("\n>> 边界：容量为 1")
    if hasattr(cache.__class__, "__init__"):
        c1 = cache.__class__(1)
        c1.put("a", 1)
        c1.put("b", 2)
        assert c1.get("a") is None
        assert c1.get("b") == 2
        print("  OK")

    print(f"\n✅ {name} 全部测试通过！")


def test_all():
    _test_lru(LRUCacheOrdered(3), "LRUCacheOrdered")
    _test_lru(LRUCacheHandmade(3), "LRUCacheHandmade")

    # 装饰器测试
    print("\n" + "=" * 60)
    print("测试: lru_cache 装饰器")
    print("=" * 60)

    call_count = 0

    @lru_cache(maxsize=3)
    def add(x, y):
        nonlocal call_count
        call_count += 1
        return x + y

    assert add(1, 2) == 3
    assert call_count == 1
    assert add(1, 2) == 3  # 缓存命中
    assert call_count == 1
    assert add(2, 3) == 5
    assert call_count == 2
    assert add(3, 4) == 7
    assert call_count == 3
    assert add(4, 5) == 9  # 淘汰 (1,2)
    assert call_count == 4
    assert add(1, 2) == 3  # 重新计算
    assert call_count == 5

    print("  ✅ 装饰器测试通过！")
    print(f"  缓存信息: {add.cache_info()}")


if __name__ == "__main__":
    test_all()
    print("\n🎉 所有测试通过！")