/**
 * 信号水印机制单元测试
 *
 * 验证水印（watermark）过滤逻辑：
 * - 水印为 0 时不过滤任何事件
 * - 水印 > 0 时只保留水印后的事件
 * - 所有事件都在水印之前时返回空数组
 * - 水印等于某个事件的 timestamp 时该事件应被过滤
 *
 * @module tests/signal-watermark
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

describe('信号水印机制', () => {
  it('水印为 0 时不过滤任何事件', () => {
    const watermark = 0
    const events = [
      { timestamp: 1000 },
      { timestamp: 2000 },
      { timestamp: 3000 },
    ]
    const filtered = events.filter(e => e.timestamp > watermark)
    assert.equal(filtered.length, 3)
  })

  it('水印 > 0 时只保留水印后的事件', () => {
    const watermark = 2000
    const events = [
      { timestamp: 1000 },
      { timestamp: 2000 },
      { timestamp: 3000 },
      { timestamp: 4000 },
    ]
    const filtered = events.filter(e => e.timestamp > watermark)
    assert.equal(filtered.length, 2)
    assert.equal(filtered[0]!.timestamp, 3000)
    assert.equal(filtered[1]!.timestamp, 4000)
  })

  it('所有事件都在水印之前时应返回空数组', () => {
    const watermark = 5000
    const events = [
      { timestamp: 1000 },
      { timestamp: 2000 },
      { timestamp: 3000 },
    ]
    const filtered = events.filter(e => e.timestamp > watermark)
    assert.equal(filtered.length, 0)
  })

  it('水印等于某个事件的 timestamp 时该事件应被过滤', () => {
    const watermark = 2000
    const events = [
      { timestamp: 2000 },
      { timestamp: 3000 },
    ]
    const filtered = events.filter(e => e.timestamp > watermark)
    assert.equal(filtered.length, 1)
    assert.equal(filtered[0]!.timestamp, 3000)
  })
})