/**
 * 手写 Promise.all
 *
 * 功能：
 * 1. 接收一个可迭代对象（通常是数组）
 * 2. 返回一个新的 Promise
 * 3. 所有 promise 都成功时，按顺序返回结果数组
 * 4. 任何一个 promise 失败，立即 reject 该错误
 * 5. 空迭代器 → 立即 resolve([])
 * 6. 非 Promise 值直接通过 Promise.resolve 包装
 */
function promiseAll(iterable) {
  return new Promise((resolve, reject) => {
    // 将可迭代对象转为数组
    const entries = Array.from(iterable);
    const length = entries.length;

    // 边界情况：空数组直接 resolve
    if (length === 0) {
      resolve([]);
      return;
    }

    const results = new Array(length); // 按索引存放结果
    let remaining = length;            // 剩余未完成的 promise 数

    // 每个条目逐个处理
    entries.forEach((item, index) => {
      // 将非 Promise 值统一包装为 Promise
      Promise.resolve(item).then(
        (value) => {
          results[index] = value; // 按原顺序存放
          remaining--;
          if (remaining === 0) {
            resolve(results);
          }
        },
        (reason) => {
          // 任何一个失败，立即 reject
          reject(reason);
        }
      );
    });
  });
}

// ============================================================
// 测试用例
// ============================================================

// 辅助：延迟返回指定值的函数
const delay = (ms, value) =>
  new Promise((resolve) => setTimeout(() => resolve(value), ms));

const fail = (ms, reason) =>
  new Promise((_, reject) => setTimeout(() => reject(reason), ms));

// ---------- 测试 1：全部成功 ----------
console.log('--- 测试 1：全部成功 ---');
promiseAll([delay(100, 'a'), delay(50, 'b'), delay(200, 'c')])
  .then((res) => console.log('结果:', res)) // 期望: ['a', 'b', 'c']
  .catch((err) => console.error('不应进入:', err));

// ---------- 测试 2：包含非 Promise 值 ----------
console.log('--- 测试 2：包含非 Promise 值 ---');
promiseAll([1, delay(50, 'x'), 3])
  .then((res) => console.log('结果:', res)) // 期望: [1, 'x', 3]
  .catch((err) => console.error('不应进入:', err));

// ---------- 测试 3：其中一个失败 ----------
console.log('--- 测试 3：其中一个失败 ---');
promiseAll([delay(50, 'ok'), fail(30, '出错了'), delay(100, 'ignored')])
  .then((res) => console.log('不应进入:', res))
  .catch((err) => console.error('捕获错误:', err)); // 期望: 出错了

// ---------- 测试 4：空数组 ----------
console.log('--- 测试 4：空数组 ---');
promiseAll([])
  .then((res) => console.log('结果:', res)) // 期望: []
  .catch((err) => console.error('不应进入:', err));

// ---------- 测试 5：原始 Promise.all 对照 ----------
console.log('--- 测试 5：与原生 Promise.all 对照 ---');
const testValues = [delay(100, 'alpha'), delay(60, 'beta'), delay(30, 'gamma')];

Promise.all(testValues).then((native) => {
  console.log('原生 Promise.all:', native);
});

promiseAll(testValues).then((custom) => {
  console.log('自定义 promiseAll:', custom);
});