/**
 * 模型设置区域
 *
 * 管理模型预设选择、API Key 配置、连接测试和模型列表。
 * API Key 存储在后端，前端只接触脱敏后的 Key Hint，
 * 避免 XSS 攻击窃取 API Key（P2-2 安全改造）。
 *
 * @module components/settings/ModelSection
 */

import { useState, useCallback, useEffect } from 'react'
import { Brain, X, Plus, Check, PencilSimple, Lightning, Warning } from '@phosphor-icons/react'
import { s, isRateLimitError, delay } from './shared'
import { slideInDown, useStaggerAnimation, transitions } from './animation-utils'
import { wsClient } from '../../services/ws-client'
import { useFlowStore } from '../../store/useFlowStore'
import { DOMESTIC_PRESETS, OVERSEAS_PRESETS, DOMESTIC_PROVIDERS, OVERSEAS_PROVIDERS } from '../../config/model-presets'
import type { ModelPreset } from '../../config/model-presets'

/* ---- 凭证类型（对应后端返回的脱敏凭证） ---- */
interface CredentialItem {
  id: number
  provider: string
  providerLabel: string
  model: string
  baseURL: string
  apiKeyHint: string
}

/* ---- 预设模型列表已迁移至 config/model-presets.ts ---- */

/* ---- Provider 映射 ---- */

/**
 * 将前端 provider 标签映射为后端需要的 provider 值
 * 所有国内模型和 OpenAI/Google 都使用 OpenAI 兼容格式，provider 为 "openai"
 * 只有 Anthropic Claude 使用 provider: "anthropic"
 */
function toBackendProvider(provider: string): string {
  if (provider === 'Anthropic') return 'anthropic'
  return 'openai'
}

/**
 * 将前端 provider 标签映射为系统提示词策略的 provider 值
 *
 * 用于通知后端 SystemPromptSkill 切换到对应 Provider 的策略文件目录。
 * 与 toBackendProvider 不同，这里需要区分 openai/deepseek/gemini 等，
 * 因为不同 Provider 的提示词策略不同。
 */
function toPromptProvider(provider: string): string {
  switch (provider) {
    case 'Anthropic': return 'anthropic'
    case 'OpenAI': return 'openai'
    case 'DeepSeek': return 'deepseek'
    case 'Google': return 'gemini'
    default: return 'default'
  }
}

/* ---- 组件 ---- */

