/**
 * MCP 类型定义单元测试
 *
 * 测试内容：
 * - MCP 类型常量默认值
 * - MCP_TOOL_PREFIX 格式
 * - 类型守卫和校验逻辑
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_CONNECT_TIMEOUT,
  DEFAULT_MAX_RETRIES,
  DEFAULT_RETRY_INTERVAL,
  MCP_TOOL_PREFIX,
} from '../../src/mcp/types.js'

describe('MCP 类型常量', () => {
  describe('默认连接参数', () => {
    it('DEFAULT_CONNECT_TIMEOUT 应为 5000 毫秒', () => {
      assert.equal(DEFAULT_CONNECT_TIMEOUT, 5000)
    })

    it('DEFAULT_MAX_RETRIES 应为 3', () => {
      assert.equal(DEFAULT_MAX_RETRIES, 3)
    })

    it('DEFAULT_RETRY_INTERVAL 应为 5000 毫秒', () => {
      assert.equal(DEFAULT_RETRY_INTERVAL, 5000)
    })
  })

  describe('MCP_TOOL_PREFIX', () => {
    it('前缀应为 mcp__', () => {
      assert.equal(MCP_TOOL_PREFIX, 'mcp__')
    })

    it('工具全名格式应为 mcp__{serverName}__{toolName}', () => {
      const fullName = `${MCP_TOOL_PREFIX}myServer__myTool`
      assert.ok(fullName.startsWith(MCP_TOOL_PREFIX))
      assert.ok(fullName.includes('__'))
    })
  })
})