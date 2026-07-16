/**
 * 凭据加密存储模块
 *
 * 使用 AES-256-GCM 加密 API Key 等敏感凭据，
 * 避免明文存储在 .credentials.json 文件中。
 *
 * 加密密钥来源（按优先级）：
 * 1. 环境变量 EVO_FORGE_ENCRYPTION_KEY
 * 2. 机器唯一标识（hostname + username 的 SHA-256 hash）
 *
 * 文件格式：
 * - 加密后：{ version: 2, encrypted: true, records: [{ id, provider, apiKey: "enc:...", ... }] }
 * - 明文旧格式：{ version: 1, records: [...] }
 * - 首次加载明文文件时自动加密并回写
 *
 * @module server/utils/credential-store
 */

import crypto from 'node:crypto'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import { exec } from 'node:child_process'
import { createLogger } from '../../utils/logger.js'
import { PATHS } from '../../config/index.js'

const logger = createLogger('CredentialStore')

// ===== 常量 =====

/** 加密算法 */
const ALGORITHM = 'aes-256-gcm'

/** IV 长度（字节） */
const IV_LENGTH = 16


/** 加密值前缀，用于区分加密值和明文值 */
const ENCRYPTED_PREFIX = 'enc:'

/** 凭据文件路径 */
const CREDENTIALS_FILE = path.resolve(PATHS.EVO_FORGE_DIR, '.credentials.json')

/** P1-3 修复：Salt 文件路径，用于增强密钥派生 */
const SALT_FILE = path.resolve(PATHS.EVO_FORGE_DIR, '.credentials.salt')

// ===== 凭据记录类型 =====

/** 凭据记录（内存中始终为明文） */
export interface CredentialRecord {
  id: number
  provider: 'openai' | 'anthropic'
  apiKey: string
  baseURL: string
  model: string
  providerLabel: string
}

/** 文件中的加密记录格式 */
interface EncryptedCredentialRecord {
  id: number
  provider: 'openai' | 'anthropic'
  apiKey: string // "enc:base64(iv):base64(authTag):base64(ciphertext)" 或明文
  baseURL: string
  model: string
  providerLabel: string
}

/** 凭据文件格式（V2 加密版） */
interface EncryptedCredentialsFile {
  version: 2
  encrypted: true
  records: EncryptedCredentialRecord[]
  activeCredentialId: number | null
  savedAt: string
}


// ===== 密钥派生 =====

/**
 * P1-3 修复：获取或创建随机 salt
 *
 * Salt 存储在 .credentials.salt 文件中，首次使用时随机生成。
 * 即使 hostname+username+machineId 相同，不同 salt 也会产生不同密钥，
 * 防止同机器不同用户（如果共享同一机器标识）产生相同加密密钥。
 *
 * @returns 32 字节的随机 salt
 */
function getOrCreateSalt(): Buffer {
  try {
    // 尝试读取已有的 salt 文件
    if (fs.existsSync(SALT_FILE)) {
      const saltBase64 = fs.readFileSync(SALT_FILE, 'utf-8').trim()
      const salt = Buffer.from(saltBase64, 'base64')
      if (salt.length >= 16) {
        return salt
      }
    }
  } catch {
    // 读取失败，重新生成
  }

  // 生成新的随机 salt（32 字节）
  const salt = crypto.randomBytes(32)
  try {
    // 确保目录存在
    const dir = path.dirname(SALT_FILE)
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true })
    }
    fs.writeFileSync(SALT_FILE, salt.toString('base64'), 'utf-8')
  } catch (error) {
    logger.warn('保存 salt 文件失败:', error instanceof Error ? error.message : String(error))
  }
  return salt
}

