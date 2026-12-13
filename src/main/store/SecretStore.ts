import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { asString } from '../validate'
import { SerialQueue, readJsonWithBackup, writeFileAtomic } from './atomicFile'

const SECRETS_FILE = 'secrets.json'

/**
 * The slice of Electron's `safeStorage` this store needs, injected so the store
 * can be tested without Electron. In the app: pass `safeStorage` itself.
 *
 * These are the asynchronous calls; Electron has deprecated the synchronous
 * `isEncryptionAvailable` / `encryptString` / `decryptString`. Values written
 * with the old calls are read by `decryptStringAsync`, so nothing stored by an
 * earlier version is lost.
 */
export interface SecretCrypto {
  isAsyncEncryptionAvailable(): Promise<boolean>
  encryptStringAsync(plainText: string): Promise<Uint8Array>
  /** `shouldReEncrypt`: the OS key has changed; the value should be encrypted again and stored. */
  decryptStringAsync(encrypted: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>
}

interface StoredSecret {
  /** 'safe' = OS-keychain-backed ciphertext, base64. 'plain' = the value itself. */
  enc: 'safe' | 'plain'
  value: string
}

interface SecretsFile {
  version: 1
  entries: Record<string, StoredSecret>
}

function parseSecretsFile(raw: unknown): SecretsFile {
  if (typeof raw !== 'object' || raw === null) throw new Error('secrets.json is not an object')
  const entriesIn = (raw as { entries?: unknown }).entries
  if (typeof entriesIn !== 'object' || entriesIn === null || Array.isArray(entriesIn)) {
    throw new Error('secrets.json has no entries')
  }
  const entries: Record<string, StoredSecret> = {}
  for (const [key, item] of Object.entries(entriesIn as Record<string, unknown>)) {
    const entry = item as Partial<StoredSecret> | null
    if (entry && (entry.enc === 'safe' || entry.enc === 'plain') && typeof entry.value === 'string') {
      entries[key] = { enc: entry.enc, value: entry.value }
    }
  }
  return { version: 1, entries }
}

/**
 * Key/value store for OAuth client secrets and tokens, in
 * `<dir>/secrets.json`. Values are encrypted with the injected crypto (the OS
 * keychain via Electron safeStorage) whenever it reports encryption available.
 *
 * Only when it does not (e.g. a Linux session without a keyring) are values
 * written as plaintext, in a file created with mode 0600; `plaintextFallback`
 * exposes that so the UI can tell the user.
 */
export class SecretStore {
  private readonly filePath: string
  private readonly queue = new SerialQueue()
  private entries: Record<string, StoredSecret> | null = null
  /** What the keychain said the last time it was asked; undefined until then. */
  private lastAvailable: boolean | undefined

  constructor(
    dir: string,
    private readonly crypto: SecretCrypto,
  ) {
    this.filePath = join(dir, SECRETS_FILE)
  }

  /**
   * Whether new values are encrypted at rest. Asked of the keychain every
   * time: a keyring can become available (or go away) while the app runs.
   */
  async encryptionAvailable(): Promise<boolean> {
    let available = false
    try {
      available = (await this.crypto.isAsyncEncryptionAvailable()) === true
    } catch {
      // A keychain that cannot even be asked is one that cannot be used.
    }
    this.lastAvailable = available
    return available
  }

  /**
   * True when secrets are being written unencrypted (protected by file
   * permissions only), as of the last time the keychain was asked: every read
   * and write asks, and so does `encryptionAvailable()`. False before the first
   * of those, so call `encryptionAvailable()` when the answer matters.
   */
  get plaintextFallback(): boolean {
    return this.lastAvailable === false
  }

  private async load(): Promise<Record<string, StoredSecret>> {
    if (!this.entries) {
      const read = await readJsonWithBackup(this.filePath, parseSecretsFile)
      this.entries = read.value?.entries ?? {}
    }
    return this.entries
  }

  private async write(entries: Record<string, StoredSecret>): Promise<void> {
    const file: SecretsFile = { version: 1, entries }
    // No .bak: a backup would keep deleted tokens readable on disk.
    await writeFileAtomic(this.filePath, JSON.stringify(file, null, 2), { mode: 0o600 })
    // The mode above only applies when the file is created; make sure of it (no-op on Windows).
    await fs.chmod(this.filePath, 0o600).catch(() => undefined)
    this.entries = entries
  }

  /** The stored value, or undefined if absent or no longer decryptable (e.g. the OS keychain was reset). */
  async get(key: string): Promise<string | undefined> {
    return this.queue.run(async () => {
      const entry = (await this.load())[key]
      if (!entry) return undefined
      if (entry.enc === 'plain') return entry.value
      try {
        if (!(await this.encryptionAvailable())) return undefined
        const { result, shouldReEncrypt } = await this.crypto.decryptStringAsync(Buffer.from(entry.value, 'base64'))
        if (shouldReEncrypt) {
          // The OS key was rotated: store the value under the new one while the old ciphertext can still be read.
          // Failing to do so costs nothing now; the next read tries again.
          await this.write({ ...(await this.load()), [key]: await this.encrypt(result) }).catch(() => undefined)
        }
        return result
      } catch {
        return undefined
      }
    })
  }

  async has(key: string): Promise<boolean> {
    return (await this.get(key)) !== undefined
  }

  async set(key: string, value: string): Promise<void> {
    asString(key, 'Secret key', { max: 200 })
    asString(value, 'Secret value', { max: 100_000, allowEmpty: true })
    return this.queue.run(async () => {
      const entry: StoredSecret = (await this.encryptionAvailable()) ? await this.encrypt(value) : { enc: 'plain', value }
      await this.write({ ...(await this.load()), [key]: entry })
    })
  }

  private async encrypt(value: string): Promise<StoredSecret> {
    return { enc: 'safe', value: Buffer.from(await this.crypto.encryptStringAsync(value)).toString('base64') }
  }

  async delete(key: string): Promise<void> {
    return this.queue.run(async () => {
      const entries = { ...(await this.load()) }
      if (!(key in entries)) return
      delete entries[key]
      await this.write(entries)
    })
  }

  /** Resolves once every change queued so far has been written. */
  flush(): Promise<void> {
    return this.queue.idle()
  }

  async keys(): Promise<string[]> {
    return this.queue.run(async () => Object.keys(await this.load()))
  }

  /** Convenience for token bundles. Undefined if absent or not valid JSON. */
  async getJson<T>(key: string): Promise<T | undefined> {
    const text = await this.get(key)
    if (text === undefined) return undefined
    try {
      return JSON.parse(text) as T
    } catch {
      return undefined
    }
  }

  async setJson(key: string, value: unknown): Promise<void> {
    await this.set(key, JSON.stringify(value))
  }
}
