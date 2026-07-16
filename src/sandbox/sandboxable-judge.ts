/**
 * 命令可沙箱化判断器
 *
 * 判断给定命令是否可在 WebContainer 沙箱环境中执行。
 * 基于三条规则进行判断：
 *   1. 命令前缀在 sandboxableCommands 白名单中
 *   2. 命令不包含管道到非 Node.js 命令
 *   3. 命令不包含原生二进制依赖关键词
 *
 * 用法：
 * ```ts
 * const judge = new SandboxableCommandJudge(config)
 *
 * judge.isSandboxable('npm install')   // true
 * judge.isSandboxable('git commit')    // false
 * judge.isSandboxable('npm build | grep error')  // false
 * ```
 *
 * @module sandbox/sandboxable-judge
 */

import type { SandboxConfig } from './types.js'
import { createLogger } from '../utils/logger.js'

const logger = createLogger('SandboxableCommandJudge')

/**
 * 命令可沙箱化判断器
 *
 * 在沙箱路由器决定命令执行路径时使用，
 * 判断命令是否可在 WebContainer 中安全执行。
 *
 * 构造时预编译正则表达式和白名单，确保判断耗时 < 5ms。
 */
export class SandboxableCommandJudge {
  /** 可沙箱化命令白名单（只读冻结副本） */
  private readonly sandboxableCommands: readonly string[]

  /** 原生二进制依赖关键词正则（预编译） */
  private readonly nativeCommandPatterns: RegExp

  /**
   * @param config - 沙箱配置，包含 sandboxableCommands 白名单
   */
  constructor(config: SandboxConfig) {
    // 冻结白名单副本，防止外部修改
    this.sandboxableCommands = Object.freeze([...config.sandboxableCommands])

    // 预编译正则：检测原生二进制依赖关键词
    // 这些命令在 WebContainer 中不可用，需要回退到本地执行
    this.nativeCommandPatterns =
      /\b(git|docker|podman|kubectl|helm|ssh|scp|rsync|curl|wget|tar|zip|unzip|make|cmake|gcc|g\+\+|rustc|cargo|go|python|python3|pip|pip3|ruby|gem|java|javac|mvn|gradle)\b/
  }

  /**
   * 判断命令是否可在 WebContainer 中执行
   *
   * 判断规则（按优先级短路求值，规则3 > 规则1）：
   * 1. 命令第一个词在 sandboxableCommands 白名单中
   * 2. 命令不包含管道到非 Node.js 命令（管道右侧命令也需在白名单中）
   * 3. 命令不包含原生二进制依赖关键词
   *
   * 冲突处理：当白名单通过（规则1）但原生命令模式也匹配（规则3）时，
   * 规则3 优先于规则1，返回 false 并记录 warn 日志。
   * 原因：原生二进制在 WebContainer 中不可用，白名单配置可能有误。
   *
   * @param command - 待判断的命令字符串
   * @returns true 表示可沙箱化执行，false 表示需回退到本地执行
   */
  isSandboxable(command: string): boolean {
    const trimmed = command.trim()
    if (!trimmed) return false

    // 规则 1：提取命令第一个词，检查是否在白名单中
    const firstWord = this.extractFirstCommand(trimmed)
    if (!this.sandboxableCommands.includes(firstWord)) {
      return false
    }

    // 白名单通过后，检查与原生命令模式的冲突（规则3 > 规则1）
    if (this.matchesNativePattern(firstWord)) {
      logger.warn(`命令 "${firstWord}" 在白名单中但匹配原生二进制模式，不可沙箱化`)
      return false
    }

    // 规则 2：检查管道右侧是否为非 Node.js 命令
    if (this.hasNonNodejsPipe(trimmed)) {
      return false
    }

    // 规则 3：检查是否包含原生二进制依赖关键词
    if (this.nativeCommandPatterns.test(trimmed)) {
      return false
    }

    return true
  }

  /**
   * 获取当前可沙箱化命令白名单
   *
   * @returns 白名单的只读副本
   */
  getSandboxableCommands(): readonly string[] {
    return this.sandboxableCommands
  }

  /**
   * 检查命令名是否匹配原生二进制模式
   *
   * 用于白名单冲突检测：当命令在白名单中但也匹配原生二进制模式时，
   * 原生命令检测优先于白名单。
   *
   * @param commandName - 命令名（如 'go', 'cargo'）
   * @returns true 表示匹配原生二进制模式
   */
  private matchesNativePattern(commandName: string): boolean {
    // 使用单词边界匹配，确保精确匹配命令名
    const pattern = new RegExp(`\\b${commandName}\\b`)
    return pattern.test(this.nativeCommandPatterns.source)
  }

  /**
   * 提取命令第一个词
   *
   * 处理以下情况：
   * - 带路径的命令：`/usr/bin/node` → `node`
   * - 相对路径命令：`./node_modules/.bin/vite` → `vite`
   * - 直接命令：`npm` → `npm`
   *
   * @param command - 命令字符串
   * @returns 提取出的命令名（小写），空字符串表示无法提取
   */
  private extractFirstCommand(command: string): string {
    // 匹配命令起始部分：可选的路径前缀 + 命令名
    // 路径前缀可以是 ./  ../  /usr/bin/  node_modules/.bin/ 等形式
    const match = command.match(/^(?:[./]*|\w+[\\/]+)*(\w+)/)
    return match?.[1] ? match[1].toLowerCase() : ''
  }

  /**
   * 检查管道右侧是否为非 Node.js 命令
   *
   * 当命令包含管道符 `|` 时，检查每个管道右侧的命令
   * 是否在 sandboxableCommands 白名单中。
   * 如果右侧命令不在白名单中，说明管道目标无法在沙箱中执行。
   *
   * @param command - 完整命令字符串
   * @returns true 表示存在非 Node.js 管道命令，false 表示无此问题
   */
  private hasNonNodejsPipe(command: string): boolean {
    const pipeParts = command.split('|')
    if (pipeParts.length <= 1) return false

    // 检查每个管道右侧的命令
    for (let i = 1; i < pipeParts.length; i++) {
      const rightCmd = pipeParts[i]?.trim() ?? ''
      const firstWord = this.extractFirstCommand(rightCmd)
      if (firstWord && !this.sandboxableCommands.includes(firstWord)) {
        return true
      }
    }

    return false
  }
}