/**
 * 获取机器唯一标识
 *
 * 跨平台获取机器级别的唯一标识符，用于增强加密密钥的唯一性：
 * - Windows: 从注册表读取 MachineGuid
 * - Linux: 从 /etc/machine-id 读取
 * - macOS: 通过 ioreg 读取 IOPlatformUUID
 *
 * P3-22 修复：改用异步 exec + 缓存结果，避免 execSync 阻塞事件循环。
 * 首次调用时异步获取并缓存，后续调用直接返回缓存值。
 *
 * 如果无法获取机器标识，回退到空字符串（密钥将仅基于 hostname+username）。
 *
 * @returns 机器唯一标识字符串
 */
let cachedMachineId: string | null = null
let machineIdPromise: Promise<string> | null = null

async function getMachineIdAsync(): Promise<string> {
  // 如果已有缓存，直接返回
  if (cachedMachineId !== null) {
    return cachedMachineId
  }

  // 如果正在获取中，等待同一个 Promise
  if (machineIdPromise) {
    return machineIdPromise
  }

  machineIdPromise = (async () => {
    try {
      const platform = os.platform()
      if (platform === 'win32') {
        // Windows: 从注册表读取 MachineGuid
        const result = await execAsync('reg query "HKLM\\SOFTWARE\\Microsoft\\Cryptography" /v MachineGuid', 5000)
        const match = result.match(/MachineGuid\s+REG_SZ\s+([\S]+)/)
        if (match?.[1]) {
          cachedMachineId = match[1].trim()
          return cachedMachineId
        }
      } else if (platform === 'linux') {
        // Linux: 从 /etc/machine-id 读取
        if (fs.existsSync('/etc/machine-id')) {
          cachedMachineId = fs.readFileSync('/etc/machine-id', 'utf-8').trim()
          return cachedMachineId
        }
      } else if (platform === 'darwin') {
        // macOS: 通过 ioreg 读取 IOPlatformUUID
        const result = await execAsync('ioreg -rd1 -c IOPlatformExpertDevice | grep IOPlatformUUID', 5000)
        const match = result.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/)
        if (match?.[1]) {
          cachedMachineId = match[1].trim()
          return cachedMachineId
        }
      }
    } catch (error) {
      logger.warn('获取机器唯一标识失败，回退到 hostname+username:', error instanceof Error ? error.message : String(error))
    }
    cachedMachineId = ''
    return cachedMachineId
  })()

  return machineIdPromise
}

/**
 * P3-22 修复：异步 exec 封装
 *
 * @param command - 要执行的命令
 * @param timeout - 超时时间（毫秒）
 * @returns 命令输出
 */
function execAsync(command: string, timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    exec(command, { encoding: 'utf-8', timeout }, (error, stdout) => {
      if (error) {
        reject(error)
      } else {
        resolve(stdout)
      }
    })
  })
}

/**
 * 获取机器唯一标识（同步版本，用于向后兼容）
 *
 * P3-22 修复：此函数保留用于同步场景，但内部已改为缓存优先。
 * 首次调用时如果缓存未就绪，回退到空字符串。
 * 推荐使用 getMachineIdAsync() 异步版本。
 *
 * @returns 机器唯一标识字符串
 */
function getMachineId(): string {
  return cachedMachineId ?? ''
}

/**
 * 获取加密密钥
 *
 * 优先从环境变量 EVO_FORGE_ENCRYPTION_KEY 获取，
 * 否则使用 hostname + username + 机器唯一标识 + 随机 salt 的 SHA-256 hash 作为密钥。
 *
 * 密钥材料包含：
 * 1. hostname — 机器主机名
 * 2. username — 当前系统用户名
 * 3. machineId — 机器级别唯一标识（Windows MachineGuid / Linux machine-id / macOS IOPlatformUUID）
 * 4. salt — 随机 salt（P1-3 修复：存储在 .credentials.salt 文件中）
 *
 * P1-3 修复：添加随机 salt 后，即使同机器不同用户（共享同一机器标识）
 * 也会因不同 salt 而产生不同密钥，增强密钥派生的唯一性。
 *
 * @returns 32 字节的加密密钥
 */
