import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SecretStore, type SecretCrypto } from './SecretStore'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'selector-secrets-test-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

/** Reversible stand-in for the OS keychain: XOR with a key, so ciphertext never contains the plaintext. */
function fakeCrypto(options: { available?: boolean; key?: number } = {}): SecretCrypto & { available: boolean } {
  const key = options.key ?? 0x5a
  return {
    available: options.available ?? true,
    async isAsyncEncryptionAvailable() {
      return this.available
    },
    async encryptStringAsync(plainText) {
      if (!this.available) throw new Error('encryption unavailable')
      return Buffer.from(plainText, 'utf8').map((byte) => byte ^ key)
    },
    async decryptStringAsync(encrypted) {
      if (!this.available) throw new Error('encryption unavailable')
      const text = Buffer.from(encrypted.map((byte) => byte ^ key)).toString('utf8')
      if (!text.startsWith('{') && !/^[\x20-\x7e]*$/.test(text)) throw new Error('bad key')
      return { result: text, shouldReEncrypt: false }
    },
  }
}

const rawFile = (): string => readFileSync(join(dir, 'secrets.json'), 'utf8')

describe('SecretStore', () => {
  it('stores values encrypted and reads them back, across instances', async () => {
    const store = new SecretStore(dir, fakeCrypto())
    expect(await store.encryptionAvailable()).toBe(true)
    expect(store.plaintextFallback).toBe(false)
    expect(await store.get('spotify.clientSecret')).toBeUndefined()
    await store.set('spotify.clientSecret', 'hunter2-super-secret')
    await store.setJson('spotify.tokens', { access: 'AAA', refresh: 'RRR', expiresAt: 123 })

    expect(rawFile()).not.toContain('hunter2')
    expect(rawFile()).not.toContain('RRR')
    expect(rawFile()).toContain('"enc": "safe"')

    const reopened = new SecretStore(dir, fakeCrypto())
    expect(await reopened.get('spotify.clientSecret')).toBe('hunter2-super-secret')
    expect(await reopened.getJson('spotify.tokens')).toEqual({ access: 'AAA', refresh: 'RRR', expiresAt: 123 })
    expect(await reopened.has('spotify.tokens')).toBe(true)
    expect((await reopened.keys()).sort()).toEqual(['spotify.clientSecret', 'spotify.tokens'])
  })

  it('deletes values and leaves no backup copy of them', async () => {
    const store = new SecretStore(dir, fakeCrypto({ available: false }))
    await store.set('a', 'value-a')
    await store.set('b', 'value-b')
    await store.delete('a')
    await store.delete('never-existed')
    expect(await store.get('a')).toBeUndefined()
    expect(await store.get('b')).toBe('value-b')
    expect(rawFile()).not.toContain('value-a')
    expect(() => statSync(join(dir, 'secrets.json.bak'))).toThrow()
  })

  it('falls back to plaintext only when encryption is unavailable, and says so', async () => {
    const store = new SecretStore(dir, fakeCrypto({ available: false }))
    // Not known before the keychain has been asked; every read and write asks.
    expect(store.plaintextFallback).toBe(false)
    expect(await store.encryptionAvailable()).toBe(false)
    expect(store.plaintextFallback).toBe(true)
    await store.set('token', 'plain-value')
    expect(rawFile()).toContain('"enc": "plain"')
    expect(await store.get('token')).toBe('plain-value')
    if (process.platform !== 'win32') {
      expect(statSync(join(dir, 'secrets.json')).mode & 0o777).toBe(0o600)
    }
  })

  it('keeps reading plaintext entries after encryption becomes available, and encrypts new writes', async () => {
    const crypto = fakeCrypto({ available: false })
    const store = new SecretStore(dir, crypto)
    await store.set('old', 'written-plain')
    expect(store.plaintextFallback).toBe(true)
    crypto.available = true
    await store.set('new', 'written-safe')
    // The write asked the keychain again, so the flag follows without anyone polling it.
    expect(store.plaintextFallback).toBe(false)
    expect(await store.get('old')).toBe('written-plain')
    expect(await store.get('new')).toBe('written-safe')
    expect(rawFile()).not.toContain('written-safe')
    // Re-saving migrates the old entry to ciphertext.
    await store.set('old', 'written-plain')
    expect(rawFile()).not.toContain('written-plain')
  })

  it('treats undecryptable entries as absent instead of throwing', async () => {
    const store = new SecretStore(dir, fakeCrypto({ key: 0x5a }))
    await store.set('token', 'abc')
    const unavailable = new SecretStore(dir, fakeCrypto({ available: false }))
    expect(await unavailable.get('token')).toBeUndefined()
    const throwing: SecretCrypto = {
      isAsyncEncryptionAvailable: async () => true,
      encryptStringAsync: async () => Buffer.alloc(0),
      decryptStringAsync: async () => {
        throw new Error('keychain was reset')
      },
    }
    expect(await new SecretStore(dir, throwing).get('token')).toBeUndefined()
  })

  it('stores a value again under the new key when the keychain says its key was rotated', async () => {
    const oldKey = fakeCrypto({ key: 0x5a })
    await new SecretStore(dir, oldKey).set('token', 'abc')
    const before = rawFile()
    // A keychain that still reads the old ciphertext, asks for re-encryption, and writes with a new key.
    const newKey = fakeCrypto({ key: 0x33 })
    let asked = 0
    const rotating: SecretCrypto = {
      isAsyncEncryptionAvailable: async () => true,
      encryptStringAsync: (plainText) => newKey.encryptStringAsync(plainText),
      decryptStringAsync: async (encrypted) => {
        asked++
        try {
          return await newKey.decryptStringAsync(encrypted)
        } catch {
          return { result: (await oldKey.decryptStringAsync(encrypted)).result, shouldReEncrypt: true }
        }
      },
    }
    const store = new SecretStore(dir, rotating)
    expect(await store.get('token')).toBe('abc')
    expect(rawFile()).not.toBe(before)
    expect(rawFile()).not.toContain('abc')
    // Now stored under the new key: readable without the old one, and not rewritten again.
    const after = rawFile()
    expect(await new SecretStore(dir, newKey).get('token')).toBe('abc')
    expect(await store.get('token')).toBe('abc')
    expect(rawFile()).toBe(after)
    expect(asked).toBe(2)
  })

  it('survives a corrupt file and a throwing availability check', async () => {
    writeFileSync(join(dir, 'secrets.json'), 'not json')
    const store = new SecretStore(dir, fakeCrypto())
    expect(await store.get('x')).toBeUndefined()
    await store.set('x', 'y')
    expect(await store.get('x')).toBe('y')
    const broken: SecretCrypto = {
      isAsyncEncryptionAvailable: async () => {
        throw new Error('not ready')
      },
      encryptStringAsync: async () => Buffer.alloc(0),
      decryptStringAsync: async () => ({ result: '', shouldReEncrypt: false }),
    }
    const unready = new SecretStore(dir, broken)
    expect(await unready.encryptionAvailable()).toBe(false)
    expect(unready.plaintextFallback).toBe(true)
    // …and it still stores, in plain text, rather than losing the value.
    await unready.set('k', 'v')
    expect(await unready.get('k')).toBe('v')
  })

  it('getJson returns undefined for non-JSON values; concurrent writes all land', async () => {
    const store = new SecretStore(dir, fakeCrypto())
    await store.set('raw', 'not json')
    expect(await store.getJson('raw')).toBeUndefined()
    await Promise.all(Array.from({ length: 25 }, (_, i) => store.set(`k${i}`, `v${i}`)))
    const reopened = new SecretStore(dir, fakeCrypto())
    expect(await reopened.keys()).toHaveLength(26)
    expect(await reopened.get('k24')).toBe('v24')
    await expect(store.set('', 'x')).rejects.toThrow(/must not be empty/)
  })
})
