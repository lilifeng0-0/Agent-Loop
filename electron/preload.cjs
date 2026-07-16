/**
 * EvoForge Desktop - Preload 脚本
 *
 * 在渲染进程加载前执行，通过 contextBridge 暴露有限的 API。
 * 遵循最小权限原则，只暴露必要的能力。
 */

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('evoForge', {
  platform: process.platform,
  versions: {
    node: process.versions.node,
    electron: process.versions.electron,
    chrome: process.versions.chrome,
  },
  // 沙箱命名空间：渲染进程通过此接口与主进程通信，
  // 主进程作为 IPC 中继转发请求到 WebContainer 运行所在的渲染进程
  sandbox: {
    /** 启动 WebContainer 沙箱 */
    boot: () => ipcRenderer.invoke('sandbox:boot'),
    /** 在沙箱中执行命令 */
    execute: (command, options) => ipcRenderer.invoke('sandbox:execute', command, options),
    /** 销毁沙箱实例 */
    destroy: () => ipcRenderer.invoke('sandbox:destroy'),
    /** 同步文件（direction: 'host-to-sandbox' | 'sandbox-to-host'，与 FileSyncDirection 类型一致） */
    syncFiles: (direction, files) => ipcRenderer.invoke('sandbox:sync', direction, files),
    /** 监听沙箱状态变更，返回取消订阅函数 */
    onStatusChange: (callback) => {
      const handler = (_event, status) => callback(status)
      ipcRenderer.on('sandbox:status', handler)
      return () => ipcRenderer.removeListener('sandbox:status', handler)
    },

    // ─── 渲染进程 WebContainerService 专用 ───────────────
    // 以下方法供 WebContainerService（运行在渲染进程中）使用，
    // 用于接收主进程转发的 sandbox:request 并返回 sandbox:response。
    // 主进程作为 IPC 中继，将前端发起的 sandbox:* invoke 转发到渲染进程，
    // WebContainerService 执行操作后通过 sendResponse 返回结果。

    /**
     * 监听主进程转发的沙箱请求
     * 主进程通过 webContents.send('sandbox:request', request) 发送请求，
     * 此方法将 IPC 事件桥接到渲染进程中的回调函数。
     *
     * @param callback - 请求处理回调，接收 request 对象
     * @returns 取消订阅函数
     */
    onRequest: (callback) => {
      const handler = (_event, request) => callback(request)
      ipcRenderer.on('sandbox:request', handler)
      return () => ipcRenderer.removeListener('sandbox:request', handler)
    },

    /**
     * 发送沙箱响应到主进程
     * WebContainerService 处理完请求后，通过此方法将结果返回给主进程，
     * 主进程的 ipcMain.on('sandbox:response') 接收并 resolve 对应的 pending promise。
     *
     * @param response - 响应对象 { id, result?, error? }
     */
    sendResponse: (response) => {
      ipcRenderer.send('sandbox:response', response)
    },

    /**
     * 推送沙箱状态变更到主进程
     * WebContainerService 在实例状态变化时（如 boot 完成、错误发生）调用，
     * 主进程通过 ipcMain.on('sandbox:status-update') 接收并记录日志。
     *
     * @param status - 状态字符串
     */
    sendStatusUpdate: (status) => {
      ipcRenderer.send('sandbox:status-update', status)
    },
  },
})