function getEncryptionKey(): Buffer {
  const envKey = process.env.EVO_FORGE_ENCRYPTION_KEY
  if (envKey) {
    // 环境变量直接作为密钥材料，hash 到 32 字节
    return crypto.createHash('sha256').update(envKey).digest()
  }

  // P1-3 修复：使用随机 salt 增强密钥派生
  const salt = getOrCreateSalt()
  const hostname = os.hostname()
  const username = os.userInfo().username
  const machineId = getMachineId()
  const keyMaterial = `${hostname}:${username}:${machineId}`
  return crypto.createHash('sha256').update(keyMaterial).update(new Uint8Array(salt)).digest()
}

/**
 * 获取不含 machineId 的加密密钥（回退用）
 *
 * 当主密钥解密失败时，尝试用此密钥解密。
 * 这处理了 machineId 异步缓存竞态条件：
 * 凭证在 machineId 未缓存时加密（keyMaterial 为 "hostname:username:"），
 * 但后续加载时 machineId 已缓存导致密钥不同。
 *
 * @returns 32 字节的加密密钥（不含 machineId）
 */
function getEncryptionKeyWithoutMachineId(): Buffer {
  const envKey = process.env.EVO_FORGE_ENCRYPTION_KEY
  if (envKey) {
    return crypto.createHash('sha256').update(envKey).digest()
  }

  const salt = getOrCreateSalt()
  const hostname = os.hostname()
  const username = os.userInfo().username
  // 不含 machineId，与 machineId 未缓存时的密钥一致
  const keyMaterial = `${hostname}:${username}:`
  return crypto.createHash('sha256').update(keyMaterial).update(new Uint8Array(salt)).digest()
}

// ===== 加密/解密 =====

/**
 * 使用 AES-256-GCM 加密明文
 *
 * 输出格式：enc:base64(iv):base64(authTag):base64(ciphertext)
 *
 * @param plaintext - 明文字符串
 * @returns 加密后的字符串（带 enc: 前缀）
 */
export function encrypt(plaintext: string): string {
  const key = getEncryptionKey()
  const iv = crypto.randomBytes(IV_LENGTH)
  const cipher = crypto.createCipheriv(ALGORITHM, key as unknown as crypto.CipherKey, iv as unknown as crypto.BinaryLike)

  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8') as unknown as Uint8Array,
    cipher.final() as unknown as Uint8Array,
  ])
  const authTag = cipher.getAuthTag()

  return `${ENCRYPTED_PREFIX}${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`
}

/**
 * 使用 AES-256-GCM 解密密文
 *
 * 接受格式：enc:base64(iv):base64(authTag):base64(ciphertext)
 * 如果输入不是加密格式（无 enc: 前缀），原样返回（向后兼容明文值）
 *
 * @param ciphertext - 加密字符串或明文字符串
 * @returns 解密后的明文字符串
 */