export function ModelSection() {
  /* ---- 后端凭证列表 ---- */
  const [credentials, setCredentials] = useState<CredentialItem[]>([])
  const [activeCredentialId, setActiveCredentialId] = useState<number | null>(null)
  const [llmConfigured, setLlmConfigured] = useState(false)

  /* 凭证列表交错动画 */
  const getCredentialStyle = useStaggerAnimation(credentials.length)

  /* ---- 添加模型表单 ---- */
  const [showAddModel, setShowAddModel] = useState(false)
  const [modelName, setModelName] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [availableModels, setAvailableModels] = useState<string[]>([])
  const [fetchingModels, setFetchingModels] = useState(false)
  const [testResult, setTestResult] = useState<{ success: boolean; message: string } | null>(null)
  const [testing, setTesting] = useState(false)
  const [presetProvider, setPresetProvider] = useState('')

  /* ---- 通用状态 ---- */
  const [syncError, setSyncError] = useState<string | null>(null)
  const [testingCredentialId, setTestingCredentialId] = useState<number | null>(null)
  const [credentialTestResult, setCredentialTestResult] = useState<{ credentialId: number; success: boolean; message: string } | null>(null)

  /* ---- 编辑模式 ---- */
  const [editingCredentialId, setEditingCredentialId] = useState<number | null>(null)
  const [editName, setEditName] = useState('')
  const [editBaseUrl, setEditBaseUrl] = useState('')
  const [editApiKey, setEditApiKey] = useState('')

  const setActiveModelName = useFlowStore((s) => s.setActiveModelName)

  /* ---- 加载后端凭证列表 ---- */
  const loadCredentials = useCallback(async () => {
    try {
      const result = await wsClient.getLLMCredentials()
      setCredentials(result.credentials)
      if (result.activeCredentialId != null) {
        setActiveCredentialId(result.activeCredentialId)
      }
    } catch (err) {
      // P1-3 修复：空 catch 块添加日志
      console.warn('[ModelSection] 获取凭证列表失败:', err)
      // 429 重试：首次加载凭证列表失败时自动重试一次
      if (isRateLimitError(err)) {
        try {
          await delay(2000)
          const retryResult = await wsClient.getLLMCredentials()
          setCredentials(retryResult.credentials)
          if (retryResult.activeCredentialId != null) {
            setActiveCredentialId(retryResult.activeCredentialId)
          }
        } catch (retryErr) {
          console.warn('[ModelSection] 获取凭证列表重试仍失败:', retryErr)
        }
      }
    }
  }, [])

  /* ---- 组件挂载时加载凭证列表和 LLM 配置状态 ---- */
  useEffect(() => {
    loadCredentials()
    wsClient.getLLMConfig().then((config) => {
      setLlmConfigured(config.configured)

    }).catch((err) => {
      // P1-3 修复：空 catch 块添加日志
      console.warn('[ModelSection] 获取 LLM 配置失败:', err)
    })
  }, [loadCredentials])

  /* ---- 切换当前使用凭证 ---- */
  const handleSelectCredential = useCallback(async (cred: CredentialItem) => {
    setActiveCredentialId(cred.id)
    setActiveModelName(cred.model)
    setSyncError(null)
    try {
      await wsClient.activateCredential(cred.id)
    } catch (err: any) {
      console.warn('[ModelSection] 激活凭证失败:', err)
      // 429 特殊处理：显示友好提示并自动重试
      if (isRateLimitError(err)) {
        setSyncError('模型切换过于频繁，请等待几秒后重试')
        try {
          await delay(3000)
          await wsClient.activateCredential(cred.id)
          setSyncError(null)
        } catch (retryErr) {
          console.warn('[ModelSection] 激活凭证重试仍失败:', retryErr)
          setSyncError('模型切换过于频繁，请稍后再试')
        }
        return
      }
      setSyncError('后端同步失败: ' + (err.message ?? String(err)))
      return
    }
    try {
      await wsClient.setPromptProvider(toPromptProvider(cred.providerLabel))
    } catch (err) {
      // P1-3 修复：空 catch 块添加日志
      console.warn('[ModelSection] 提示词策略切换失败:', err)
    }
    window.dispatchEvent(new CustomEvent('llm-credentials-changed'))
  }, [setActiveModelName])

  const handleSelectPreset = (preset: ModelPreset) => {
    setModelName(preset.name)
    setBaseUrl(preset.baseUrl)
    setPresetProvider(preset.provider)
    setShowAddModel(true)
  }

  const handleFetchModels = async () => {
    if (!baseUrl.trim() || !apiKey.trim()) return
    setFetchingModels(true)
    try {
      const url = `${baseUrl.replace(/\/$/, '')}/models`
      const res = await fetch(url, {
        headers: { 'Authorization': `Bearer ${apiKey}` }
      })
      if (res.ok) {
        const contentType = res.headers.get('content-type') ?? ''
        if (contentType.includes('application/json')) {
          try {
            const data = await res.json()
            const modelIds = (data.data ?? []).map((m: any) => m.id)
            setAvailableModels(modelIds)
          } catch (err) {
            // P1-3 修复：空 catch 块添加日志
            console.warn('[ModelSection] 解析模型列表 JSON 失败:', err)
            setAvailableModels([])
          }
        } else {
          setAvailableModels([])
        }
      } else {
        setAvailableModels([])
      }
    } catch (err) {
      // P1-3 修复：空 catch 块添加日志
      console.warn('[ModelSection] 获取模型列表失败:', err)
      setAvailableModels([])
    }
    setFetchingModels(false)
  }

  /* ---- 添加模型（保存凭证到后端） ---- */
  const handleAddModel = useCallback(async () => {
    if (!modelName.trim() || !apiKey.trim()) return

    // 如果未进行连接测试或测试未通过，提示用户先测试
    if (!testResult || !testResult.success) {
      setSyncError('请先点击"连接测试"并确认连接成功后再添加模型')
      return
    }

    setSyncError(null)
    try {
      const result = await wsClient.saveLLMCredentials({
        provider: toBackendProvider(presetProvider || '自定义'),
        apiKey: apiKey.trim(),
        baseURL: baseUrl.trim(),
        model: modelName.trim(),
        providerLabel: presetProvider || '自定义',
      })

      await loadCredentials()

      setActiveCredentialId(result.id)

      setActiveModelName(modelName.trim())

      await wsClient.setPromptProvider(toPromptProvider(presetProvider || '自定义'))

      setModelName('')
      setApiKey('')
      setBaseUrl('')
      setAvailableModels([])
      setTestResult(null)
      setShowAddModel(false)
      setPresetProvider('')
      window.dispatchEvent(new CustomEvent('llm-credentials-changed'))
    } catch (err: any) {
      console.warn('[ModelSection] 保存凭证到后端失败:', err)
      // 429 特殊处理：区分速率限制和其他错误
      if (isRateLimitError(err)) {
        setSyncError('操作过于频繁，请等待几秒后重试')
      } else {
        setSyncError('保存凭证失败: ' + (err.message ?? String(err)))
      }
    }
  }, [modelName, presetProvider, baseUrl, apiKey, testResult, loadCredentials, setActiveModelName])

  /* ---- 删除凭证 ---- */
  const handleRemoveCredential = useCallback(async (id: number) => {
    setSyncError(null)
    try {
      await wsClient.deleteLLMCredential(id)
      await loadCredentials()
      // 通知 ChatPanel 等组件刷新凭证列表
      window.dispatchEvent(new CustomEvent('llm-credentials-changed'))

      // 如果删除的是当前选中的凭证
      if (activeCredentialId === id) {
        const newList = credentials.filter((c) => c.id !== id)
        const newActive = newList.length > 0 ? newList[0]! : null
        setActiveCredentialId(newActive ? newActive.id : null)
        setActiveModelName(newActive ? newActive.model : null)
        if (newActive) {
          handleSelectCredential(newActive)
        }
      }
    } catch (err: any) {
      console.warn('[ModelSection] 删除凭证失败:', err)
      setSyncError('删除凭证失败: ' + (err.message ?? String(err)))
    }
  }, [activeCredentialId, credentials, loadCredentials, setActiveModelName, handleSelectCredential])

  /* ---- 测试新添加模型的连接（不保存凭证，测试成功后再添加） ---- */
  const handleTestConnection = useCallback(async () => {
    if (!baseUrl.trim() || !apiKey.trim() || !modelName.trim()) return
    setTesting(true)
    setTestResult(null)
    setSyncError(null)

    try {
      // 直接传入参数测试，不保存凭证
      const result = await wsClient.testLLMConnectionDirect({
        provider: toBackendProvider(presetProvider || '自定义'),
        apiKey: apiKey.trim(),
        baseURL: baseUrl.trim(),
        model: modelName.trim(),
      })
      setTestResult({
        success: result.success,
        message: result.success
          ? `连接成功${result.model ? ` (${result.model})` : ''}`
          : `连接失败: ${result.message}`,
      })
    } catch (e: any) {
      const errMsg = e.message ?? String(e)
      const isNotConfigured = errMsg.includes('LLM 未配置')
      setTestResult({
        success: false,
        message: isNotConfigured
          ? 'LLM 未配置，请先添加模型配置后才能使用对话功能'
          : `连接失败: ${errMsg}`,
      })
    }
    setTesting(false)
  }, [baseUrl, apiKey, modelName, presetProvider])

  /* ---- 测试已保存凭证的连接 ---- */
  const handleTestExistingCredential = useCallback(async (cred: CredentialItem, e: React.MouseEvent) => {
    e.stopPropagation()
    setTestingCredentialId(cred.id)
    setCredentialTestResult(null)
    try {
      const result = await wsClient.testLLMConnection(cred.id)
      setCredentialTestResult({
        credentialId: cred.id,
        success: result.success,
        message: result.success
          ? `连接成功${result.model ? ` (${result.model})` : ''}`
          : `连接失败: ${result.message}`,
      })
    } catch (err: any) {
      const errMsg = err.message ?? String(err)
      const isNotConfigured = errMsg.includes('LLM 未配置')
      setCredentialTestResult({
        credentialId: cred.id,
        success: false,
        message: isNotConfigured
          ? 'LLM 未配置，请先添加模型配置后才能使用对话功能'
          : `连接失败: ${errMsg}`,
      })
    }
    setTestingCredentialId(null)
  }, [])

  /* ---- 编辑凭证 ---- */
  const handleStartEdit = useCallback((cred: CredentialItem) => {
    setEditingCredentialId(cred.id)
    setEditName(cred.model)
    setEditBaseUrl(cred.baseURL)
    setEditApiKey('') // 不显示完整 Key，留空表示保持不变
  }, [])

  const handleCancelEdit = useCallback(() => {
    setEditingCredentialId(null)
    setEditName('')
    setEditBaseUrl('')
    setEditApiKey('')
  }, [])

  const handleSaveEdit = useCallback(async () => {
    if (!editingCredentialId || !editName.trim()) return
    setSyncError(null)
    try {
      // 编辑凭证：先删除旧的，再保存新的
      await wsClient.deleteLLMCredential(editingCredentialId)

      // 如果用户输入了新的 API Key，使用新的；否则无法获取旧的（后端存储安全）
      // 因此编辑时如果 API Key 留空，需要提示用户重新输入
      if (!editApiKey.trim()) {
        setSyncError('编辑凭证时需要重新输入 API Key（安全策略：前端不存储完整 Key）')
        // 恢复旧凭证
        await loadCredentials()
        return
      }

      const result = await wsClient.saveLLMCredentials({
        provider: credentials.find((c) => c.id === editingCredentialId)?.provider ?? 'openai',
        apiKey: editApiKey.trim(),
        baseURL: editBaseUrl.trim(),
        model: editName.trim(),
        providerLabel: credentials.find((c) => c.id === editingCredentialId)?.providerLabel ?? '自定义',
      })

      await loadCredentials()

      // 如果编辑的是当前选中凭证，切换到新凭证
      if (activeCredentialId === editingCredentialId) {
        setActiveCredentialId(result.id)
        setActiveModelName(editName.trim())
      }

      setEditingCredentialId(null)
      setEditName('')
      setEditBaseUrl('')
      setEditApiKey('')
      // 通知 ChatPanel 等组件刷新凭证列表
      window.dispatchEvent(new CustomEvent('llm-credentials-changed'))
    } catch (err: any) {
      console.warn('[ModelSection] 编辑凭证失败:', err)
      setSyncError('编辑凭证失败: ' + (err.message ?? String(err)))
      await loadCredentials()
    }
  }, [editingCredentialId, editName, editBaseUrl, editApiKey, credentials, activeCredentialId, loadCredentials, setActiveModelName])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div style={{ flex: 1, overflowY: 'auto', padding: 24, display: 'flex', flexDirection: 'column', gap: 32 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ ...s.textBase, ...s.semibold, ...s.text }}>模型管理</div>
          <button
            onClick={() => setShowAddModel(!showAddModel)}
            style={{
              display: 'flex', alignItems: 'center', gap: 4,
              padding: '4px 10px', borderRadius: 6,
              fontSize: 15, border: 'none', cursor: 'pointer',
              background: 'var(--color-accent)', color: 'var(--color-text-on-accent)',
            }}
          >
            <Plus size={16} />
            添加
          </button>
        </div>

        {/* P2-4: LLM 未配置提示横幅 */}
        {!llmConfigured && credentials.length === 0 && (
          <div style={{
            padding: '10px 14px', borderRadius: 6, fontSize: 14,
            color: 'var(--color-warning)', background: 'rgba(234, 179, 8, 0.1)',
            display: 'flex', alignItems: 'center', gap: 8,
            border: '1px solid rgba(234, 179, 8, 0.2)',
            ...slideInDown,
          }}>
            <Warning size={18} weight="fill" />
            <span>LLM 未配置，请添加模型配置后才能使用对话功能</span>
          </div>
        )}

        {/* 后端同步错误提示 */}
        {syncError && (
          <div style={{
            padding: '6px 12px', borderRadius: 6, fontSize: 13,
            color: 'var(--color-warning)', background: 'rgba(234, 179, 8, 0.1)',
            ...slideInDown,
          }}>
            {syncError}
          </div>
        )}

        {/* 预设模型快捷选择 - 无凭证且无添加表单时显示 */}
        {credentials.length === 0 && !showAddModel && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ ...s.textSm, ...s.medium, ...s.textTertiary }}>国内模型</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {DOMESTIC_PRESETS.map((preset) => (
                  <button
                    key={preset.name}
                    onClick={() => handleSelectPreset(preset)}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 4,
                      padding: '4px 10px', borderRadius: 6,
                      fontSize: 13, border: '1px solid var(--color-border)', cursor: 'pointer',
                      background: 'var(--color-surface)', color: 'var(--color-text-secondary)',
                      transition: transitions.fast,
                    }}
                  >
                    <span style={{ ...s.text2xs, ...s.textTertiary }}>{preset.provider}</span>
                    <span>{preset.name}</span>
                  </button>
                ))}
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ ...s.textSm, ...s.medium, ...s.textTertiary }}>国外模型</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {OVERSEAS_PRESETS.map((preset) => (
                  <button
                    key={preset.name}
                    onClick={() => handleSelectPreset(preset)}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 4,
                      padding: '4px 10px', borderRadius: 6,
                      fontSize: 13, border: '1px solid var(--color-border)', cursor: 'pointer',
                      background: 'var(--color-surface)', color: 'var(--color-text-secondary)',
                      transition: transitions.fast,
                    }}
                  >
                    <span style={{ ...s.text2xs, ...s.textTertiary }}>{preset.provider}</span>
                    <span>{preset.name}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {showAddModel && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16, padding: 12, borderRadius: 6, ...s.surface, border: '1px solid var(--color-border)' }}>
            {/* 预设模型快捷按钮 */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {DOMESTIC_PRESETS.map((preset) => (
                  <button
                    key={preset.name}
                    onClick={() => handleSelectPreset(preset)}
                    style={{
                      padding: '2px 8px', borderRadius: 4,
                      fontSize: 12, border: '1px solid var(--color-border)', cursor: 'pointer',
                      background: 'var(--color-canvas)', color: 'var(--color-text-secondary)',
                      transition: transitions.fast,
                    }}
                  >
                    {preset.name}
                  </button>
                ))}
                {OVERSEAS_PRESETS.map((preset) => (
                  <button
                    key={preset.name}
                    onClick={() => handleSelectPreset(preset)}
                    style={{
                      padding: '2px 8px', borderRadius: 4,
                      fontSize: 12, border: '1px solid var(--color-border)', cursor: 'pointer',
                      background: 'var(--color-canvas)', color: 'var(--color-text-secondary)',
                      transition: transitions.fast,
                    }}
                  >
                    {preset.name}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label style={{ display: 'block', ...s.textSm, ...s.textTertiary, marginBottom: 4 }}>Base URL</label>
              <input
                type="text"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://api.openai.com/v1"
                style={{ width: '100%', padding: '6px 12px', borderRadius: 6, ...s.input, border: '1px solid var(--color-border)', fontSize: 15, color: 'var(--color-text)', outline: 'none' }}
              />
            </div>
            <div>
              <label style={{ display: 'block', ...s.textSm, ...s.textTertiary, marginBottom: 4 }}>API Key</label>
              <input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="sk-..."
                style={{ width: '100%', padding: '6px 12px', borderRadius: 6, ...s.input, border: '1px solid var(--color-border)', fontSize: 15, color: 'var(--color-text)', outline: 'none' }}
              />
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                <label style={{ ...s.textSm, ...s.textTertiary }}>模型名称</label>
                <button
                  onClick={handleFetchModels}
                  disabled={!baseUrl.trim() || !apiKey.trim() || fetchingModels}
                  style={{
                    padding: '2px 8px', borderRadius: 4, fontSize: 13,
                    border: '1px solid var(--color-border)', cursor: 'pointer',
                    background: 'var(--color-canvas)', color: 'var(--color-text-secondary)',
                    opacity: baseUrl.trim() && apiKey.trim() ? 1 : 0.4,
                  }}
                >
                  {fetchingModels ? '获取中...' : '获取模型名称'}
                </button>
              </div>
              {availableModels.length > 0 ? (
                <select
                  value={modelName}
                  onChange={(e) => setModelName(e.target.value)}
                  style={{ width: '100%', padding: '6px 12px', borderRadius: 6, background: 'var(--color-input)', border: '1px solid var(--color-border)', fontSize: 15, color: 'var(--color-text)', outline: 'none', cursor: 'pointer' }}
                >
                  <option value="">-- 选择模型 --</option>
                  {availableModels.map((id) => (
                    <option key={id} value={id}>{id}</option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={modelName}
                  onChange={(e) => setModelName(e.target.value)}
                  placeholder="e.g. gpt-4o"
                  style={{ width: '100%', padding: '6px 12px', borderRadius: 6, ...s.input, border: '1px solid var(--color-border)', fontSize: 15, color: 'var(--color-text)', outline: 'none' }}
                />
              )}
            </div>

            {testResult && (
              <div style={{ padding: '6px 12px', borderRadius: 6, fontSize: 14, ...(testResult.success ? { color: 'var(--color-success)', background: 'rgba(34, 197, 94, 0.1)' } : { color: 'var(--color-danger)', background: 'rgba(239, 68, 68, 0.1)' }) }}>
                {testResult.message}
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                onClick={() => { setShowAddModel(false); setModelName(''); setApiKey(''); setBaseUrl(''); setAvailableModels([]); setTestResult(null) }}
                style={{ padding: '6px 12px', borderRadius: 6, fontSize: 15, border: '1px solid var(--color-border)', cursor: 'pointer', background: 'var(--color-canvas)', color: 'var(--color-text-secondary)' }}
              >
                取消
              </button>
              <button
                onClick={handleTestConnection}
                disabled={!baseUrl.trim() || !apiKey.trim() || !modelName.trim() || testing}
                style={{ padding: '6px 12px', borderRadius: 6, fontSize: 15, border: '1px solid var(--color-border)', cursor: 'pointer', background: 'var(--color-canvas)', color: 'var(--color-text)', opacity: baseUrl.trim() && apiKey.trim() && modelName.trim() ? 1 : 0.4 }}
              >
                {testing ? '测试中...' : '连接测试'}
              </button>
              <button
                onClick={handleAddModel}
                disabled={!modelName.trim() || !apiKey.trim()}
                style={{ padding: '6px 12px', borderRadius: 6, fontSize: 15, border: 'none', cursor: 'pointer', background: 'var(--color-accent)', color: 'var(--color-text-on-accent)', opacity: modelName.trim() && apiKey.trim() ? 1 : 0.4 }}
              >
                添加
              </button>
            </div>
          </div>
        )}

        {credentials.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ ...s.textSm, ...s.medium, ...s.textTertiary, paddingLeft: 4 }}>已配置模型</div>
            {credentials.map((cred, credIndex) => {
              const isActive = cred.id === activeCredentialId
              const isEditing = editingCredentialId === cred.id

              // 编辑模式：展开内联编辑表单
              if (isEditing) {
                return (
                  <div
                    key={cred.id}
                    style={{
                      padding: 12, borderRadius: 6,
                      borderLeft: isActive ? '3px solid var(--color-accent)' : '3px solid transparent',
                      background: isActive ? 'var(--color-accent-subtle, rgba(59, 130, 246, 0.08))' : 'var(--color-surface)',
                      display: 'flex', flexDirection: 'column', gap: 10,
                    }}
                  >
                    <div>
                      <label style={{ display: 'block', ...s.textSm, ...s.textTertiary, marginBottom: 4 }}>模型名称</label>
                      <input
                        type="text"
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        style={{ width: '100%', padding: '6px 12px', borderRadius: 6, ...s.input, border: '1px solid var(--color-border)', fontSize: 15, color: 'var(--color-text)', outline: 'none' }}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', ...s.textSm, ...s.textTertiary, marginBottom: 4 }}>Base URL</label>
                      <input
                        type="text"
                        value={editBaseUrl}
                        onChange={(e) => setEditBaseUrl(e.target.value)}
                        style={{ width: '100%', padding: '6px 12px', borderRadius: 6, ...s.input, border: '1px solid var(--color-border)', fontSize: 15, color: 'var(--color-text)', outline: 'none' }}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', ...s.textSm, ...s.textTertiary, marginBottom: 4 }}>API Key</label>
                      <input
                        type="password"
                        value={editApiKey}
                        onChange={(e) => setEditApiKey(e.target.value)}
                        placeholder="需要重新输入 API Key（安全策略）"
                        style={{ width: '100%', padding: '6px 12px', borderRadius: 6, ...s.input, border: '1px solid var(--color-border)', fontSize: 15, color: 'var(--color-text)', outline: 'none' }}
                      />
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                      <button
                        onClick={handleCancelEdit}
                        style={{ padding: '4px 12px', borderRadius: 6, fontSize: 14, border: '1px solid var(--color-border)', cursor: 'pointer', background: 'var(--color-canvas)', color: 'var(--color-text-secondary)' }}
                      >
                        取消
                      </button>
                      <button
                        onClick={handleSaveEdit}
                        disabled={!editName.trim() || !editApiKey.trim()}
                        style={{ padding: '4px 12px', borderRadius: 6, fontSize: 14, border: 'none', cursor: 'pointer', background: 'var(--color-accent)', color: 'var(--color-text-on-accent)', opacity: editName.trim() && editApiKey.trim() ? 1 : 0.4 }}
                      >
                        保存
                      </button>
                    </div>
                  </div>
                )
              }

              // 普通模式：凭证卡片
              const isTestingThis = testingCredentialId === cred.id
              const thisTestResult = credentialTestResult?.credentialId === cred.id ? credentialTestResult : null
              return (
                <div
                  key={cred.id}
                  onClick={() => handleSelectCredential(cred)}
                  style={{
                    ...getCredentialStyle(credIndex),
                    padding: '8px 12px', borderRadius: 6,
                    cursor: 'pointer',
                    borderLeft: isActive ? '3px solid var(--color-accent)' : '3px solid transparent',
                    background: isActive ? 'var(--color-accent-subtle, rgba(59, 130, 246, 0.08))' : 'var(--color-surface)',
                    transition: transitions.fast,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <Brain size={19} style={{ color: isActive ? 'var(--color-accent)' : 'var(--color-warning)', flexShrink: 0 }} />
                    <span style={{ ...s.textSm, ...s.text, flex: 1 }}>{cred.model}</span>
                    {isActive && (
                      <span style={{
                        display: 'flex', alignItems: 'center', gap: 3,
                        ...s.text2xs, color: 'var(--color-accent)',
                        fontWeight: 500,
                      }}>
                        <Check size={13} weight="bold" />
                        当前使用
                      </span>
                    )}
                    <span style={{ ...s.text2xs, ...s.textTertiary }}>{cred.providerLabel}</span>
                    <span style={{ ...s.text2xs, ...s.textTertiary, opacity: 0.6 }}>{cred.apiKeyHint}</span>
                    <button
                      onClick={(e) => handleTestExistingCredential(cred, e)}
                      disabled={isTestingThis}
                      style={{ background: 'transparent', border: 'none', cursor: isTestingThis ? 'wait' : 'pointer', color: 'var(--color-text-tertiary)', display: 'flex', alignItems: 'center' }}
                      title="测试连接"
                    >
                      <Lightning size={16} weight={isTestingThis ? 'fill' : 'regular'} style={{ animation: isTestingThis ? 'spin 1s linear infinite' : undefined }} />
                    </button>
                    <button
                      onClick={(e) => { e.stopPropagation(); handleStartEdit(cred) }}
                      style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--color-text-tertiary)' }}
                      title="编辑"
                    >
                      <PencilSimple size={16} />
                    </button>
                    <button
                      onClick={(e) => { e.stopPropagation(); handleRemoveCredential(cred.id) }}
                      style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--color-text-tertiary)' }}
                      title="删除"
                    >
                      <X size={18} />
                    </button>
                  </div>
                  {thisTestResult && (
                    <div style={{
                      marginTop: 6, marginLeft: 31, padding: '4px 10px', borderRadius: 4, fontSize: 13,
                      ...(thisTestResult.success
                        ? { color: 'var(--color-success)', background: 'rgba(34, 197, 94, 0.1)' }
                        : { color: 'var(--color-danger)', background: 'rgba(239, 68, 68, 0.1)' }),
                    }}>
                      {thisTestResult.message}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
