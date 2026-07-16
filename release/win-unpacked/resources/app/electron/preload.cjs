/**
 * EvoForge Desktop - Preload 脚本
 *
 * 在渲染进程加载前执行，通过 contextBridge 暴露有限的 API。
 * 遵循最小权限原则，只暴露必要的能力。
 */

const { contextBridge } = require('electron')

contextBridge.exposeInMainWorld('evoForge', {
  platform: process.platform,
  versions: {
    node: process.versions.node,
    electron: process.versions.electron,
    chrome: process.versions.chrome,
  },
})