export function decrypt(ciphertext: string): string {
  // 非加密格式，原样返回（向后兼容明文值）
  if (!ciphertext.startsWith(ENCRYPTED_PREFIX)) {
    return ciphertext
  }

  const parts = ciphertext.slice(ENCRYPTED_PREFIX.length).split(':')
  if (parts.length !== 3) {
    throw new Error('加密格式无效：应为 enc:iv:authTag:ciphertext')
  }

  const [ivB64, authTagB64, encryptedB64] = parts
  const iv = Buffer.from(ivB64 ?? '', 'base64')
  const authTag = Buffer.from(authTagB64 ?? '', 'base64')
  const encrypted = Buffer.from(encryptedB64 ?? '', 'base64')

  // 尝试用当前密钥解密
  try {
    const key = getEncryptionKey()
    const decipher = crypto.createDecipheriv(ALGORITHM, key as unknown as crypto.CipherKey, iv as unknown as crypto.BinaryLike)
    decipher.setAuthTag(authTag as unknown as Uint8Array)
    const decrypted = Buffer.concat([
      decipher.update(encrypted as unknown as Uint8Array) as unknown as Uint8Array,
      decipher.final() as unknown as Uint8Array,
    ])
    return decrypted.toString('utf8')
  } catch {
    // 主密钥解密失败，尝试回退密钥（不含 machineId）
    // 这处理了 machineId 异步缓存竞态条件：凭证在 machineId 未缓存时加密，
    // 但后续加载时 machineId 已缓存导致密钥不同
  }

  // 回退：尝试用不含 machineId 的密钥解密
  try {
    const fallbackKey = getEncryptionKeyWithoutMachineId()
    const decipher = crypto.createDecipheriv(ALGORITHM, fallbackKey as unknown as crypto.CipherKey, iv as unknown as crypto.BinaryLike)
    decipher.setAuthTag(authTag as unknown as Uint8Array)
    const decrypted = Buffer.concat([
      decipher.update(encrypted as unknown as Uint8Array) as unknown as Uint8Array,
      decipher.final() as unknown as Uint8Array,
    ])
    logger.info('使用回退密钥（不含 machineId）成功解密凭证，将在保存时用当前密钥重新加密')
    return decrypted.toString('utf8')
  } catch {
    throw new Error('凭证解密失败：主密钥和回退密钥均无法解密')
  }
}

/**
 * 检查值是否为加密格式
 */
function isEncrypted(value: string): boolean {
  return value.startsWith(ENCRYPTED_PREFIX)
}

// ===== 文件持久化 =====

/** 自增 ID 计数器 */
let credentialIdCounter = 0

/** 当前激活的凭证 ID */
let activeCredentialId: number | null = null

/**
 * P2-12 说明：凭据存储 Map 是模块级全局状态
 *
 * 此 Map 在模块首次加载时创建，所有导入此模块的代码共享同一实例。
 * 这意味着：
 * 1. 单进程内所有调用方共享同一凭据存储（符合预期）
 * 2. 多进程/集群部署时各进程有独立的凭据存储（需注意一致性）
 * 3. 单元测试时需注意模块缓存可能导致测试间状态泄漏
 *
 * 如需支持多进程部署，应改为类实例状态或使用共享存储（如 Redis）。
 * 当前设计适用于单进程 Electron 桌面应用场景。
 */
const credentialStore = new Map<number, CredentialRecord>()

/**
 * 从文件加载凭证
 *
 * 支持 V1（明文）和 V2（加密）两种文件格式。
 * 加载 V1 格式后自动加密回写为 V2 格式。
 */
export async function loadCredentials(): Promise<void> {
  // 根因修复：等待 machineId 就绪后再加载凭证，确保加密密钥一致
  // 之前的异步不等待方式导致首次加载时密钥不含 machineId，后续加载时含 machineId，解密失败
  try {
    const machineId = await getMachineIdAsync()
    if (machineId) {
      logger.info('机器唯一标识已获取并缓存，确保加密密钥一致')
    }
  } catch {
    // 获取失败不影响凭证加载，回退到 hostname+username
    logger.warn('获取机器唯一标识失败，使用 hostname+username 作为密钥材料')
  }

  try {
    if (!fs.existsSync(CREDENTIALS_FILE)) return
    const raw = fs.readFileSync(CREDENTIALS_FILE, 'utf-8')
    const data = JSON.parse(raw)

    if (!data || !Array.isArray(data.records)) return

    if ('activeCredentialId' in data && data.activeCredentialId != null) {
      activeCredentialId = Number(data.activeCredentialId)
    }

    let needsReEncrypt = false

    for (const record of data.records) {
      if (record.id && record.provider && record.apiKey) {
        // 解密 apiKey（如果是加密格式则解密，否则原样使用）
        let decryptedApiKey: string
        try {
          decryptedApiKey = decrypt(record.apiKey)
        } catch (decryptError) {
          logger.warn(`凭证 ID=${record.id} 解密失败，跳过: ${decryptError instanceof Error ? decryptError.message : String(decryptError)}`)
          continue
        }

        // 如果 apiKey 是明文，标记需要重新加密保存
        if (!isEncrypted(record.apiKey)) {
          needsReEncrypt = true
        }

        credentialStore.set(record.id, {
          ...record,
          apiKey: decryptedApiKey,
        } as CredentialRecord)

        if (record.id > credentialIdCounter) {
          credentialIdCounter = record.id
        }
      }
    }

    logger.info(`从文件加载了 ${credentialStore.size} 个凭证`)

    // 如果存在明文凭证，自动加密回写
    if (needsReEncrypt) {
      logger.info('检测到明文凭证，自动加密回写...')
      saveCredentials()
    }
  } catch (error) {
    logger.warn('加载凭证文件失败:', error instanceof Error ? error.message : String(error))
  }

  // 从 .env 环境变量同步凭证（如果 .env 中有值但凭证存储中没有对应凭证，自动导入）
  syncFromEnv()
}

