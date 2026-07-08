/**
 * 测试 MCP 配置加载是否正常工作
 */
import { loadAllMcpConfigs, loadProjectMcpJson, loadUserMcpJson } from './src/mcp/config-loader.js'
import { PATHS } from './src/config/paths.js'

const projectRoot = process.cwd()

console.log('=== MCP 配置加载测试 ===')
console.log(`项目根目录: ${projectRoot}`)
console.log(`用户级 MCP 配置路径: ${PATHS.MCP_CONFIG}`)
console.log(`项目级 MCP 配置路径: ${projectRoot}/.mcp.json`)
console.log()

async function main() {
  try {
    console.log('--- 测试 loadUserMcpJson ---')
    const userServers = await loadUserMcpJson()
    console.log(`用户级服务器数量: ${userServers.length}`)
    for (const s of userServers) {
      console.log(`  - ${s.serverName} (${s.transportType}) command=${s.command}`)
    }
  } catch (error) {
    console.error('loadUserMcpJson 失败:', error)
  }

  try {
    console.log()
    console.log('--- 测试 loadProjectMcpJson ---')
    const projectServers = await loadProjectMcpJson(projectRoot)
    console.log(`项目级服务器数量: ${projectServers.length}`)
    for (const s of projectServers) {
      console.log(`  - ${s.serverName} (${s.transportType}) command=${s.command} args=${JSON.stringify(s.args)}`)
    }
  } catch (error) {
    console.error('loadProjectMcpJson 失败:', error)
  }

  try {
    console.log()
    console.log('--- 测试 loadAllMcpConfigs ---')
    const allServers = await loadAllMcpConfigs(projectRoot)
    console.log(`合并后服务器数量: ${allServers.length}`)
    for (const s of allServers) {
      console.log(`  - ${s.serverName} (${s.transportType}) command=${s.command} args=${JSON.stringify(s.args)}`)
    }
  } catch (error) {
    console.error('loadAllMcpConfigs 失败:', error)
  }
}

main().catch(console.error)