/**
 * 从 .env 环境变量同步凭证到凭证存储
 *
 * 检查 process.env 中的 LLM_API_KEY、OPENAI_API_KEY、ANTHROPIC_API_KEY，
 * 如果有值但凭证存储中没有对应凭证，自动导入。
 *
 * 导入逻辑：
 * 1. LLM_API_KEY：配合 LLM_PROVIDER（默认 openai）、LLM_DEFAULT_MODEL、LLM_BASE_URL 使用
 * 2. OPENAI_API_KEY：创建 openai 类型的凭证
 * 3. ANTHROPIC_API_KEY：创建 anthropic 类型的凭证
 * 4. 去重：如果 LLM_API_KEY 和 OPENAI_API_KEY 值相同，只创建一条凭证
 *
 * 每次调用时检查凭证存储中是否已存在相同凭证，避免重复导入。
 */
function syncFromEnv(): void {
  const llmApiKey = process.env.LLM_API_KEY?.trim()
  const openaiApiKey = process.env.OPENAI_API_KEY?.trim()
  const anthropicApiKey = process.env.ANTHROPIC_API_KEY?.trim()

  if (!llmApiKey && !openaiApiKey && !anthropicApiKey) return

  let importCount = 0

  // 1. 检查 LLM_API_KEY（配合 LLM_PROVIDER、LLM_DEFAULT_MODEL、LLM_BASE_URL）
  if (llmApiKey) {
    const rawProvider = process.env.LLM_PROVIDER?.trim()
    const provider: 'openai' | 'anthropic' = rawProvider === 'anthropic' ? 'anthropic' : 'openai'
    const model = process.env.LLM_DEFAULT_MODEL?.trim() || ''
    const baseURL = process.env.LLM_BASE_URL?.trim() || ''

    // 检查凭证存储中是否已存在相同 apiKey + provider 的凭证
    const exists = Array.from(credentialStore.values()).some(
      (c) => c.apiKey === llmApiKey && c.provider === provider
    )

    if (!exists) {
      const id = ++credentialIdCounter
      const providerLabel = provider === 'openai' ? 'OpenAI' : 'Anthropic'
      credentialStore.set(id, {
        id,
        provider,
        apiKey: llmApiKey,
        baseURL,
        model,
        providerLabel,
      })
      importCount++
      logger.info(`从 .env 导入 LLM_API_KEY 凭证 (provider=${provider}, model=${model || '默认'})`)
    }
  }

  // 2. 检查 OPENAI_API_KEY
  //    去重：仅当 LLM_API_KEY 创建的也是 openai 凭证且值相同时，才跳过
  //    如果 LLM_PROVIDER=anthropic，LLM_API_KEY 创建的是 anthropic 凭证，
  //    OPENAI_API_KEY 仍需独立导入为 openai 凭证
  const llmProviderIsOpenai = !process.env.LLM_PROVIDER?.trim() || process.env.LLM_PROVIDER.trim() !== 'anthropic'
  const openaiDedupWithLlm = openaiApiKey && llmApiKey && openaiApiKey === llmApiKey && llmProviderIsOpenai

  if (openaiApiKey && !openaiDedupWithLlm) {
    // 检查凭证存储中是否已存在相同 apiKey 的 openai 凭证
    const exists = Array.from(credentialStore.values()).some(
      (c) => c.provider === 'openai' && c.apiKey === openaiApiKey
    )

    if (!exists) {
      const id = ++credentialIdCounter
      credentialStore.set(id, {
        id,
        provider: 'openai',
        apiKey: openaiApiKey,
        baseURL: '',
        model: '',
        providerLabel: 'OpenAI',
      })
      importCount++
      logger.info('从 .env 导入 OPENAI_API_KEY 凭证')
    }
  } else if (openaiDedupWithLlm) {
    logger.debug('OPENAI_API_KEY 与 LLM_API_KEY 值相同且 LLM_PROVIDER=openai，跳过重复导入')
  }

  // 3. 检查 ANTHROPIC_API_KEY
  if (anthropicApiKey) {
    // 检查凭证存储中是否已存在相同 apiKey 的 anthropic 凭证
    const exists = Array.from(credentialStore.values()).some(
      (c) => c.provider === 'anthropic' && c.apiKey === anthropicApiKey
    )

    if (!exists) {
      const id = ++credentialIdCounter
      credentialStore.set(id, {
        id,
        provider: 'anthropic',
        apiKey: anthropicApiKey,
        baseURL: '',
        model: '',
        providerLabel: 'Anthropic',
      })
      importCount++
      logger.info('从 .env 导入 ANTHROPIC_API_KEY 凭证')
    }
  }

  // 如果导入了新凭证，保存到文件
  if (importCount > 0) {
    logger.info(`从 .env 导入了 ${importCount} 个新凭证，自动保存到凭证存储`)
    saveCredentials()
  }
}

/**
 * 将凭证存储中的变更同步到 .env 文件
 *
 * 在 addCredential()、deleteCredential()、setActiveCredentialId() 时调用，
 * 将 API Key 等信息写回项目根目录的 .env 文件，保持双向同步。
 *
 * 更新逻辑：
 * - OPENAI_API_KEY：第一个 openai 类型凭证的 apiKey（无则清空）
 * - ANTHROPIC_API_KEY：第一个 anthropic 类型凭证的 apiKey（无则清空）
 * - LLM_API_KEY：当前激活凭证的 apiKey（无则清空）
 * - LLM_PROVIDER：当前激活凭证的 provider（无则清空）
 * - LLM_DEFAULT_MODEL：当前激活凭证的 model（无则清空）
 * - LLM_BASE_URL：当前激活凭证的 baseURL（无则清空）
 *
 * 文件处理：
 * - 保留 .env 中已有的注释和无关变量
 * - 如果 .env 不存在，基于 .env.example 创建
 * - 如果 .env.example 也不存在，创建最小化 .env
 * - 同步更新 process.env，确保当前进程也能读到最新值
 */
function syncToEnvFile(): void {
  try {
    const envFilePath = path.resolve(process.cwd(), '.env')
    const envExamplePath = path.resolve(process.cwd(), '.env.example')

    // 收集需要更新的变量
    const updates: Record<string, string> = {}

    // OPENAI_API_KEY：取第一个 openai 类型凭证
    const openaiCred = Array.from(credentialStore.values()).find(
      (c) => c.provider === 'openai'
    )
    updates['OPENAI_API_KEY'] = openaiCred?.apiKey ?? ''

    // ANTHROPIC_API_KEY：取第一个 anthropic 类型凭证
    const anthropicCred = Array.from(credentialStore.values()).find(
      (c) => c.provider === 'anthropic'
    )
    updates['ANTHROPIC_API_KEY'] = anthropicCred?.apiKey ?? ''

    // LLM_API_KEY / LLM_PROVIDER / LLM_DEFAULT_MODEL / LLM_BASE_URL：取当前激活凭证
    const activeCred = activeCredentialId !== null
      ? credentialStore.get(activeCredentialId)
      : undefined
    updates['LLM_API_KEY'] = activeCred?.apiKey ?? ''
    updates['LLM_PROVIDER'] = activeCred?.provider ?? ''
    updates['LLM_DEFAULT_MODEL'] = activeCred?.model ?? ''
    updates['LLM_BASE_URL'] = activeCred?.baseURL ?? ''

    // 需要更新的变量名集合（用于判断行是否需要替换）
    const updateKeys = new Set(Object.keys(updates))

    // 读取或创建 .env 内容
    let envContent: string
    if (fs.existsSync(envFilePath)) {
      envContent = fs.readFileSync(envFilePath, 'utf-8')
    } else if (fs.existsSync(envExamplePath)) {
      envContent = fs.readFileSync(envExamplePath, 'utf-8')
    } else {
      // .env 和 .env.example 都不存在，创建最小化内容
      envContent = [
        '# EvoForge 敏感信息配置',
        '',
        '# ─── 认证 ───────────────────────────────────',
        'EVO_FORGE_API_KEY=',
        'EVO_FORGE_ENCRYPTION_KEY=',
        '',
        '# ─── LLM API 密钥 ──────────────────────────',
        'LLM_API_KEY=',
        'OPENAI_API_KEY=',
        'ANTHROPIC_API_KEY=',
        '',
        '# ─── LLM 基础配置 ──────────────────────────',
        'LLM_PROVIDER=',
        'LLM_DEFAULT_MODEL=',
        'LLM_BASE_URL=',
        '',
      ].join('\n')
    }

    // 逐行解析 .env，更新需要变更的变量
    const lines = envContent.split('\n')
    const updatedKeysInFile = new Set<string>()
    const updatedLines: string[] = []

    for (const line of lines) {
      const trimmed = line.trim()

      // 注释行或空行：保持不变
      if (trimmed === '' || trimmed.startsWith('#')) {
        updatedLines.push(line)
        continue
      }

      // 解析 KEY=VALUE 行
      const equalIndex = trimmed.indexOf('=')
      if (equalIndex === -1) {
        // 无等号的行，保持不变
        updatedLines.push(line)
        continue
      }

      const key = trimmed.substring(0, equalIndex).trim()

      if (updateKeys.has(key)) {
        // 需要更新的变量：替换值
        updatedLines.push(`${key}=${updates[key]}`)
        updatedKeysInFile.add(key)
      } else {
        // 不需要更新的变量：保持不变
        updatedLines.push(line)
      }
    }

    // 追加文件中不存在的变量（在 LLM API 密钥区域之后）
    const missingKeys = Object.keys(updates).filter((k) => !updatedKeysInFile.has(k))
    if (missingKeys.length > 0) {
      // 找到 LLM API 密钥区域的末尾位置，在其后追加
      const llmSectionIndex = updatedLines.findIndex(
        (line) => line.trim().startsWith('#') && line.includes('LLM API')
      )

      if (llmSectionIndex !== -1) {
        // 从该注释行开始，找到下一个空行或下一个区域注释的位置
        let insertIndex = llmSectionIndex + 1
        while (insertIndex < updatedLines.length) {
          const line = updatedLines[insertIndex]
          // 遇到下一个区域注释或空行后的非 LLM 变量行，停止
          if (line!.trim().startsWith('# ───') || line!.trim() === '') {
            // 检查后面是否还有 LLM 相关变量
            const nextNonEmpty = updatedLines
              .slice(insertIndex + 1)
              .findIndex((l) => l.trim() !== '' && !l.trim().startsWith('#'))
            if (nextNonEmpty !== -1) {
              const nextLine = updatedLines[insertIndex + 1 + nextNonEmpty]?.trim() ?? ''
              // 如果下一行是非 LLM 变量，在此处插入
              if (!nextLine.startsWith('LLM_') && !nextLine.startsWith('OPENAI_') && !nextLine.startsWith('ANTHROPIC_')) {
                break
              }
            }
          }
          insertIndex++
        }

        // 在找到的位置插入缺失的变量
        for (const key of missingKeys) {
          updatedLines.splice(insertIndex, 0, `${key}=${updates[key]}`)
          insertIndex++
        }
      } else {
        // 没有找到 LLM 区域，在文件末尾追加
        updatedLines.push('')
        updatedLines.push('# ─── LLM API 密钥（自动同步） ────────────')
        for (const key of missingKeys) {
          updatedLines.push(`${key}=${updates[key]}`)
        }
      }
    }

    // 写入 .env 文件
    fs.writeFileSync(envFilePath, updatedLines.join('\n'), 'utf-8')

    // 同步更新 process.env，确保当前进程也能读到最新值
    for (const [key, value] of Object.entries(updates)) {
      process.env[key] = value
    }

    logger.info('已同步凭证变更到 .env 文件')
  } catch (error) {
    // 写入 .env 失败不应影响主流程（saveCredentials 已经完成）
    logger.warn('同步凭证到 .env 文件失败:', error instanceof Error ? error.message : String(error))
  }
}

/**
 * 保存凭证到文件（加密存储）
 *
 * 所有 apiKey 在写入文件前加密。
 */
export function saveCredentials(): void {
  try {
    const records: EncryptedCredentialRecord[] = []
    for (const record of credentialStore.values()) {
      records.push({
        ...record,
        apiKey: encrypt(record.apiKey),
      })
    }

    const data: EncryptedCredentialsFile = {
      version: 2,
      encrypted: true,
      records,
      activeCredentialId,
      savedAt: new Date().toISOString(),
    }
    fs.writeFileSync(CREDENTIALS_FILE, JSON.stringify(data, null, 2), 'utf-8')
  } catch (error) {
    logger.warn('保存凭证文件失败:', error instanceof Error ? error.message : String(error))
  }
}

/**
 * 获取所有凭证（内存中的明文副本）
 */
export function getAllCredentials(): Map<number, CredentialRecord> {
  return credentialStore
}

/**
 * 获取指定 ID 的凭证
 */
export function getCredential(id: number): CredentialRecord | undefined {
  return credentialStore.get(id)
}

/**
 * 添加凭证并持久化
 *
 * @returns 新凭证的 ID
 */
export function addCredential(record: Omit<CredentialRecord, 'id'>): number {
  const id = ++credentialIdCounter
  credentialStore.set(id, { ...record, id })
  saveCredentials()
  syncToEnvFile()
  return id
}

/**
 * 删除凭证并持久化
 *
 * @returns 是否删除成功
 */
export function deleteCredential(id: number): boolean {
  if (!credentialStore.has(id)) return false
  credentialStore.delete(id)
  if (activeCredentialId === id) {
    activeCredentialId = null
  }
  saveCredentials()
  syncToEnvFile()
  return true
}

/**
 * 获取当前 ID 计数器值
 */
export function getCredentialIdCounter(): number {
  return credentialIdCounter
}

/**
 * 获取当前激活的凭证 ID
 */
export function getActiveCredentialId(): number | null {
  return activeCredentialId
}

/**
 * 设置当前激活的凭证 ID 并持久化
 */
export function setActiveCredentialId(id: number | null): void {
  activeCredentialId = id
  saveCredentials()
  syncToEnvFile()
}